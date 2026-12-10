import { Router, Response } from 'express';
import * as z from 'zod';
import { supabaseAdmin, getServerEnvStatus } from '../config/supabase.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { strictActionLimiter } from '../middleware/rateLimiter.js';
import { redactSensitiveData } from '../services/redaction.js';
import { setNoStoreHeaders } from '../utils/cache.js';

export const draftsRouter = Router();

const reportTypeSchema = z.enum(['lost', 'found']);

const upsertDraftSchema = z.object({
  payload: z.object({
    title: z.string().max(120).optional(),
    description: z.string().max(4000).optional(),
    categoryId: z.string().max(80).optional(),
    dateOccurred: z.string().max(32).optional(),
    locationCountry: z.string().max(120).optional(),
    locationState: z.string().max(120).optional(),
    locationCity: z.string().max(120).optional(),
    locationLandmark: z.string().max(180).optional(),
    color: z.string().max(80).optional(),
    brand: z.string().max(80).optional(),
    model: z.string().max(80).optional(),
    distinguishingMarks: z.string().max(300).optional(),
    secretQuestion: z.string().max(240).optional(),
    selectedCoords: z
      .object({
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
      })
      .nullable()
      .optional(),
    smartFieldValues: z.record(z.string().max(200)).optional(),
  }),
});

let lastDraftCleanupAt = 0;

export async function purgeExpiredDrafts(): Promise<void> {
  const cutoffIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  try {
    await supabaseAdmin.from('report_drafts').delete().lt('updated_at', cutoffIso);
  } catch {
    // Graceful no-op if migration pending
  }
}

function triggerThrottledDraftCleanup() {
  const now = Date.now();
  if (now - lastDraftCleanupAt > 60 * 60 * 1000) {
    lastDraftCleanupAt = now;
    purgeExpiredDrafts().catch(() => {});
  }
}

function sanitizeDraftPayload(raw: Record<string, any>): Record<string, any> {
  const safe = { ...raw };
  if (typeof safe.title === 'string') safe.title = redactSensitiveData(safe.title);
  if (typeof safe.description === 'string') safe.description = redactSensitiveData(safe.description);
  if (typeof safe.distinguishingMarks === 'string') {
    safe.distinguishingMarks = redactSensitiveData(safe.distinguishingMarks);
  }
  return safe;
}

// GET /api/drafts - Fetch caller's own active drafts (expires after 30 days)
draftsRouter.get('/', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  setNoStoreHeaders(res);
  if (!getServerEnvStatus().configured) {
    return res.json({ drafts: [] });
  }
  triggerThrottledDraftCleanup();

  try {
    const userId = req.user!.id;
    const cutoffIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const { data, error } = await supabaseAdmin
      .from('report_drafts')
      .select('id, user_id, report_type, payload, created_at, updated_at')
      .eq('user_id', userId)
      .gte('updated_at', cutoffIso)
      .order('updated_at', { ascending: false });

    if (error) {
      return res.json({ drafts: [] });
    }

    return res.json({ drafts: data || [] });
  } catch (err: any) {
    console.error('[Drafts GET Error]', err?.message || err);
    return res.status(500).json({ error: 'Failed to load drafts' });
  }
});

// PUT /api/drafts/:reportType - Autosave user's own draft for lost or found report
draftsRouter.put(
  '/:reportType',
  requireAuth,
  strictActionLimiter,
  validateBody(upsertDraftSchema),
  async (req: AuthenticatedRequest, res: Response) => {
    setNoStoreHeaders(res);
    if (!getServerEnvStatus().configured) {
      return res.status(503).json({ error: 'Database service unavailable' });
    }

    const typeParsed = reportTypeSchema.safeParse(req.params.reportType);
    if (!typeParsed.success) {
      return res.status(400).json({ error: 'Invalid report type. Expected lost or found.' });
    }

    try {
      const userId = req.user!.id;
      const reportType = typeParsed.data;
      const safePayload = sanitizeDraftPayload(req.body.payload || {});
      const nowIso = new Date().toISOString();

      const { data: saved, error } = await supabaseAdmin
        .from('report_drafts')
        .upsert(
          {
            user_id: userId,
            report_type: reportType,
            payload: safePayload,
            updated_at: nowIso,
          },
          { onConflict: 'user_id,report_type' }
        )
        .select('id, report_type, payload, updated_at')
        .single();

      if (error) {
        if (/report_drafts|does not exist|schema cache/i.test(error.message || '')) {
          return res.json({ draft: null, savedAt: nowIso, warning: 'migration_pending' });
        }
        console.error('[Drafts PUT Error]', error.code, error.message);
        return res.status(500).json({ error: 'Failed to save draft' });
      }

      return res.json({ draft: saved, savedAt: saved?.updated_at || nowIso });
    } catch (err: any) {
      console.error('[Drafts PUT Error]', err?.message || err);
      return res.status(500).json({ error: 'Failed to save draft' });
    }
  }
);

// DELETE /api/drafts/:reportType - Delete caller's own draft by report type
draftsRouter.delete(
  '/:reportType',
  requireAuth,
  strictActionLimiter,
  async (req: AuthenticatedRequest, res: Response) => {
    setNoStoreHeaders(res);
    if (!getServerEnvStatus().configured) {
      return res.status(503).json({ error: 'Database service unavailable' });
    }

    const typeParsed = reportTypeSchema.safeParse(req.params.reportType);
    if (!typeParsed.success) {
      return res.status(400).json({ error: 'Invalid report type. Expected lost or found.' });
    }

    try {
      const userId = req.user!.id;
      const { error } = await supabaseAdmin
        .from('report_drafts')
        .delete()
        .eq('user_id', userId)
        .eq('report_type', typeParsed.data);

      if (error) {
        if (/report_drafts|does not exist|schema cache/i.test(error.message || '')) {
          return res.json({ success: true, warning: 'migration_pending' });
        }
        return res.status(500).json({ error: 'Failed to delete draft' });
      }

      return res.json({ success: true });
    } catch (err: any) {
      console.error('[Drafts DELETE Error]', err?.message || err);
      return res.status(500).json({ error: 'Failed to delete draft' });
    }
  }
);
