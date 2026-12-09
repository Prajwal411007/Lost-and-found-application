import { MatchStrategy } from './MatchStrategy.js';
import { RuleBasedMatchStrategy } from './RuleBasedMatchStrategy.js';
import { MATCH_CONFIG } from './matchingConfig.js';
import { supabaseAdmin, isServerSupabaseConfigured } from '../../config/supabase.js';

const CANDIDATE_COLUMNS =
  'id, user_id, type, title, description, category_id, status, location_country, location_state, location_city, location_landmark, latitude, longitude, date_occurred, primary_image_url, attributes, image_phash, created_at';

class MatchingService {
  private strategy: MatchStrategy;

  constructor(strategy?: MatchStrategy) {
    this.strategy = strategy || new RuleBasedMatchStrategy();
  }

  public setStrategy(strategy: MatchStrategy) {
    this.strategy = strategy;
  }

  public getStrategyName(): string {
    return this.strategy.name;
  }

  /**
   * Fetches up to MATCH_CONFIG.CANDIDATE_LIMIT pre-filtered candidates using an
   * indexed SQL RPC when available, or a single indexed bounding-box + date-window
   * PostgREST query fallback. Never scans the full table in Node.
   */
  private async fetchPreFilteredCandidates(targetItem: any): Promise<any[]> {
    // 1. Try fast Postgres pre-filter RPC (Migration 014)
    try {
      const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('find_match_candidates', {
        p_item_id: targetItem.id,
        p_radius_km: MATCH_CONFIG.BOUNDING_BOX_RADIUS_KM,
        p_days_window: MATCH_CONFIG.DATE_WINDOW_DAYS,
        p_limit: MATCH_CONFIG.CANDIDATE_LIMIT,
      });

      if (!rpcErr && Array.isArray(rpcData)) {
        return rpcData;
      }
    } catch {
      // Fallback gracefully if migration 014 is not yet applied
    }

    // 2. Fallback: Indexed bounding box + date window + same category priority
    const oppositeType = targetItem.type === 'lost' ? 'found' : 'lost';
    const baseDate = targetItem.date_occurred
      ? new Date(targetItem.date_occurred)
      : new Date();
    const minDate = new Date(
      baseDate.getTime() - MATCH_CONFIG.DATE_WINDOW_DAYS * 86400000
    )
      .toISOString()
      .split('T')[0];

    const buildBaseQuery = (useBbox: boolean) => {
      let q = supabaseAdmin
        .from('items')
        .select(CANDIDATE_COLUMNS)
        .eq('type', oppositeType)
        .eq('status', 'open')
        .eq('is_hidden', false)
        .neq('user_id', targetItem.user_id)
        .gte('date_occurred', minDate);

      if (useBbox && targetItem.latitude != null && targetItem.longitude != null) {
        const latDelta = MATCH_CONFIG.BOUNDING_BOX_RADIUS_KM / 111.0;
        const lngDelta =
          MATCH_CONFIG.BOUNDING_BOX_RADIUS_KM /
          Math.max(10, 111.0 * Math.cos((targetItem.latitude * Math.PI) / 180));
        q = q
          .gte('latitude', targetItem.latitude - latDelta)
          .lte('latitude', targetItem.latitude + latDelta)
          .gte('longitude', targetItem.longitude - lngDelta)
          .lte('longitude', targetItem.longitude + lngDelta);
      } else if (targetItem.location_city) {
        q = q.ilike('location_city', targetItem.location_city.trim());
      }

      return q;
    };

    // Prioritize same category first (up to CANDIDATE_LIMIT)
    let candidates: any[] = [];
    const seenIds = new Set<string>();
    const appendUnique = (rows: any[] | null | undefined) => {
      for (const row of rows || []) {
        if (!seenIds.has(row.id) && candidates.length < MATCH_CONFIG.CANDIDATE_LIMIT) {
          seenIds.add(row.id);
          candidates.push(row);
        }
      }
    };

    if (targetItem.category_id) {
      const { data: sameCat } = await buildBaseQuery(true)
        .eq('category_id', targetItem.category_id)
        .order('date_occurred', { ascending: false })
        .limit(MATCH_CONFIG.CANDIDATE_LIMIT);

      appendUnique(sameCat);
    }

    // Also check same-city reports that may lack map coordinates if bounding box had few hits
    if (candidates.length < 15 && targetItem.latitude != null && targetItem.location_city) {
      const { data: cityNoPin } = await buildBaseQuery(false)
        .is('latitude', null)
        .order('date_occurred', { ascending: false })
        .limit(15);
      appendUnique(cityNoPin);
    }

    // Top up with remaining bounding-box / city candidates across categories if fewer than 15 hits
    if (candidates.length < 15) {
      const remaining = MATCH_CONFIG.CANDIDATE_LIMIT - candidates.length;
      let fallbackQ = buildBaseQuery(true)
        .order('date_occurred', { ascending: false })
        .limit(remaining);

      if (targetItem.category_id) {
        fallbackQ = fallbackQ.neq('category_id', targetItem.category_id);
      }

      const { data: nearbyOther } = await fallbackQ;
      appendUnique(nearbyOther);
    }

    return candidates.slice(0, MATCH_CONFIG.CANDIDATE_LIMIT);
  }

  /**
   * Evaluates pre-filtered candidates for an item and batch-persists matches & notifications.
   */
  public async computeMatchesForItem(itemId: string) {
    if (!isServerSupabaseConfigured) {
      console.warn('Cannot compute matches: Supabase server not configured.');
      return { matchesFound: 0, candidatesEvaluated: 0 };
    }

    try {
      // 1. Fetch target item
      const { data: targetItem, error: fetchErr } = await supabaseAdmin
        .from('items')
        .select('*')
        .eq('id', itemId)
        .single();

      if (fetchErr || !targetItem) {
        throw new Error(`Target item not found: ${itemId}`);
      }

      if (targetItem.status !== 'open') {
        return { matchesFound: 0, candidatesEvaluated: 0 };
      }

      // 2. Fetch pre-filtered top 50 candidates via SQL
      const candidates = await this.fetchPreFilteredCandidates(targetItem);
      if (!candidates || candidates.length === 0) {
        return { matchesFound: 0, candidatesEvaluated: 0 };
      }

      // 3. Score candidates synchronously in memory
      const scoredMatches: Array<{
        lostItem: any;
        foundItem: any;
        result: ReturnType<MatchStrategy['computeMatch']>;
      }> = [];

      for (const candidate of candidates) {
        const lostItem = targetItem.type === 'lost' ? targetItem : candidate;
        const foundItem = targetItem.type === 'found' ? targetItem : candidate;

        const matchResult = this.strategy.computeMatch(lostItem, foundItem);
        if (matchResult.totalScore >= MATCH_CONFIG.MIN_SCORE_THRESHOLD) {
          scoredMatches.push({ lostItem, foundItem, result: matchResult });
        }
      }

      if (scoredMatches.length === 0) {
        try {
          await supabaseAdmin
            .from('match_jobs')
            .update({ status: 'completed', last_error: null, updated_at: new Date().toISOString() })
            .eq('item_id', itemId)
            .in('status', ['pending', 'processing']);
        } catch {
          // ignore if match_jobs isn't present
        }
        return { matchesFound: 0, candidatesEvaluated: candidates.length };
      }

      // Rank freshest, highest-scoring matches first
      scoredMatches.sort((a, b) => b.result.totalScore - a.result.totalScore);

      // 4. Single batch upsert for all matches (eliminates N round trips)
      const matchPayloads = scoredMatches.map(({ lostItem, foundItem, result }) => ({
        lost_item_id: lostItem.id,
        found_item_id: foundItem.id,
        score: result.totalScore,
        score_breakdown: result.breakdown,
        status: 'suggested',
        notified: true,
      }));

      const { error: upsertErr } = await supabaseAdmin
        .from('matches')
        .upsert(matchPayloads, { onConflict: 'lost_item_id,found_item_id' });

      if (upsertErr) {
        throw upsertErr;
      }

      // 5. Batch notification dispatch (only notify for matches above threshold, respecting prefs)
      // Cap immediate notifications per run to top 5 highest-confidence pairs to prevent notification spam
      const topToNotify = scoredMatches.slice(0, 5);
      const recipientIds = Array.from(
        new Set(topToNotify.flatMap((m) => [m.lostItem.user_id, m.foundItem.user_id]))
      );

      const { data: prefsRows } = await supabaseAdmin
        .from('notification_preferences')
        .select('user_id, notify_matches, email_notifications')
        .in('user_id', recipientIds);

      const prefMap = new Map<string, any>();
      for (const p of prefsRows || []) {
        prefMap.set(p.user_id, p);
      }

      const notifPayloads: any[] = [];
      for (const { lostItem, foundItem, result } of topToNotify) {
        const lostPref = prefMap.get(lostItem.user_id);
        if (!lostPref || lostPref.notify_matches !== false) {
          notifPayloads.push({
            user_id: lostItem.user_id,
            type: 'match_found',
            title: `Potential ${result.tier} Match Found (${result.totalScore}%)`,
            message: `A found item "${foundItem.title}" matches your lost "${lostItem.title}". [item:${foundItem.id}]`,
            link_url: `/dashboard?tab=matches&foundItem=${foundItem.id}`,
            read: false,
          });
        }

        const foundPref = prefMap.get(foundItem.user_id);
        if (!foundPref || foundPref.notify_matches !== false) {
          notifPayloads.push({
            user_id: foundItem.user_id,
            type: 'match_found',
            title: `Potential Owner Identified (${result.tier} Match)`,
            message: `Your found item "${foundItem.title}" may belong to someone looking for "${lostItem.title}". [item:${lostItem.id}]`,
            link_url: `/dashboard?tab=matches&lostItem=${lostItem.id}`,
            read: false,
          });
        }
      }

      if (notifPayloads.length > 0) {
        await supabaseAdmin.from('notifications').insert(notifPayloads);
      }

      // Optional email dispatch strictly async when provider is configured
      if (process.env.RESEND_API_KEY) {
        this.dispatchOptionalMatchEmails(topToNotify, prefMap).catch(() => {});
      }

      try {
        await supabaseAdmin
          .from('match_jobs')
          .update({ status: 'completed', last_error: null, updated_at: new Date().toISOString() })
          .eq('item_id', itemId)
          .in('status', ['pending', 'processing']);
      } catch {
        // ignore if match_jobs isn't present
      }

      return {
        matchesFound: scoredMatches.length,
        candidatesEvaluated: candidates.length,
      };
    } catch (error) {
      console.error('Error during match computation:', error);
      throw error;
    }
  }

  private async dispatchOptionalMatchEmails(
    matches: Array<{ lostItem: any; foundItem: any; result: any }>,
    prefMap: Map<string, any>
  ) {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) return;

    const emailUsers = Array.from(prefMap.entries())
      .filter(([, p]) => p?.email_notifications && p?.notify_matches !== false)
      .map(([uid]) => uid);

    if (emailUsers.length === 0) return;

    const { data: profiles } = await supabaseAdmin
      .from('profiles')
      .select('id, email')
      .in('id', emailUsers);

    const emailById = new Map((profiles || []).map((p: any) => [p.id, p.email]));
    for (const { lostItem, foundItem, result } of matches.slice(0, 3)) {
      const recipientEmail = emailById.get(lostItem.user_id);
      if (!recipientEmail) continue;
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: process.env.RESEND_FROM_EMAIL || 'notifications@lostandfound.local',
          to: recipientEmail,
          subject: `[FindIt] Potential ${result.tier} Match Found (${result.totalScore}%)`,
          text: `A found item "${foundItem.title}" matches your lost "${lostItem.title}". View your matches at ${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard?tab=matches`,
        }),
      }).catch(() => {});
    }
  }
}

export const matchingService = new MatchingService();
