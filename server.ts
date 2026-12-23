import 'dotenv/config';
import express, {type Request, type Response} from 'express';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {z} from 'zod';
import {
  type AuthenticatedRequest,
  ensureProfile,
  requireAgent,
  requireAuth,
} from './server/auth.ts';
import {
  REFRESH_COOKIE_NAME,
  clearRefreshCookie,
  parseCookies,
  setRefreshCookie,
  verifySameOriginRequest,
} from './server/cookies.ts';
import {getSupabaseEnv} from './server/env.ts';
import {
  ClassifierError,
  PRIORITY_LEVEL_TO_CODE,
  TICKET_CATEGORIES,
  classifyTicketsWithGemini,
  extractCategoryFromReason,
  isValidCategory,
} from './server/classifier.ts';
import {PRIORITY_ORDER, type TicketPriority} from './server/priority.ts';
import {generateReplySuggestion} from './server/replySuggester.ts';
import {
  ConfigError,
  createEphemeralAuthClient,
  getSupabaseAdmin,
} from './server/supabase.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

// ------------------------------------------------------------------
// Validation schemas
// ------------------------------------------------------------------
const signupSchema = z.object({
  fullName: z.string().trim().min(1, 'Enter your full name.').max(100),
  email: z.string().trim().email('Enter a valid email address.').max(150),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters.')
    .max(128, 'Password is too long.'),
});

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(150),
  password: z.string().min(1, 'Enter your password.').max(128),
});

const createTicketSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name.').max(100),
  email: z.string().trim().email('Enter a valid email address.').max(150),
  subject: z.string().trim().min(1, 'Enter a subject.').max(120),
  orderNumber: z.string().trim().max(60).optional().default(''),
  message: z.string().trim().min(1, 'Describe your issue.').max(2000),
});

const replySchema = z.object({
  body: z.string().trim().min(1, 'Write a reply before sending.').max(2000),
  expectedUpdatedAt: z.string().optional(),
});

const suggestReplySchema = z.object({
  tone: z.enum(['professional', 'empathetic', 'concise']).optional().default('professional'),
});

const updateStatusSchema = z.object({
  status: z.enum(['Open', 'Resolved']),
  expectedUpdatedAt: z.string().optional(),
});

const updatePrioritySchema = z.object({
  priority: z.enum(['Urgent', 'High', 'Medium', 'Low']).optional(),
  resetToRule: z.boolean().optional(),
  note: z.string().trim().max(160).optional(),
  expectedUpdatedAt: z.string().optional(),
});

const presenceSchema = z.object({
  tabId: z.string().trim().min(1).max(64),
});

// ------------------------------------------------------------------
// Advisory multi-agent presence tracking (in-memory, bounded)
// ------------------------------------------------------------------
interface PresenceEntry {
  userId: string;
  name: string;
  tabId: string;
  openedAt: string;
  heartbeatAt: number;
}

const PRESENCE_STALE_MS = 15000;
const presenceByTicket = new Map<string, Map<string, PresenceEntry>>();

function pruneTicketPresence(ticketId: string, nowMs: number): Map<string, PresenceEntry> {
  const map = presenceByTicket.get(ticketId);
  if (!map) return new Map();
  for (const [key, entry] of map.entries()) {
    if (nowMs - entry.heartbeatAt > PRESENCE_STALE_MS) {
      map.delete(key);
    }
  }
  if (map.size === 0) {
    presenceByTicket.delete(ticketId);
  }
  return map;
}

function getOtherPresence(
  ticketId: string,
  excludeTabId: string,
  nowMs: number,
): Array<{name: string; openedAt: string; sameUser: boolean}> {
  const map = pruneTicketPresence(ticketId, nowMs);
  const out: Array<{name: string; openedAt: string; sameUser: boolean}> = [];
  for (const entry of map.values()) {
    if (entry.tabId !== excludeTabId) {
      out.push({name: entry.name, openedAt: entry.openedAt, sameUser: false});
    }
  }
  return out;
}

function countActiveViewers(ticketId: string, excludeUserId: string, nowMs: number): number {
  const map = pruneTicketPresence(ticketId, nowMs);
  let count = 0;
  for (const entry of map.values()) {
    if (entry.userId !== excludeUserId) count++;
  }
  return count;
}

// ------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------
function normalizeTicketId(raw: string): string {
  return raw.trim().toUpperCase();
}

function isValidTicketId(id: string): boolean {
  return /^[A-Z0-9-]{3,32}$/.test(id);
}

function timestampsMatch(expectedIso: string | undefined, actualIso: string): boolean {
  if (!expectedIso) return true;
  const expectedMs = Date.parse(expectedIso);
  const actualMs = Date.parse(actualIso);
  if (!Number.isFinite(expectedMs) || !Number.isFinite(actualMs)) {
    return expectedIso === actualIso;
  }
  // Allow sub-millisecond DB precision rounding
  return Math.abs(expectedMs - actualMs) <= 2;
}

function formatZodError(err: z.ZodError): string {
  const first = err.issues[0];
  return first ? first.message : 'Invalid input.';
}

function generateTicketIdCandidate(): string {
  const num = 10000 + Math.floor(Math.random() * 90000);
  return `ORB-${num}`;
}

interface TicketRow {
  id: string;
  user_id: string;
  customer_name: string;
  customer_email: string;
  subject: string;
  order_number: string;
  message: string;
  status: 'Open' | 'Replied' | 'Resolved';
  priority: TicketPriority;
  category?: string | null;
  priority_source: 'ai' | 'rule' | 'manual';
  priority_reason: string;
  created_at: string;
  updated_at: string;
  first_response_at: string | null;
}

interface ReplyRow {
  id: string;
  ticket_id: string;
  author_id: string;
  author_role: 'customer' | 'agent';
  author_name: string;
  body: string;
  created_at: string;
}

interface EventRow {
  id: string;
  ticket_id: string;
  actor_id: string | null;
  actor_name: string;
  event_type: 'created' | 'priority_changed' | 'status_changed';
  summary: string;
  created_at: string;
}

function resolveRowCategory(row: Pick<TicketRow, 'category' | 'priority_reason'>) {
  return isValidCategory(row.category)
    ? row.category
    : extractCategoryFromReason(row.priority_reason);
}

function resolveRowPrioritySource(
  row: Pick<TicketRow, 'priority_source' | 'priority_reason'>,
): 'ai' | 'rule' | 'manual' {
  if (row.priority_source === 'manual') return 'manual';
  if (row.priority_source === 'ai' || (row.priority_reason || '').startsWith('AI:')) return 'ai';
  return 'rule';
}

function isMissingCategoryColumnError(err: {code?: string; message?: string} | null): boolean {
  if (!err) return false;
  const msg = (err.message || '').toLowerCase();
  return (err.code === '42703' || err.code === 'PGRST204') && msg.includes('category');
}

function isPrioritySourceCheckError(err: {code?: string; message?: string} | null): boolean {
  if (!err) return false;
  const msg = (err.message || '').toLowerCase();
  return err.code === '23514' && msg.includes('priority_source');
}

function mapTicketSummary(
  row: TicketRow,
  replyMeta: {count: number; lastAuthorRole: 'customer' | 'agent' | null; unansweredSince: string | null},
  otherViewingCount = 0,
) {
  return {
    id: row.id,
    name: row.customer_name,
    email: row.customer_email,
    subject: row.subject,
    orderNumber: row.order_number || '',
    message: row.message,
    status: row.status,
    priority: row.priority,
    priorityCode: PRIORITY_LEVEL_TO_CODE[row.priority],
    category: resolveRowCategory(row),
    prioritySource: resolveRowPrioritySource(row),
    priorityReason: row.priority_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    firstResponseAt: row.first_response_at,
    replyCount: replyMeta.count,
    lastAuthorRole: replyMeta.lastAuthorRole,
    unansweredSince: replyMeta.unansweredSince,
    otherViewingCount,
  };
}

function computeReplyMeta(
  ticket: TicketRow,
  replies: Array<{author_role: 'customer' | 'agent'; created_at: string}>,
): {count: number; lastAuthorRole: 'customer' | 'agent' | null; unansweredSince: string | null} {
  const count = replies.length;
  const last = count > 0 ? replies[count - 1] : null;
  const lastAuthorRole = last ? last.author_role : null;

  if (ticket.status === 'Resolved') {
    return {count, lastAuthorRole, unansweredSince: null};
  }
  if (count === 0) {
    return {
      count,
      lastAuthorRole: null,
      unansweredSince: ticket.first_response_at ? ticket.updated_at : ticket.created_at,
    };
  }
  if (last && last.author_role === 'customer') {
    let idx = count - 1;
    while (idx > 0 && replies[idx - 1].author_role === 'customer') {
      idx--;
    }
    return {count, lastAuthorRole, unansweredSince: replies[idx].created_at};
  }
  if (ticket.status === 'Open') {
    return {count, lastAuthorRole, unansweredSince: ticket.updated_at};
  }
  return {count, lastAuthorRole, unansweredSince: null};
}

async function fetchFullTicket(ticketId: string) {
  const admin = getSupabaseAdmin();
  const ticketRes = await admin
    .from('tickets')
    .select('*')
    .eq('id', ticketId)
    .maybeSingle();

  if (ticketRes.error) {
    console.error('[tickets] fetch error:', ticketRes.error.message);
    throw new Error('Could not load ticket.');
  }
  if (!ticketRes.data) return null;

  const [repliesRes, eventsRes] = await Promise.all([
    admin
      .from('ticket_replies')
      .select('id, ticket_id, author_id, author_role, author_name, body, created_at')
      .eq('ticket_id', ticketId)
      .order('created_at', {ascending: true}),
    admin
      .from('ticket_events')
      .select('id, ticket_id, actor_id, actor_name, event_type, summary, created_at')
      .eq('ticket_id', ticketId)
      .order('created_at', {ascending: true}),
  ]);

  if (repliesRes.error || eventsRes.error) {
    console.error('[tickets] thread fetch error:', repliesRes.error?.message || eventsRes.error?.message);
    throw new Error('Could not load ticket conversation.');
  }

  const row = ticketRes.data as TicketRow;
  const replies = (repliesRes.data || []) as ReplyRow[];
  const events = (eventsRes.data || []) as EventRow[];
  const meta = computeReplyMeta(row, replies);

  return {
    ...mapTicketSummary(row, meta),
    userId: row.user_id,
    replies: replies.map((r) => ({
      id: r.id,
      author: r.author_role,
      authorName: r.author_name,
      body: r.body,
      createdAt: r.created_at,
    })),
    events: events.map((e) => ({
      id: e.id,
      eventType: e.event_type,
      actorName: e.actor_name,
      summary: e.summary,
      createdAt: e.created_at,
    })),
  };
}

function handleRouteError(res: Response, err: unknown, fallbackMessage: string): void {
  if (err instanceof ConfigError) {
    res.status(503).json({
      error: 'Supabase is not configured yet.',
      missing: err.missing,
    });
    return;
  }
  if (err instanceof ClassifierError) {
    res.status(err.status).json({error: err.message});
    return;
  }
  console.error('[api] error:', err);
  res.status(500).json({error: fallbackMessage});
}

// ------------------------------------------------------------------
// Express app
// ------------------------------------------------------------------
const app = express();
app.set('trust proxy', 1);
app.use(express.json({limit: '64kb'}));

// Public setup status (never exposes secret values)
app.get('/api/config/status', async (_req: Request, res: Response) => {
  const env = getSupabaseEnv();
  if (!env.configured) {
    res.json({configured: false, missing: env.missing, schemaReady: false});
    return;
  }
  try {
    const admin = getSupabaseAdmin();
    const checks = await Promise.all([
      admin.from('profiles').select('id, full_name, email, role, created_at').limit(1),
      admin.from('tickets').select('id, user_id, priority, status').limit(1),
      admin.from('ticket_replies').select('id, ticket_id, body').limit(1),
      admin.from('ticket_events').select('id, ticket_id, summary').limit(1),
    ]);
    const tableNames = ['profiles', 'tickets', 'ticket_replies', 'ticket_events'];
    const missingTables: string[] = [];
    const tableErrors: Array<{table: string; code: string; message: string}> = [];
    for (let i = 0; i < checks.length; i++) {
      const err = checks[i].error;
      if (err) {
        const msg = (err.message || '').toLowerCase();
        tableErrors.push({
          table: tableNames[i],
          code: err.code || 'unknown',
          message: err.message || '',
        });
        if (
          err.code === '42P01' ||
          err.code === 'PGRST205' ||
          err.code === '42703' ||
          err.code === '42501' ||
          msg.includes('does not exist') ||
          msg.includes('schema cache') ||
          msg.includes('column') ||
          msg.includes('permission denied')
        ) {
          missingTables.push(tableNames[i]);
        }
      }
    }
    res.json({
      configured: true,
      missing: [],
      schemaReady: missingTables.length === 0 && tableErrors.length === 0,
      missingTables,
      tableErrors,
    });
  } catch {
    res.json({configured: true, missing: [], schemaReady: true});
  }
});

// Serves the fixed SQL setup script so the user can copy it from the setup card
app.get('/api/config/schema', (_req: Request, res: Response) => {
  try {
    const cwdPath = path.resolve(process.cwd(), 'supabase', 'schema.sql');
    const localPath = path.resolve(__dirname, 'supabase', 'schema.sql');
    const schemaPath = fs.existsSync(cwdPath) ? cwdPath : localPath;
    const sql = fs.readFileSync(schemaPath, 'utf8');
    res.json({sql});
  } catch (err) {
    console.error('[config] schema read error:', err);
    res.status(500).json({error: 'Could not read SQL schema file.'});
  }
});

// ------------------------------------------------------------------
// Auth routes
// ------------------------------------------------------------------
app.post('/api/auth/signup', async (req: Request, res: Response) => {
  try {
    const parsed = signupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: formatZodError(parsed.error)});
      return;
    }

    const admin = getSupabaseAdmin();
    const authClient = createEphemeralAuthClient();
    const {fullName, email, password} = parsed.data;
    const normalizedEmail = email.toLowerCase();

    // Create the account server-side with email_confirm: true so signups do not hit
    // Supabase's built-in free SMTP rate limit (~3 emails/hour). Existing emails are rejected.
    const {data: created, error: createError} = await admin.auth.admin.createUser({
      email: normalizedEmail,
      password,
      email_confirm: true,
      user_metadata: {full_name: fullName},
    });

    if (createError) {
      console.error('[auth/signup] createUser error:', createError.code, createError.status, createError.message);
      const lower = (createError.message || '').toLowerCase();
      let msg = 'Could not create account. Please check your details and try again.';
      let statusCode = 400;
      if (
        lower.includes('already') ||
        createError.code === 'email_exists' ||
        createError.code === 'user_already_exists'
      ) {
        msg = 'An account with this email already exists. Try signing in instead.';
      } else if (
        lower.includes('not allowed') ||
        createError.code === 'not_admin' ||
        createError.status === 403
      ) {
        msg = 'SUPABASE_SERVICE_ROLE_KEY does not have admin privileges. Make sure you pasted the Secret / service_role key (not the anon/publishable key).';
        statusCode = 503;
      } else if (lower.includes('invalid api key') || lower.includes('apikey')) {
        msg = 'Supabase rejected SUPABASE_SERVICE_ROLE_KEY. Check your Secrets configuration.';
        statusCode = 503;
      } else if (lower.includes('database error')) {
        msg = 'Database trigger failed while creating the user profile. Re-run supabase/schema.sql in your Supabase SQL Editor.';
        statusCode = 503;
      } else if (lower.includes('password')) {
        msg = createError.message;
      }
      res.status(statusCode).json({error: msg});
      return;
    }

    if (!created.user) {
      res.status(400).json({error: 'Could not create account.'});
      return;
    }

    const {data: sessionData, error: signInError} = await authClient.auth.signInWithPassword({
      email: normalizedEmail,
      password,
    });

    if (signInError || !sessionData.session || !sessionData.user) {
      console.error('[auth/signup] post-create signIn error:', signInError?.code, signInError?.message);
      res.status(201).json({
        needsEmailVerification: true,
        message: 'Account created. Please sign in with your email and password.',
      });
      return;
    }

    const profile = await ensureProfile(sessionData.user);
    setRefreshCookie(res, sessionData.session.refresh_token);
    res.status(201).json({
      accessToken: sessionData.session.access_token,
      profile,
    });
  } catch (err) {
    if (err instanceof Error) {
      if (
        err.message.startsWith('Database tables') ||
        err.message.startsWith('Database table schema') ||
        err.message.startsWith('Could not load user profile') ||
        err.message.startsWith('Could not initialize user profile') ||
        err.message.startsWith('A profile with this email')
      ) {
        res.status(503).json({error: err.message});
        return;
      }
    }
    handleRouteError(res, err, 'Could not create account.');
  }
});

app.post('/api/auth/login', async (req: Request, res: Response) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: formatZodError(parsed.error)});
      return;
    }

    const authClient = createEphemeralAuthClient();
    const {email, password} = parsed.data;
    const {data, error} = await authClient.auth.signInWithPassword({
      email: email.toLowerCase(),
      password,
    });

    if (error || !data.session || !data.user) {
      const code = (error?.code || '').toLowerCase();
      const lower = (error?.message || '').toLowerCase();
      console.error('[auth/login] supabase error:', error?.code, error?.status, error?.message);

      if (code === 'email_not_confirmed' || lower.includes('email not confirmed')) {
        res.status(403).json({
          error:
            'Your email address is not confirmed yet. Confirm it via the email link, or in Supabase Dashboard go to Authentication → Users to confirm it (or disable "Confirm email" in Authentication → Sign In / Providers).',
        });
        return;
      }

      if (lower.includes('invalid api key') || lower.includes('apikey')) {
        res.status(503).json({
          error: 'Supabase rejected the API key. Check SUPABASE_URL and SUPABASE_ANON_KEY in Secrets.',
        });
        return;
      }

      if (lower.includes('rate limit') || error?.status === 429) {
        res.status(429).json({error: 'Too many sign-in attempts. Please wait a moment and try again.'});
        return;
      }

      if (lower.includes('network') || lower.includes('fetch failed')) {
        res.status(503).json({
          error: 'Could not reach Supabase. Verify SUPABASE_URL in Secrets.',
        });
        return;
      }

      res.status(401).json({error: 'Invalid email or password.'});
      return;
    }

    const profile = await ensureProfile(data.user);
    setRefreshCookie(res, data.session.refresh_token);
    res.json({
      accessToken: data.session.access_token,
      profile,
    });
  } catch (err) {
    if (err instanceof Error) {
      if (
        err.message.startsWith('Database tables') ||
        err.message.startsWith('Database table schema') ||
        err.message.startsWith('Could not load user profile') ||
        err.message.startsWith('Could not initialize user profile') ||
        err.message.startsWith('A profile with this email')
      ) {
        res.status(503).json({error: err.message});
        return;
      }
    }
    handleRouteError(res, err, 'Could not sign in.');
  }
});

app.post('/api/auth/refresh', async (req: Request, res: Response) => {
  try {
    if (!verifySameOriginRequest(req)) {
      res.status(403).json({error: 'Request origin not allowed.'});
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const refreshToken = cookies[REFRESH_COOKIE_NAME];
    if (!refreshToken) {
      res.status(401).json({error: 'No active session.'});
      return;
    }

    const env = getSupabaseEnv();
    if (!env.configured) {
      clearRefreshCookie(res);
      res.status(503).json({error: 'Supabase is not configured yet.', missing: env.missing});
      return;
    }

    const authClient = createEphemeralAuthClient();
    const {data, error} = await authClient.auth.refreshSession({refresh_token: refreshToken});
    if (error || !data.session || !data.user) {
      clearRefreshCookie(res);
      res.status(401).json({error: 'Session expired. Please sign in again.'});
      return;
    }

    const profile = await ensureProfile(data.user);
    setRefreshCookie(res, data.session.refresh_token);
    res.json({
      accessToken: data.session.access_token,
      profile,
    });
  } catch (err) {
    handleRouteError(res, err, 'Could not refresh session.');
  }
});

app.post('/api/auth/logout', async (req: Request, res: Response) => {
  if (!verifySameOriginRequest(req)) {
    res.status(403).json({error: 'Request origin not allowed.'});
    return;
  }
  clearRefreshCookie(res);
  res.json({ok: true});
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.json({profile: req.profile});
});

// ------------------------------------------------------------------
// Customer & shared ticket routes
// ------------------------------------------------------------------
app.post('/api/tickets', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const parsed = createTicketSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: formatZodError(parsed.error)});
      return;
    }

    const profile = req.profile!;
    const admin = getSupabaseAdmin();
    const {name, email, subject, orderNumber, message} = parsed.data;
    const nowIso = new Date().toISOString();

    // Generate ID first so Gemini classifies the ticket with its final ticket_id
    const candidateId = generateTicketIdCandidate();
    const [classification] = await classifyTicketsWithGemini([
      {
        ticket_id: candidateId,
        subject,
        description: message,
      },
    ]);

    let createdRow: TicketRow | null = null;
    let includeCategoryColumn = true;
    let prioritySourceValue: 'ai' | 'rule' = 'ai';
    let currentId = candidateId;

    for (let attempt = 0; attempt < 6; attempt++) {
      const insertPayload: Record<string, unknown> = {
        id: currentId,
        user_id: profile.id,
        customer_name: name,
        customer_email: email.toLowerCase(),
        subject,
        order_number: orderNumber || '',
        message,
        status: 'Open',
        priority: classification.priority,
        priority_source: prioritySourceValue,
        priority_reason: classification.reason,
        created_at: nowIso,
        updated_at: nowIso,
        first_response_at: null,
      };
      if (includeCategoryColumn) {
        insertPayload.category = classification.category;
      }

      const insertRes = await admin.from('tickets').insert(insertPayload).select('*').single();

      if (!insertRes.error && insertRes.data) {
        createdRow = insertRes.data as TicketRow;
        break;
      }
      if (includeCategoryColumn && isMissingCategoryColumnError(insertRes.error)) {
        includeCategoryColumn = false;
        continue;
      }
      if (prioritySourceValue === 'ai' && isPrioritySourceCheckError(insertRes.error)) {
        prioritySourceValue = 'rule';
        continue;
      }
      if (insertRes.error?.code === '23505') {
        currentId = generateTicketIdCandidate();
        continue;
      }
      console.error('[tickets] insert error:', insertRes.error?.message);
      throw new Error('Could not save ticket.');
    }

    if (!createdRow) {
      throw new Error('Could not generate a unique ticket ID.');
    }

    const eventRes = await admin.from('ticket_events').insert({
      ticket_id: createdRow.id,
      actor_id: profile.id,
      actor_name: 'Orbit AI Classifier',
      event_type: 'created',
      summary: `Classified as ${classification.category} · ${classification.priorityCode} (${classification.priority})`,
      created_at: nowIso,
    });
    if (eventRes.error) {
      console.error('[tickets] initial event insert warning:', eventRes.error.message);
    }

    const fullTicket = await fetchFullTicket(createdRow.id);
    if (!fullTicket) {
      throw new Error('Could not load created ticket.');
    }
    const {userId: _omit, ...publicTicket} = fullTicket;
    res.status(201).json({ticket: publicTicket});
  } catch (err) {
    handleRouteError(res, err, 'Could not create ticket.');
  }
});

app.get('/api/tickets', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const profile = req.profile!;
    const admin = getSupabaseAdmin();

    // Customers strictly receive only their own tickets
    const ticketsRes = await admin
      .from('tickets')
      .select('*')
      .eq('user_id', profile.id)
      .order('updated_at', {ascending: false});

    if (ticketsRes.error) {
      console.error('[tickets] list error:', ticketsRes.error.message);
      throw new Error('Could not load tickets.');
    }

    const rows = (ticketsRes.data || []) as TicketRow[];
    if (rows.length === 0) {
      res.json({tickets: []});
      return;
    }

    const ids = rows.map((r) => r.id);
    const repliesRes = await admin
      .from('ticket_replies')
      .select('ticket_id, author_role, created_at')
      .in('ticket_id', ids)
      .order('created_at', {ascending: true});

    if (repliesRes.error) {
      console.error('[tickets] replies meta error:', repliesRes.error.message);
      throw new Error('Could not load ticket replies.');
    }

    const repliesByTicket = new Map<string, Array<{author_role: 'customer' | 'agent'; created_at: string}>>();
    for (const r of (repliesRes.data || []) as Array<{
      ticket_id: string;
      author_role: 'customer' | 'agent';
      created_at: string;
    }>) {
      const list = repliesByTicket.get(r.ticket_id) || [];
      list.push({author_role: r.author_role, created_at: r.created_at});
      repliesByTicket.set(r.ticket_id, list);
    }

    const tickets = rows.map((row) =>
      mapTicketSummary(row, computeReplyMeta(row, repliesByTicket.get(row.id) || [])),
    );
    res.json({tickets});
  } catch (err) {
    handleRouteError(res, err, 'Could not load your tickets.');
  }
});

app.get('/api/tickets/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const ticketId = normalizeTicketId(req.params.id || '');
    if (!isValidTicketId(ticketId)) {
      res.status(404).json({error: 'Ticket not found'});
      return;
    }

    const ticket = await fetchFullTicket(ticketId);
    if (!ticket) {
      res.status(404).json({error: 'Ticket not found'});
      return;
    }

    const profile = req.profile!;
    if (profile.role !== 'agent' && ticket.userId !== profile.id) {
      // Return 404 instead of 403 so private ticket IDs cannot be probed across accounts
      res.status(404).json({error: 'Ticket not found'});
      return;
    }

    const {userId: _omit, ...publicTicket} = ticket;
    res.json({ticket: publicTicket});
  } catch (err) {
    handleRouteError(res, err, 'Could not load ticket.');
  }
});

app.post('/api/tickets/:id/replies', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const ticketId = normalizeTicketId(req.params.id || '');
    if (!isValidTicketId(ticketId)) {
      res.status(404).json({error: 'Ticket not found'});
      return;
    }

    const parsed = replySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: formatZodError(parsed.error)});
      return;
    }

    const admin = getSupabaseAdmin();
    const existingRes = await admin
      .from('tickets')
      .select('*')
      .eq('id', ticketId)
      .maybeSingle();

    if (existingRes.error) {
      console.error('[replies] lookup error:', existingRes.error.message);
      throw new Error('Could not load ticket.');
    }
    if (!existingRes.data) {
      res.status(404).json({error: 'Ticket not found'});
      return;
    }

    const ticket = existingRes.data as TicketRow;
    const profile = req.profile!;
    const isAgent = profile.role === 'agent';

    if (!isAgent && ticket.user_id !== profile.id) {
      res.status(404).json({error: 'Ticket not found'});
      return;
    }

    if (!timestampsMatch(parsed.data.expectedUpdatedAt, ticket.updated_at)) {
      const latest = await fetchFullTicket(ticketId);
      if (!latest) {
        res.status(404).json({error: 'Ticket not found'});
        return;
      }
      const {userId: _omit, ...safeLatest} = latest;
      res.status(409).json({
        error: 'This ticket was updated while you had it open.',
        ticket: safeLatest,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const replyInsert = await admin.from('ticket_replies').insert({
      ticket_id: ticketId,
      author_id: profile.id,
      author_role: isAgent ? 'agent' : 'customer',
      author_name: profile.fullName,
      body: parsed.data.body,
      created_at: nowIso,
    });

    if (replyInsert.error) {
      console.error('[replies] insert error:', replyInsert.error.message);
      throw new Error('Could not send reply.');
    }

    const updatePayload: Record<string, unknown> = {updated_at: nowIso};
    let statusEventSummary: string | null = null;

    if (isAgent) {
      if (ticket.status !== 'Replied') {
        statusEventSummary = `Status changed from ${ticket.status} to Replied`;
      }
      updatePayload.status = 'Replied';
      if (!ticket.first_response_at) {
        updatePayload.first_response_at = nowIso;
      }
    } else if (ticket.status === 'Resolved') {
      updatePayload.status = 'Open';
      statusEventSummary = 'Ticket reopened by customer follow-up';
    }

    const updateRes = await admin
      .from('tickets')
      .update(updatePayload)
      .eq('id', ticketId);

    if (updateRes.error) {
      console.error('[replies] ticket update error:', updateRes.error.message);
      throw new Error('Reply saved, but ticket status could not be updated.');
    }

    if (statusEventSummary) {
      await admin.from('ticket_events').insert({
        ticket_id: ticketId,
        actor_id: profile.id,
        actor_name: profile.fullName,
        event_type: 'status_changed',
        summary: statusEventSummary,
        created_at: nowIso,
      });
    }

    const updated = await fetchFullTicket(ticketId);
    const {userId: _omit, ...safeTicket} = updated!;
    res.status(201).json({ticket: safeTicket});
  } catch (err) {
    handleRouteError(res, err, 'Could not send reply.');
  }
});

app.post('/api/tickets/:id/suggest-reply', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const ticketId = normalizeTicketId(req.params.id || '');
    if (!isValidTicketId(ticketId)) {
      res.status(404).json({error: 'Ticket not found'});
      return;
    }

    const parsed = suggestReplySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({error: formatZodError(parsed.error)});
      return;
    }

    const profile = req.profile!;
    const fullTicket = await fetchFullTicket(ticketId);
    if (!fullTicket) {
      res.status(404).json({error: 'Ticket not found'});
      return;
    }

    // Strict ownership enforcement: agents can draft for any ticket, customers only their own
    if (profile.role !== 'agent' && fullTicket.userId !== profile.id) {
      res.status(404).json({error: 'Ticket not found'});
      return;
    }

    const suggestion = await generateReplySuggestion({
      authorRole: profile.role === 'agent' ? 'agent' : 'customer',
      authorName: profile.fullName,
      tone: parsed.data.tone,
      ticket: {
        id: fullTicket.id,
        customerName: fullTicket.name,
        subject: fullTicket.subject,
        orderNumber: fullTicket.orderNumber,
        category: fullTicket.category,
        priority: fullTicket.priority,
        priorityCode: fullTicket.priorityCode,
        status: fullTicket.status,
        message: fullTicket.message,
        replies: fullTicket.replies,
      },
    });

    res.json({suggestion, tone: parsed.data.tone});
  } catch (err) {
    handleRouteError(res, err, 'Could not generate reply suggestion.');
  }
});

// ------------------------------------------------------------------
// Agent Queue routes (/api/admin/* — strictly role === 'agent')
// ------------------------------------------------------------------
const inflightAutoClassifyIds = new Set<string>();

app.get('/api/admin/tickets', requireAuth, requireAgent, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const admin = getSupabaseAdmin();
    const profile = req.profile!;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'All';
    const priorityFilter = typeof req.query.priority === 'string' ? req.query.priority : 'All';
    const categoryFilter = typeof req.query.category === 'string' ? req.query.category : 'All';
    const searchQuery = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const sortMode = typeof req.query.sort === 'string' ? req.query.sort : 'oldest_unanswered';

    const ticketsRes = await admin.from('tickets').select('*');
    if (ticketsRes.error) {
      console.error('[admin] list error:', ticketsRes.error.message);
      throw new Error('Could not load agent queue.');
    }

    const rows = (ticketsRes.data || []) as TicketRow[];

    // Automatically classify any legacy (non-AI, non-manual) tickets via Gemini on queue load
    const legacyRows = rows.filter(
      (row) => resolveRowPrioritySource(row) === 'rule' && !inflightAutoClassifyIds.has(row.id),
    );
    let classificationError: string | null = null;
    if (legacyRows.length > 0) {
      const nowIso = new Date().toISOString();
      let includeCategoryColumn = true;
      let useAiSourceValue = true;
      const chunkSize = 20;
      const toClassify = legacyRows.slice(0, 60);
      for (const r of toClassify) inflightAutoClassifyIds.add(r.id);

      try {
        for (let i = 0; i < toClassify.length; i += chunkSize) {
          const chunk = toClassify.slice(i, i + chunkSize);
          const classified = await classifyTicketsWithGemini(
            chunk.map((row) => ({
              ticket_id: row.id,
              subject: row.subject,
              description: row.message,
            })),
          );
          const rowById = new Map(chunk.map((r) => [r.id, r]));

          for (const item of classified) {
            let updateErr: {code?: string; message?: string} | null = null;
            for (let attempt = 0; attempt < 3; attempt++) {
              const payload: Record<string, unknown> = {
                priority: item.priority,
                priority_source: useAiSourceValue ? 'ai' : 'rule',
                priority_reason: item.reason,
                updated_at: nowIso,
              };
              if (includeCategoryColumn) {
                payload.category = item.category;
              }
              const updateRes = await admin
                .from('tickets')
                .update(payload)
                .eq('id', item.ticket_id);
              if (!updateRes.error) {
                updateErr = null;
                break;
              }
              if (includeCategoryColumn && isMissingCategoryColumnError(updateRes.error)) {
                includeCategoryColumn = false;
                continue;
              }
              if (useAiSourceValue && isPrioritySourceCheckError(updateRes.error)) {
                useAiSourceValue = false;
                continue;
              }
              updateErr = updateRes.error;
              break;
            }

            if (updateErr) {
              console.error('[admin] auto-classify update error:', item.ticket_id, updateErr.message);
              continue;
            }

            const target = rowById.get(item.ticket_id);
            if (target) {
              target.priority = item.priority;
              target.category = item.category;
              target.priority_source = useAiSourceValue ? 'ai' : 'rule';
              target.priority_reason = item.reason;
              target.updated_at = nowIso;
            }

            await admin.from('ticket_events').insert({
              ticket_id: item.ticket_id,
              actor_id: profile.id,
              actor_name: 'Orbit AI Classifier',
              event_type: 'priority_changed',
              summary: `Auto-classified by AI: ${item.category} · ${item.priorityCode} (${item.priority})`,
              created_at: nowIso,
            });
          }
        }
      } catch (err) {
        classificationError =
          err instanceof ClassifierError
            ? err.message
            : 'Automatic AI classification failed for pending legacy tickets.';
        console.error('[admin] auto-classify error:', err);
      } finally {
        for (const r of toClassify) inflightAutoClassifyIds.delete(r.id);
      }
    }

    // Compute real summary counts from all stored tickets
    const counts = {
      All: rows.length,
      Open: 0,
      Replied: 0,
      Resolved: 0,
      Urgent: 0,
      High: 0,
      Medium: 0,
      Low: 0,
    };
    const responseDurations: number[] = [];

    for (const row of rows) {
      counts[row.status]++;
      counts[row.priority]++;
      if (row.first_response_at) {
        const cMs = Date.parse(row.created_at);
        const fMs = Date.parse(row.first_response_at);
        if (Number.isFinite(cMs) && Number.isFinite(fMs) && fMs >= cMs) {
          responseDurations.push(fMs - cMs);
        }
      }
    }

    const avgFirstResponseMs =
      responseDurations.length > 0
        ? Math.round(responseDurations.reduce((a, b) => a + b, 0) / responseDurations.length)
        : null;

    if (rows.length === 0) {
      res.json({tickets: [], counts, avgFirstResponseMs, classificationError});
      return;
    }

    const ids = rows.map((r) => r.id);
    const repliesRes = await admin
      .from('ticket_replies')
      .select('ticket_id, author_role, created_at')
      .in('ticket_id', ids)
      .order('created_at', {ascending: true});

    if (repliesRes.error) {
      console.error('[admin] replies meta error:', repliesRes.error.message);
      throw new Error('Could not load reply metadata.');
    }

    const repliesByTicket = new Map<string, Array<{author_role: 'customer' | 'agent'; created_at: string}>>();
    for (const r of (repliesRes.data || []) as Array<{
      ticket_id: string;
      author_role: 'customer' | 'agent';
      created_at: string;
    }>) {
      const list = repliesByTicket.get(r.ticket_id) || [];
      list.push({author_role: r.author_role, created_at: r.created_at});
      repliesByTicket.set(r.ticket_id, list);
    }

    const nowMs = Date.now();
    let summaries = rows.map((row) =>
      mapTicketSummary(
        row,
        computeReplyMeta(row, repliesByTicket.get(row.id) || []),
        countActiveViewers(row.id, profile.id, nowMs),
      ),
    );

    if (statusFilter !== 'All' && ['Open', 'Replied', 'Resolved'].includes(statusFilter)) {
      summaries = summaries.filter((t) => t.status === statusFilter);
    }
    if (priorityFilter !== 'All' && ['Urgent', 'High', 'Medium', 'Low'].includes(priorityFilter)) {
      summaries = summaries.filter((t) => t.priority === priorityFilter);
    }
    if (categoryFilter !== 'All' && (TICKET_CATEGORIES as readonly string[]).includes(categoryFilter)) {
      summaries = summaries.filter((t) => t.category === categoryFilter);
    }
    if (searchQuery) {
      summaries = summaries.filter((t) =>
        `${t.id} ${t.name} ${t.email} ${t.subject} ${t.orderNumber} ${t.priority} ${t.priorityCode} ${t.category}`
          .toLowerCase()
          .includes(searchQuery),
      );
    }

    summaries.sort((a, b) => {
      if (statusFilter === 'Resolved') {
        return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
      }

      if (sortMode === 'priority') {
        const activeA = a.status === 'Resolved' ? 1 : 0;
        const activeB = b.status === 'Resolved' ? 1 : 0;
        if (activeA !== activeB) return activeA - activeB;
        const pa = PRIORITY_ORDER[a.priority];
        const pb = PRIORITY_ORDER[b.priority];
        if (pa !== pb) return pa - pb;
        return (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0);
      }

      // Default: oldest unanswered first
      const ua = a.unansweredSince ? Date.parse(a.unansweredSince) : null;
      const ub = b.unansweredSince ? Date.parse(b.unansweredSince) : null;
      if (ua !== null && ub !== null) {
        if (ua !== ub) return ua - ub;
        return PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
      }
      if (ua !== null) return -1;
      if (ub !== null) return 1;

      const statusRank: Record<string, number> = {Open: 0, Replied: 1, Resolved: 2};
      if (statusRank[a.status] !== statusRank[b.status]) {
        return statusRank[a.status] - statusRank[b.status];
      }
      if (a.status === 'Resolved') {
        return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
      }
      return (Date.parse(a.updatedAt) || 0) - (Date.parse(b.updatedAt) || 0);
    });

    res.json({tickets: summaries, counts, avgFirstResponseMs, classificationError});
  } catch (err) {
    handleRouteError(res, err, 'Could not load agent queue.');
  }
});

app.patch(
  '/api/admin/tickets/:id/status',
  requireAuth,
  requireAgent,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const ticketId = normalizeTicketId(req.params.id || '');
      if (!isValidTicketId(ticketId)) {
        res.status(404).json({error: 'Ticket not found'});
        return;
      }

      const parsed = updateStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({error: formatZodError(parsed.error)});
        return;
      }

      const admin = getSupabaseAdmin();
      const existingRes = await admin.from('tickets').select('*').eq('id', ticketId).maybeSingle();
      if (existingRes.error) throw new Error('Could not load ticket.');
      if (!existingRes.data) {
        res.status(404).json({error: 'Ticket not found'});
        return;
      }

      const ticket = existingRes.data as TicketRow;
      if (!timestampsMatch(parsed.data.expectedUpdatedAt, ticket.updated_at)) {
        const latest = await fetchFullTicket(ticketId);
        if (!latest) {
          res.status(404).json({error: 'Ticket not found'});
          return;
        }
        const {userId: _omit, ...safeLatest} = latest;
        res.status(409).json({
          error: 'This ticket was updated while you had it open.',
          ticket: safeLatest,
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const updateRes = await admin
        .from('tickets')
        .update({status: parsed.data.status, updated_at: nowIso})
        .eq('id', ticketId);
      if (updateRes.error) {
        console.error('[admin] status update error:', updateRes.error.message);
        throw new Error('Could not update ticket status.');
      }

      const profile = req.profile!;
      await admin.from('ticket_events').insert({
        ticket_id: ticketId,
        actor_id: profile.id,
        actor_name: profile.fullName,
        event_type: 'status_changed',
        summary: `Status changed from ${ticket.status} to ${parsed.data.status}`,
        created_at: nowIso,
      });

      const updated = await fetchFullTicket(ticketId);
      const {userId: _omit, ...safeTicket} = updated!;
      res.json({ticket: safeTicket});
    } catch (err) {
      handleRouteError(res, err, 'Could not update ticket status.');
    }
  },
);

app.patch(
  '/api/admin/tickets/:id/priority',
  requireAuth,
  requireAgent,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const ticketId = normalizeTicketId(req.params.id || '');
      if (!isValidTicketId(ticketId)) {
        res.status(404).json({error: 'Ticket not found'});
        return;
      }

      const parsed = updatePrioritySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({error: formatZodError(parsed.error)});
        return;
      }
      if (!parsed.data.resetToRule && !parsed.data.priority) {
        res.status(400).json({error: 'Select a priority level or reset to automatic rule.'});
        return;
      }

      const admin = getSupabaseAdmin();
      const existingRes = await admin.from('tickets').select('*').eq('id', ticketId).maybeSingle();
      if (existingRes.error) throw new Error('Could not load ticket.');
      if (!existingRes.data) {
        res.status(404).json({error: 'Ticket not found'});
        return;
      }

      const ticket = existingRes.data as TicketRow;
      if (!timestampsMatch(parsed.data.expectedUpdatedAt, ticket.updated_at)) {
        const latest = await fetchFullTicket(ticketId);
        if (!latest) {
          res.status(404).json({error: 'Ticket not found'});
          return;
        }
        const {userId: _omit, ...safeLatest} = latest;
        res.status(409).json({
          error: 'This ticket was updated while you had it open.',
          ticket: safeLatest,
        });
        return;
      }

      const profile = req.profile!;
      const nowIso = new Date().toISOString();
      let nextPriority: TicketPriority;
      let nextSource: 'ai' | 'rule' | 'manual';
      let nextReason: string;
      let nextCategory = resolveRowCategory(ticket);
      let summary: string;
      let actorName = profile.fullName;

      if (parsed.data.resetToRule) {
        const [classified] = await classifyTicketsWithGemini([
          {
            ticket_id: ticket.id,
            subject: ticket.subject,
            description: ticket.message,
          },
        ]);
        nextPriority = classified.priority;
        nextCategory = classified.category;
        nextSource = 'ai';
        nextReason = classified.reason;
        actorName = 'Orbit AI Classifier';
        summary = `Re-classified by AI: ${classified.category} · ${classified.priorityCode} (${classified.priority})`;
      } else {
        nextPriority = parsed.data.priority!;
        nextSource = 'manual';
        const note = parsed.data.note?.trim();
        nextReason = note ? `Agent override: ${note}` : `Manually set by ${profile.fullName}`;
        summary = `Priority changed from ${ticket.priority} to ${nextPriority}${note ? ` — ${note}` : ''}`;
      }

      let includeCategoryColumn = Boolean(parsed.data.resetToRule);
      let sourceToStore: 'ai' | 'rule' | 'manual' = nextSource;
      let updateErr: {code?: string; message?: string} | null = null;

      for (let attempt = 0; attempt < 3; attempt++) {
        const payload: Record<string, unknown> = {
          priority: nextPriority,
          priority_source: sourceToStore,
          priority_reason: nextReason,
          updated_at: nowIso,
        };
        if (includeCategoryColumn) {
          payload.category = nextCategory;
        }
        const updateRes = await admin.from('tickets').update(payload).eq('id', ticketId);
        if (!updateRes.error) {
          updateErr = null;
          break;
        }
        if (includeCategoryColumn && isMissingCategoryColumnError(updateRes.error)) {
          includeCategoryColumn = false;
          continue;
        }
        if (sourceToStore === 'ai' && isPrioritySourceCheckError(updateRes.error)) {
          sourceToStore = 'rule';
          continue;
        }
        updateErr = updateRes.error;
        break;
      }

      if (updateErr) {
        console.error('[admin] priority update error:', updateErr.message);
        throw new Error('Could not update ticket priority.');
      }

      await admin.from('ticket_events').insert({
        ticket_id: ticketId,
        actor_id: profile.id,
        actor_name: actorName,
        event_type: 'priority_changed',
        summary: summary.slice(0, 300),
        created_at: nowIso,
      });

      const updated = await fetchFullTicket(ticketId);
      const {userId: _omit, ...safeTicket} = updated!;
      res.json({ticket: safeTicket});
    } catch (err) {
      handleRouteError(res, err, 'Could not update ticket priority.');
    }
  },
);

// Batch re-classification of existing tickets using Gemini Interactions API
app.post(
  '/api/admin/tickets/classify-batch',
  requireAuth,
  requireAgent,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const admin = getSupabaseAdmin();
      const profile = req.profile!;
      const bodySchema = z.object({
        onlyLegacy: z.boolean().optional().default(true),
      });
      const parsed = bodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({error: 'Invalid request body.'});
        return;
      }

      const ticketsRes = await admin
        .from('tickets')
        .select('*')
        .order('created_at', {ascending: false})
        .limit(100);
      if (ticketsRes.error) {
        throw new Error('Could not load tickets for classification.');
      }

      const allRows = (ticketsRes.data || []) as TicketRow[];
      const targetRows = parsed.data.onlyLegacy
        ? allRows.filter((row) => resolveRowPrioritySource(row) === 'rule')
        : allRows.filter((row) => row.priority_source !== 'manual');

      if (targetRows.length === 0) {
        res.json({updatedCount: 0, results: []});
        return;
      }

      const results: Array<{
        ticket_id: string;
        category: string;
        priority: string;
        priorityCode: string;
      }> = [];
      let includeCategoryColumn = true;
      let useAiSourceValue = true;
      const chunkSize = 20;
      const nowIso = new Date().toISOString();

      for (let i = 0; i < targetRows.length; i += chunkSize) {
        const chunk = targetRows.slice(i, i + chunkSize);
        const classified = await classifyTicketsWithGemini(
          chunk.map((row) => ({
            ticket_id: row.id,
            subject: row.subject,
            description: row.message,
          })),
        );

        for (const item of classified) {
          let updateErr: {code?: string; message?: string} | null = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            const payload: Record<string, unknown> = {
              priority: item.priority,
              priority_source: useAiSourceValue ? 'ai' : 'rule',
              priority_reason: item.reason,
              updated_at: nowIso,
            };
            if (includeCategoryColumn) {
              payload.category = item.category;
            }
            const updateRes = await admin
              .from('tickets')
              .update(payload)
              .eq('id', item.ticket_id);
            if (!updateRes.error) {
              updateErr = null;
              break;
            }
            if (includeCategoryColumn && isMissingCategoryColumnError(updateRes.error)) {
              includeCategoryColumn = false;
              continue;
            }
            if (useAiSourceValue && isPrioritySourceCheckError(updateRes.error)) {
              useAiSourceValue = false;
              continue;
            }
            updateErr = updateRes.error;
            break;
          }

          if (updateErr) {
            console.error('[admin] batch classify update error:', item.ticket_id, updateErr.message);
            continue;
          }

          await admin.from('ticket_events').insert({
            ticket_id: item.ticket_id,
            actor_id: profile.id,
            actor_name: 'Orbit AI Classifier',
            event_type: 'priority_changed',
            summary: `Batch AI classified: ${item.category} · ${item.priorityCode} (${item.priority})`,
            created_at: nowIso,
          });

          results.push({
            ticket_id: item.ticket_id,
            category: item.category,
            priority: item.priority,
            priorityCode: item.priorityCode,
          });
        }
      }

      res.json({updatedCount: results.length, results});
    } catch (err) {
      handleRouteError(res, err, 'Could not run AI batch classification.');
    }
  },
);

// Advisory presence endpoints so two agents see each other viewing the same ticket
app.post(
  '/api/admin/tickets/:id/presence',
  requireAuth,
  requireAgent,
  (req: AuthenticatedRequest, res: Response) => {
    const ticketId = normalizeTicketId(req.params.id || '');
    if (!isValidTicketId(ticketId)) {
      res.status(400).json({error: 'Invalid ticket ID.'});
      return;
    }
    const parsed = presenceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Invalid presence payload.'});
      return;
    }

    const nowMs = Date.now();
    if (presenceByTicket.size > 500) {
      for (const key of presenceByTicket.keys()) {
        pruneTicketPresence(key, nowMs);
      }
    }

    let map = presenceByTicket.get(ticketId);
    if (!map) {
      map = new Map();
      presenceByTicket.set(ticketId, map);
    }

    const prev = map.get(parsed.data.tabId);
    map.set(parsed.data.tabId, {
      userId: req.profile!.id,
      name: req.profile!.fullName,
      tabId: parsed.data.tabId,
      openedAt: prev ? prev.openedAt : new Date(nowMs).toISOString(),
      heartbeatAt: nowMs,
    });

    const others = getOtherPresence(ticketId, parsed.data.tabId, nowMs);
    res.json({others});
  },
);

app.delete(
  '/api/admin/tickets/:id/presence',
  requireAuth,
  requireAgent,
  (req: AuthenticatedRequest, res: Response) => {
    const ticketId = normalizeTicketId(req.params.id || '');
    const tabId = typeof req.query.tabId === 'string' ? req.query.tabId : '';
    if (ticketId && tabId) {
      const map = presenceByTicket.get(ticketId);
      if (map) {
        map.delete(tabId);
        if (map.size === 0) presenceByTicket.delete(ticketId);
      }
    }
    res.json({ok: true});
  },
);

// Catch-all 404 for unknown API paths
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({error: 'API route not found.'});
});

// ------------------------------------------------------------------
// Mount Vite middleware in dev, static dist in production
// ------------------------------------------------------------------
async function startServer(): Promise<void> {
  if (!isProd) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    const env = getSupabaseEnv();
    console.log(
      `Orbit Retail Support server listening on http://0.0.0.0:${PORT} (supabase configured: ${env.configured})`,
    );
  });
}

if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

export default app;
