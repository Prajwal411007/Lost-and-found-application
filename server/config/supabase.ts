import { createClient, SupabaseClient } from '@supabase/supabase-js';
import WebSocket from 'ws';
import {
  loadProjectEnv,
  getServerEnvStatus,
  resolveServerSupabaseCredentials,
  validateServerEnv,
  formatMissingEnvMessage,
  ServerConfigError,
} from './env.js';

// Ensure .env is loaded from project root regardless of process.cwd() BEFORE any client access
loadProjectEnv();

let cachedAdminClient: SupabaseClient | null = null;
let cachedAdminSignature = '';

let cachedPublicClient: SupabaseClient | null = null;
let cachedPublicSignature = '';

export {
  getServerEnvStatus,
  validateServerEnv,
  formatMissingEnvMessage,
  ServerConfigError,
};

/**
 * Dynamic check (always reads current validated env state; kept backwards-compatible).
 */
export function getIsServerSupabaseConfigured(): boolean {
  return getServerEnvStatus().configured;
}

export const isServerSupabaseConfigured: boolean = getServerEnvStatus().configured;

/**
 * Lazily creates and returns the Supabase Admin client (service_role only; never falls back to anon key).
 * Fails fast with a clear, secret-free ServerConfigError naming exact missing/invalid variables.
 */
export function getSupabaseAdmin(): SupabaseClient {
  const { supabaseUrl, serviceRoleKey } = resolveServerSupabaseCredentials();
  const signature = `${supabaseUrl}::${serviceRoleKey.length}:${serviceRoleKey.slice(-4)}`;

  if (!cachedAdminClient || cachedAdminSignature !== signature) {
    cachedAdminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
      realtime: {
        transport: WebSocket as any,
      },
    });
    cachedAdminSignature = signature;
  }

  return cachedAdminClient;
}

/**
 * Lazily returns a public anon client (when available) or falls back cleanly without breaking unconfigured startups.
 */
export function getSupabasePublic(): SupabaseClient {
  loadProjectEnv();
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const anonKey = (process.env.VITE_SUPABASE_ANON_KEY || '').trim();

  if (supabaseUrl && anonKey && getServerEnvStatus().viteAnonKeyConfigured) {
    const signature = `${supabaseUrl}::${anonKey.length}`;
    if (!cachedPublicClient || cachedPublicSignature !== signature) {
      cachedPublicClient = createClient(supabaseUrl, anonKey, {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
        realtime: {
          transport: WebSocket as any,
        },
      });
      cachedPublicSignature = signature;
    }
    return cachedPublicClient;
  }

  return getSupabaseAdmin();
}

export function resetSupabaseClients() {
  cachedAdminClient = null;
  cachedAdminSignature = '';
  cachedPublicClient = null;
  cachedPublicSignature = '';
}

function createLazyClientProxy(getter: () => SupabaseClient): SupabaseClient {
  return new Proxy({} as SupabaseClient, {
    get(_target, prop, _receiver) {
      const client = getter() as any;
      const value = Reflect.get(client, prop, client);
      return typeof value === 'function' ? value.bind(client) : value;
    },
  });
}

/**
 * Lazy Proxy for the Supabase Admin client: deferred creation until first query/auth call,
 * validating credentials through env.ts and never exposing/falling back to anon keys.
 */
export const supabaseAdmin: SupabaseClient = createLazyClientProxy(getSupabaseAdmin);

/**
 * Lazy Proxy for the Supabase Public client.
 */
export const supabasePublic: SupabaseClient = createLazyClientProxy(getSupabasePublic);
