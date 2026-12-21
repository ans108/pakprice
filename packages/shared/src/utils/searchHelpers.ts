/**
 * Pakistani Shopping Search Query Normalizer, Synonym Expansion & Accessory Intent Detector
 * (Increment 11B)
 */

export const ACCESSORY_KEYWORDS: ReadonlyArray<string> = [
  'case',
  'cover',
  'protector',
  'tempered glass',
  'pouch',
  'cable',
  'adapter',
  'charger',
  'skin',
  'strap',
  'band',
  'stand',
  'holder',
  'remote',
  'stabilizer',
];

const ACCESSORY_QUERY_RE = new RegExp(
  `\\b(?:${ACCESSORY_KEYWORDS.map((k) => k.replace(/\s+/g, '\\s+')).join('|')})s?\\b`,
  'i'
);

export function hasAccessoryIntent(rawQuery: string): boolean {
  if (!rawQuery) return false;
  return ACCESSORY_QUERY_RE.test(rawQuery);
}

export interface ExpandedSearchQuery {
  originalQuery: string;
  normalizedQuery: string;
  /** Synonym-expanded query for matching Pakistani terms cleanly */
  sqlQuery: string;
  /** Alternate equivalent queries (e.g. "fridge" -> ["refrigerator"]) */
  synonymAlternatives: string[];
  hasAccessoryIntent: boolean;
  detectedModelCodes: string[];
}

const SYNONYM_REPLACEMENTS: ReadonlyArray<{ pattern: RegExp; canonical: string; alternate?: string }> = [
  { pattern: /\bair\s*conditioners?\b/gi, canonical: 'air conditioner', alternate: 'ac' },
  { pattern: /\bac\b/gi, canonical: 'air conditioner', alternate: 'ac' },
  { pattern: /\bfridges?\b/gi, canonical: 'refrigerator', alternate: 'fridge' },
  { pattern: /\brefrigerators?\b/gi, canonical: 'refrigerator', alternate: 'fridge' },
  { pattern: /\bcubic\s*feet\b|\bcu\.?\s*ft\.?\b/gi, canonical: 'cft', alternate: 'cubic feet' },
  { pattern: /\bcft\b/gi, canonical: 'cft', alternate: 'cubic feet' },
  { pattern: /\b(?:airbuds?|airpods?|earphones?)\b/gi, canonical: 'earbuds', alternate: 'airpods' },
  { pattern: /\bled\s*tv\b|\bled\b/gi, canonical: 'tv', alternate: 'led' },
  { pattern: /\b(?:mobiles?|phones?)\b/gi, canonical: 'smartphone', alternate: 'mobile' },
];

/**
 * Normalize Pakistani shopping shorthand and expand common local synonyms:
 *   - 4/64 -> 4gb 64gb, 8/256 -> 8gb 256gb
 *   - 1.5t -> 1.5 ton
 *   - hrf 316 / hrf316 -> hrf-316
 *   - ac <-> air conditioner, fridge <-> refrigerator, cft <-> cubic feet,
 *     airbuds/airpods/earphones <-> earbuds, led <-> tv, mobile/phone <-> smartphone
 */
export function expandPakistaniSearchQuery(rawQuery: string): ExpandedSearchQuery {
  const originalQuery = (rawQuery || '').trim();
  if (!originalQuery) {
    return {
      originalQuery: '',
      normalizedQuery: '',
      sqlQuery: '',
      synonymAlternatives: [],
      hasAccessoryIntent: false,
      detectedModelCodes: [],
    };
  }

  let q = originalQuery.toLowerCase().replace(/\s+/g, ' ').trim();

  // Normalize RAM/storage slash shorthand: 4/64 -> 4gb 64gb, 8/256 -> 8gb 256gb
  q = q.replace(/\b(\d{1,2})\s*\/\s*(\d{2,4})(?!\s*(?:gb|tb))\b/gi, '$1gb $2gb');
  // Normalize AC tonnage shorthand: 1.5t -> 1.5 ton, 1t -> 1 ton
  q = q.replace(/\b(\d(?:\.\d)?)\s*t\b/gi, '$1 ton');
  // Normalize common Haier/appliance model-code spacing: hrf 316 / hrf316 -> hrf-316
  q = q.replace(/\b(hrf|hsu|hwm|hpu|tac)[\s]*(\d{2,4})\b/gi, '$1-$2');

  const normalizedQuery = q;
  const accessoryIntent = hasAccessoryIntent(originalQuery);

  let sqlQuery = q;
  const alternatives = new Set<string>();

  for (const rule of SYNONYM_REPLACEMENTS) {
    if (rule.pattern.test(sqlQuery)) {
      // Keep "led" alone from breaking "led tv" -> "tv tv"
      const replaced = sqlQuery.replace(rule.pattern, rule.canonical).replace(/\s+/g, ' ').trim();
      const deduped = replaced
        .split(' ')
        .filter((w, i, arr) => i === 0 || w !== arr[i - 1])
        .join(' ');
      if (deduped && deduped !== sqlQuery) {
        alternatives.add(sqlQuery);
        sqlQuery = deduped;
      }
      if (rule.alternate) {
        const alt = normalizedQuery.replace(rule.pattern, rule.alternate).replace(/\s+/g, ' ').trim();
        if (alt && alt !== sqlQuery && alt !== normalizedQuery) alternatives.add(alt);
      }
    }
    rule.pattern.lastIndex = 0;
  }

  // Detect model-code style tokens (mixed letters + digits, e.g., hrf-316, h43k85ffx, a07, s25)
  const detectedModelCodes = Array.from(
    new Set(
      (sqlQuery.match(/\b[a-z0-9]+(?:-[a-z0-9]+)*\b/gi) || []).filter(
        (tok) => /[a-z]/i.test(tok) && /\d/.test(tok) && tok.length >= 3 && !/^\d+(?:gb|tb|mm|w|kg|l|ml|ton|cft)$/i.test(tok)
      )
    )
  );

  return {
    originalQuery,
    normalizedQuery,
    sqlQuery,
    synonymAlternatives: Array.from(alternatives),
    hasAccessoryIntent: accessoryIntent,
    detectedModelCodes,
  };
}
