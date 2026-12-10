import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';

const { mockFrom, mockGetUser, mockSignOutOther, mockDeleteAuthUser } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockGetUser: vi.fn(),
  mockSignOutOther: vi.fn(),
  mockDeleteAuthUser: vi.fn(),
}));

vi.mock('../../server/config/supabase.js', () => ({
  supabaseAdmin: {
    from: mockFrom,
    auth: {
      getUser: mockGetUser,
      admin: {
        signOut: mockSignOutOther,
        deleteUser: mockDeleteAuthUser,
      },
    },
  },
  isServerSupabaseConfigured: true,
  getServerEnvStatus: () => ({
    configured: true,
    supabaseUrlConfigured: true,
    serviceRoleKeyConfigured: true,
    viteSupabaseUrlConfigured: true,
    viteAnonKeyConfigured: true,
    resolvedUrlSource: 'SUPABASE_URL',
    missingVariables: [],
    placeholderVariables: [],
    usedAnonKeyAsServiceKey: false,
  }),
  formatMissingEnvMessage: () => 'ok',
  loadProjectEnv: () => null,
  ServerConfigError: class ServerConfigError extends Error {},
}));

import { app } from '../../server/app.js';

describe('Feature 6: Privacy Centre (Export, Sessions, Preferences & Safe Account Deletion)', () => {
  const userId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({
      data: { user: { id: userId, email: 'privacy@example.com' } },
      error: null,
    });
  });

  it('requires authentication on all /api/privacy endpoints', async () => {
    const [exp, sess, signOutRes, prefs, del] = await Promise.all([
      request(app).get('/api/privacy/export'),
      request(app).get('/api/privacy/sessions'),
      request(app).post('/api/privacy/sessions/sign-out-others'),
      request(app).patch('/api/privacy/preferences').send({ profile_visibility: 'private' }),
      request(app).post('/api/privacy/delete-account').send({ confirmation: 'DELETE MY ACCOUNT' }),
    ]);

    expect(exp.status).toBe(401);
    expect(sess.status).toBe(401);
    expect(signOutRes.status).toBe(401);
    expect(prefs.status).toBe(401);
    expect(del.status).toBe(401);
  });

  it('exports personal JSON data with no-store header and attachment filename', async () => {
    mockFrom.mockImplementation((table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            Promise.resolve({
              data: table === 'profiles' ? { id: userId, full_name: 'Maya' } : null,
              error: null,
            }),
          order: () =>
            Promise.resolve({
              data: table === 'items' ? [{ id: 'item-1', title: 'Lost Phone' }] : [],
              error: null,
            }),
          is: () => Promise.resolve({ data: [], error: null }),
          then: (resolve: any) => resolve({ data: [], error: null }),
        }),
        or: () => Promise.resolve({ data: [], error: null }),
      }),
    }));

    const res = await request(app)
      .get('/api/privacy/export')
      .set('Authorization', 'Bearer token-123');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="findit-personal-data-/);
    expect(res.body.userId).toBe(userId);
    expect(res.body.profile?.full_name).toBe('Maya');
    expect(res.body.items).toHaveLength(1);
  });

  it('blocks account deletion (409) when user has an active claim or handover in progress', async () => {
    mockFrom.mockImplementation((table: string) => {
      if (table === 'claims') {
        return {
          select: () => ({
            eq: () => ({
              in: () => Promise.resolve({ count: 1, error: null }),
            }),
          }),
        };
      }
      return {
        select: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }),
      };
    });

    const res = await request(app)
      .post('/api/privacy/delete-account')
      .set('Authorization', 'Bearer token-123')
      .send({ confirmation: 'DELETE MY ACCOUNT' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ACTIVE_CLAIM_OR_HANDOVER_IN_PROGRESS');
    expect(mockDeleteAuthUser).not.toHaveBeenCalled();
  });

  it('requires exact confirmation phrase DELETE MY ACCOUNT before deleting account', async () => {
    const res = await request(app)
      .post('/api/privacy/delete-account')
      .set('Authorization', 'Bearer token-123')
      .send({ confirmation: 'delete my account' });

    expect(res.status).toBe(400);
    expect(mockDeleteAuthUser).not.toHaveBeenCalled();
  });

  it('anonymises messages & claims and deletes auxiliary data + auth user when no active claims exist', async () => {
    const messageUpdateSpy = vi.fn().mockReturnValue({ eq: () => Promise.resolve({ error: null }) });
    const claimUpdateSpy = vi.fn().mockReturnValue({ eq: () => Promise.resolve({ error: null }) });
    const deleteDraftsSpy = vi.fn().mockReturnValue({ eq: () => Promise.resolve({ error: null }) });

    mockDeleteAuthUser.mockResolvedValue({ error: null });

    mockFrom.mockImplementation((table: string) => {
      if (table === 'claims') {
        return {
          select: () => ({
            eq: () => ({
              in: () => Promise.resolve({ count: 0, error: null }),
            }),
            in: () => ({
              in: () => Promise.resolve({ count: 0, error: null }),
            }),
          }),
          update: claimUpdateSpy,
        };
      }
      if (table === 'items') {
        return {
          select: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }),
        };
      }
      if (table === 'messages') {
        return { update: messageUpdateSpy };
      }
      return {
        delete: deleteDraftsSpy,
      };
    });

    const res = await request(app)
      .post('/api/privacy/delete-account')
      .set('Authorization', 'Bearer token-123')
      .send({ confirmation: 'DELETE MY ACCOUNT' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(messageUpdateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sender_id: null,
        content: '[Message removed — account deleted]',
      })
    );
    expect(claimUpdateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        claimant_id: null,
      })
    );
    expect(mockDeleteAuthUser).toHaveBeenCalledWith(userId);
  });

  it('enforces RLS in migration 019_privacy_centre.sql on user_sessions', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/019_privacy_centre.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('CREATE POLICY');
    expect(sql).toContain('profile_visibility');
  });
});
