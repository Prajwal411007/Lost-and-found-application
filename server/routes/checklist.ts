import { Router, Response } from 'express';
import * as z from 'zod';
import { supabaseAdmin, getServerEnvStatus } from '../config/supabase.js';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { strictActionLimiter } from '../middleware/rateLimiter.js';
import { setNoStoreHeaders } from '../utils/cache.js';

export const checklistRouter = Router();

const officialLinkSchema = z.object({
  label: z.string().trim().min(1, 'Link label is required').max(80),
  url: z
    .string()
    .trim()
    .url('Please enter a valid website URL')
    .refine((val) => /^https?:\/\//i.test(val), {
      message: 'Only http:// and https:// URLs are allowed',
    }),
});

const updateChecklistSchema = z.object({
  category_group: z
    .enum(['phones', 'cards_wallets', 'identity_docs', 'keys', 'laptops_bags', 'pets', 'default'])
    .optional(),
  checked_steps: z.array(z.string().trim().min(1).max(64)).max(20),
  official_links: z.array(officialLinkSchema).max(5).optional().default([]),
});

async function verifyLostItemOwnerOrAdmin(itemId: string, userId: string) {
  const { data: item, error: itemErr } = await supabaseAdmin
    .from('items')
    .select('id, user_id, type, category:categories(slug, name)')
    .eq('id', itemId)
    .maybeSingle();

  if (itemErr || !item) {
    return { status: 404 as const, error: 'Item not found' };
  }

  if (item.user_id !== userId) {
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('role')
      .eq('id', userId)
      .maybeSingle();

    if (profile?.role !== 'admin') {
      return {
        status: 403 as const,
        error: 'Forbidden: Only the lost report owner can view or update this checklist',
      };
    }
  }

  if (item.type !== 'lost') {
    return {
      status: 400 as const,
      error: 'Recovery checklist is only applicable to lost item reports',
    };
  }

  return { status: 200 as const, item };
}

// GET /api/items/:id/checklist - Fetch owner's checklist progress (private to owner/admin)
checklistRouter.get('/:id/checklist', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  setNoStoreHeaders(res);
  if (!getServerEnvStatus().configured) {
    return res.json({ checked_steps: [], official_links: [] });
  }

  try {
    const { id } = req.params;
    if (!z.string().uuid().safeParse(id).success) {
      return res.status(400).json({ error: 'Invalid item ID' });
    }

    const access = await verifyLostItemOwnerOrAdmin(id, req.user!.id);
    if (access.status !== 200) {
      return res.status(access.status).json({ error: access.error });
    }

    const { data: progress, error } = await supabaseAdmin
      .from('item_checklist_progress')
      .select('category_group, checked_steps, official_links, updated_at')
      .eq('item_id', id)
      .eq('user_id', access.item.user_id)
      .maybeSingle();

    if (error) {
      // Gracefully return empty if table not yet migrated in SQL Editor
      return res.json({ checked_steps: [], official_links: [] });
    }

    return res.json({
      category_group: progress?.category_group || null,
      checked_steps: progress?.checked_steps || [],
      official_links: Array.isArray(progress?.official_links) ? progress.official_links : [],
      updated_at: progress?.updated_at || null,
    });
  } catch (err: any) {
    console.error('[Checklist GET Error]', err?.message || err);
    return res.status(500).json({ error: 'Failed to load checklist progress' });
  }
});

// PUT /api/items/:id/checklist - Persist owner's checklist ticks & user-added links
checklistRouter.put(
  '/:id/checklist',
  requireAuth,
  strictActionLimiter,
  validateBody(updateChecklistSchema),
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

      const access = await verifyLostItemOwnerOrAdmin(id, req.user!.id);
      if (access.status !== 200) {
        return res.status(access.status).json({ error: access.error });
      }

      const { category_group, checked_steps, official_links } = req.body;
      const uniqueSteps = Array.from(new Set(checked_steps as string[]));

      const { data: saved, error } = await supabaseAdmin
        .from('item_checklist_progress')
        .upsert(
          {
            item_id: id,
            user_id: access.item.user_id,
            category_group: category_group || 'default',
            checked_steps: uniqueSteps,
            official_links: official_links || [],
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'item_id,user_id' }
        )
        .select('category_group, checked_steps, official_links, updated_at')
        .single();

      if (error) {
        console.error('[Checklist PUT Error]', error.code, error.message);
        return res.status(500).json({ error: 'Failed to save checklist progress' });
      }

      return res.json(saved);
    } catch (err: any) {
      console.error('[Checklist PUT Error]', err?.message || err);
      return res.status(500).json({ error: 'Failed to save checklist progress' });
    }
  }
);
