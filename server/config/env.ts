import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface ServerEnvStatus {
  configured: boolean;
  supabaseUrlConfigured: boolean;
  serviceRoleKeyConfigured: boolean;
  viteSupabaseUrlConfigured: boolean;
  viteAnonKeyConfigured: boolean;
  resolvedUrlSource: 'SUPABASE_URL' | 'VITE_SUPABASE_URL' | 'none';
  missingVariables: string[];
  placeholderVariables: string[];
  usedAnonKeyAsServiceKey: boolean;
}

export class ServerConfigError extends Error {
  public readonly statusCode = 503;
  public readonly missingVariables: string[];

  constructor(message: string, missingVariables: string[] = []) {
    super(message);
    this.name = 'ServerConfigError';
    this.missingVariables = missingVariables;
  }
}

let envLoaded = false;

/**
 * Finds the project root directory by walking up from this module's location
 * (or process.cwd()) until package.json / .env is found, then loads .env cleanly
 * regardless of the caller's working directory. Never overrides pre-set platform env vars.
 */
export function loadProjectEnv(forceReload = false): string | null {
  if (envLoaded && !forceReload) {
    return null;
  }

  const candidateDirs: string[] = [];
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    candidateDirs.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  candidateDirs.push(process.cwd());

  let chosenEnvPath: string | null = null;
  for (const candidateDir of candidateDirs) {
    const envCandidate = path.join(candidateDir, '.env');
    if (fs.existsSync(envCandidate)) {
      chosenEnvPath = envCandidate;
      break;
    }
  }

  if (chosenEnvPath) {
    const parsed = dotenv.parse(fs.readFileSync(chosenEnvPath, 'utf8'));
    for (const [k, v] of Object.entries(parsed)) {
      if (!process.env[k] || !process.env[k]!.trim()) {
        process.env[k] = v;
      }
    }
  } else {
    dotenv.config({ override: false });
  }

  envLoaded = true;
  return chosenEnvPath;
}

function isPlaceholderValue(val: string | undefined): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  if (/^<.*>$/.test(trimmed)) return true;
  return /your[-_ ]?(project|supabase|url|key|anon|service)|placeholder|example\.com/i.test(trimmed);
}

function isValidHttpUrl(val: string | undefined): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  return (trimmed.startsWith('https://') || trimmed.startsWith('http://')) && !isPlaceholderValue(trimmed);
}

function isAnonRoleJwt(token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return false;
  try {
    const payloadStr = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(payloadStr);
    return payload?.role === 'anon';
  } catch {
    return false;
  }
}

/**
 * Computes strictly secret-free configuration booleans and missing variable names.
 */
export function getServerEnvStatus(): ServerEnvStatus {
  loadProjectEnv();

  const rawSupabaseUrl = process.env.SUPABASE_URL?.trim() || '';
  const rawViteUrl = process.env.VITE_SUPABASE_URL?.trim() || '';
  const rawServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
  const rawAnonKey = process.env.VITE_SUPABASE_ANON_KEY?.trim() || '';

  const hasValidSupabaseUrl = isValidHttpUrl(rawSupabaseUrl);
  const hasValidViteUrl = isValidHttpUrl(rawViteUrl);
  const resolvedUrlSource: 'SUPABASE_URL' | 'VITE_SUPABASE_URL' | 'none' = hasValidSupabaseUrl
    ? 'SUPABASE_URL'
    : hasValidViteUrl
    ? 'VITE_SUPABASE_URL'
    : 'none';

  const supabaseUrlConfigured = resolvedUrlSource !== 'none';
  const viteAnonKeyConfigured = Boolean(rawAnonKey) && !isPlaceholderValue(rawAnonKey);

  const usedAnonKeyAsServiceKey = Boolean(
    rawServiceKey &&
      ((rawAnonKey && rawServiceKey === rawAnonKey) || isAnonRoleJwt(rawServiceKey))
  );

  const serviceRoleKeyConfigured =
    Boolean(rawServiceKey) &&
    !isPlaceholderValue(rawServiceKey) &&
    !usedAnonKeyAsServiceKey;

  const missingVariables: string[] = [];
  const placeholderVariables: string[] = [];

  if (!rawSupabaseUrl && !rawViteUrl) {
    missingVariables.push('SUPABASE_URL (or VITE_SUPABASE_URL)');
  } else if (!supabaseUrlConfigured) {
    if (isPlaceholderValue(rawSupabaseUrl)) placeholderVariables.push('SUPABASE_URL');
    else if (isPlaceholderValue(rawViteUrl)) placeholderVariables.push('VITE_SUPABASE_URL');
    else missingVariables.push('SUPABASE_URL (or VITE_SUPABASE_URL)');
  }

  if (!rawServiceKey) {
    missingVariables.push('SUPABASE_SERVICE_ROLE_KEY');
  } else if (isPlaceholderValue(rawServiceKey)) {
    placeholderVariables.push('SUPABASE_SERVICE_ROLE_KEY');
  } else if (usedAnonKeyAsServiceKey) {
    missingVariables.push('SUPABASE_SERVICE_ROLE_KEY (anon key cannot be used for admin operations)');
  }

  const configured = supabaseUrlConfigured && serviceRoleKeyConfigured;

  return {
    configured,
    supabaseUrlConfigured,
    serviceRoleKeyConfigured,
    viteSupabaseUrlConfigured: hasValidViteUrl,
    viteAnonKeyConfigured,
    resolvedUrlSource,
    missingVariables,
    placeholderVariables,
    usedAnonKeyAsServiceKey,
  };
}

/**
 * Returns validated runtime credentials internally (never serialize or log these values).
 */
export function resolveServerSupabaseCredentials(): {
  supabaseUrl: string;
  serviceRoleKey: string;
  anonKey: string;
} {
  const status = validateServerEnv({ failFast: true });
  if (!status.configured) {
    throw new ServerConfigError(
      formatMissingEnvMessage(status),
      [...status.missingVariables, ...status.placeholderVariables]
    );
  }

  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const anonKey = (process.env.VITE_SUPABASE_ANON_KEY || '').trim();

  return { supabaseUrl, serviceRoleKey, anonKey };
}

export function formatMissingEnvMessage(status: ServerEnvStatus): string {
  const problems: string[] = [];
  if (status.missingVariables.length > 0) {
    problems.push(`missing: ${status.missingVariables.join(', ')}`);
  }
  if (status.placeholderVariables.length > 0) {
    problems.push(`placeholder values detected for: ${status.placeholderVariables.join(', ')}`);
  }
  if (problems.length === 0) {
    return 'Server Supabase environment variables are valid.';
  }
  return `Server Supabase configuration incomplete (${problems.join('; ')}). Set these in .env or your host environment.`;
}

/**
 * Validates server environment variables and optionally fails fast with a clear, secret-free error.
 */
export function validateServerEnv(options: { failFast?: boolean } = {}): ServerEnvStatus {
  const status = getServerEnvStatus();
  if (!status.configured && options.failFast) {
    throw new ServerConfigError(
      formatMissingEnvMessage(status),
      [...status.missingVariables, ...status.placeholderVariables]
    );
  }
  return status;
}
