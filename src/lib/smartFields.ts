export type SmartFieldGroup =
  | 'phones'
  | 'laptops'
  | 'bags'
  | 'keys'
  | 'pets'
  | 'documents'
  | 'default';

export interface SmartFieldDefinition {
  key: string;
  inputType: 'text' | 'number';
  isPrivate?: boolean;
  placeholderKey: string;
}

export const PRIVATE_SMART_FIELD_KEYS = new Set<string>([
  'serial_or_imei',
  'serial_number',
  'imei',
  'lock_screen',
  'contents',
  'microchip_id',
  'card_last4',
]);

const GROUP_FIELDS: Record<SmartFieldGroup, SmartFieldDefinition[]> = {
  phones: [
    { key: 'brand', inputType: 'text', placeholderKey: 'smart_fields.placeholders.phone_brand' },
    { key: 'model', inputType: 'text', placeholderKey: 'smart_fields.placeholders.phone_model' },
    { key: 'color', inputType: 'text', placeholderKey: 'smart_fields.placeholders.color' },
    { key: 'case_description', inputType: 'text', placeholderKey: 'smart_fields.placeholders.case_description' },
    { key: 'lock_screen', inputType: 'text', isPrivate: true, placeholderKey: 'smart_fields.placeholders.lock_screen' },
    { key: 'serial_or_imei', inputType: 'text', isPrivate: true, placeholderKey: 'smart_fields.placeholders.serial_imei' },
  ],
  laptops: [
    { key: 'brand', inputType: 'text', placeholderKey: 'smart_fields.placeholders.laptop_brand' },
    { key: 'model', inputType: 'text', placeholderKey: 'smart_fields.placeholders.laptop_model' },
    { key: 'color', inputType: 'text', placeholderKey: 'smart_fields.placeholders.color' },
    { key: 'case_description', inputType: 'text', placeholderKey: 'smart_fields.placeholders.sleeve_case' },
    { key: 'serial_or_imei', inputType: 'text', isPrivate: true, placeholderKey: 'smart_fields.placeholders.serial_number' },
  ],
  bags: [
    { key: 'brand', inputType: 'text', placeholderKey: 'smart_fields.placeholders.bag_brand' },
    { key: 'color', inputType: 'text', placeholderKey: 'smart_fields.placeholders.color' },
    { key: 'size', inputType: 'text', placeholderKey: 'smart_fields.placeholders.bag_size' },
    { key: 'material', inputType: 'text', placeholderKey: 'smart_fields.placeholders.material' },
    { key: 'contents', inputType: 'text', isPrivate: true, placeholderKey: 'smart_fields.placeholders.bag_contents' },
  ],
  keys: [
    { key: 'keychain_type', inputType: 'text', placeholderKey: 'smart_fields.placeholders.keychain_type' },
    { key: 'key_count', inputType: 'number', placeholderKey: 'smart_fields.placeholders.key_count' },
    { key: 'brand', inputType: 'text', placeholderKey: 'smart_fields.placeholders.key_brand' },
    { key: 'color', inputType: 'text', placeholderKey: 'smart_fields.placeholders.color' },
  ],
  pets: [
    { key: 'species', inputType: 'text', placeholderKey: 'smart_fields.placeholders.species' },
    { key: 'breed', inputType: 'text', placeholderKey: 'smart_fields.placeholders.breed' },
    { key: 'color', inputType: 'text', placeholderKey: 'smart_fields.placeholders.pet_color' },
    { key: 'collar', inputType: 'text', placeholderKey: 'smart_fields.placeholders.collar' },
    { key: 'microchip_id', inputType: 'text', isPrivate: true, placeholderKey: 'smart_fields.placeholders.microchip' },
  ],
  documents: [
    { key: 'document_type', inputType: 'text', placeholderKey: 'smart_fields.placeholders.document_type' },
    { key: 'issuing_org', inputType: 'text', placeholderKey: 'smart_fields.placeholders.issuing_org' },
    { key: 'color', inputType: 'text', placeholderKey: 'smart_fields.placeholders.cover_color' },
    { key: 'serial_or_imei', inputType: 'text', isPrivate: true, placeholderKey: 'smart_fields.placeholders.doc_serial_private' },
  ],
  default: [
    { key: 'brand', inputType: 'text', placeholderKey: 'smart_fields.placeholders.bag_brand' },
    { key: 'color', inputType: 'text', placeholderKey: 'smart_fields.placeholders.color' },
    { key: 'material', inputType: 'text', placeholderKey: 'smart_fields.placeholders.material' },
  ],
};

export function resolveSmartFieldGroup(slugOrName?: string | null): SmartFieldGroup {
  const v = (slugOrName || '').toLowerCase();
  if (!v) return 'default';
  if (/phone|electronics|audio|headphone/.test(v)) return 'phones';
  if (/laptop|tablet/.test(v)) return 'laptops';
  if (/bag|luggage|wallet|purse/.test(v)) return 'bags';
  if (/\bkey/.test(v)) return 'keys';
  if (/pet|dog|cat|animal/.test(v)) return 'pets';
  if (/document|passport|id-card|college-items-id-cards/.test(v)) return 'documents';
  return 'default';
}

export function getSmartFieldsForCategory(slugOrName?: string | null): {
  group: SmartFieldGroup;
  fields: SmartFieldDefinition[];
} {
  const group = resolveSmartFieldGroup(slugOrName);
  return { group, fields: GROUP_FIELDS[group] };
}

/**
 * Strips any private smart-field keys so sensitive identifiers (IMEI, serial numbers,
 * lock screen descriptions, inner contents, microchip IDs) are NEVER returned publicly.
 */
export function sanitizePublicSmartFields(raw?: Record<string, any> | null): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (PRIVATE_SMART_FIELD_KEYS.has(k)) continue;
    if (v === null || v === undefined) continue;
    const str = String(v).trim();
    if (!str) continue;
    clean[k] = str.slice(0, 120);
  }
  return clean;
}

/**
 * Splits submitted smart fields into public JSONB fields (safe for items.smart_fields)
 * and private verification details (stored strictly in item_private_details).
 */
export function partitionSmartFields(
  group: SmartFieldGroup,
  rawValues: Record<string, string>
): {
  publicFields: Record<string, string>;
  privateEntries: Array<{ detail_type: string; detail_label: string; detail_value: string }>;
} {
  const defs = GROUP_FIELDS[group] || GROUP_FIELDS.default;
  const privateKeySet = new Set(defs.filter((d) => d.isPrivate).map((d) => d.key));

  const publicFields: Record<string, string> = {};
  const privateEntries: Array<{ detail_type: string; detail_label: string; detail_value: string }> = [];

  for (const [key, raw] of Object.entries(rawValues || {})) {
    const val = String(raw || '').trim();
    if (!val) continue;
    if (privateKeySet.has(key) || PRIVATE_SMART_FIELD_KEYS.has(key)) {
      privateEntries.push({
        detail_type: key === 'lock_screen' ? 'lock_screen' : key === 'contents' ? 'bag_contents' : 'serial_partial',
        detail_label: key.replace(/_/g, ' '),
        detail_value: val.slice(0, 200),
      });
    } else {
      publicFields[key] = val.slice(0, 120);
    }
  }

  return { publicFields, privateEntries };
}
