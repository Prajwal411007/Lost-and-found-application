import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { supabaseAdmin, isServerSupabaseConfigured } from '../config/supabase.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/admin.js';
import { matchingService } from '../services/matching/matchingService.js';
import { enqueueMatchJob, runNightlyMatchSweep } from '../services/matching/matchQueue.js';
import { sendGentleReminders } from '../services/reminders.js';
import { setNoStoreHeaders } from '../utils/cache.js';

export const matchesRouter = Router();

const uuidSchema = z.string().uuid();

// POST /api/matches/compute/:itemId - Manual "Find matches now" or async trigger
matchesRouter.post('/compute/:itemId', async (req: Request, res: Response) => {
  setNoStoreHeaders(res);
  try {
    const { itemId } = req.params;
    if (!uuidSchema.safeParse(itemId).success) {
      return res.status(400).json({ error: 'Invalid item ID format' });
    }

    // Serverless environments terminate background tasks once response ends, so run inline on Vercel
    const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
    const isAsync = !isServerless && (req.query.async === 'true' || req.body?.async === true);

    if (isAsync) {
      const queued = enqueueMatchJob(itemId, 'manual');
      return res.status(202).json({ success: true, ...queued });
    }

    const result = await matchingService.computeMatchesForItem(itemId);
    return res.json({ success: true, ...result });
  } catch (err: any) {
    const status = err?.message?.includes('not found') ? 404 : 500;
    return res.status(status).json({ error: err.message || 'Failed to compute matches' });
  }
});

// POST /api/matches/sweep - Nightly catch-up sweep + gentle 24h reminders (Admin only)
matchesRouter.post('/sweep', requireAuth, requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
  setNoStoreHeaders(res);
  try {
    const [sweepResult, reminderResult] = await Promise.all([
      runNightlyMatchSweep(),
      sendGentleReminders(),
    ]);
    return res.json({ success: true, ...sweepResult, ...reminderResult });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to run sweep' });
  }
});

// GET /api/matches - Get matches for authenticated user (private, never cached, ranked by recency & proximity)
matchesRouter.get('/', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  setNoStoreHeaders(res);
  if (!isServerSupabaseConfigured) {
    return res.json({ matches: [] });
  }

  try {
    const userId = req.user!.id;

    // Fetch user's item IDs (recent 50) so we only retrieve relevant matches cleanly
    const { data: ownItems, error: itemsErr } = await supabaseAdmin
      .from('items')
      .select('id, status')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (itemsErr) throw itemsErr;

    const ownIds = (ownItems || []).map((i: any) => i.id);
    if (ownIds.length === 0) {
      return res.json({ matches: [] });
    }

    // Drain up to 3 pending background match_jobs for the caller's open items so
    // newly reported lost/found pairs show immediately even after serverless/offline creates
    const openIds = (ownItems || []).filter((i: any) => i.status === 'open').map((i: any) => i.id);
    if (openIds.length > 0) {
      try {
        const { data: pendingJobs } = await supabaseAdmin
          .from('match_jobs')
          .select('item_id')
          .in('item_id', openIds)
          .eq('status', 'pending')
          .limit(3);

        if (pendingJobs && pendingJobs.length > 0) {
          await Promise.allSettled(
            pendingJobs.map((j: any) => matchingService.computeMatchesForItem(j.item_id))
          );
        }
      } catch {
        // Ignore if match_jobs table does not exist yet
      }
    }

    const matchSelect = `
      *,
      lost_item:items!matches_lost_item_id_fkey(*, category:categories(*)),
      found_item:items!matches_found_item_id_fkey(*, category:categories(*))
    `;

    // Query lost_item_id and found_item_id separately to avoid long .or(...) PostgREST URL limits
    const [lostSideRes, foundSideRes] = await Promise.all([
      supabaseAdmin
        .from('matches')
        .select(matchSelect)
        .in('lost_item_id', ownIds)
        .neq('status', 'dismissed')
        .order('score', { ascending: false })
        .limit(100),
      supabaseAdmin
        .from('matches')
        .select(matchSelect)
        .in('found_item_id', ownIds)
        .neq('status', 'dismissed')
        .order('score', { ascending: false })
        .limit(100),
    ]);

    if (lostSideRes.error) throw lostSideRes.error;
    if (foundSideRes.error) throw foundSideRes.error;

    const mergedMap = new Map<string, any>();
    for (const row of [...(lostSideRes.data || []), ...(foundSideRes.data || [])]) {
      mergedMap.set(row.id, row);
    }

    // Boost ranking by recency and proximity (Part B3)
    const nowMs = Date.now();
    const ranked = Array.from(mergedMap.values()).sort((a: any, b: any) => {
      const aDistScore = a.score_breakdown?.distance?.score || 0;
      const bDistScore = b.score_breakdown?.distance?.score || 0;
      const aHoursOld = Math.max(1, (nowMs - new Date(a.created_at).getTime()) / 3600000);
      const bHoursOld = Math.max(1, (nowMs - new Date(b.created_at).getTime()) / 3600000);
      const aBoost = (aDistScore >= 0.8 ? 4 : 0) + (aHoursOld <= 48 ? 3 : 0);
      const bBoost = (bDistScore >= 0.8 ? 4 : 0) + (bHoursOld <= 48 ? 3 : 0);
      return (b.score + bBoost) - (a.score + aBoost);
    });

    return res.json({ matches: ranked });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to fetch matches' });
  }
});

// PATCH /api/matches/:id/dismiss - Dismiss a match suggestion (owner or admin only)
matchesRouter.patch('/:id/dismiss', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  setNoStoreHeaders(res);
  try {
    const { id } = req.params;
    if (!uuidSchema.safeParse(id).success) {
      return res.status(400).json({ error: 'Invalid match ID format' });
    }

    const { data: matchRow, error: fetchErr } = await supabaseAdmin
      .from('matches')
      .select(`
        id,
        lost_item:items!matches_lost_item_id_fkey(user_id),
        found_item:items!matches_found_item_id_fkey(user_id)
      `)
      .eq('id', id)
      .single();

    if (fetchErr || !matchRow) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const callerId = req.user!.id;
    const lostOwner = (matchRow as any).lost_item?.user_id;
    const foundOwner = (matchRow as any).found_item?.user_id;

    if (lostOwner !== callerId && foundOwner !== callerId) {
      const { data: prof } = await supabaseAdmin
        .from('profiles')
        .select('role')
        .eq('id', callerId)
        .single();
      if (prof?.role !== 'admin') {
        return res.status(403).json({ error: 'Forbidden: Only participants can dismiss this match' });
      }
    }

    const { error } = await supabaseAdmin
      .from('matches')
      .update({ status: 'dismissed' })
      .eq('id', id);

    if (error) throw error;
    return res.json({ success: true, message: 'Match dismissed' });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Failed to dismiss match' });
  }
});
