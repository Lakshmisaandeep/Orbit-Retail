import type {NextFunction, Request, Response} from 'express';
import {ConfigError, getSupabaseAdmin} from './supabase.ts';

export type UserRole = 'customer' | 'agent';

export interface UserProfile {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  createdAt: string;
}

export interface AuthenticatedRequest extends Request {
  accessToken?: string;
  profile?: UserProfile;
}

function normalizeRole(value: unknown): UserRole {
  return String(value ?? '').trim().toLowerCase() === 'agent' ? 'agent' : 'customer';
}

export async function ensureProfile(user: {
  id: string;
  email?: string | null;
  user_metadata?: Record<string, unknown> | null;
}): Promise<UserProfile> {
  const admin = getSupabaseAdmin();
  const existingRes = await admin
    .from('profiles')
    .select('id, full_name, email, role, created_at')
    .eq('id', user.id)
    .maybeSingle();

  if (existingRes.error) {
    console.error('[auth] profile lookup failed:', existingRes.error.code, existingRes.error.message);
    if (
      existingRes.error.code === '42P01' ||
      existingRes.error.code === 'PGRST205' ||
      existingRes.error.message.toLowerCase().includes('does not exist') ||
      existingRes.error.message.toLowerCase().includes('schema cache')
    ) {
      throw new Error('Database tables are missing. Run supabase/schema.sql in your Supabase SQL Editor.');
    }
    if (existingRes.error.code === '42703') {
      throw new Error('Database table schema is outdated. Re-run supabase/schema.sql in your Supabase SQL Editor.');
    }
    throw new Error(`Could not load user profile (${existingRes.error.code || 'db_error'}).`);
  }

  if (existingRes.data) {
    return {
      id: existingRes.data.id,
      fullName: existingRes.data.full_name,
      email: existingRes.data.email,
      role: normalizeRole(existingRes.data.role),
      createdAt: existingRes.data.created_at,
    };
  }

  const email = (user.email || '').trim().toLowerCase();
  const rawName =
    user.user_metadata && typeof user.user_metadata.full_name === 'string'
      ? user.user_metadata.full_name.trim()
      : '';
  const fallbackName = rawName || email.split('@')[0] || 'Customer';

  // Default new profiles strictly to 'customer' so signup can never self-escalate to 'agent'.
  const insertRes = await admin
    .from('profiles')
    .upsert(
      {
        id: user.id,
        full_name: fallbackName.slice(0, 100),
        email,
        role: 'customer',
      },
      {onConflict: 'id', ignoreDuplicates: true},
    )
    .select('id, full_name, email, role, created_at')
    .maybeSingle();

  if (insertRes.error) {
    console.error('[auth] profile creation failed:', insertRes.error.code, insertRes.error.message);
    if (insertRes.error.code === '23505') {
      throw new Error('A profile with this email already exists with a different account ID.');
    }
    throw new Error(`Could not initialize user profile (${insertRes.error.code || 'db_error'}).`);
  }

  if (insertRes.data) {
    return {
      id: insertRes.data.id,
      fullName: insertRes.data.full_name,
      email: insertRes.data.email,
      role: normalizeRole(insertRes.data.role),
      createdAt: insertRes.data.created_at,
    };
  }

  const retryRes = await admin
    .from('profiles')
    .select('id, full_name, email, role, created_at')
    .eq('id', user.id)
    .single();

  if (retryRes.error || !retryRes.data) {
    throw new Error('Could not load user profile after creation.');
  }

  return {
    id: retryRes.data.id,
    fullName: retryRes.data.full_name,
    email: retryRes.data.email,
    role: normalizeRole(retryRes.data.role),
    createdAt: retryRes.data.created_at,
  };
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.get('authorization') || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      res.status(401).json({error: 'Sign in required.'});
      return;
    }

    const token = match[1].trim();
    if (!token) {
      res.status(401).json({error: 'Sign in required.'});
      return;
    }

    const admin = getSupabaseAdmin();
    const {data, error} = await admin.auth.getUser(token);
    if (error || !data?.user) {
      res.status(401).json({error: 'Session expired. Please sign in again.'});
      return;
    }

    const profile = await ensureProfile(data.user);
    req.accessToken = token;
    req.profile = profile;
    next();
  } catch (err) {
    if (err instanceof ConfigError) {
      res.status(503).json({
        error: 'Supabase is not configured yet.',
        missing: err.missing,
      });
      return;
    }
    console.error('[auth] requireAuth error:', err);
    res.status(500).json({error: 'Authentication service error.'});
  }
}

export function requireAgent(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!req.profile) {
    res.status(401).json({error: 'Sign in required.'});
    return;
  }
  if (req.profile.role !== 'agent') {
    res.status(403).json({error: 'Agent access required.'});
    return;
  }
  next();
}
