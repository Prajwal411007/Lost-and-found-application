import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';

const { mockFrom, mockGetUser } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockGetUser: vi.fn(),
}));

vi.mock('../../server/config/supabase.js', () => ({
  supabaseAdmin: {
    from: mockFrom,
    auth: {
      getUser: mockGetUser,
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
import { purgeExpiredDrafts } from '../../server/routes/drafts.js';

describe('Feature 5: Authenticated Report Drafts & 30-Day Retention', () => {
  const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects unauthenticated requests to /api/drafts with 401', async () => {
    const getRes = await request(app).get('/api/drafts');
    expect(getRes.status).toBe(401);

    const putRes = await request(app)
      .put('/api/drafts/lost')
      .send({ payload: { title: 'My draft' } });
    expect(putRes.status).toBe(401);

    const delRes = await request(app).delete('/api/drafts/lost');
    expect(delRes.status).toBe(401);
  });

  it('autosaves and retrieves user-owned drafts with Cache-Control: no-store and redaction', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: userId, email: 'u@test.com' } }, error: null });

    const upsertMock = vi.fn().mockReturnValue({
      select: () => ({
        single: () =>
          Promise.resolve({
            data: {
              id: 'draft-1',
              report_type: 'lost',
              payload: { title: 'Lost Black Bag', description: 'Call ****7890' },
              updated_at: '2026-12-10T10:00:00Z',
            },
            error: null,
          }),
      }),
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === 'report_drafts') {
        return {
          upsert: (row: any) => {
            expect(row.user_id).toBe(userId);
            // Redaction applied before storing
            expect(row.payload.description).not.toContain('9876547890');
            return upsertMock();
          },
          select: () => ({
            eq: () => ({
              gte: () => ({
                order: () =>
                  Promise.resolve({
                    data: [{ id: 'draft-1', report_type: 'lost', payload: { title: 'Lost Black Bag' }, updated_at: new Date().toISOString() }],
                    error: null,
                  }),
              }),
            }),
          }),
          delete: () => ({
            lt: () => Promise.resolve({ error: null }),
            eq: () => ({ eq: () => Promise.resolve({ error: null }) }),
          }),
        };
      }
      return {} as any;
    });

    const putRes = await request(app)
      .put('/api/drafts/lost')
      .set('Authorization', 'Bearer user-token')
      .send({
        payload: {
          title: 'Lost Black Bag',
          description: 'Call 9876547890 if found near library',
        },
      });

    expect(putRes.status).toBe(200);
    expect(putRes.headers['cache-control']).toContain('no-store');
    expect(putRes.body.draft.report_type).toBe('lost');

    const getRes = await request(app)
      .get('/api/drafts')
      .set('Authorization', 'Bearer user-token');
    expect(getRes.status).toBe(200);
    expect(getRes.body.drafts).toHaveLength(1);

    const delRes = await request(app)
      .delete('/api/drafts/lost')
      .set('Authorization', 'Bearer user-token');
    expect(delRes.status).toBe(200);
    expect(delRes.body.success).toBe(true);
  });

  it('purges drafts older than 30 days cleanly', async () => {
    const ltMock = vi.fn().mockResolvedValue({ error: null });
    mockFrom.mockImplementation(() => ({
      delete: () => ({ lt: ltMock }),
    }));

    await purgeExpiredDrafts();
    expect(ltMock).toHaveBeenCalledWith('updated_at', expect.any(String));
    const cutoffDate = new Date(ltMock.mock.calls[0][1]).getTime();
    const diffDays = (Date.now() - cutoffDate) / (24 * 60 * 60 * 1000);
    expect(diffDays).toBeGreaterThanOrEqual(29.9);
    expect(diffDays).toBeLessThanOrEqual(30.1);
  });

  it('does not use localStorage for draft form text in ReportItem', () => {
    const reportSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/items/ReportItem.tsx'),
      'utf8'
    );
    expect(reportSrc).not.toMatch(/localStorage\.(setItem|getItem).*draft/i);
    expect(reportSrc).toContain('/api/drafts/');
  });
});
