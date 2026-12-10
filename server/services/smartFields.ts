export const PRIVATE_SMART_FIELD_KEYS = new Set<string>([
  'serial_or_imei',
  'serial_number',
  'imei',
  'lock_screen',
  'contents',
  'microchip_id',
  'card_last4',
]);

export function sanitizePublicSmartFields(raw?: Record<string, any> | null): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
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

export function sanitizePublicItemRecord<T extends Record<string, any>>(item: T): T {
  if (!item || typeof item !== 'object') return item;
  if ('smart_fields' in item) {
    return {
      ...item,
      smart_fields: sanitizePublicSmartFields((item as any).smart_fields),
    };
  }
  return item;
}
