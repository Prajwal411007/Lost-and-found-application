export type ChecklistCategoryGroup =
  | 'phones'
  | 'cards_wallets'
  | 'identity_docs'
  | 'keys'
  | 'laptops_bags'
  | 'pets'
  | 'default';

export interface ChecklistDefinition {
  group: ChecklistCategoryGroup;
  stepIds: string[];
}

export interface OfficialChecklistLink {
  label: string;
  url: string;
}

const CHECKLIST_STEPS: Record<ChecklistCategoryGroup, string[]> = {
  phones: [
    'block_sim',
    'device_finder',
    'note_imei',
    'change_passwords',
    'check_desks',
  ],
  cards_wallets: [
    'block_cards',
    'check_transactions',
    'check_desks',
    'note_ids_inside',
  ],
  identity_docs: [
    'report_authority',
    'apply_duplicate',
    'check_desks',
    'watch_matches',
  ],
  keys: [
    'change_locks_if_address',
    'check_desks',
    'retrace_route',
  ],
  laptops_bags: [
    'change_passwords',
    'remote_lock',
    'note_serial',
    'check_desks',
  ],
  pets: [
    'contact_shelters',
    'post_nearby_alert',
    'check_microchip',
    'search_neighborhood',
  ],
  default: [
    'retrace_route',
    'check_desks',
    'watch_matches',
  ],
};

/**
 * Resolves a category slug or name into its category-specific "What to do next" group.
 */
export function resolveChecklistGroup(categorySlugOrName?: string | null): ChecklistCategoryGroup {
  const value = (categorySlugOrName || '').toLowerCase();
  if (!value) return 'default';

  if (/phone|electronics|audio|headphone|mobile|cell/.test(value)) {
    return 'phones';
  }
  if (/wallet|purse|card/.test(value) && !/id-card|college-items-id-cards/.test(value)) {
    return 'cards_wallets';
  }
  if (/document|passport|id-card|college-items-id-cards|license/.test(value)) {
    return 'identity_docs';
  }
  if (/\bkey/.test(value)) {
    return 'keys';
  }
  if (/laptop|tablet|bag|luggage|backpack/.test(value)) {
    return 'laptops_bags';
  }
  if (/pet|dog|cat|animal/.test(value)) {
    return 'pets';
  }
  return 'default';
}

export function getChecklistForCategory(categorySlugOrName?: string | null): ChecklistDefinition {
  const group = resolveChecklistGroup(categorySlugOrName);
  return {
    group,
    stepIds: CHECKLIST_STEPS[group],
  };
}
