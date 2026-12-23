import type {
  AdminQueueResponse,
  ConfigStatus,
  PresenceViewer,
  TicketDetail,
  TicketPriority,
  TicketStatus,
  TicketSummary,
  UserProfile,
} from './types.ts';

// Short-lived access token lives strictly in memory (never localStorage or sessionStorage).
let memoryAccessToken: string | null = null;
let inflightRefresh: Promise<string | null> | null = null;

export function setAccessToken(token: string | null): void {
  memoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return memoryAccessToken;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly missing?: string[];
  public readonly ticket?: TicketDetail;

  constructor(message: string, status: number, extra?: {missing?: string[]; ticket?: TicketDetail}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.missing = extra?.missing;
    this.ticket = extra?.ticket;
  }
}

async function rawFetch(
  path: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<Response> {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'OrbitSupport');
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });
}

export async function refreshSession(): Promise<{
  accessToken: string;
  profile: UserProfile;
} | null> {
  if (inflightRefresh) {
    const token = await inflightRefresh;
    if (!token) return null;
    const me = await apiFetch<{profile: UserProfile}>('/api/auth/me');
    return {accessToken: token, profile: me.profile};
  }

  let result: {accessToken: string; profile: UserProfile} | null = null;
  inflightRefresh = (async () => {
    try {
      const res = await rawFetch('/api/auth/refresh', {method: 'POST'});
      if (!res.ok) {
        memoryAccessToken = null;
        return null;
      }
      const data = (await res.json()) as {accessToken: string; profile: UserProfile};
      memoryAccessToken = data.accessToken;
      result = data;
      return data.accessToken;
    } catch {
      memoryAccessToken = null;
      return null;
    } finally {
      inflightRefresh = null;
    }
  })();

  await inflightRefresh;
  return result;
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  retryOn401 = true,
): Promise<T> {
  const res = await rawFetch(path, options, memoryAccessToken);
  if (res.status === 401 && retryOn401 && !path.startsWith('/api/auth/')) {
    const refreshed = await refreshSession();
    if (refreshed?.accessToken) {
      return apiFetch<T>(path, options, false);
    }
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : null;

  if (!res.ok) {
    throw new ApiError(
      (data && typeof data.error === 'string'
        ? data.error
        : `Request failed (HTTP ${res.status}).`) as string,
      res.status,
      {
        missing: Array.isArray(data?.missing) ? data.missing : undefined,
        ticket: data?.ticket as TicketDetail | undefined,
      },
    );
  }

  return data as T;
}

export const api = {
  getConfigStatus: () => apiFetch<ConfigStatus>('/api/config/status', {}, false),
  getSchemaSql: () => apiFetch<{sql: string}>('/api/config/schema', {}, false),

  signup: async (payload: {fullName: string; email: string; password: string}) => {
    const data = await apiFetch<{
      accessToken?: string;
      profile?: UserProfile;
      needsEmailVerification?: boolean;
      message?: string;
    }>(
      '/api/auth/signup',
      {method: 'POST', body: JSON.stringify(payload)},
      false,
    );
    if (data.accessToken) setAccessToken(data.accessToken);
    return data;
  },

  login: async (payload: {email: string; password: string}) => {
    const data = await apiFetch<{accessToken: string; profile: UserProfile}>(
      '/api/auth/login',
      {method: 'POST', body: JSON.stringify(payload)},
      false,
    );
    setAccessToken(data.accessToken);
    return data;
  },

  logout: async () => {
    try {
      await apiFetch<{ok: boolean}>('/api/auth/logout', {method: 'POST'}, false);
    } finally {
      setAccessToken(null);
    }
  },

  getMe: () => apiFetch<{profile: UserProfile}>('/api/auth/me'),

  createTicket: (payload: {
    name: string;
    email: string;
    subject: string;
    orderNumber?: string;
    message: string;
  }) =>
    apiFetch<{ticket: TicketDetail}>('/api/tickets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listMyTickets: () => apiFetch<{tickets: TicketSummary[]}>('/api/tickets'),

  getTicket: (id: string) =>
    apiFetch<{ticket: TicketDetail}>(`/api/tickets/${encodeURIComponent(id)}`),

  addReply: (id: string, payload: {body: string; expectedUpdatedAt?: string}) =>
    apiFetch<{ticket: TicketDetail}>(`/api/tickets/${encodeURIComponent(id)}/replies`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  suggestReply: (
    id: string,
    tone: 'professional' | 'empathetic' | 'concise' = 'professional',
  ) =>
    apiFetch<{suggestion: string; tone: 'professional' | 'empathetic' | 'concise'}>(
      `/api/tickets/${encodeURIComponent(id)}/suggest-reply`,
      {
        method: 'POST',
        body: JSON.stringify({tone}),
      },
    ),

  listAdminTickets: (params: {
    status: string;
    priority: string;
    category?: string;
    q: string;
    sort: 'oldest_unanswered' | 'priority';
  }) => {
    const qs = new URLSearchParams({
      status: params.status,
      priority: params.priority,
      category: params.category || 'All',
      q: params.q,
      sort: params.sort,
    });
    return apiFetch<AdminQueueResponse>(`/api/admin/tickets?${qs.toString()}`);
  },

  classifyTicketsBatch: (onlyLegacy = true) =>
    apiFetch<{
      updatedCount: number;
      results: Array<{
        ticket_id: string;
        category: string;
        priority: string;
        priorityCode: string;
      }>;
    }>('/api/admin/tickets/classify-batch', {
      method: 'POST',
      body: JSON.stringify({onlyLegacy}),
    }),

  updateTicketStatus: (
    id: string,
    payload: {status: Extract<TicketStatus, 'Open' | 'Resolved'>; expectedUpdatedAt?: string},
  ) =>
    apiFetch<{ticket: TicketDetail}>(`/api/admin/tickets/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  updateTicketPriority: (
    id: string,
    payload: {
      priority?: TicketPriority;
      resetToRule?: boolean;
      note?: string;
      expectedUpdatedAt?: string;
    },
  ) =>
    apiFetch<{ticket: TicketDetail}>(`/api/admin/tickets/${encodeURIComponent(id)}/priority`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  heartbeatPresence: (id: string, tabId: string) =>
    apiFetch<{others: PresenceViewer[]}>(
      `/api/admin/tickets/${encodeURIComponent(id)}/presence`,
      {method: 'POST', body: JSON.stringify({tabId})},
    ),

  clearPresence: (id: string, tabId: string) =>
    apiFetch<{ok: boolean}>(
      `/api/admin/tickets/${encodeURIComponent(id)}/presence?tabId=${encodeURIComponent(tabId)}`,
      {method: 'DELETE'},
      false,
    ),
};
