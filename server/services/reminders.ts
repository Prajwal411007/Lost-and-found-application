import { supabaseAdmin, isServerSupabaseConfigured } from '../config/supabase.js';

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const MAX_REMINDERS_PER_CLAIM = 2;

/**
 * Sends gentle in-app reminders (max 2 per claim/handover) when a pending claim
 * or approved handover has been waiting for more than 24 hours (Part B2).
 */
export async function sendGentleReminders(): Promise<{ remindersSent: number }> {
  if (!isServerSupabaseConfigured) return { remindersSent: 0 };

  let remindersSent = 0;
  try {
    const cutoffIso = new Date(Date.now() - TWENTY_FOUR_HOURS_MS).toISOString();

    const { data: waitingClaims, error } = await supabaseAdmin
      .from('claims')
      .select('id, item_id, claimant_id, status, finder_confirmed_handover, claimant_confirmed_handover, reminder_count, last_reminder_at, updated_at, item:items(user_id, title)')
      .in('status', ['pending', 'approved', 'handover_pending'])
      .lt('updated_at', cutoffIso)
      .lt('reminder_count', MAX_REMINDERS_PER_CLAIM)
      .limit(50);

    if (error || !waitingClaims || waitingClaims.length === 0) {
      return { remindersSent: 0 };
    }

    const notifsToInsert: any[] = [];
    const claimIdsToBump: Array<{ id: string; nextCount: number }> = [];

    for (const c of waitingClaims as any[]) {
      // Ensure at least 24h passed since the last reminder as well
      if (c.last_reminder_at && Date.now() - new Date(c.last_reminder_at).getTime() < TWENTY_FOUR_HOURS_MS) {
        continue;
      }

      const itemTitle = c.item?.title || 'Reported Item';
      const finderId = c.item?.user_id;

      if (c.status === 'pending' && finderId) {
        notifsToInsert.push({
          user_id: finderId,
          type: 'claim_received',
          title: 'Gentle Reminder: Claim Waiting for Review',
          message: `An ownership claim for "${itemTitle}" has been waiting over 24 hours. Please review and respond.`,
          link_url: '/dashboard?tab=claims',
          read: false,
        });
      } else if (c.status === 'approved' || c.status === 'handover_pending') {
        if (!c.finder_confirmed_handover && finderId) {
          notifsToInsert.push({
            user_id: finderId,
            type: 'claim_decision',
            title: 'Gentle Reminder: Confirm Handover',
            message: `Handover for "${itemTitle}" is waiting for your confirmation.`,
            link_url: `/items/${c.item_id}`,
            read: false,
          });
        }
        if (!c.claimant_confirmed_handover) {
          notifsToInsert.push({
            user_id: c.claimant_id,
            type: 'claim_decision',
            title: 'Gentle Reminder: Confirm Handover',
            message: `Your approved handover for "${itemTitle}" is waiting for your confirmation.`,
            link_url: `/items/${c.item_id}`,
            read: false,
          });
        }
      }

      claimIdsToBump.push({ id: c.id, nextCount: (c.reminder_count || 0) + 1 });
    }

    if (notifsToInsert.length > 0) {
      await supabaseAdmin.from('notifications').insert(notifsToInsert);
      remindersSent = notifsToInsert.length;
    }

    const nowIso = new Date().toISOString();
    for (const upd of claimIdsToBump) {
      await supabaseAdmin
        .from('claims')
        .update({ reminder_count: upd.nextCount, last_reminder_at: nowIso })
        .eq('id', upd.id);
    }
  } catch (err) {
    // Gracefully skip if reminder_count columns aren't migrated yet
    console.warn('Gentle reminder sweep notice:', (err as any)?.message || err);
  }

  return { remindersSent };
}
