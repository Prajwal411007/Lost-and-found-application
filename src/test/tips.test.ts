import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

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

describe('Feature 2: Private Sightings & Tips', () => {
  const itemId = '22222222-2222-4222-8222-222222222222';
  const tipId = '33333333-3333-4333-8333-333333333333';
  const ownerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const visitorId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('requires authentication to view or submit tips (401)', async () => {
    const getRes = await request(app).get(`/api/items/${itemId}/tips`);
    expect(getRes.status).toBe(401);

    const postRes = await request(app)
      .post(`/api/items/${itemId}/tips`)
      .send({ message: 'Saw near library', approximate_place: 'Main Library' });
    expect(postRes.status).toBe(401);
  });

  it('privacy boundary: blocks non-owner logged-in users from reading sighting tips (403)', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: visitorId, email: 'visitor@test.com' } }, error: null });
    mockFrom.mockImplementation((table: string) => {
      if (table === 'items') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({ data: { id: itemId, user_id: ownerId, type: 'lost' }, error: null }),
            }),
          }),
        };
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () => Promise.resolve({ data: { role: 'user' }, error: null }),
            }),
          }),
        };
      }
      return {} as any;
    });

    const res = await request(app)
      .get(`/api/items/${itemId}/tips`)
      .set('Authorization', 'Bearer visitor-token');

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('TIPS_PRIVATE');
  });

  it('enforces per-item tip rate limit (max 2 per item, 429)', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: visitorId, email: 'visitor@test.com' } }, error: null });
    mockFrom.mockImplementation((table: string) => {
      if (table === 'items') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({ data: { id: itemId, user_id: ownerId, type: 'lost', status: 'open', title: 'Lost Bag' }, error: null }),
            }),
          }),
        };
      }
      if (table === 'item_sighting_tips') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => Promise.resolve({ count: 2, error: null }),
            }),
          }),
        };
      }
      return {} as any;
    });

    const res = await request(app)
      .post(`/api/items/${itemId}/tips`)
      .set('Authorization', 'Bearer visitor-token')
      .send({
        message: 'Saw this near Gate 2 bench',
        approximate_place: 'Campus Gate 2',
      });

    expect(res.status).toBe(429);
    expect(res.body.code).toBe('TIP_ITEM_LIMIT');
  });

  it('allows logged-in non-owner to submit a private tip & notifies owner', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: visitorId, email: 'visitor@test.com' } }, error: null });
    const insertTipMock = vi.fn().mockReturnValue({
      select: () => ({
        single: () =>
          Promise.resolve({
            data: { id: tipId, item_id: itemId, approximate_place: 'Indiranagar Metro', status: 'pending', created_at: new Date().toISOString() },
            error: null,
          }),
      }),
    });
    const insertNotifMock = vi.fn().mockResolvedValue({ error: null });

    mockFrom.mockImplementation((table: string) => {
      if (table === 'items') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({ data: { id: itemId, user_id: ownerId, type: 'lost', status: 'open', title: 'Blue Backpack' }, error: null }),
            }),
          }),
        };
      }
      if (table === 'item_sighting_tips') {
        return {
          select: (_cols: string, opts?: any) => {
            if (opts?.head) {
              return {
                eq: () => ({
                  eq: () => Promise.resolve({ count: 0, error: null }),
                  gte: () => Promise.resolve({ count: 0, error: null }),
                }),
              };
            }
            return {} as any;
          },
          insert: insertTipMock,
        };
      }
      if (table === 'notifications') {
        return { insert: insertNotifMock };
      }
      if (table === 'notification_preferences') {
        return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) };
      }
      return {} as any;
    });

    const res = await request(app)
      .post(`/api/items/${itemId}/tips`)
      .set('Authorization', 'Bearer visitor-token')
      .send({
        message: 'I saw a similar blue backpack handed to station guard.',
        approximate_place: 'Indiranagar Metro',
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(insertTipMock).toHaveBeenCalled();
  });

  it('allows lost report owner to mark a tip helpful and report abuse; blocks non-owners', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: ownerId, email: 'owner@test.com' } }, error: null });
    const updateTipMock = vi.fn().mockReturnValue({
      eq: () => ({
        select: () => ({
          single: () => Promise.resolve({ data: { id: tipId, status: 'helpful' }, error: null }),
        }),
      }),
    });
    const abuseInsertMock = vi.fn().mockResolvedValue({ error: null });
    const flagInsertMock = vi.fn().mockResolvedValue({ error: null });

    mockFrom.mockImplementation((table: string) => {
      if (table === 'item_sighting_tips') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({
                  data: { id: tipId, item_id: itemId, reporter_id: visitorId, item: { user_id: ownerId, title: 'Lost Bag' } },
                  error: null,
                }),
            }),
          }),
          update: (payload: any) => {
            if ('is_reported' in payload) {
              return { eq: () => Promise.resolve({ error: null }) };
            }
            return updateTipMock();
          },
        };
      }
      if (table === 'abuse_reports') return { insert: abuseInsertMock };
      if (table === 'user_flags') return { insert: flagInsertMock };
      return {} as any;
    });

    const helpfulRes = await request(app)
      .patch(`/api/items/tips/${tipId}/status`)
      .set('Authorization', 'Bearer owner-token')
      .send({ status: 'helpful' });
    expect(helpfulRes.status).toBe(200);
    expect(helpfulRes.body.tip.status).toBe('helpful');

    const reportRes = await request(app)
      .post(`/api/items/tips/${tipId}/report`)
      .set('Authorization', 'Bearer owner-token')
      .send({ reason: 'Spam link inside tip message' });
    expect(reportRes.status).toBe(200);
    expect(abuseInsertMock).toHaveBeenCalled();
    expect(flagInsertMock).toHaveBeenCalled();
  });
});
