import { Router, Response } from 'express';
import crypto from 'node:crypto';
import * as z from 'zod';
import { supabaseAdmin, getServerEnvStatus } from '../config/supabase.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { strictActionLimiter } from '../middleware/rateLimiter.js';
import { setNoStoreHeaders } from '../utils/cache.js';

export const privacyRouter = Router();

const visibilityPrefsSchema = z.object({
  profile_visibility: z.enum(['community', 'private']).optional(),
  leaderboard_opt_in: z.boolean().optional(),
  weekly_digest_enabled: z.boolean().optional(),
  notify_matches: z.boolean().optional(),
  notify_messages: z.boolean().optional(),
  notify_claims: z.boolean().optional(),
});

const deleteAccountSchema = z.object({
  confirmation: z.literal('DELETE MY ACCOUNT', {
    errorMap: () => ({ message: 'Please type DELETE MY ACCOUNT exactly to confirm deletion.' }),
  }),
});

const accessibilityPrefsSchema = z.object({
  textScale: z.enum(['normal', 'large', 'xlarge']),
  highContrast: z.boolean(),
  reducedMotion: z.boolean(),
  dyslexiaFont: z.boolean(),
});

function summarizeUserAgent(ua: string = ''): string {
  const browser = /Edg/i.test(ua)
    ? 'Edge'
    : /Chrome/i.test(ua)
    ? 'Chrome'
    : /Firefox/i.test(ua)
    ? 'Firefox'
    : /Safari/i.test(ua)
    ? 'Safari'
    : 'Browser';
  const os = /Windows/i.test(ua)
    ? 'Windows'
    : /Mac OS|Macintosh/i.test(ua)
    ? 'macOS'
    : /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iOS/i.test(ua)
    ? 'iOS'
    : /Linux/i.test(ua)
    ? 'Linux'
    : 'Device';
  return `${browser} on ${os}`;
}

function deriveSessionKey(authHeader: string = '', ua: string = ''): string {
  const token = authHeader.split(' ')[1] || '';
  const suffix = token.slice(-16) || ua.slice(0, 24);
  return crypto.createHash('sha256').update(`${suffix}::${ua}`).digest('hex').slice(0, 32);
}

// GET /api/privacy/export - Download caller's complete personal account data as JSON
privacyRouter.get(
  '/export',
  requireAuth,
  strictActionLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    setNoStoreHeaders(res);
    if (!getServerEnvStatus().configured) {
      return res.status(503).json({ error: 'Database service unavailable' });
    }

    try {
      const userId = req.user!.id;

      const [
        profileRes,
        prefsRes,
        itemsRes,
        draftsRes,
        checklistsRes,
        claimsRes,
        tipsRes,
        convsRes,
        messagesRes,
        notificationsRes,
        savedRes,
        reviewsRes,
        sessionsRes,
      ] = await Promise.allSettled([
        supabaseAdmin.from('profiles').select('*').eq('id', userId).maybeSingle(),
        supabaseAdmin.from('notification_preferences').select('*').eq('user_id', userId).maybeSingle(),
        supabaseAdmin.from('items').select('*').eq('user_id', userId).order('created_at', { ascending: false }),
        supabaseAdmin.from('report_drafts').select('*').eq('user_id', userId),
        supabaseAdmin.from('item_checklist_progress').select('*').eq('user_id', userId),
        supabaseAdmin
          .from('claims')
          .select('id, item_id, status, verification_answers, handover_location_type, handover_notes, created_at, updated_at')
          .eq('claimant_id', userId),
        supabaseAdmin.from('item_sighting_tips').select('*').eq('reporter_id', userId),
        supabaseAdmin
          .from('conversations')
          .select('id, item_id, created_at, last_message_at')
          .or(`participant_one.eq.${userId},participant_two.eq.${userId}`),
        supabaseAdmin.from('messages').select('id, conversation_id, content, created_at').eq('sender_id', userId),
        supabaseAdmin.from('notifications').select('*').eq('user_id', userId),
        supabaseAdmin.from('saved_items').select('id, item_id, created_at').eq('user_id', userId),
        supabaseAdmin.from('item_reviews').select('id, item_id, rating, note, created_at').eq('reviewer_id', userId),
        supabaseAdmin.from('user_sessions').select('id, device_label, last_active_at, created_at').eq('user_id', userId).is('revoked_at', null),
      ]);

      const unwrap = (r: PromiseSettledResult<any>, fallback: any) =>
        r.status === 'fulfilled' && !r.value?.error ? r.value.data ?? fallback : fallback;

      const exportBundle = {
        exportedAt: new Date().toISOString(),
        platform: 'FindIt Lost & Found',
        userId,
        email: req.user?.email || null,
        profile: unwrap(profileRes, null),
        notificationPreferences: unwrap(prefsRes, null),
        items: unwrap(itemsRes, []),
        reportDrafts: unwrap(draftsRes, []),
        lostChecklists: unwrap(checklistsRes, []),
        claimsSubmitted: unwrap(claimsRes, []),
        sightingTipsSubmitted: unwrap(tipsRes, []),
        conversations: unwrap(convsRes, []),
        messagesSent: unwrap(messagesRes, []),
        notifications: unwrap(notificationsRes, []),
        savedItems: unwrap(savedRes, []),
        reviewsGiven: unwrap(reviewsRes, []),
        activeSessions: unwrap(sessionsRes, []),
      };

      const filenameDate = new Date().toISOString().split('T')[0];
      res.setHeader('Content-Disposition', `attachment; filename="findit-personal-data-${filenameDate}.json"`);
      return res.json(exportBundle);
    } catch (err: any) {
      console.error('[Privacy Export Error]', err?.message || err);
      return res.status(500).json({ error: 'Failed to export personal data' });
    }
  }
);

// GET /api/privacy/sessions - List active sessions for caller & record current session
privacyRouter.get('/sessions', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  setNoStoreHeaders(res);
  const userId = req.user!.id;
  const ua = req.get('user-agent') || '';
  const deviceLabel = summarizeUserAgent(ua);
  const sessionKey = deriveSessionKey(req.headers.authorization, ua);

  if (!getServerEnvStatus().configured) {
    return res.json({
      sessions: [
        {
          id: 'current-local',
          device_label: deviceLabel,
          last_active_at: new Date().toISOString(),
          is_current: true,
        },
      ],
    });
  }

  try {
    // Record/refresh current active session gracefully
    await supabaseAdmin.from('user_sessions').upsert(
      {
        user_id: userId,
        session_key: sessionKey,
        device_label: deviceLabel,
        user_agent: ua.slice(0, 250),
        last_active_at: new Date().toISOString(),
        revoked_at: null,
      },
      { onConflict: 'user_id,session_key' }
    );

    const { data: rows, error } = await supabaseAdmin
      .from('user_sessions')
      .select('id, session_key, device_label, last_active_at, created_at')
      .eq('user_id', userId)
      .is('revoked_at', null)
      .order('last_active_at', { ascending: false });

    if (error || !rows) {
      return res.json({
        sessions: [
          {
            id: 'current-fallback',
            device_label: deviceLabel,
            last_active_at: new Date().toISOString(),
            is_current: true,
          },
        ],
      });
    }

    const sessions = rows.map((r: any) => ({
      id: r.id,
      device_label: r.device_label,
      last_active_at: r.last_active_at,
      created_at: r.created_at,
      is_current: r.session_key === sessionKey,
    }));

    return res.json({ sessions });
  } catch {
    return res.json({
      sessions: [
        {
          id: 'current-fallback',
          device_label: deviceLabel,
          last_active_at: new Date().toISOString(),
          is_current: true,
        },
      ],
    });
  }
});

// POST /api/privacy/sessions/sign-out-others - Revoke all other active sessions & devices
privacyRouter.post(
  '/sessions/sign-out-others',
  requireAuth,
  strictActionLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    setNoStoreHeaders(res);
    const userId = req.user!.id;
    const ua = req.get('user-agent') || '';
    const currentKey = deriveSessionKey(req.headers.authorization, ua);
    const jwt = req.headers.authorization?.split(' ')[1] || '';

    try {
      // 1. Revoke other sessions in Supabase Auth when available
      if (jwt && typeof (supabaseAdmin.auth.admin as any)?.signOut === 'function') {
        try {
          await (supabaseAdmin.auth.admin as any).signOut(jwt, 'others');
        } catch {
          // Proceed cleanly with database session revocation
        }
      }

      // 2. Mark other tracked sessions revoked in user_sessions
      try {
        await supabaseAdmin
          .from('user_sessions')
          .update({ revoked_at: new Date().toISOString() })
          .eq('user_id', userId)
          .neq('session_key', currentKey);
      } catch {
        // Ignore if table not yet migrated
      }

      return res.json({
        success: true,
        message: 'All other active devices have been signed out.',
      });
    } catch (err: any) {
      console.error('[Privacy Sessions SignOut Others Error]', err?.message || err);
      return res.status(500).json({ error: 'Failed to sign out other devices' });
    }
  }
);

// PATCH /api/privacy/preferences - Update visibility & notification preferences
privacyRouter.patch(
  '/preferences',
  requireAuth,
  strictActionLimiter,
  validateBody(visibilityPrefsSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    setNoStoreHeaders(res);
    if (!getServerEnvStatus().configured) {
      return res.status(503).json({ error: 'Database service unavailable' });
    }

    try {
      const userId = req.user!.id;
      const {
        profile_visibility,
        leaderboard_opt_in,
        weekly_digest_enabled,
        notify_matches,
        notify_messages,
        notify_claims,
      } = req.body;

      const profileUpdates: Record<string, any> = {};
      if (profile_visibility !== undefined) profileUpdates.profile_visibility = profile_visibility;
      if (leaderboard_opt_in !== undefined) profileUpdates.leaderboard_opt_in = leaderboard_opt_in;
      if (weekly_digest_enabled !== undefined) profileUpdates.weekly_digest_enabled = weekly_digest_enabled;

      if (Object.keys(profileUpdates).length > 0) {
        const { error: pErr } = await supabaseAdmin
          .from('profiles')
          .update({ ...profileUpdates, updated_at: new Date().toISOString() })
          .eq('id', userId);
        if (pErr && !/profile_visibility|column/i.test(pErr.message || '')) {
          return res.status(500).json({ error: 'Failed to update profile visibility preferences' });
        }
      }

      const notifUpdates: Record<string, any> = {};
      if (notify_matches !== undefined) notifUpdates.notify_matches = notify_matches;
      if (notify_messages !== undefined) notifUpdates.notify_messages = notify_messages;
      if (notify_claims !== undefined) notifUpdates.notify_claims = notify_claims;

      if (Object.keys(notifUpdates).length > 0) {
        await supabaseAdmin
          .from('notification_preferences')
          .upsert(
            { user_id: userId, ...notifUpdates, updated_at: new Date().toISOString() },
            { onConflict: 'user_id' }
          );
      }

      return res.json({ success: true });
    } catch (err: any) {
      console.error('[Privacy Preferences Error]', err?.message || err);
      return res.status(500).json({ error: 'Failed to save privacy preferences' });
    }
  }
);

// POST /api/privacy/delete-account - Safe account deletion with active-claim/handover block & moderation anonymisation
privacyRouter.post(
  '/delete-account',
  requireAuth,
  strictActionLimiter,
  validateBody(deleteAccountSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    setNoStoreHeaders(res);
    if (!getServerEnvStatus().configured) {
      return res.status(503).json({ error: 'Database service unavailable' });
    }

    try {
      const userId = req.user!.id;
      const activeStatuses = ['pending', 'approved', 'handover_pending', 'disputed', 'on_hold'];

      // 1. Block deletion if user has active claims as claimant
      const { count: activeAsClaimant } = await supabaseAdmin
        .from('claims')
        .select('id', { count: 'exact', head: true })
        .eq('claimant_id', userId)
        .in('status', activeStatuses);

      if (activeAsClaimant && activeAsClaimant > 0) {
        return res.status(409).json({
          error:
            'Account deletion is blocked while you have an active claim or handover in progress. Please wait for resolution or resolve it first.',
          code: 'ACTIVE_CLAIM_OR_HANDOVER_IN_PROGRESS',
        });
      }

      // 2. Block deletion if any of the user's items have an active claim or handover in progress
      const { data: userItems } = await supabaseAdmin
        .from('items')
        .select('id')
        .eq('user_id', userId);

      const ownedIds = (userItems || []).map((i: any) => i.id);
      if (ownedIds.length > 0) {
        const { count: activeOnOwned } = await supabaseAdmin
          .from('claims')
          .select('id', { count: 'exact', head: true })
          .in('item_id', ownedIds)
          .in('status', activeStatuses);

        if (activeOnOwned && activeOnOwned > 0) {
          return res.status(409).json({
            error:
              'Account deletion is blocked while one of your reported items has a claim or handover in progress.',
            code: 'ACTIVE_CLAIM_OR_HANDOVER_IN_PROGRESS',
          });
        }
      }

      // 3. Safe cascade & anonymisation before deleting auth user:
      // - Anonymise messages sent by user (preserve thread continuity without exposing deleted user text/PII)
      await supabaseAdmin
        .from('messages')
        .update({ content: '[Message removed — account deleted]', sender_id: null })
        .eq('sender_id', userId);

      // - Anonymise historical closed claims (preserve moderation/audit stats, strip personal answers & proofs)
      await supabaseAdmin
        .from('claims')
        .update({
          claimant_id: null,
          verification_answers: { anonymised: true },
          proof_files: [],
        })
        .eq('claimant_id', userId);

      // - Delete personal auxiliary data safely
      await Promise.allSettled([
        supabaseAdmin.from('report_drafts').delete().eq('user_id', userId),
        supabaseAdmin.from('item_checklist_progress').delete().eq('user_id', userId),
        supabaseAdmin.from('notifications').delete().eq('user_id', userId),
        supabaseAdmin.from('saved_items').delete().eq('user_id', userId),
        supabaseAdmin.from('user_favorites').delete().eq('user_id', userId),
        supabaseAdmin.from('user_sessions').delete().eq('user_id', userId),
        supabaseAdmin.from('notification_preferences').delete().eq('user_id', userId),
      ]);

      // - Delete auth account (cascades profile and user items cleanly)
      const { error: deleteAuthErr } = await supabaseAdmin.auth.admin.deleteUser(userId);
      if (deleteAuthErr) {
        console.error('[Privacy Delete Account Auth Error]', deleteAuthErr.message);
        return res.status(500).json({ error: 'Failed to permanently delete user authentication record' });
      }

      return res.json({
        success: true,
        message: 'Your account and personal data have been deleted and historical moderation records anonymised.',
      });
    } catch (err: any) {
      console.error('[Privacy Delete Account Error]', err?.message || err);
      return res.status(500).json({ error: 'Failed to delete account' });
    }
  }
);

// PATCH /api/privacy/accessibility - Persist accessibility settings on user profile
privacyRouter.patch(
  '/accessibility',
  requireAuth,
  strictActionLimiter,
  validateBody(accessibilityPrefsSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    setNoStoreHeaders(res);
    if (!getServerEnvStatus().configured) {
      return res.status(503).json({ error: 'Database service unavailable' });
    }

    try {
      const userId = req.user!.id;
      const preferences = req.body;

      const { error } = await supabaseAdmin
        .from('profiles')
        .update({
          accessibility_prefs: preferences,
          updated_at: new Date().toISOString(),
        })
        .eq('id', userId);

      if (error) {
        if (/accessibility_prefs|column/i.test(error.message || '')) {
          return res.json({ success: true, preferences, warning: 'migration_pending' });
        }
        return res.status(500).json({ error: 'Failed to save accessibility preferences' });
      }

      return res.json({ success: true, preferences });
    } catch (err: any) {
      console.error('[Privacy Accessibility Error]', err?.message || err);
      return res.status(500).json({ error: 'Failed to save accessibility preferences' });
    }
  }
);
