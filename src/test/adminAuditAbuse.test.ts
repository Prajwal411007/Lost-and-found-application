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
import {
  matchBlockedTerms,
  invalidateBlockedTermsCache,
  BlockedTerm,
} from '../../server/services/abuseFilter.js';

describe('Feature 8: Admin Append-Only Audit Log & Multilingual Abuse Filters', () => {
  const adminId = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
  const modId = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
  const userId = 'cccccccc-3333-4333-8333-cccccccccccc';
  const itemId = 'dddddddd-4444-4444-8444-dddddddddddd';
  const reportId = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee';
  const convId = 'ffffffff-6666-4666-8666-ffffffffffff';

  beforeEach(() => {
    vi.clearAllMocks();
    invalidateBlockedTermsCache();
  });

  it('enforces admin-only visibility on audit logs, role changes, and blocked terms', async () => {
    // 1. Standard user rejected with 403
    mockGetUser.mockResolvedValueOnce({ data: { user: { id: userId } }, error: null });
    mockFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { role: 'user', is_banned: false }, error: null }) }) }),
        };
      }
      return { select: () => Promise.resolve({ data: [], error: null }) };
    });

    const userRes = await request(app)
      .get('/api/admin/audit-logs')
      .set('Authorization', 'Bearer user-token');
    expect(userRes.status).toBe(403);

    // 2. Moderator allowed to moderate, but blocked (403) from reading admin-only audit logs & role changes
    mockGetUser.mockResolvedValue({ data: { user: { id: modId } }, error: null });
    mockFrom.mockImplementation((table: string) => {
      if (table === 'profiles') {
        return {
          select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { role: 'moderator', is_banned: false }, error: null }) }) }),
        };
      }
      return { select: () => Promise.resolve({ data: [], error: null }) };
    });

    const modAuditRes = await request(app)
      .get('/api/admin/audit-logs')
      .set('Authorization', 'Bearer mod-token');
    expect(modAuditRes.status).toBe(403);

    const modRoleRes = await request(app)
      .patch(`/api/admin/users/${userId}/role`)
      .set('Authorization', 'Bearer mod-token')
      .send({ role: 'admin', reason: 'Self-test' });
    expect(modRoleRes.status).toBe(403);
  });

  it('records append-only audit logs for hide listing, suspend user, change role, and resolve report', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: adminId } }, error: null });
    const insertedAuditEntries: any[] = [];

    mockFrom.mockImplementation((table: string) => {
      if (table === 'admin_audit_logs') {
        return {
          insert: (entry: any) => {
            insertedAuditEntries.push(entry);
            return Promise.resolve({ data: entry, error: null });
          },
        };
      }
      if (table === 'profiles') {
        return {
          select: () => ({
            eq: () => ({
              single: () => Promise.resolve({ data: { role: 'admin', is_banned: false }, error: null }),
            }),
          }),
          update: () => ({
            eq: () => ({
              select: () => ({
                single: () => Promise.resolve({ data: { id: userId, role: 'moderator', is_banned: true }, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === 'items') {
        return {
          update: () => ({
            eq: () => ({
              select: () => ({
                single: () => Promise.resolve({ data: { id: itemId, user_id: userId, is_hidden: true }, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === 'abuse_reports') {
        return {
          update: () => ({
            eq: () => ({
              select: () => ({
                single: () => Promise.resolve({ data: { id: reportId, reported_user_id: userId, reported_item_id: itemId, status: 'actioned' }, error: null }),
              }),
            }),
          }),
        };
      }
      return { select: () => Promise.resolve({ data: [], error: null }) };
    });

    // 1. Hide listing
    const hideRes = await request(app)
      .patch(`/api/admin/items/${itemId}/visibility`)
      .set('Authorization', 'Bearer admin-token')
      .send({ is_hidden: true, reason: 'Listing exposes personal identity numbers' });
    expect(hideRes.status).toBe(200);

    // 2. Suspend user
    const banRes = await request(app)
      .patch(`/api/admin/users/${userId}/ban`)
      .set('Authorization', 'Bearer admin-token')
      .send({ is_banned: true, reason: 'Repeated harassment messages' });
    expect(banRes.status).toBe(200);

    // 3. Change role
    const roleRes = await request(app)
      .patch(`/api/admin/users/${userId}/role`)
      .set('Authorization', 'Bearer admin-token')
      .send({ role: 'moderator', reason: 'Promoted verified campus moderator' });
    expect(roleRes.status).toBe(200);

    // 4. Resolve report
    const repRes = await request(app)
      .patch(`/api/admin/reports/${reportId}`)
      .set('Authorization', 'Bearer admin-token')
      .send({ status: 'actioned', reason: 'Verified spam and hid listing' });
    expect(repRes.status).toBe(200);

    expect(insertedAuditEntries.map((e) => e.action)).toEqual([
      'hide_listing',
      'suspend_user',
      'change_role',
      'resolve_report',
    ]);
    for (const entry of insertedAuditEntries) {
      expect(entry.admin_id).toBe(adminId);
      expect(entry.reason).toBeTruthy();
    }
  });

  it('matches blocked terms across English, Kannada, and Hindi including safe regex patterns', () => {
    const terms: BlockedTerm[] = [
      { id: '1', term: 'wire transfer only', language: 'en', is_regex: false, severity: 'high' },
      { id: '2', term: 'ಹಣ ಮುಂಗಡ ಕಳುಹಿಸಿ', language: 'kn', is_regex: false, severity: 'high' },
      { id: '3', term: 'अग्रिम भुगतान भेजें', language: 'hi', is_regex: false, severity: 'high' },
      { id: '4', term: 'pay\\s+fee\\s+now', language: 'en', is_regex: true, severity: 'medium' },
    ];

    expect(matchBlockedTerms('Please do WIRE TRANSFER ONLY for release', terms).flagged).toBe(true);
    expect(matchBlockedTerms('ದಯವಿಟ್ಟು ಹಣ ಮುಂಗಡ ಕಳುಹಿಸಿ ನಂತರ ಫೋನ್ ಪಡೆಯಿರಿ', terms).flagged).toBe(true);
    expect(matchBlockedTerms('कृपया अग्रिम भुगतान भेजें ताकि सामान मिले', terms).flagged).toBe(true);
    expect(matchBlockedTerms('You must pay   fee now', terms).flagged).toBe(true);
    expect(matchBlockedTerms('Found black backpack near MG Road metro station', terms).flagged).toBe(false);
  });

  it('flags suspicious messages in Kannada/Hindi/English for moderation review instead of silently deleting them', async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: userId } }, error: null });

    const itemUpdateSpy = vi.fn().mockReturnValue({ eq: () => Promise.resolve({ error: null }) });
    const flagInsertSpy = vi.fn().mockResolvedValue({ error: null });

    mockFrom.mockImplementation((table: string) => {
      if (table === 'conversations') {
        return {
          select: () => ({
            eq: () => ({
              single: () =>
                Promise.resolve({
                  data: {
                    id: convId,
                    participant_one: userId,
                    participant_two: modId,
                    item: { title: 'Lost Wallet' },
                  },
                  error: null,
                }),
            }),
          }),
          update: () => ({ eq: () => Promise.resolve({ error: null }) }),
        };
      }
      if (table === 'blocked_terms') {
        return {
          select: () => ({
            order: () =>
              Promise.resolve({
                data: [
                  {
                    id: 'term-kn',
                    term: 'ಹಣ ಮುಂಗಡ ಕಳುಹಿಸಿ',
                    language: 'kn',
                    is_regex: false,
                    severity: 'high',
                  },
                ],
                error: null,
              }),
          }),
        };
      }
      if (table === 'messages') {
        return {
          insert: (msg: any) => ({
            select: () => ({
              single: () =>
                Promise.resolve({
                  data: { id: 'msg-1', content: msg.content, conversation_id: convId, sender_id: userId },
                  error: null,
                }),
            }),
          }),
          update: itemUpdateSpy,
        };
      }
      if (table === 'user_flags') {
        return { insert: flagInsertSpy };
      }
      return {
        insert: () => Promise.resolve({ error: null }),
        select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
      };
    });

    const msgRes = await request(app)
      .post('/api/messages')
      .set('Authorization', 'Bearer user-token')
      .send({
        conversation_id: convId,
        content: 'ದಯವಿಟ್ಟು ಹಣ ಮುಂಗಡ ಕಳುಹಿಸಿ',
      });

    // Message is persisted & returned (NOT silently deleted), and flagged for review!
    expect(msgRes.status).toBe(201);
    expect(msgRes.body.message.id).toBe('msg-1');
    expect(msgRes.body.moderationFlagged).toBe(true);
    expect(itemUpdateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        moderation_flagged: true,
      })
    );
    expect(flagInsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: userId,
        flag_type: 'abuse_filter_message',
        severity: 'high',
        status: 'pending',
      })
    );
  });

  it('defines migration 021_admin_audit_abuse_filters.sql with RLS on blocked_terms', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/021_admin_audit_abuse_filters.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('blocked_terms');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('moderation_flagged');
  });
});
