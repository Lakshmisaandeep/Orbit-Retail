import {createClient, type SupabaseClient} from '@supabase/supabase-js';
import {getSupabaseEnv} from './env.ts';

let cachedServiceKey = '';
let cachedUrl = '';
let cachedAdminClient: SupabaseClient | null = null;
let cachedAnonKey = '';
let cachedAuthClient: SupabaseClient | null = null;

export class ConfigError extends Error {
  public readonly missing: string[];

  constructor(missing: string[]) {
    super('Supabase credentials are not configured on the server.');
    this.name = 'ConfigError';
    this.missing = missing;
  }
}

export function getSupabaseAdmin(): SupabaseClient {
  const env = getSupabaseEnv();
  if (!env.configured) {
    throw new ConfigError(env.missing);
  }
  if (!cachedAdminClient || cachedUrl !== env.url || cachedServiceKey !== env.serviceRoleKey) {
    cachedUrl = env.url;
    cachedServiceKey = env.serviceRoleKey;
    cachedAdminClient = createClient(env.url, env.serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }
  return cachedAdminClient;
}

export function getSupabaseAuthClient(): SupabaseClient {
  const env = getSupabaseEnv();
  if (!env.configured) {
    throw new ConfigError(env.missing);
  }
  if (!cachedAuthClient || cachedUrl !== env.url || cachedAnonKey !== env.anonKey) {
    cachedUrl = env.url;
    cachedAnonKey = env.anonKey;
    cachedAuthClient = createClient(env.url, env.anonKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
  }
  return cachedAuthClient;
}

export function createEphemeralAuthClient(): SupabaseClient {
  const env = getSupabaseEnv();
  if (!env.configured) {
    throw new ConfigError(env.missing);
  }
  return createClient(env.url, env.anonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
