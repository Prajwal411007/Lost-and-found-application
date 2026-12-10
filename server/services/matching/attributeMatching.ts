/**
 * Canonical Attribute Matching: Colors, Brands, Models and Distinguishing Marks
 */

const COLOR_SYNONYMS = new Map<string, string>([
  ['grey', 'gray'],
  ['silver', 'gray'],
  ['charcoal', 'gray'],
  ['slate', 'gray'],
  ['space gray', 'gray'],
  ['space grey', 'gray'],
  ['navy', 'blue'],
  ['dark blue', 'blue'],
  ['light blue', 'blue'],
  ['cyan', 'blue'],
  ['teal', 'blue'],
  ['indigo', 'blue'],
  ['jet black', 'black'],
  ['midnight', 'black'],
  ['dark', 'black'],
  ['white', 'white'],
  ['ivory', 'white'],
  ['cream', 'white'],
  ['pearl', 'white'],
  ['gold', 'gold'],
  ['golden', 'gold'],
  ['yellow', 'gold'],
  ['amber', 'gold'],
  ['rose gold', 'pink'],
  ['pink', 'pink'],
  ['magenta', 'pink'],
  ['red', 'red'],
  ['maroon', 'red'],
  ['crimson', 'red'],
  ['burgundy', 'red'],
  ['green', 'green'],
  ['olive', 'green'],
  ['emerald', 'green'],
  ['brown', 'brown'],
  ['tan', 'brown'],
  ['beige', 'brown'],
  ['khaki', 'brown'],
  ['purple', 'purple'],
  ['violet', 'purple'],
  ['orange', 'orange'],
]);

export function normalizeColor(color?: string | null): string {
  if (!color) return '';
  const clean = color.trim().toLowerCase();
  return COLOR_SYNONYMS.get(clean) || clean;
}

export function normalizeBrand(brand?: string | null): string {
  if (!brand) return '';
  return brand
    .trim()
    .toLowerCase()
    .replace(/^(the|brand)\s+/i, '')
    .replace(/\s+(inc|llc|ltd|co|corp|corporation|electronics)\b/gi, '')
    .replace(/[^a-z0-9]/g, '');
}

export function evaluateAttributeSimilarity(
  lostAttrs: Record<string, any> = {},
  foundAttrs: Record<string, any> = {},
  lostSmartFields: Record<string, any> = {},
  foundSmartFields: Record<string, any> = {}
): {
  score: number;
  matchedDetails: string[];
  explanation: string;
} {
  const matchedDetails: string[] = [];
  let totalEvaluated = 0;
  let matchesCount = 0;

  const pick = (attrs: Record<string, any>, smart: Record<string, any>, key: string) =>
    smart?.[key] ?? attrs?.[key];

  // 1. Brand match
  const rawLostBrand = pick(lostAttrs, lostSmartFields, 'brand');
  const rawFoundBrand = pick(foundAttrs, foundSmartFields, 'brand');
  const lostBrand = normalizeBrand(rawLostBrand);
  const foundBrand = normalizeBrand(rawFoundBrand);
  if (lostBrand && foundBrand) {
    totalEvaluated++;
    if (lostBrand === foundBrand || lostBrand.includes(foundBrand) || foundBrand.includes(lostBrand)) {
      matchesCount += 1.0;
      matchedDetails.push(`Brand: ${rawLostBrand}`);
    }
  }

  // 2. Color match
  const rawLostColor = pick(lostAttrs, lostSmartFields, 'color');
  const rawFoundColor = pick(foundAttrs, foundSmartFields, 'color');
  const lostColor = normalizeColor(rawLostColor);
  const foundColor = normalizeColor(rawFoundColor);
  if (lostColor && foundColor) {
    totalEvaluated++;
    if (lostColor === foundColor || lostColor.includes(foundColor) || foundColor.includes(lostColor)) {
      matchesCount += 1.0;
      matchedDetails.push(`Color: ${rawLostColor}`);
    }
  }

  // 3. Model match
  const rawLostModel = pick(lostAttrs, lostSmartFields, 'model');
  const rawFoundModel = pick(foundAttrs, foundSmartFields, 'model');
  const lostModel = String(rawLostModel || '').toLowerCase().trim();
  const foundModel = String(rawFoundModel || '').toLowerCase().trim();
  if (lostModel && foundModel) {
    totalEvaluated++;
    if (lostModel === foundModel || lostModel.includes(foundModel) || foundModel.includes(lostModel)) {
      matchesCount += 1.0;
      matchedDetails.push(`Model: ${rawLostModel}`);
    }
  }

  // 4. Category-specific public smart fields
  const categorySmartKeys: Array<{ key: string; label: string }> = [
    { key: 'case_description', label: 'Case' },
    { key: 'size', label: 'Size' },
    { key: 'material', label: 'Material' },
    { key: 'keychain_type', label: 'Keychain' },
    { key: 'key_count', label: 'Key Count' },
    { key: 'species', label: 'Species' },
    { key: 'breed', label: 'Breed' },
    { key: 'collar', label: 'Collar' },
    { key: 'document_type', label: 'Document Type' },
    { key: 'issuing_org', label: 'Issuer' },
  ];

  for (const { key, label } of categorySmartKeys) {
    const lv = String(lostSmartFields?.[key] ?? '').toLowerCase().trim();
    const fv = String(foundSmartFields?.[key] ?? '').toLowerCase().trim();
    if (!lv || !fv) continue;
    totalEvaluated++;
    if (lv === fv || lv.includes(fv) || fv.includes(lv)) {
      matchesCount += 1.0;
      matchedDetails.push(`${label}: ${lostSmartFields[key]}`);
    }
  }

  if (totalEvaluated === 0) {
    return {
      score: 0.5, // Neutral score when attributes are not recorded
      matchedDetails: [],
      explanation: 'No specific brand, color, or smart fields specified',
    };
  }

  const score = Math.round((matchesCount / totalEvaluated) * 100) / 100;
  const explanation = matchedDetails.length > 0
    ? `Matching ${matchedDetails.join(', ')}`
    : 'No matching brand, color, or smart fields';

  return {
    score,
    matchedDetails,
    explanation,
  };
}
