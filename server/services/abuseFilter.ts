import { supabaseAdmin, isServerSupabaseConfigured } from '../config/supabase.js';

export interface BlockedTerm {
  id: string;
  term: string;
  language: 'en' | 'kn' | 'hi' | 'all';
  is_regex: boolean;
  severity: 'low' | 'medium' | 'high';
  notes?: string | null;
}

export interface AbuseScreenResult {
  flagged: boolean;
  matches: BlockedTerm[];
  summary: string | null;
}

let cachedTerms: BlockedTerm[] | null = null;
let cacheExpiresAt = 0;
const CACHE_TTL_MS = 60 * 1000;

export function invalidateBlockedTermsCache() {
  cachedTerms = null;
  cacheExpiresAt = 0;
}

export async function getActiveBlockedTerms(): Promise<BlockedTerm[]> {
  if (cachedTerms && Date.now() < cacheExpiresAt) {
    return cachedTerms;
  }

  if (!isServerSupabaseConfigured) {
    return [];
  }

  try {
    const { data, error } = await supabaseAdmin
      .from('blocked_terms')
      .select('id, term, language, is_regex, severity, notes')
      .order('created_at', { ascending: false });

    if (error || !data) {
      return [];
    }

    cachedTerms = data as BlockedTerm[];
    cacheExpiresAt = Date.now() + CACHE_TTL_MS;
    return cachedTerms;
  } catch {
    return [];
  }
}

export function isSafeRegexPattern(pattern: string): boolean {
  if (!pattern || pattern.length > 120) return false;
  // Guard against catastrophic nested quantifiers
  if (/\([^)]*[+*][^)]*\)[+*]/.test(pattern)) return false;
  try {
    new RegExp(pattern, 'iu');
    return true;
  } catch {
    return false;
  }
}

export function matchBlockedTerms(text: string, terms: BlockedTerm[]): AbuseScreenResult {
  if (!text || terms.length === 0) {
    return { flagged: false, matches: [], summary: null };
  }

  const normalizedText = text.normalize('NFC').toLowerCase();
  const matches: BlockedTerm[] = [];

  for (const entry of terms) {
    const rawTerm = (entry.term || '').trim();
    if (!rawTerm) continue;

    let hit = false;
    if (entry.is_regex) {
      if (isSafeRegexPattern(rawTerm)) {
        try {
          const rx = new RegExp(rawTerm, 'iu');
          hit = rx.test(text);
        } catch {
          hit = false;
        }
      }
    } else {
      const normalizedTerm = rawTerm.normalize('NFC').toLowerCase();
      hit = normalizedText.includes(normalizedTerm);
    }

    if (hit) {
      matches.push(entry);
    }
  }

  if (matches.length === 0) {
    return { flagged: false, matches: [], summary: null };
  }

  const summary = `Matched ${matches.length} configured abuse filter(s): ${matches
    .map((m) => `${m.term} [${m.language}]`)
    .join(', ')}`.slice(0, 300);

  return { flagged: true, matches, summary };
}

function highestSeverity(matches: BlockedTerm[]): 'low' | 'medium' | 'high' {
  if (matches.some((m) => m.severity === 'high')) return 'high';
  if (matches.some((m) => m.severity === 'medium')) return 'medium';
  return 'low';
}

/**
 * Screens a listing against blocked terms in en/kn/hi.
 * Flags the listing and adds a moderation queue entry rather than silently deleting it.
 */
export async function screenListingForAbuse(params: {
  itemId: string;
  userId: string;
  title: string;
  description: string;
}): Promise<AbuseScreenResult> {
  const terms = await getActiveBlockedTerms();
  const result = matchBlockedTerms(`${params.title} ${params.description}`, terms);

  if (!result.flagged || !isServerSupabaseConfigured) {
    return result;
  }

  const severity = highestSeverity(result.matches);

  try {
    await supabaseAdmin
      .from('items')
      .update({
        moderation_flagged: true,
        moderation_flag_reason: result.summary,
      })
      .eq('id', params.itemId);
  } catch {
    // Graceful if column not yet migrated
  }

  try {
    await supabaseAdmin.from('user_flags').insert({
      user_id: params.userId,
      flag_type: 'abuse_filter_listing',
      severity,
      reason: result.summary || 'Blocked term detected in listing',
      status: 'pending',
      metadata: {
        item_id: params.itemId,
        languages: [...new Set(result.matches.map((m) => m.language))],
      },
    });
  } catch {
    // Do not block listing flow on auxiliary flag write
  }

  return result;
}

/**
 * Screens a chat message against blocked terms in en/kn/hi.
 * Flags the message for moderator review instead of silently deleting it.
 */
export async function screenMessageForAbuse(params: {
  messageId: string;
  conversationId: string;
  senderId: string;
  content: string;
}): Promise<AbuseScreenResult> {
  const terms = await getActiveBlockedTerms();
  const result = matchBlockedTerms(params.content, terms);

  if (!result.flagged || !isServerSupabaseConfigured) {
    return result;
  }

  const severity = highestSeverity(result.matches);

  try {
    await supabaseAdmin
      .from('messages')
      .update({
        moderation_flagged: true,
        moderation_flag_reason: result.summary,
      })
      .eq('id', params.messageId);
  } catch {
    // Graceful if column not yet migrated
  }

  try {
    await supabaseAdmin.from('user_flags').insert({
      user_id: params.senderId,
      flag_type: 'abuse_filter_message',
      severity,
      reason: result.summary || 'Blocked term detected in message',
      status: 'pending',
      metadata: {
        message_id: params.messageId,
        conversation_id: params.conversationId,
        languages: [...new Set(result.matches.map((m) => m.language))],
      },
    });
  } catch {
    // Do not block messaging flow on auxiliary flag write
  }

  return result;
}
