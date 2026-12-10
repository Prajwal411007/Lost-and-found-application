import { Router, Response } from 'express';
import * as z from 'zod';
import { supabaseAdmin, isServerSupabaseConfigured } from '../config/supabase.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { requireAdmin, requireModerator } from '../middleware/admin.js';
import { validateBody } from '../middleware/validate.js';
import { sendNotification } from '../services/notificationService.js';
import { invalidateBlockedTermsCache, isSafeRegexPattern } from '../services/abuseFilter.js';
import { publicCache } from '../utils/cache.js';

export const adminRouter = Router();

// Apply auth + staff checks across admin router; sensitive routes add requireAdmin below
adminRouter.use(requireAuth, requireModerator);

async function recordAuditLog(params: {
  adminId: string;
  action: string;
  reason: string;
  targetUserId?: string | null;
  targetItemId?: string | null;
  targetClaimId?: string | null;
  metadata?: Record<string, any>;
}) {
  try {
    await supabaseAdmin.from('admin_audit_logs').insert({
      admin_id: params.adminId,
      action: params.action,
      target_user_id: params.targetUserId || null,
      target_item_id: params.targetItemId || null,
      target_claim_id: params.targetClaimId || null,
      reason: params.reason,
      metadata: params.metadata || {},
    });
  } catch {
    // Non-blocking fallback when schema or mock excludes auxiliary audit table
  }
}

// GET /api/admin/overview - Platform Analytics & Metrics
adminRouter.get('/overview', async (req: AuthenticatedRequest, res: Response) => {
  if (!isServerSupabaseConfigured) {
    return res.json({
      totalUsers: 0,
      totalItems: 0,
      returnedItems: 0,
      openItems: 0,
      pendingClaims: 0,
      pendingReports: 0,
    });
  }

  try {
    const { count: totalUsers } = await supabaseAdmin
      .from('profiles')
      .select('*', { count: 'exact', head: true });

    const { count: totalItems } = await supabaseAdmin
      .from('items')
      .select('*', { count: 'exact', head: true });

    const { count: returnedItems } = await supabaseAdmin
      .from('items')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'returned');

    const { count: openItems } = await supabaseAdmin
      .from('items')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'open');

    const { count: pendingClaims } = await supabaseAdmin
      .from('claims')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'pending');

    const { count: pendingReports } = await supabaseAdmin
      .from('abuse_reports')
      .select('*', { count: 'exact', head: true })
      .eq('status', 'pending');

    res.json({
      totalUsers: totalUsers || 0,
      totalItems: totalItems || 0,
      returnedItems: returnedItems || 0,
      openItems: openItems || 0,
      pendingClaims: pendingClaims || 0,
      pendingReports: pendingReports || 0,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch admin overview' });
  }
});

// GET /api/admin/reports - Moderation Queue
adminRouter.get('/reports', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { data: reports, error } = await supabaseAdmin
      .from('abuse_reports')
      .select(`
        *,
        reporter:profiles!abuse_reports_reporter_id_fkey(id, full_name, email),
        reported_user:profiles!abuse_reports_reported_user_id_fkey(id, full_name, email, is_banned),
        reported_item:items(id, title, status, primary_image_url)
      `)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json({ reports: reports || [] });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch abuse reports' });
  }
});

const updateReportSchema = z.object({
  status: z.enum(['pending', 'reviewed', 'actioned', 'dismissed']),
  admin_notes: z.string().optional(),
  reason: z.string().optional(),
});

// PATCH /api/admin/reports/:id - Update report status & log resolution
adminRouter.patch(
  '/reports/:id',
  validateBody(updateReportSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const { status, admin_notes, reason } = req.body;

      const { data, error } = await supabaseAdmin
        .from('abuse_reports')
        .update({
          status,
          admin_notes: admin_notes || null,
        })
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;

      await recordAuditLog({
        adminId: req.user!.id,
        action: 'resolve_report',
        targetUserId: data?.reported_user_id || null,
        targetItemId: data?.reported_item_id || null,
        reason: reason || admin_notes || `Updated abuse report status to ${status}`,
        metadata: { report_id: id, status },
      });

      res.json({ report: data });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to update report' });
    }
  }
);

const banUserSchema = z.object({
  is_banned: z.boolean(),
  reason: z.string().min(2).optional(),
});

// PATCH /api/admin/users/:id/ban - Ban or unban user & log action
adminRouter.patch(
  '/users/:id/ban',
  validateBody(banUserSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const { is_banned, reason } = req.body;

      const { data, error } = await supabaseAdmin
        .from('profiles')
        .update({ is_banned })
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;

      await recordAuditLog({
        adminId: req.user!.id,
        action: is_banned ? 'suspend_user' : 'unsuspend_user',
        targetUserId: id,
        reason: reason || (is_banned ? 'User account suspended by moderator' : 'User account reinstated by moderator'),
        metadata: { is_banned },
      });

      res.json({ profile: data, message: is_banned ? 'User banned' : 'User unbanned' });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to update ban status' });
    }
  }
);

const changeRoleSchema = z.object({
  role: z.enum(['user', 'moderator', 'org_staff', 'admin']),
  reason: z.string().min(3),
});

// PATCH /api/admin/users/:id/role - Admin-only role change with immutable audit logging
adminRouter.patch(
  '/users/:id/role',
  requireAdmin,
  validateBody(changeRoleSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const { role, reason } = req.body;

      if (id === req.user!.id && role !== 'admin') {
        return res.status(400).json({ error: 'Administrators cannot demote their own active role.' });
      }

      const { data: current } = await supabaseAdmin
        .from('profiles')
        .select('role')
        .eq('id', id)
        .single();

      const { data, error } = await supabaseAdmin
        .from('profiles')
        .update({ role, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;

      await recordAuditLog({
        adminId: req.user!.id,
        action: 'change_role',
        targetUserId: id,
        reason,
        metadata: { previous_role: current?.role || null, next_role: role },
      });

      res.json({ profile: data, message: `User role updated to ${role}` });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to update user role' });
    }
  }
);

// GET /api/admin/items - List recent items (including hidden/flagged) for moderation management
adminRouter.get('/items', async (_req: AuthenticatedRequest, res: Response) => {
  if (!isServerSupabaseConfigured) {
    return res.json({ items: [] });
  }
  try {
    const { data, error } = await supabaseAdmin
      .from('items')
      .select('id, title, type, status, is_hidden, moderation_flagged, moderation_flag_reason, created_at, user_id, location_city')
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      const fallback = await supabaseAdmin
        .from('items')
        .select('id, title, type, status, is_hidden, created_at, user_id, location_city')
        .order('created_at', { ascending: false })
        .limit(100);
      return res.json({ items: fallback.data || [] });
    }
    res.json({ items: data || [] });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to load items' });
  }
});

const itemVisibilitySchema = z.object({
  is_hidden: z.boolean(),
  reason: z.string().min(3),
});

// PATCH /api/admin/items/:id/visibility - Hide or unhide a listing and record immutable audit log
adminRouter.patch(
  '/items/:id/visibility',
  validateBody(itemVisibilitySchema),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      const { is_hidden, reason } = req.body;

      const { data: item, error } = await supabaseAdmin
        .from('items')
        .update({ is_hidden, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;

      publicCache.invalidatePrefix('items:');
      publicCache.invalidatePrefix('stats:');

      await recordAuditLog({
        adminId: req.user!.id,
        action: is_hidden ? 'hide_listing' : 'unhide_listing',
        targetItemId: id,
        targetUserId: item?.user_id || null,
        reason,
        metadata: { is_hidden },
      });

      res.json({ item, message: is_hidden ? 'Listing hidden' : 'Listing restored' });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to update listing visibility' });
    }
  }
);

// DELETE /api/admin/items/:id - Moderation deletion with audit log
adminRouter.delete('/items/:id', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    const reason = (req.body?.reason || req.query?.reason || 'Listing deleted by moderator') as string;
    const { data: existing } = await supabaseAdmin.from('items').select('user_id').eq('id', id).maybeSingle();
    const { error } = await supabaseAdmin.from('items').delete().eq('id', id);
    if (error) throw error;

    publicCache.invalidatePrefix('items:');
    publicCache.invalidatePrefix('stats:');

    await recordAuditLog({
      adminId: req.user!.id,
      action: 'delete_item',
      targetItemId: id,
      targetUserId: existing?.user_id || null,
      reason,
    });

    res.json({ success: true, message: 'Listing removed by administrator' });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to remove listing' });
  }
});

// GET /api/admin/fraud-flags - Pending rule-based fraud detection flags
adminRouter.get('/fraud-flags', async (req: AuthenticatedRequest, res: Response) => {
  if (!isServerSupabaseConfigured) {
    return res.json({ flags: [] });
  }

  try {
    const { data: flags, error } = await supabaseAdmin
      .from('user_flags')
      .select('*, user:profiles(id, full_name, email, is_banned, role)')
      .order('created_at', { ascending: false });

    if (error) {
      return res.json({ flags: [] });
    }

    res.json({ flags: flags || [] });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch fraud flags' });
  }
});

// PATCH /api/admin/fraud-flags/:id - Review/dismiss flag
const updateFraudFlagSchema = z.object({
  status: z.enum(['pending', 'reviewed', 'dismissed']),
});

adminRouter.patch(
  '/fraud-flags/:id',
  validateBody(updateFraudFlagSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!isServerSupabaseConfigured) {
      return res.status(503).json({ error: 'Supabase service unconfigured' });
    }

    try {
      const { id } = req.params;
      const { status } = req.body;
      const adminId = req.user!.id;

      const { data, error } = await supabaseAdmin
        .from('user_flags')
        .update({
          status,
          reviewed_by: adminId,
          reviewed_at: new Date().toISOString(),
        })
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to update fraud flag status' });
    }
  }
);

// POST /api/admin/actions - Execute moderator action and record into immutable audit log
const executeAdminActionSchema = z.object({
  action: z.enum(['dismiss_flag', 'warn_user', 'lock_claims', 'suspend_user', 'resolve_dispute', 'hide_listing', 'resolve_report']),
  target_user_id: z.string().uuid().optional().nullable(),
  target_item_id: z.string().uuid().optional().nullable(),
  target_claim_id: z.string().uuid().optional().nullable(),
  reason: z.string().min(3),
  duration_hours: z.number().int().min(1).max(720).optional().default(24),
  metadata: z.record(z.any()).optional().default({}),
});

adminRouter.post(
  '/actions',
  validateBody(executeAdminActionSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!isServerSupabaseConfigured) {
      return res.status(503).json({ error: 'Supabase service unconfigured' });
    }

    try {
      const adminId = req.user!.id;
      const { action, target_user_id, target_item_id, target_claim_id, reason, duration_hours, metadata } = req.body;

      // 1. Execute specific action logic
      if (action === 'warn_user' && target_user_id) {
        await sendNotification({
          userId: target_user_id,
          type: 'system',
          title: 'Account Moderation Notice',
          message: `Official moderator notice: ${reason}`,
          linkUrl: '/dashboard',
        });
      } else if (action === 'lock_claims' && target_user_id) {
        const lockedUntil = new Date(Date.now() + duration_hours * 60 * 60 * 1000).toISOString();
        await supabaseAdmin.from('user_claim_locks').upsert({
          user_id: target_user_id,
          locked_until: lockedUntil,
          reason,
          locked_by: adminId,
        });

        await sendNotification({
          userId: target_user_id,
          type: 'system',
          title: 'Claim Privileges Temporarily Locked',
          message: `Your ownership claim submissions have been locked until ${new Date(lockedUntil).toLocaleString()}: ${reason}`,
          linkUrl: '/dashboard',
        });
      } else if (action === 'suspend_user' && target_user_id) {
        await supabaseAdmin
          .from('profiles')
          .update({ is_banned: true })
          .eq('id', target_user_id);
      } else if (action === 'dismiss_flag' && metadata?.flag_id) {
        await supabaseAdmin
          .from('user_flags')
          .update({ status: 'dismissed', reviewed_by: adminId, reviewed_at: new Date().toISOString() })
          .eq('id', metadata.flag_id);
      } else if (action === 'resolve_dispute' && target_claim_id) {
        await supabaseAdmin
          .from('claims')
          .update({ is_disputed: false, status: 'resolved', resolved_at: new Date().toISOString() })
          .eq('id', target_claim_id);
      } else if (action === 'hide_listing' && target_item_id) {
        await supabaseAdmin
          .from('items')
          .update({ is_hidden: true, updated_at: new Date().toISOString() })
          .eq('id', target_item_id);
        publicCache.invalidatePrefix('items:');
      } else if (action === 'resolve_report' && metadata?.report_id) {
        await supabaseAdmin
          .from('abuse_reports')
          .update({ status: 'actioned', admin_notes: reason })
          .eq('id', metadata.report_id);
      }

      // 2. Insert into immutable audit log
      const { data: logEntry, error: logErr } = await supabaseAdmin
        .from('admin_audit_logs')
        .insert({
          admin_id: adminId,
          action,
          target_user_id: target_user_id || null,
          target_item_id: target_item_id || null,
          target_claim_id: target_claim_id || null,
          reason,
          metadata: {
            ...metadata,
            duration_hours: action === 'lock_claims' ? duration_hours : undefined,
          },
        })
        .select('*, admin:profiles!admin_audit_logs_admin_id_fkey(id, full_name, email)')
        .single();

      if (logErr) throw logErr;

      res.status(201).json({
        success: true,
        auditLog: logEntry,
        message: `Moderator action "${action}" completed and permanently logged.`,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to execute moderator action' });
    }
  }
);

// GET /api/admin/audit-logs - View immutable audit trail (Strictly Admin-only)
adminRouter.get('/audit-logs', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  if (!isServerSupabaseConfigured) {
    return res.json({ logs: [] });
  }

  try {
    const { data: logs, error } = await supabaseAdmin
      .from('admin_audit_logs')
      .select('*, admin:profiles!admin_audit_logs_admin_id_fkey(id, full_name, email)')
      .order('created_at', { ascending: false })
      .limit(150);

    if (error) {
      return res.json({ logs: [] });
    }

    res.json({ logs: logs || [] });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch audit logs' });
  }
});

// Configurable Multilingual Abuse Filters (Admin-only)
const createBlockedTermSchema = z.object({
  term: z.string().trim().min(2).max(120),
  language: z.enum(['en', 'kn', 'hi', 'all']).default('en'),
  is_regex: z.boolean().default(false),
  severity: z.enum(['low', 'medium', 'high']).default('medium'),
  notes: z.string().max(240).optional(),
});

adminRouter.get('/blocked-terms', requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
  if (!isServerSupabaseConfigured) {
    return res.json({ terms: [] });
  }
  try {
    const { data, error } = await supabaseAdmin
      .from('blocked_terms')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) {
      return res.json({ terms: [] });
    }
    res.json({ terms: data || [] });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch blocked terms' });
  }
});

adminRouter.post(
  '/blocked-terms',
  requireAdmin,
  validateBody(createBlockedTermSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    if (!isServerSupabaseConfigured) {
      return res.status(503).json({ error: 'Supabase service unconfigured' });
    }
    try {
      const { term, language, is_regex, severity, notes } = req.body;
      if (is_regex && !isSafeRegexPattern(term)) {
        return res.status(400).json({ error: 'Invalid or unsafe regular expression pattern.' });
      }

      const { data, error } = await supabaseAdmin
        .from('blocked_terms')
        .insert({
          term,
          language,
          is_regex,
          severity,
          notes: notes || null,
          created_by: req.user!.id,
        })
        .select()
        .single();

      if (error) throw error;
      invalidateBlockedTermsCache();

      await recordAuditLog({
        adminId: req.user!.id,
        action: 'add_blocked_term',
        reason: `Added ${language} abuse filter (${severity}): ${term}`,
        metadata: { term_id: data?.id, language, is_regex, severity },
      });

      res.status(201).json({ term: data });
    } catch (err: any) {
      res.status(500).json({ error: err.message || 'Failed to create blocked term' });
    }
  }
);

adminRouter.delete('/blocked-terms/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  if (!isServerSupabaseConfigured) {
    return res.status(503).json({ error: 'Supabase service unconfigured' });
  }
  try {
    const { id } = req.params;
    const { data: existing } = await supabaseAdmin.from('blocked_terms').select('term, language').eq('id', id).maybeSingle();
    const { error } = await supabaseAdmin.from('blocked_terms').delete().eq('id', id);
    if (error) throw error;

    invalidateBlockedTermsCache();

    await recordAuditLog({
      adminId: req.user!.id,
      action: 'remove_blocked_term',
      reason: `Removed abuse filter: ${existing?.term || id}`,
      metadata: { term_id: id, language: existing?.language || null },
    });

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to delete blocked term' });
  }
});

