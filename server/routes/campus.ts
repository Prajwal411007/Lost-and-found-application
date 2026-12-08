import { Router, Request, Response } from 'express';
import { supabaseAdmin, isServerSupabaseConfigured } from '../config/supabase.js';
import { sendPublicCachedJson } from '../utils/cache.js';

export const campusRouter = Router();

const CAMPUS_TTL_MS = 15 * 60 * 1000; // 15 minutes

// GET /api/campus/places - List all campus places (cached in memory + HTTP Cache-Control/ETag)
campusRouter.get('/places', async (req: Request, res: Response) => {
  if (!isServerSupabaseConfigured) {
    return res.json({ places: [] });
  }

  try {
    return await sendPublicCachedJson(req, res, {
      cacheKey: 'campus:places',
      ttlMs: CAMPUS_TTL_MS,
      maxAgeSeconds: 900,
      swrSeconds: 1800,
      fetcher: async () => {
        const { data: places, error } = await supabaseAdmin
          .from('campus_places')
          .select('*')
          .order('name');
        if (error) throw error;
        return { places: places || [] };
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch campus places' });
  }
});

// GET /api/campus/places/:id/buildings - List buildings for a campus (cached)
campusRouter.get('/places/:id/buildings', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    return await sendPublicCachedJson(req, res, {
      cacheKey: `campus:buildings:${id}`,
      ttlMs: CAMPUS_TTL_MS,
      maxAgeSeconds: 900,
      swrSeconds: 1800,
      fetcher: async () => {
        const { data: buildings, error } = await supabaseAdmin
          .from('campus_buildings')
          .select('*')
          .eq('campus_id', id)
          .order('name');
        if (error) throw error;
        return { buildings: buildings || [] };
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch campus buildings' });
  }
});

