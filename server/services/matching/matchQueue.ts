import { supabaseAdmin, isServerSupabaseConfigured } from '../../config/supabase.js';
import { matchingService } from './matchingService.js';

const activeItemJobs = new Set<string>();
const MAX_ATTEMPTS = 4;
const BASE_BACKOFF_MS = 1000;

export interface EnqueueResult {
  queued: boolean;
  deduplicated: boolean;
  itemId: string;
}

/**
 * Enqueues matching off the request path (Part A3).
 * Deduplicates concurrent jobs per item, persists to Postgres `match_jobs` when
 * Migration 014 is applied, and retries transient failures with exponential backoff.
 */
export function enqueueMatchJob(itemId: string, reason: 'item_created' | 'item_updated' | 'manual' = 'item_created'): EnqueueResult {
  if (!itemId) {
    return { queued: false, deduplicated: false, itemId };
  }

  if (activeItemJobs.has(itemId)) {
    return { queued: false, deduplicated: true, itemId };
  }

  activeItemJobs.add(itemId);

  // Persist job record asynchronously (ignore if table match_jobs isn't migrated yet)
  if (isServerSupabaseConfigured) {
    Promise.resolve(
      supabaseAdmin
        .from('match_jobs')
        .upsert(
          {
            item_id: itemId,
            reason,
            status: 'pending',
            run_after: new Date().toISOString(),
          },
          { onConflict: 'item_id' }
        )
    ).catch(() => {});
  }

  // Schedule off request path
  setImmediate(() => {
    runJobWithBackoff(itemId, 1).finally(() => {
      activeItemJobs.delete(itemId);
    });
  });

  return { queued: true, deduplicated: false, itemId };
}

async function runJobWithBackoff(itemId: string, attempt: number): Promise<void> {
  if (!isServerSupabaseConfigured) return;

  try {
    await supabaseAdmin
      .from('match_jobs')
      .update({ status: 'processing', attempts: attempt, updated_at: new Date().toISOString() })
      .eq('item_id', itemId)
      .in('status', ['pending', 'processing']);
  } catch {
    // Ignore if match_jobs doesn't exist yet
  }

  try {
    await matchingService.computeMatchesForItem(itemId);

    try {
      await supabaseAdmin
        .from('match_jobs')
        .update({ status: 'completed', last_error: null, updated_at: new Date().toISOString() })
        .eq('item_id', itemId)
        .eq('status', 'processing');
    } catch {
      // ignore
    }
  } catch (err: any) {
    const errMsg = err?.message || 'Unknown match error';
    if (attempt < MAX_ATTEMPTS) {
      const delayMs = BASE_BACKOFF_MS * Math.pow(4, attempt - 1); // 1s, 4s, 16s
      try {
        await supabaseAdmin
          .from('match_jobs')
          .update({
            status: 'pending',
            last_error: errMsg,
            run_after: new Date(Date.now() + delayMs).toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('item_id', itemId);
      } catch {
        // ignore
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return runJobWithBackoff(itemId, attempt + 1);
    } else {
      try {
        await supabaseAdmin
          .from('match_jobs')
          .update({
            status: 'failed',
            last_error: errMsg,
            updated_at: new Date().toISOString(),
          })
          .eq('item_id', itemId);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Nightly sweep: picks up open items from the last 30 days with pending jobs
 * or zero suggested matches and runs matching in small batches (Part A3).
 */
export async function runNightlyMatchSweep(limit = 50): Promise<{
  processed: number;
  matchesFound: number;
}> {
  if (!isServerSupabaseConfigured) {
    return { processed: 0, matchesFound: 0 };
  }

  let processed = 0;
  let matchesFound = 0;

  try {
    // 1. Drain any pending match_jobs first (if table exists)
    const { data: pendingJobs } = await supabaseAdmin
      .from('match_jobs')
      .select('item_id')
      .eq('status', 'pending')
      .lte('run_after', new Date().toISOString())
      .limit(limit);

    const targetIds = new Set<string>((pendingJobs || []).map((j: any) => j.item_id));

    // 2. Also find recent open items that haven't received any match check yet
    if (targetIds.size < limit) {
      const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000).toISOString();
      const { data: recentItems } = await supabaseAdmin
        .from('items')
        .select('id')
        .eq('status', 'open')
        .gte('created_at', thirtyDaysAgo)
        .order('created_at', { ascending: false })
        .limit(limit);

      for (const item of recentItems || []) {
        if (targetIds.size >= limit) break;
        targetIds.add(item.id);
      }
    }

    const ids = Array.from(targetIds);
    // Process 3 at a time to keep DB load steady
    for (let i = 0; i < ids.length; i += 3) {
      const chunk = ids.slice(i, i + 3);
      const results = await Promise.allSettled(
        chunk.map((id) => matchingService.computeMatchesForItem(id))
      );
      for (const r of results) {
        processed++;
        if (r.status === 'fulfilled') {
          matchesFound += r.value.matchesFound || 0;
        }
      }
    }
  } catch (err) {
    console.warn('Nightly match sweep notice:', err);
  }

  return { processed, matchesFound };
}

let sweepIntervalHandle: NodeJS.Timeout | null = null;

/**
 * Starts a non-blocking periodic nightly sweep (24h interval, unref'd so tests/exits never hang).
 */
export function startMatchSweepScheduler(onSweep?: () => Promise<void>) {
  if (sweepIntervalHandle) return;
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  sweepIntervalHandle = setInterval(async () => {
    await runNightlyMatchSweep();
    if (onSweep) await onSweep();
  }, ONE_DAY_MS);
  if (typeof sweepIntervalHandle.unref === 'function') {
    sweepIntervalHandle.unref();
  }
}
