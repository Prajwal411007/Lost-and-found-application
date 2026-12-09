import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { app } from '../app.js';
import {
  getServerEnvStatus,
  validateServerEnv,
  ServerConfigError,
} from './env.js';
import { getSupabaseAdmin, resetSupabaseClients } from './supabase.js';

describe('Server Supabase Environment Configuration & Lazy Admin Client', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const trackedKeys = [
    'SUPABASE_URL',
    'VITE_SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'VITE_SUPABASE_ANON_KEY',
  ];

  beforeEach(() => {
    for (const k of trackedKeys) {
      savedEnv[k] = process.env[k];
    }
    resetSupabaseClients();
  });

  afterEach(() => {
    for (const k of trackedKeys) {
      if (savedEnv[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = savedEnv[k];
      }
    }
    resetSupabaseClients();
  });

  it('accepts SUPABASE_URL directly when provided', () => {
    process.env.SUPABASE_URL = 'https://unit-test-project.supabase.co';
    process.env.VITE_SUPABASE_URL = '';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-token-12345';

    const status = getServerEnvStatus();
    expect(status.configured).toBe(true);
    expect(status.resolvedUrlSource).toBe('SUPABASE_URL');
    expect(status.missingVariables).toEqual([]);
  });

  it('falls back to VITE_SUPABASE_URL when SUPABASE_URL is missing', () => {
    delete process.env.SUPABASE_URL;
    process.env.VITE_SUPABASE_URL = 'https://fallback-project.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-token-12345';

    const status = getServerEnvStatus();
    expect(status.configured).toBe(true);
    expect(status.resolvedUrlSource).toBe('VITE_SUPABASE_URL');
    expect(status.supabaseUrlConfigured).toBe(true);
  });

  it('fails fast with clear secret-free error naming missing SUPABASE_SERVICE_ROLE_KEY', () => {
    process.env.SUPABASE_URL = 'https://unit-test-project.supabase.co';
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    expect(() => validateServerEnv({ failFast: true })).toThrow(ServerConfigError);
    expect(() => getSupabaseAdmin()).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
  });

  it('fails fast naming SUPABASE_URL when both URL vars are missing', () => {
    delete process.env.SUPABASE_URL;
    delete process.env.VITE_SUPABASE_URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-token-12345';

    expect(() => getSupabaseAdmin()).toThrow(/SUPABASE_URL/);
  });

  it('detects placeholder values and rejects anon key reuse for admin operations', () => {
    process.env.SUPABASE_URL = 'https://unit-test-project.supabase.co';
    process.env.VITE_SUPABASE_ANON_KEY = 'public-anon-token-xyz';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'your-supabase-service-role-key';

    const placeholderStatus = getServerEnvStatus();
    expect(placeholderStatus.configured).toBe(false);
    expect(placeholderStatus.placeholderVariables).toContain('SUPABASE_SERVICE_ROLE_KEY');

    // Reusing anon key as service role key must be rejected
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'public-anon-token-xyz';
    const anonReuseStatus = getServerEnvStatus();
    expect(anonReuseStatus.configured).toBe(false);
    expect(anonReuseStatus.usedAnonKeyAsServiceKey).toBe(true);
    expect(() => getSupabaseAdmin()).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
  });

  it('GET /api/health returns booleans only and reflects unconfigured state accurately', async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(typeof res.body.configured).toBe('boolean');
    expect(typeof res.body.supabaseConfigured).toBe('boolean');
    expect(typeof res.body.supabaseUrlConfigured).toBe('boolean');
    expect(typeof res.body.serviceRoleKeyConfigured).toBe('boolean');
    expect(res.body.configured).toBe(false);
    expect(res.body.serviceRoleKeyConfigured).toBe(false);
    // Ensure zero secret strings are ever emitted
    expect(JSON.stringify(res.body)).not.toMatch(/eyJ|supabase\.co/);
  });

  it('POST /api/claims returns meaningful 503 JSON error naming missing variable without secret values when unconfigured', async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const res = await request(app)
      .post('/api/claims')
      .set('Authorization', 'Bearer dummy-token')
      .send({
        item_id: '00000000-0000-0000-0000-000000000001',
        verification_answers: {
          answers: { marks: 'Red sticker' },
          proof_description: 'Laptop serial verification test',
        },
      });

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('SERVER_CONFIG_MISSING');
    expect(res.body.missing).toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(res.body.error).toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
    expect(JSON.stringify(res.body)).not.toMatch(/eyJ|supabase\.co/);
  });
});
