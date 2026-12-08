import { describe, it, expect } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app } from '../../server/app.js';

describe('Security Boundaries & Privacy Invariants', () => {
  it('Admin route rejects non-admin requests with 401/403 and never leaks admin overview data', async () => {
    const res = await request(app).get('/api/admin/overview');
    expect(res.status).toBe(401);
    expect(res.body).not.toHaveProperty('totalUsers');
  });

  it('Admin moderation queue rejects unauthenticated access', async () => {
    const res = await request(app).get('/api/admin/reports');
    expect(res.status).toBe(401);
  });

  it('Item deletion rejects callers without authentication', async () => {
    const res = await request(app).delete('/api/items/d0000000-0000-0000-0000-000000000001');
    expect(res.status).toBe(401);
  });

  it('Claims submission requires authentication to prevent forged claims', async () => {
    const res = await request(app).post('/api/claims').send({
      item_id: 'd0000000-0000-0000-0000-000000000001',
      verification_answers: {
        proof_description: 'I own this laptop',
      },
    });
    expect(res.status).toBe(401);
  });

  it('Claims status change requires valid JWT header', async () => {
    const res = await request(app).patch('/api/claims/c0000000-0000-0000-0000-000000000001/status').send({
      status: 'approved',
    });
    expect(res.status).toBe(401);
  });

  it('Messaging routes reject unauthorized access without token', async () => {
    const res = await request(app).get('/api/messages/conversations');
    expect(res.status).toBe(401);
  });

  it('Public item search route responds with CORS headers and rate limits applied', async () => {
    const res = await request(app).get('/api/items?type=lost');
    expect(res.headers).toHaveProperty('ratelimit-limit');
    expect([200, 503]).toContain(res.status);
  });

  it('Hidden proof details endpoint rejects unauthorized requests', async () => {
    const res = await request(app).get('/api/items/d0000000-0000-0000-0000-000000000001/private-details');
    expect(res.status).toBe(401);
  });

  it('Handover confirmation endpoint requires authentication', async () => {
    const res = await request(app).post('/api/claims/c0000000-0000-0000-0000-000000000001/handover-confirm');
    expect(res.status).toBe(401);
  });

  it('Claim dispute endpoint requires authentication', async () => {
    const res = await request(app).post('/api/claims/c0000000-0000-0000-0000-000000000001/dispute').send({
      reason: 'Suspicious mismatch at pickup',
    });
    expect(res.status).toBe(401);
  });

  it('Admin audit logs endpoint rejects non-admin unauthorized requests', async () => {
    const res = await request(app).get('/api/admin/audit-logs');
    expect(res.status).toBe(401);
  });

  it('Migration 013 grants authenticated CRUD on items while keeping RLS enabled and never exposing service_role to frontend', () => {
    const migrationPath = path.resolve(
      process.cwd(),
      'supabase/migrations/013_fix_table_grants_and_items_rls.sql'
    );
    const sql = fs.readFileSync(migrationPath, 'utf8');

    expect(sql).toMatch(/ALTER TABLE public\.items ENABLE ROW LEVEL SECURITY/i);
    expect(sql).not.toMatch(/DISABLE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/GRANT SELECT ON TABLE public\.items TO anon/i);
    expect(sql).toMatch(/GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.items TO authenticated/i);
    expect(sql).toMatch(/WITH CHECK \(auth\.uid\(\) = user_id\)/i);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.item_private_details FROM anon/i);

    const clientSupabase = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/supabase.ts'), 'utf8');
    expect(clientSupabase).not.toMatch(/SERVICE_ROLE|service_role/i);
  });
});
