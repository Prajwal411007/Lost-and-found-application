import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import { getChecklistForCategory, resolveChecklistGroup } from '@/lib/lostChecklist';
import enItem from '@/locales/en/item.json';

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

describe('Feature 1: "What to do next" Category-Specific Checklist', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Category mapping & content guardrails', () => {
    it('maps required lost categories cleanly', () => {
      expect(resolveChecklistGroup('phones-electronics')).toBe('phones');
      expect(resolveChecklistGroup('wallets-cards')).toBe('cards_wallets');
      expect(resolveChecklistGroup('documents-ids')).toBe('identity_docs');
      expect(resolveChecklistGroup('college-items-id-cards')).toBe('identity_docs');
      expect(resolveChecklistGroup('keys')).toBe('keys');
      expect(resolveChecklistGroup('laptops-tablets')).toBe('laptops_bags');
      expect(resolveChecklistGroup('bags-luggage')).toBe('laptops_bags');
      expect(resolveChecklistGroup('pets')).toBe('pets');
      expect(resolveChecklistGroup('umbrellas')).toBe('default');
    });

    it('contains editable translation steps without hardcoded phone numbers', () => {
      const phoneChecklist = getChecklistForCategory('phones-electronics');
      expect(phoneChecklist.stepIds).toContain('block_sim');
      expect(phoneChecklist.stepIds).toContain('device_finder');
      expect(phoneChecklist.stepIds).toContain('note_imei');

      const allText = JSON.stringify((enItem as any).next_steps.groups);
      expect(allText).not.toMatch(/\+?\d{3}[-.\s]?\d{3,4}[-.\s]?\d{4}/);
    });
  });

  describe('API Privacy Boundary & Validation', () => {
    const itemId = '11111111-1111-4111-8111-111111111111';
    const ownerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const otherUserId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    it('rejects unauthenticated requests with 401', async () => {
      const res = await request(app).get(`/api/items/${itemId}/checklist`);
      expect(res.status).toBe(401);
    });

    it('blocks non-owners from viewing or saving another user checklist (403)', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: otherUserId, email: 'other@test.com' } }, error: null });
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

      const getRes = await request(app)
        .get(`/api/items/${itemId}/checklist`)
        .set('Authorization', 'Bearer token-other');
      expect(getRes.status).toBe(403);

      const putRes = await request(app)
        .put(`/api/items/${itemId}/checklist`)
        .set('Authorization', 'Bearer token-other')
        .send({ checked_steps: ['block_sim'] });
      expect(putRes.status).toBe(403);
    });

    it('rejects javascript: URLs in official_links via Zod', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: ownerId, email: 'owner@test.com' } }, error: null });

      const res = await request(app)
        .put(`/api/items/${itemId}/checklist`)
        .set('Authorization', 'Bearer token-owner')
        .send({
          category_group: 'phones',
          checked_steps: ['block_sim'],
          official_links: [{ label: 'Bad', url: 'javascript:alert(1)' }],
        });
      expect(res.status).toBe(400);
    });

    it('allows owner to save and retrieve checklist progress', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: ownerId, email: 'owner@test.com' } }, error: null });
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
        if (table === 'item_checklist_progress') {
          return {
            upsert: () => ({
              select: () => ({
                single: () =>
                  Promise.resolve({
                    data: {
                      category_group: 'phones',
                      checked_steps: ['block_sim', 'note_imei'],
                      official_links: [{ label: 'Find My Device', url: 'https://www.google.com/android/find' }],
                      updated_at: new Date().toISOString(),
                    },
                    error: null,
                  }),
              }),
            }),
          };
        }
        return {} as any;
      });

      const res = await request(app)
        .put(`/api/items/${itemId}/checklist`)
        .set('Authorization', 'Bearer token-owner')
        .send({
          category_group: 'phones',
          checked_steps: ['block_sim', 'note_imei'],
          official_links: [{ label: 'Find My Device', url: 'https://www.google.com/android/find' }],
        });

      expect(res.status).toBe(200);
      expect(res.body.checked_steps).toEqual(['block_sim', 'note_imei']);
      expect(res.body.official_links).toHaveLength(1);
    });
  });
});
