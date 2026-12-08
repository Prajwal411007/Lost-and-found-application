import { Router, Request, Response } from 'express';
import { supabaseAdmin, isServerSupabaseConfigured } from '../config/supabase.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/admin.js';
import { matchingService } from '../services/matching/matchingService.js';
import { enqueueMatchJob, runNightlyMatchSweep } from '../services/matching/matchQueue.js';
import { sendGentleReminders } from '../services/reminders.js';
import { setNoStoreHeaders } from '../utils/cache.js';

export const matchesRouter = Router();

// POST /api/matches/compute/:itemId - Manual "Find matches now" or async trigger
matchesRouter.post('/compute/:itemId', async (req: Request, res: Response) => {
  setNoStoreHeaders(res);
  try {
    const { itemId } = req.params;
    const isAsync = req.query.async === 'true' || req.body?.async === true;

    if (isAsync) {
      const queued = enqueueMatchJob(itemId, 'manual');
      return res.status(202).json({ success: true, ...queued });
    }

    const result = await matchingService.computeMatchesForItem(itemId);
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to compute matches' });
  }
});

// POST /api/matches/sweep - Nightly catch-up sweep + gentle 24h reminders (Admin only)
matchesRouter.post('/sweep', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  setNoStoreHeaders(res);
  try {
    const [sweepResult, reminderResult] = await Promise.all([
      runNightlyMatchSweep(),
      sendGentleReminders(),
    ]);
    res.json({ success: true, ...sweepResult, ...reminderResult });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to run sweep' });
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

    // Fetch user's item IDs first so we only retrieve relevant matches
    const { data: ownItems } = await supabaseAdmin
      .from('items')
      .select('id')
      .eq('user_id', userId);

    const ownIds = (ownItems || []).map((i: any) => i.id);
    if (ownIds.length === 0) {
      return res.json({ matches: [] });
    }

    const idList = ownIds.join(',');
    const { data: matches, error } = await supabaseAdmin
      .from('matches')
      .select(`
        *,
        lost_item:items!matches_lost_item_id_fkey(*, category:categories(*)),
        found_item:items!matches_found_item_id_fkey(*, category:categories(*))
      `)
      .or(`lost_item_id.in.(${idList}),found_item_id.in.(${idList})`)
      .neq('status', 'dismissed')
      .order('score', { ascending: false })
      .limit(100);

    if (error) throw error;

    // Boost ranking by recency and proximity (Part B3)
    const nowMs = Date.now();
    const ranked = (matches || []).sort((a: any, b: any) => {
      const aDistScore = a.score_breakdown?.distance?.score || 0;
      const bDistScore = b.score_breakdown?.distance?.score || 0;
      const aHoursOld = Math.max(1, (nowMs - new Date(a.created_at).getTime()) / 3600000);
      const bHoursOld = Math.max(1, (nowMs - new Date(b.created_at).getTime()) / 3600000);
      const aBoost = (aDistScore >= 0.8 ? 4 : 0) + (aHoursOld <= 48 ? 3 : 0);
      const bBoost = (bDistScore >= 0.8 ? 4 : 0) + (bHoursOld <= 48 ? 3 : 0);
      return (b.score + bBoost) - (a.score + aBoost);
    });

    res.json({ matches: ranked });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch matches' });
  }
});

// PATCH /api/matches/:id/dismiss - Dismiss a match suggestion
matchesRouter.patch('/:id/dismiss', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  setNoStoreHeaders(res);
  try {
    const { id } = req.params;
    const { error } = await supabaseAdmin
      .from('matches')
      .update({ status: 'dismissed' })
      .eq('id', id);

    if (error) throw error;
    res.json({ success: true, message: 'Match dismissed' });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to dismiss match' });
  }
});

