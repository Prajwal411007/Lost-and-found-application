import { Router, Response } from 'express';
import * as z from 'zod';
import { supabaseAdmin, getServerEnvStatus } from '../config/supabase.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { strictActionLimiter } from '../middleware/rateLimiter.js';
import { sendNotification } from '../services/notificationService.js';
import { redactSensitiveData } from '../services/redaction.js';
import { setNoStoreHeaders } from '../utils/cache.js';

export const tipsRouter = Router();

const createTipSchema = z.object({
  message: z.string().trim().min(5, 'Tip message must be at least 5 characters').max(500),
  approximate_place: z.string().trim().min(2, 'Please provide an approximate location').max(160),
  photo_url: z
    .string()
    .trim()
    .url('Invalid photo URL')
    .refine((val) => /^https?:\/\//i.test(val), {
      message: 'Only http(s) image URLs are allowed',
    })
    .nullable()
    .optional(),
});

const updateTipStatusSchema = z.object({
  status: z.enum(['helpful', 'dismissed']),
});

const reportTipSchema = z.object({
  reason: z.string().trim().min(3, 'Please provide a brief reason').max(500),
});

// GET /api/items/:id/tips - Fetch private sighting tips (Strictly owner or admin ONLY)
tipsRouter.get('/:id/tips', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  setNoStoreHeaders(res);
  if (!getServerEnvStatus().configured) {
    return res.json({ tips: [] });
  }

  try {
    const { id } = req.params;
    if (!z.string().uuid().safeParse(id).success) {
      return res.status(400).json({ error: 'Invalid item ID' });
    }

    const userId = req.user!.id;

    const { data: item, error: itemErr } = await supabaseAdmin
      .from('items')
      .select('id, user_id, type')
      .eq('id', id)
      .maybeSingle();

    if (itemErr || !item) {
      return res.status(404).json({ error: 'Item not found' });
    }

    if (item.user_id !== userId) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('role')
        .eq('id', userId)
        .maybeSingle();

      if (profile?.role !== 'admin') {
        return res.status(403).json({
          error: 'Forbidden: Sighting tips are private and accessible only to the report owner.',
          code: 'TIPS_PRIVATE',
        });
      }
    }

    const { data: tips, error: tipsErr } = await supabaseAdmin
      .from('item_sighting_tips')
      .select('id, item_id, message, approximate_place, photo_url, status, is_reported, created_at, reporter:profiles!item_sighting_tips_reporter_id_fkey(id, full_name)')
      .eq('item_id', id)
      .order('created_at', { ascending: false });

    if (tipsErr) {
      return res.json({ tips: [] });
    }

    return res.json({ tips: tips || [] });
  } catch (err: any) {
    console.error('[Tips GET Error]', err?.message || err);
    return res.status(500).json({ error: 'Failed to load sighting tips' });
  }
});

// POST /api/items/:id/tips - Submit private "I may have seen this" tip on a lost item
tipsRouter.post(
  '/:id/tips',
  requireAuth,
  strictActionLimiter,
  validateBody(createTipSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    setNoStoreHeaders(res);
    if (!getServerEnvStatus().configured) {
      return res.status(503).json({ error: 'Database service unavailable' });
    }

    try {
      const { id } = req.params;
      if (!z.string().uuid().safeParse(id).success) {
        return res.status(400).json({ error: 'Invalid item ID' });
      }

      const reporterId = req.user!.id;
      const { message, approximate_place, photo_url } = req.body;

      const { data: item, error: itemErr } = await supabaseAdmin
        .from('items')
        .select('id, user_id, type, status, title')
        .eq('id', id)
        .maybeSingle();

      if (itemErr || !item) {
        return res.status(404).json({ error: 'Item not found' });
      }

      if (item.type !== 'lost') {
        return res.status(400).json({ error: 'Sighting tips can only be submitted on lost reports' });
      }

      if (item.status === 'returned' || item.status === 'closed') {
        return res.status(400).json({ error: 'This lost report is already closed or returned' });
      }

      if (item.user_id === reporterId) {
        return res.status(400).json({ error: 'You cannot submit a sighting tip on your own report' });
      }

      // Abuse prevention: limit to 2 tips per user per item and 6 per 24 hours across items
      const { count: itemTipCount } = await supabaseAdmin
        .from('item_sighting_tips')
        .select('id', { count: 'exact', head: true })
        .eq('item_id', id)
        .eq('reporter_id', reporterId);

      if (itemTipCount && itemTipCount >= 2) {
        return res.status(429).json({
          error: 'You have already sent the maximum number of sighting tips for this item.',
          code: 'TIP_ITEM_LIMIT',
        });
      }

      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { count: dailyTipCount } = await supabaseAdmin
        .from('item_sighting_tips')
        .select('id', { count: 'exact', head: true })
        .eq('reporter_id', reporterId)
        .gte('created_at', oneDayAgo);

      if (dailyTipCount && dailyTipCount >= 6) {
        return res.status(429).json({
          error: 'Daily sighting tip limit reached. Please try again tomorrow.',
          code: 'TIP_DAILY_LIMIT',
        });
      }

      const safeMessage = redactSensitiveData(message.trim());
      const safePlace = redactSensitiveData(approximate_place.trim());

      const { data: tip, error: insertErr } = await supabaseAdmin
        .from('item_sighting_tips')
        .insert({
          item_id: id,
          reporter_id: reporterId,
          message: safeMessage,
          approximate_place: safePlace,
          photo_url: photo_url || null,
          status: 'pending',
        })
        .select('id, item_id, approximate_place, status, created_at')
        .single();

      if (insertErr) {
        console.error('[Tips POST Error]', insertErr.code, insertErr.message);
        return res.status(500).json({ error: 'Failed to submit sighting tip' });
      }

      // Notify report owner privately without exposing raw tip details in public logs
      await sendNotification({
        userId: item.user_id,
        type: 'system',
        title: 'New Sighting Tip Received',
        message: `Someone submitted a private sighting tip for "${item.title}" near ${safePlace}.`,
        linkUrl: `/items/${item.id}`,
      });

      return res.status(201).json({
        success: true,
        tip,
        message: 'Private sighting tip sent directly to the report owner.',
      });
    } catch (err: any) {
      console.error('[Tips POST Error]', err?.message || err);
      return res.status(500).json({ error: 'Failed to submit sighting tip' });
    }
  }
);

// PATCH /api/items/tips/:tipId/status - Report owner marks tip as helpful or dismissed
tipsRouter.patch(
  '/tips/:tipId/status',
  requireAuth,
  strictActionLimiter,
  validateBody(updateTipStatusSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    setNoStoreHeaders(res);
    if (!getServerEnvStatus().configured) {
      return res.status(503).json({ error: 'Database service unavailable' });
    }

    try {
      const { tipId } = req.params;
      if (!z.string().uuid().safeParse(tipId).success) {
        return res.status(400).json({ error: 'Invalid tip ID' });
      }

      const userId = req.user!.id;
      const { status } = req.body;

      const { data: tip, error: fetchErr } = await supabaseAdmin
        .from('item_sighting_tips')
        .select('id, item_id, item:items!item_sighting_tips_item_id_fkey(user_id)')
        .eq('id', tipId)
        .maybeSingle();

      if (fetchErr || !tip) {
        return res.status(404).json({ error: 'Sighting tip not found' });
      }

      const ownerId = (tip as any).item?.user_id;
      if (ownerId !== userId) {
        return res.status(403).json({ error: 'Forbidden: Only the report owner can review sighting tips' });
      }

      const { data: updated, error: updateErr } = await supabaseAdmin
        .from('item_sighting_tips')
        .update({ status, updated_at: new Date().toISOString() })
        .eq('id', tipId)
        .select('id, status, updated_at')
        .single();

      if (updateErr) {
        return res.status(500).json({ error: 'Failed to update sighting tip status' });
      }

      return res.json({ tip: updated });
    } catch (err: any) {
      console.error('[Tips PATCH Error]', err?.message || err);
      return res.status(500).json({ error: 'Failed to update sighting tip status' });
    }
  }
);

// POST /api/items/tips/:tipId/report - Report abusive/spam sighting tip to moderators
tipsRouter.post(
  '/tips/:tipId/report',
  requireAuth,
  strictActionLimiter,
  validateBody(reportTipSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    setNoStoreHeaders(res);
    if (!getServerEnvStatus().configured) {
      return res.status(503).json({ error: 'Database service unavailable' });
    }

    try {
      const { tipId } = req.params;
      if (!z.string().uuid().safeParse(tipId).success) {
        return res.status(400).json({ error: 'Invalid tip ID' });
      }

      const userId = req.user!.id;
      const { reason } = req.body;

      const { data: tip, error: fetchErr } = await supabaseAdmin
        .from('item_sighting_tips')
        .select('id, item_id, reporter_id, item:items!item_sighting_tips_item_id_fkey(user_id, title)')
        .eq('id', tipId)
        .maybeSingle();

      if (fetchErr || !tip) {
        return res.status(404).json({ error: 'Sighting tip not found' });
      }

      const ownerId = (tip as any).item?.user_id;
      if (ownerId !== userId) {
        return res.status(403).json({ error: 'Forbidden: Only the report owner can report this sighting tip' });
      }

      await supabaseAdmin
        .from('item_sighting_tips')
        .update({
          is_reported: true,
          status: 'reported',
          report_reason: reason.trim(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', tipId);

      // File abuse report and fraud flag for admin moderation queue
      await Promise.allSettled([
        supabaseAdmin.from('abuse_reports').insert({
          reporter_id: userId,
          reported_item_id: tip.item_id,
          reported_user_id: tip.reporter_id,
          reason: 'abusive_sighting_tip',
          details: `Sighting tip ${tipId} reported by owner: ${reason.trim()}`,
          status: 'pending',
        }),
        supabaseAdmin.from('user_flags').insert({
          user_id: tip.reporter_id,
          flag_type: 'suspicious_activity',
          severity: 'medium',
          reason: `Abusive sighting tip on "${(tip as any).item?.title || 'lost report'}": ${reason.trim()}`,
          metadata: { tipId, itemId: tip.item_id, reportedByOwner: userId },
          status: 'pending',
        }),
      ]);

      return res.json({
        success: true,
        message: 'Sighting tip reported to moderators for review.',
      });
    } catch (err: any) {
      console.error('[Tips Report Error]', err?.message || err);
      return res.status(500).json({ error: 'Failed to report sighting tip' });
    }
  }
);
