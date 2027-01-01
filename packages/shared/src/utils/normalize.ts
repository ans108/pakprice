/**
 * Normalization utilities for PakPrice.
 *
 * All functions are deterministic: the same input always produces the same output.
 * Used in Phase 2 by the API (slug generation, display) and by Phase 3 scrapers
 * (product deduplication and variant matching).
 *
 * Design rules:
 *   - Inputs are always trimmed before processing.
 *   - Outputs never contain leading/trailing whitespace.
 *   - Storage values are always returned as integers (GB).
 *   - parseRam / parseStorage return null for unrecognised input rather than 0,
 *     so callers can distinguish "not applicable" from "parsed as zero".
 */

// ────────────────────────────────────────────────────────────────────────────
// Brand
// ────────────────────────────────────────────────────────────────────────────

/**
 * Normalise a brand name for deduplication and fuzzy matching.
 * Lowercases and collapses internal whitespace. Preserves known acronyms
 * (hp, lg, tcl, jbl) in their lowercase form — the database slug is the
 * canonical identifier, not this string.
 *
 * Examples:
 *   "SAMSUNG"       → "samsung"
 *   "  Apple  "     → "apple"
 *   "OnePlus"       → "oneplus"
 *   "HP"            → "hp"
 */
export function normalizeBrandName(brand: string): string {
  return brand.trim().toLowerCase().replace(/\s+/g, ' ');
}

// ────────────────────────────────────────────────────────────────────────────
// Product name
// ────────────────────────────────────────────────────────────────────────────

// Pakistani retailer marketing fluff patterns (e.g. Telemart, Mega.pk, Shophive)
// These phrases are merchandising text appended by retailers and do not define the product identity.
const RETAIL_NOISE_PATTERNS = [
  /\bdual[\s-]sim\b/gi,
  /\bwith\s+official\s+warranty\b/gi,
  /\bofficial\s+warranty\b/gi,
  /\bwith\s+1\s+year\s+warranty\b/gi,
  /\bwith\s+warranty\b/gi,
  /\b1\s+year\s+warranty\b/gi,
  /\bpta\s+approved\b/gi,
  /\bnon[\s-]pta\b/gi,
  /\b100%\s+original\b/gi,
  /\bofficial\s+brand\s+warranty\b/gi,
  /\btrue\s+wireless\b/gi,
  /\bbluetooth\b/gi,
  /\btws\b/gi,
  /\bgaming\s+(?=(?:wireless\s+)?earbuds\b)/gi,
  /\bfast\s+charging\b/gi,
  /\bpd\s*\d+(?:\.\d+)?\s*w\b/gi,
  /\b\d+(?:\.\d+)?\s*w\s+fast\s+charging\b/gi,
  /\bprice\s+in\s+pakistan\b/gi,
  /\bpin\s+pack\b/gi,
];

/**
 * Strips common Pakistani retail merchandising noise (e.g. "Dual Sim With Official Warranty", "PTA Approved").
 */
export function stripRetailNoise(name: string): string {
  let cleaned = name;
  for (const pat of RETAIL_NOISE_PATTERNS) {
    cleaned = cleaned.replace(pat, ' ');
  }
  return cleaned.trim().replace(/\s+/g, ' ');
}

/**
 * Normalise a product name for fuzzy matching and deduplication.
 * Lowercases, strips store merchandising noise, trims, and collapses runs of whitespace.
 * Does NOT strip model information — "Galaxy A56 5G" stays as-is.
 *
 * Examples:
 *   "Samsung Galaxy A56 5G"                                 → "samsung galaxy a56 5g"
 *   "Samsung Galaxy A07 Dual Sim With Official Warranty"    → "samsung galaxy a07"
 *   "  iPhone  16  Pro  "                                   → "iphone 16 pro"
 *   "Redmi Note 13 Pro+"                                    → "redmi note 13 pro+"
 */
export function normalizeProductName(name: string): string {
  // Strip parentheses and brackets around alphanumeric tokens: (XE30) -> XE30
  let cleaned = name.replace(/[()[\]]/g, ' ');
  cleaned = stripRetailNoise(cleaned);
  let normalized = cleaned
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\bsmart[\s-]watch\b/g, 'smartwatch')
    .replace(/\bpower\s*bank\b/g, 'powerbank')
    .replace(/(\d+)\s*mah\b/g, '$1mah')
    .replace(/\bpowerbank\s+(\d+mah)\b/g, '$1 powerbank')
    .replace(/(?:true\s+wireless|wireless|bluetooth|gaming)\s+earbuds\b/g, 'earbuds');

  // Transpose "earbuds <model>" if the model token was appended after earbuds (e.g. from "(XE30)")
  normalized = normalized.replace(/\bearbuds\s+([a-z0-9]+(?:-[a-z0-9]+)?)\b/g, '$1 earbuds');

  // Deduplicate consecutive identical words (e.g. "infinix infinix xe30" -> "infinix xe30")
  normalized = normalized.replace(/\b(\w+)(?:\s+\1\b)+/g, '$1');

  return normalized.trim().replace(/\s+/g, ' ');
}

// ────────────────────────────────────────────────────────────────────────────
// Model number
// ────────────────────────────────────────────────────────────────────────────

/**
 * Normalise a manufacturer model number.
 * Uppercases and removes all internal whitespace.
 * Preserves hyphens and slashes which are structurally significant.
 *
 * Examples:
 *   "sm-a566blbdpak"    → "SM-A566BLBDPAK"
 *   " SM A566BLBD PAK " → "SMA566BLBDPAK"
 *   "MXWK3PK/A"         → "MXWK3PK/A"
 */
export function normalizeModelNumber(model: string): string {
  return model.trim().toUpperCase().replace(/\s+/g, '');
}

// ────────────────────────────────────────────────────────────────────────────
// RAM
// ────────────────────────────────────────────────────────────────────────────

/**
 * Parse a RAM string into a number of gigabytes.
 * Returns null if the string cannot be parsed (not 0 — callers must distinguish
 * "not applicable" from "zero").
 *
 * Examples:
 *   "8GB"    → 8
 *   "8 GB"   → 8
 *   "8 gb"   → 8
 *   "6"      → 6   (bare integer interpreted as GB)
 *   "12.0GB" → 12
 *   "abc"    → null
 */
export function parseRam(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return raw > 0 ? Math.round(raw) : null;

  const rawStr = String(raw).trim();
  if (/[\/+]|ram|\d+\s*gb.*\d+\s*(?:gb|tb)/i.test(rawStr)) {
    const extracted = extractRamFromTitle(rawStr);
    if (extracted !== null) return extracted;
  }

  const s = rawStr.toUpperCase().replace(/\s+/g, '');
  const match = s.match(/^(\d+(?:\.\d+)?)\s*GB?$/);
  if (!match) {
    // Try bare integer
    const bare = parseInt(s, 10);
    return isNaN(bare) || bare <= 0 ? null : bare;
  }
  const gb = parseFloat(match[1]);
  return gb > 0 ? Math.round(gb) : null;
}

// ────────────────────────────────────────────────────────────────────────────
// Storage
// ────────────────────────────────────────────────────────────────────────────

/**
 * Parse a storage string into a number of gigabytes.
 * Handles TB/TB input and converts to GB.
 * Returns null if the string cannot be parsed.
 *
 * Examples:
 *   "128GB"   → 128
 *   "128 GB"  → 128
 *   "256 gb"  → 256
 *   "1TB"     → 1024
 *   "1 TB"    → 1024
 *   "512"     → 512  (bare integer interpreted as GB)
 *   "abc"     → null
 */
export function parseStorage(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return raw > 0 ? Math.round(raw) : null;

  const rawStr = String(raw).trim();
  const s = rawStr.toUpperCase().replace(/\s+/g, '');

  // TB match
  const tbMatch = s.match(/^(\d+(?:\.\d+)?)\s*TB?$/);
  if (tbMatch) {
    const tb = parseFloat(tbMatch[1]);
    return tb > 0 ? Math.round(tb * 1024) : null;
  }

  // GB match
  const gbMatch = s.match(/^(\d+(?:\.\d+)?)\s*GB?$/);
  if (gbMatch) {
    const gb = parseFloat(gbMatch[1]);
    return gb > 0 ? Math.round(gb) : null;
  }

  // Combined RAM+storage chip strings e.g. "128GB - 4GB RAM", "4+64GB"
  if (/[\/+]|ram|rom|storage|ssd|\d+\s*gb.*\d+\s*(?:gb|tb)/i.test(rawStr)) {
    const extracted = extractStorageFromTitle(rawStr);
    if (extracted !== null) return extracted;
  }

  // Bare integer — treated as GB
  const bare = parseInt(s, 10);
  return isNaN(bare) || bare <= 0 ? null : bare;
}

// ────────────────────────────────────────────────────────────────────────────
// Color
// ────────────────────────────────────────────────────────────────────────────

/**
 * Normalise a color name for comparison and deduplication.
 * Lowercases, trims, and collapses whitespace.
 * Preserves full color names (e.g. "awesome navy") since these are
 * manufacturer-specific and meaningful.
 *
 * Examples:
 *   "Awesome Navy"   → "awesome navy"
 *   "BLACK"          → "black"
 *   "  Midnight  Black  " → "midnight black"
 */
export function normalizeColor(color: string): string {
  return color.trim().toLowerCase().replace(/\s+/g, ' ');
}

// ────────────────────────────────────────────────────────────────────────────
// Product slug
// ────────────────────────────────────────────────────────────────────────────

/**
 * Generate a URL-safe slug for a product.
 * Combines brand name and product name, lowercases, replaces non-alphanumeric
 * characters with hyphens, and collapses consecutive hyphens.
 *
 * This slug is used as the permanent URL identifier for a product.
 * Once assigned and stored in the database, a slug must not be regenerated
 * from a different input — it would create a different URL.
 *
 * Examples:
 *   ('Samsung', 'Galaxy A56')  → "samsung-galaxy-a56"
 *   ('Apple', 'iPhone 16 Pro') → "apple-iphone-16-pro"
 *   ('HP', 'Spectre x360 14')  → "hp-spectre-x360-14"
 */
const PLACEHOLDER_BRAND_SLUG_RE = /^(?:unknown|generic|n-?a|none|unbranded|no-?brand|other|default|misc|item)$/i;

function slugifyPart(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')   // strip non-alphanumeric except hyphens
    .replace(/\s+/g, '-')           // spaces → hyphens
    .replace(/-{2,}/g, '-')         // collapse consecutive hyphens
    .replace(/^-+|-+$/g, '');       // strip leading/trailing hyphens
}

/**
 * Generate a URL-safe slug for a product.
 * - Omits placeholder/missing brands ("Unknown", "Generic", "N/A", etc.) instead of generating "unknown-...".
 * - Avoids duplicating the brand prefix when productName already starts with the brand
 *   (supports multi-word brands like "Skin Deep" → "skin-deep-clinical-gel" and "Red N Bed").
 *
 * Examples:
 *   ('Samsung', 'Galaxy A56')               → "samsung-galaxy-a56"
 *   ('Apple', 'iPhone 16e')                 → "apple-iphone-16e"
 *   ('Xiaomi', 'Xiaomi 33W Power Bank')     → "xiaomi-33w-power-bank"
 *   ('Skin Deep', 'Skin Deep Clinical Gel') → "skin-deep-clinical-gel"
 *   ('Unknown', 'Naviforce NF-6119')        → "naviforce-nf-6119"
 */
export function generateProductSlug(brand: string | null | undefined, productName: string): string {
  const brandSlug = slugifyPart(brand || '');
  const nameSlug = slugifyPart(productName || '');

  if (!brandSlug || PLACEHOLDER_BRAND_SLUG_RE.test(brandSlug)) {
    return nameSlug;
  }
  if (!nameSlug) {
    return brandSlug;
  }
  if (nameSlug === brandSlug || nameSlug.startsWith(`${brandSlug}-`)) {
    return nameSlug;
  }
  return `${brandSlug}-${nameSlug}`;
}

// ────────────────────────────────────────────────────────────────────────────
// Variant display name
// ────────────────────────────────────────────────────────────────────────────

/**
 * Build the human-readable variant name label stored in product_variants.name.
 * Only includes non-null fields. Separator is " / ".
 *
 * Examples:
 *   (8, 128, "Awesome Navy")   → "8GB / 128GB / Awesome Navy"
 *   (8, 128, null)             → "8GB / 128GB"
 *   (null, null, "Black")      → "Black"
 *   (null, null, null)         → "Default"
 */
export function buildVariantName(
  ramGb: number | null,
  storageGb: number | null,
  color: string | null
): string {
  const parts: string[] = [];
  if (ramGb !== null) parts.push(`${ramGb}GB`);
  if (storageGb !== null) {
    parts.push(storageGb >= 1024 ? `${storageGb / 1024}TB` : `${storageGb}GB`);
  }
  if (color !== null && color.trim() !== '') parts.push(color.trim());
  return parts.length > 0 ? parts.join(' / ') : 'Default';
}

// ────────────────────────────────────────────────────────────────────────────
// Normalised variant name (for deduplication)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Build the normalised variant name stored in product_variants.normalized_name.
 * Used by Phase 3 scrapers to identify duplicate variants.
 *
 * Examples:
 *   (8, 128, "Awesome Navy")   → "8gb 128gb awesome navy"
 *   (null, null, "Black")      → "black"
 */
export function buildNormalizedVariantName(
  ramGb: number | null,
  storageGb: number | null,
  color: string | null
): string {
  const parts: string[] = [];
  if (ramGb !== null) parts.push(`${ramGb}gb`);
  if (storageGb !== null) {
    parts.push(storageGb >= 1024 ? `${storageGb / 1024}tb` : `${storageGb}gb`);
  }
  if (color !== null && color.trim() !== '') parts.push(normalizeColor(color));
  return parts.join(' ');
}

// ────────────────────────────────────────────────────────────────────────────
// GTIN validation (with GS1 mod-10 check digit)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Validate and normalise a GTIN (EAN/UPC barcode).
 *
 * Validates:
 *   1. Only digits (after stripping whitespace).
 *   2. Length is 8, 12, 13, or 14.
 *   3. The GS1 mod-10 check digit is correct.
 *
 * Returns the cleaned digit string, or null if invalid.
 */
export function normalizeGtin(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).replace(/\s+/g, '');
  if (!/^\d+$/.test(s)) return null;
  if (![8, 12, 13, 14].includes(s.length)) return null;

  const digits = s.split('').map(Number);
  const check = digits.pop()!;
  let sum = 0;
  for (let i = digits.length - 1, weight = 3; i >= 0; i--, weight = weight === 3 ? 1 : 3) {
    sum += digits[i] * weight;
  }
  const expected = (10 - (sum % 10)) % 10;
  return expected === check ? s : null;
}

// ────────────────────────────────────────────────────────────────────────────
// RAM extraction from product title
// ────────────────────────────────────────────────────────────────────────────

/**
 * Extract RAM in GB from a product title string.
 * Avoids model numbers and storage-only values.
 * Returns null if no confident RAM extraction is possible.
 */
export function extractRamFromTitle(title: string): number | null {
  if (!title) return null;
  const s = title.trim();

  const ramExplicit = s.match(/(\d{1,3})[-\s]*GB[-\s]*RAM/i)
    || s.match(/RAM\s*:?\s*(\d{1,3})[-\s]*GB/i);
  if (ramExplicit) {
    const val = parseInt(ramExplicit[1], 10);
    if (val > 0 && val <= 128) return val;
  }

  const slashPair = s.match(/\b(\d{1,3})[-\s]*GB\s*[\/+]\s*(\d{1,4})[-\s]*(GB|TB)\b/i);
  if (slashPair) {
    const ram = parseInt(slashPair[1], 10);
    const unit = slashPair[3].toUpperCase();
    const storage = parseInt(slashPair[2], 10) * (unit === 'TB' ? 1024 : 1);
    if (ram > 0 && ram <= 128 && storage > ram) return ram;
  }

  const spaceOrCommaPair = s.match(/\b(\d{1,3})[-\s]*GB(?:\s*,\s*|\s+)(\d{1,4})[-\s]*(GB|TB)\b/i);
  if (spaceOrCommaPair) {
    const ram = parseInt(spaceOrCommaPair[1], 10);
    const unit = spaceOrCommaPair[3].toUpperCase();
    const storage = parseInt(spaceOrCommaPair[2], 10) * (unit === 'TB' ? 1024 : 1);
    if (ram > 0 && ram <= 128 && storage > ram) return ram;
  }

  const romPattern = s.match(/(\d{1,3})[-\s]*GB\s+(\d{1,4})[-\s]*GB\s*ROM/i);
  if (romPattern) {
    const val = parseInt(romPattern[1], 10);
    if (val > 0 && val <= 128) return val;
  }

  // Compact Pakistani retailer shorthand without explicit "GB" on RAM, e.g. "4/64GB", "4+64GB", "12/256"
  const compactPair = extractCompactRamStoragePair(s);
  if (compactPair) return compactPair.ram;

  // Space-separated RAM without trailing "GB", e.g. "12 256GB", "8 128GB", "4 64GB"
  const spacePair = extractSpaceRamStoragePair(s);
  if (spacePair) return spacePair.ram;

  return null;
}

const COMPACT_SLASH_RAMS = new Set([2, 3, 4, 6, 8, 12, 16, 24, 32]);
const COMPACT_SLASH_STORAGES = new Set([16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192]);

const MODEL_SERIES_PREFIXES = new Set([
  'iphone', 'ipad', 'macbook', 'redmi', 'note', 'poco', 'pixel', 'galaxy', 'series',
  'watch', 'tab', 'pad', 'mi', 'oneplus', 'realme', 'honor', 'reno', 'find',
  'camon', 'spark', 'pova', 'hot', 'zero', 'pop', 'smart', 'magic', 'gt', 'edge',
  'razr', 'nord', 'xperia', 'aquos', 'surface', 'gen', 'model', 'version', 'v',
  'mark', 'mk', 'xiaomi', 'samsung', 'oppo', 'vivo', 'tecno', 'infinix', 'itel',
  'huawei', 'nokia', 'motorola', 'apple', 'sony', 'google', 'nothing',
]);

/**
 * Extract space-separated RAM+storage pairs where RAM omits "GB" (e.g. "12 256GB",
 * "8 128GB", "4 64GB", "12 1TB"), while guarding against model numbers like
 * "iPhone 16 256GB", "Redmi 12 128GB", or "Redmi Note 12 256GB".
 */
export function extractSpaceRamStoragePair(
  s: string
): { ram: number; storage: number; matchText: string; index: number } | null {
  const re = /(?<![\d/+.-])\b(\d{1,2})\s+(\d{2,4})\s*(GB|TB)\b(?!\s*RAM\b)/gi;
  for (const m of s.matchAll(re)) {
    const ram = parseInt(m[1], 10);
    const unit = m[3].toUpperCase();
    const storage = parseInt(m[2], 10) * (unit === 'TB' ? 1024 : 1);
    if (!COMPACT_SLASH_RAMS.has(ram) || !COMPACT_SLASH_STORAGES.has(storage) || storage <= ram) {
      continue;
    }
    const idx = m.index ?? 0;
    const prefix = s.slice(0, idx).trim();
    const prevWordMatch = prefix.match(/([a-z0-9]+)\s*$/i);
    const prevWord = prevWordMatch ? prevWordMatch[1].toLowerCase() : '';
    if (!prevWord || MODEL_SERIES_PREFIXES.has(prevWord)) {
      continue;
    }
    return { ram, storage, matchText: m[0], index: idx };
  }
  return null;
}

function extractCompactRamStoragePair(s: string): { ram: number; storage: number } | null {
  const matches = [
    ...s.matchAll(
      /(?<![\d/+.-])\b(\d{1,2})\s*[\/+]\s*(\d{1,4})(?:\s*(GB|TB))?\b(?!\s*(?:\/|mp|hz|fps|w|watts?|mah|ml|l|ltrs?|g|gm|kg|kgs|mm|cm|in|inch(?:es)?)\b|["″])/gi
    ),
  ];
  for (const m of matches) {
    const ram = parseInt(m[1], 10);
    const unit = (m[3] || '').toUpperCase();
    const storage = parseInt(m[2], 10) * (unit === 'TB' ? 1024 : 1);
    if (COMPACT_SLASH_RAMS.has(ram) && COMPACT_SLASH_STORAGES.has(storage) && storage > ram) {
      return { ram, storage };
    }
  }
  return null;
}

// ────────────────────────────────────────────────────────────────────────────
// Storage extraction from product title
// ────────────────────────────────────────────────────────────────────────────

/**
 * Extract storage in GB from a product title string.
 * Avoids camera megapixels and explicit RAM tokens (e.g. "16GB RAM").
 * Returns null if no confident storage extraction is possible.
 */
export function extractStorageFromTitle(title: string): number | null {
  if (!title) return null;
  const s = title.trim();

  const tbMatch = s.match(/\b(\d{1,2})[-\s]*TB\b(?!\s*RAM\b)/i);
  if (tbMatch) {
    const val = parseInt(tbMatch[1], 10);
    if (val > 0 && val <= 16) return val * 1024;
  }

  const romExplicit = s.match(/(\d{1,4})[-\s]*(GB|TB)\s*(?:ROM|Storage|SSD)/i)
    || s.match(/(?:ROM|Storage|SSD)\s*:?\s*(\d{1,4})[-\s]*(GB|TB)/i);
  if (romExplicit) {
    const val = parseInt(romExplicit[1], 10);
    const mult = romExplicit[2].toUpperCase() === 'TB' ? 1024 : 1;
    if (val > 0) return val * mult;
  }

  const slashOrCommaPair = s.match(/\b(\d{1,3})[-\s]*GB\s*(?:[\/+]|\s*,\s*)\s*(\d{1,4})[-\s]*(GB|TB)\b(?!\s*RAM\b)/i);
  if (slashOrCommaPair) {
    const ram = parseInt(slashOrCommaPair[1], 10);
    const mult = slashOrCommaPair[3].toUpperCase() === 'TB' ? 1024 : 1;
    const val = parseInt(slashOrCommaPair[2], 10) * mult;
    if (val > ram) return val;
  }

  const VALID_STORAGE = [16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192];
  const allGb = [...s.matchAll(/\b(\d{1,4})[-\s]*GB\b/gi)];
  for (let i = allGb.length - 1; i >= 0; i--) {
    const match = allGb[i];
    const val = parseInt(match[1], 10);
    const prefix = s.substring(0, match.index!);
    const suffix = s.substring(match.index! + match[0].length);
    if (/\d+\s*MP\s*$/i.test(prefix)) continue;
    if (/^\s*RAM\b/i.test(suffix)) continue;
    if (VALID_STORAGE.includes(val)) return val;
  }

  const compactPair = extractCompactRamStoragePair(s);
  if (compactPair) return compactPair.storage;

  const spacePair = extractSpaceRamStoragePair(s);
  if (spacePair) return spacePair.storage;

  return null;
}

// ────────────────────────────────────────────────────────────────────────────
// Model number extraction from product title
// ────────────────────────────────────────────────────────────────────────────

/**
 * Extract a likely manufacturer model number from a product title.
 * Returns null if no confident extraction is possible.
 */
export function extractModelNumber(title: string): string | null {
  if (!title) return null;

  const samsung = title.match(/\b(SM-[A-Z0-9]+)\b/i);
  if (samsung) return normalizeModelNumber(samsung[1]);

  const apple = title.match(/\b(M[A-Z0-9]{3,}(?:\/[A-Z])?)\b/i)
    || title.match(/\b(A\d{4,})\b/);
  if (apple) return normalizeModelNumber(apple[1]);

  return null;
}

// ────────────────────────────────────────────────────────────────────────────
// String similarity (bigram / Dice coefficient)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Calculate the Dice coefficient (bigram similarity) between two strings.
 * Returns a value in [0, 1]. This is a safety heuristic — a high score
 * alone is never standalone proof of identity.
 */
export function calculateStringSimilarity(a: string, b: string): number {
  const sa = a.toLowerCase().trim();
  const sb = b.toLowerCase().trim();
  if (sa === sb) return 1.0;
  if (sa.length < 2 || sb.length < 2) return 0.0;

  const bigramsA = new Map<string, number>();
  for (let i = 0; i < sa.length - 1; i++) {
    const bg = sa.substring(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1);
  }

  let intersection = 0;
  for (let i = 0; i < sb.length - 1; i++) {
    const bg = sb.substring(i, i + 2);
    const count = bigramsA.get(bg);
    if (count && count > 0) {
      intersection++;
      bigramsA.set(bg, count - 1);
    }
  }

  return (2 * intersection) / ((sa.length - 1) + (sb.length - 1));
}

// ────────────────────────────────────────────────────────────────────────────
// Product family conflict detection
// ────────────────────────────────────────────────────────────────────────────

const TIER_MODIFIERS = [
  'ultra', 'pro max', 'pro+', 'pro plus', 'pro', 'plus',
  'max', 'lite', 'mini', 'fe', 'se', 'neo', 'note',
] as const;

const SUBSERIES_KEYWORDS = [
  'gtr', 'gts', 't-rex', 'bip', 'band', 'tank',
  'victus', 'omnibook', 'pavilion', 'envy', 'spectre', 'elitebook', 'probook',
  'thinkpad', 'ideapad', 'thinkbook', 'yoga', 'legion', 'loq',
  'inspiron', 'latitude', 'vostro', 'xps', 'alienware',
  'vivobook', 'zenbook', 'rog', 'tuf',
  'aspire', 'nitro', 'predator', 'katana', 'cyborg', 'prestige',
  'macbook air', 'macbook pro',
];

/**
 * Decode common HTML entities and numeric character references safely.
 */
export function decodeHtmlEntities(input: string): string {
  if (!input) return '';
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&ndash;|&#8211;/gi, '-')
    .replace(/&mdash;|&#8212;/gi, '-')
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return code >= 32 && code <= 126 ? String.fromCharCode(code) : ' ';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return code >= 32 && code <= 126 ? String.fromCharCode(code) : ' ';
    });
}

/**
 * Strip HTML tags, decode HTML entities, collapse whitespace, and cap length cleanly.
 */
export function sanitizeTruncatedDescription(
  raw: string | null | undefined,
  maxLen = 500
): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const stripped = decodeHtmlEntities(raw.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return null;
  if (stripped.length <= maxLen) return stripped;
  return stripped.slice(0, maxLen).trim();
}

export interface PackSizeSpec {
  volumeMl: number | null;
  weightG: number | null;
  oz: number | null;
  packCount: number | null;
}

/**
 * Extract canonical metric volume (ml), weight (g), fl oz/oz, and multipack count from product titles.
 * Guards against cellular generation tokens (3G/4G/5G), wattage (W), battery (mAh), and RAM/storage (GB/TB).
 */
export function extractPackAndSizeSpec(name: string): PackSizeSpec {
  const s = name.toLowerCase();
  let volumeMl: number | null = null;
  let weightG: number | null = null;
  let oz: number | null = null;
  let packCount: number | null = null;

  // Fluid ounces (must run before generic oz)
  const ozMatch = s.match(/\b(\d+(?:\.\d+)?)\s*(?:fl\.?\s*oz|oz)\b/i);
  if (ozMatch) {
    oz = Math.round(parseFloat(ozMatch[1]) * 100) / 100;
  }

  // Metric volume -> normalize to ml (1L == 1000ml)
  const volMatch = s.match(/\b(\d+(?:\.\d+)?)\s*(ml|l|ltrs?|liters?|litres?)\b/i);
  if (volMatch) {
    const val = parseFloat(volMatch[1]);
    const unit = volMatch[2].toLowerCase();
    if (Number.isFinite(val) && val > 0) {
      volumeMl = unit === 'ml' ? Math.round(val * 100) / 100 : Math.round(val * 1000 * 100) / 100;
    }
  }

  // Weight -> normalize to g (1kg == 1000g, 200g == 200gm)
  const wtMatches = [...s.matchAll(/\b(\d+(?:\.\d+)?)\s*(kgs?|gm?s?|grams?|mg|lbs?)\b/gi)];
  for (const m of wtMatches) {
    const rawNum = m[1];
    const val = parseFloat(rawNum);
    const unit = m[2].toLowerCase();
    if (!Number.isFinite(val) || val <= 0) continue;
    // Do NOT misinterpret cellular bands ("3G", "4G", "5G") as grams
    if (unit === 'g' && !rawNum.includes('.') && val >= 2 && val <= 6) {
      continue;
    }
    if (unit.startsWith('kg')) {
      weightG = Math.round(val * 1000 * 100) / 100;
      break;
    } else if (unit === 'mg') {
      weightG = Math.round((val / 1000) * 1000) / 1000;
      break;
    } else if (unit.startsWith('lb')) {
      weightG = Math.round(val * 453.592 * 10) / 10;
      break;
    } else {
      weightG = Math.round(val * 100) / 100;
      break;
    }
  }

  // Explicit multipack / bundle counts ("Pack of 2", "2-Pack", "Twin Pack", "24 Pcs", "2 x 100ml")
  const packOfMatch =
    s.match(/\b(?:pack|box|set|bundle|combo|carton|case)\s+of\s+(\d+)\b/i) ||
    s.match(/\b(\d+)\s*[-\s]?\s*packs?\b/i) ||
    s.match(/\b(\d+)\s*(?:pcs|pieces|pc|sachets|tea\s*bags|bags|caps|capsules|tabs|tablets|wipes|diapers|pads|rolls|sheets|bars|bottles|cans|pouches|units)\b/i) ||
    s.match(/\b(\d+)\s*x\s*\d+(?:\.\d+)?\s*(?:ml|l|ltrs?|g|gm|kg|oz)\b/i) ||
    s.match(/\b\d+(?:\.\d+)?\s*(?:ml|l|ltrs?|g|gm|kg|oz)\s*x\s*(\d+)\b/i);

  if (packOfMatch) {
    const cnt = parseInt(packOfMatch[1], 10);
    if (Number.isFinite(cnt) && cnt >= 1 && cnt <= 2000) {
      packCount = cnt;
    }
  } else if (/\btwin[\s-]?pack\b/i.test(s)) {
    packCount = 2;
  } else if (/\btriple[\s-]?pack\b/i.test(s)) {
    packCount = 3;
  }

  return { volumeMl, weightG, oz, packCount };
}

function numericSpecDiffers(a: number | null, b: number | null): boolean {
  if (a === null && b === null) return false;
  if (a === null || b === null) return true;
  const maxVal = Math.max(a, b);
  return maxVal > 0 && Math.abs(a - b) / maxVal > 0.02;
}

/**
 * True when two titles explicitly conflict in liquid volume, weight, fl oz, or multipack count
 * (e.g. 50ml vs 100ml, 200g vs 500g, 1L vs 2L, Pack of 2 vs single), while allowing equivalent metric forms
 * (e.g. 1L == 1000ml, 200g == 200gm).
 */
export function hasPackSizeConflict(nameA: string, nameB: string): boolean {
  const specA = extractPackAndSizeSpec(nameA);
  const specB = extractPackAndSizeSpec(nameB);
  if (numericSpecDiffers(specA.volumeMl, specB.volumeMl)) return true;
  if (numericSpecDiffers(specA.weightG, specB.weightG)) return true;
  if (numericSpecDiffers(specA.oz, specB.oz)) return true;

  const packEffA = specA.packCount ?? 1;
  const packEffB = specB.packCount ?? 1;
  if ((specA.packCount !== null || specB.packCount !== null) && packEffA !== packEffB) {
    return true;
  }
  return false;
}

const GENERIC_ALPHANUM_UNIT_OR_SPEC_RE =
  /^\d+(?:\.\d+)?(?:gb|tb|mb|kb|gbps|mbps|kbps|tbps|mah|wh|w|watt|watts|hz|khz|mhz|ghz|dpi|cpi|mp|px|p|k|ml|l|ltr|ltrs|litre|litres|liter|liters|g|gm|gms|gram|grams|kg|kgs|mg|mcg|iu|oz|floz|lb|lbs|mm|cm|m|in|inch|inches|ft|cft|ton|tons|btu|rpm|db|fps|v|va|vdc|vac|volt|volts|a|amp|amps|kpa|bar|psi|lpm|cfm|awg|hrs|hr|h|s|ms|ns|min|mins|pc|pcs|piece|pieces|pk|pack|packs|sheets|sheet|ply|caps|tabs|pin|pins|port|ports|slot|slots|core|cores|layer|layers|way|x|st|nd|rd|th)$/i;

const GENERIC_ALPHANUM_WORDS = new Set([
  '1080p', '720p', '1440p', '2160p', '4k', '8k', '4kuhd', 'hdr10', 'hdr10plus',
  '2g', '3g', '4g', '5g', '3d', 't3', 'dc', 'hd', 'fhd', 'uhd', 'qled', 'oled', 'led', 'wifi',
  '2020', '2021', '2022', '2023', '2024', '2025', '2026', '2027',
  '128gb', '256gb', '512gb', '1tb', '2tb', '64gb', '32gb', '16gb',
  '500ml', '100ml', '200ml', '120hz', '60hz', '144hz', '240hz', '100w', '65w',
  'wifi5', 'wifi6', 'wifi6e', 'wifi7',
  'bt5', 'bt50', 'bt51', 'bt52', 'bt53', 'bt54', 'usb2', 'usb3', 'usb4', 'usbc',
  'hdmi2', 'hdmi20', 'hdmi21', 'ddr3', 'ddr4', 'ddr5', 'lpddr4', 'lpddr5', 'lpddr5x',
  'gen1', 'gen2', 'gen3', 'gen4', 'gen5', 'series8', 'series9', 'series10', 'series11',
  '2in1', '3in1', '4in1', '5in1', '6in1', '7in1', '8in1', '9in1', '10in1', '11in1', '12in1',
  'x86', 'x64', 'ps4', 'ps5', 'uv400', 'ph55', 'cat5', 'cat5e', 'cat6', 'cat6a', 'cat7', 'cat8',
  'rj45', 'rj11', 'rs232', 'sata', 'nvme', 'pcie', 'typec', 'usba',
  '150u', '125u', '155h', '125h', '185h', '255h', '275hx', 'dot3', 'dot4',
]);

const ACCESSORY_NOUN_GROUPS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'case', pattern: /\b(?:back\s*cover|silicone?\s*cover|silicone?\s*case|flip\s*cover|phone\s*case|tablet\s*case|book\s*cover|protective\s*case|case|cover|pouch|sleeve)\b/i },
  { label: 'protector', pattern: /\b(?:tempered\s*glass|screen\s*guard|screen\s*protector|privacy\s*glass|lens\s*protector|protector)\b/i },
  { label: 'remote', pattern: /\b(?:remote\s*control|smart\s*remote|tv\s*remote|voice\s*remote|remote)\b/i },
  { label: 'strap', pattern: /\b(?:watch\s*strap|watch\s*band|replacement\s*strap|milanese\s*loop|strap)\b/i },
  { label: 'mount', pattern: /\b(?:wall\s*mount|tv\s*bracket|wall\s*bracket|stand\s*mount|holder|stand)\b/i },
  { label: 'skin', pattern: /\b(?:vinyl\s*skin|skin|sticker|decal)\b/i },
  { label: 'cable', pattern: /\b(?:data\s*cable|charging\s*cable|usb\s*cable|cable)\b/i },
  { label: 'charger', pattern: /\b(?:charger|charging\s*adapter|power\s*adapter|wall\s*adapter)\b/i },
  { label: 'eartips', pattern: /\b(?:ear\s*tips|eartips|ear\s*pads|earpads|cushion)\b/i },
];

/**
 * Extract display/TV/monitor diagonal size in inches (e.g. 43" / 43 Inches / 14.6").
 */
export function extractScreenSizeInches(title: string): number | null {
  if (!title) return null;
  const s = title.toLowerCase().replace(/[″”]/g, '"').replace(/''/g, '"');
  const m =
    s.match(/\b(\d{1,2}(?:\.\d{1,2})?)\s*(?:-?\s*inch(?:es)?|\s*in\b|\s*")/i) ||
    s.match(/\b(?:macbook\s+(?:pro|air)|omnibook|vivobook|zenbook|ideapad|thinkpad|inspiron|victus)\s+(1[3-7])\b/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val) || val < 4 || val > 120) return null;
  return Math.round(val * 100) / 100;
}

/**
 * True when both titles explicitly specify screen sizes in inches and differ by > 0.25".
 */
export function hasScreenSizeConflict(nameA: string, nameB: string): boolean {
  const sA = extractScreenSizeInches(nameA);
  const sB = extractScreenSizeInches(nameB);
  if (sA === null || sB === null) return false;
  return Math.abs(sA - sB) > 0.25;
}

/**
 * Extract air conditioner cooling tonnage (e.g. 1.0, 1.5, 1.6, 2.0) when present.
 */
export function extractAcTonnage(title: string): number | null {
  if (!title) return null;
  const m = title.toLowerCase().match(/\b(\d(?:\.\d{1,2})?)\s*[- ]?\s*tons?\b/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val) || val < 0.5 || val > 10) return null;
  return Math.round(val * 100) / 100;
}

/**
 * Check AC tonnage compatibility. When exact AC model code matches identically
 * (e.g., HSU-19HFAB at 1.5 Ton vs 1.6 Ton), tolerate minor <= 0.25 Ton marketing discrepancies.
 */
export function hasAcTonnageConflict(nameA: string, nameB: string, exactModelCodeMatch = false): boolean {
  const tA = extractAcTonnage(nameA);
  const tB = extractAcTonnage(nameB);
  if (tA === null || tB === null) return false;
  const diff = Math.abs(tA - tB);
  return exactModelCodeMatch ? diff > 0.25 : diff > 0.05;
}

/**
 * Extract explicit color hints from titles such as "(W)", "(Grey)", "Midnight Black".
 */
export function extractColorSuffix(title: string): string | null {
  if (!title) return null;
  const parenW = title.match(/\(\s*(w|b|k|g|s|blk|wht|gry|slv)\s*\)/i);
  if (parenW) {
    const map: Record<string, string> = {
      w: 'White', wht: 'White',
      b: 'Black', blk: 'Black', k: 'Black',
      g: 'Grey', gry: 'Grey',
      s: 'Silver', slv: 'Silver',
    };
    const resolved = map[parenW[1].toLowerCase()];
    if (resolved) return resolved;
  }
  const explicit = title.match(
    /\b(black|white|grey|gray|silver|gold|rose gold|blue|navy|green|red|pink|purple|brown|beige|titanium|graphite)\b/i
  );
  if (explicit) {
    const raw = explicit[1].toLowerCase();
    if (raw === 'gray') return 'Grey';
    return raw.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  }
  return null;
}

/**
 * Prevent merging standalone devices with device-specific accessories
 * (e.g. "Samsung Galaxy A08" vs "Samsung A08 Clear Cover").
 */
export function hasAccessoryCategoryConflict(nameA: string, nameB: string): boolean {
  const matchesA = new Set<string>();
  const matchesB = new Set<string>();
  for (const grp of ACCESSORY_NOUN_GROUPS) {
    if (grp.pattern.test(nameA)) matchesA.add(grp.label);
    if (grp.pattern.test(nameB)) matchesB.add(grp.label);
  }
  if (matchesA.size === 0 && matchesB.size === 0) return false;
  if (matchesA.size === 0 || matchesB.size === 0) return true;
  for (const tag of matchesA) {
    if (matchesB.has(tag)) return false;
  }
  return true;
}

function isBlacklistedModelToken(tok: string): boolean {
  if (tok.length < 4 || tok.length > 24) return true;
  if (!/[a-z]/.test(tok) || !/\d/.test(tok)) return true;
  if (GENERIC_ALPHANUM_UNIT_OR_SPEC_RE.test(tok)) return true;
  if (GENERIC_ALPHANUM_WORDS.has(tok)) return true;
  if (/^(?:\d+(?:gb|tb|mb|gm|ml|kg|w|hz))+$/i.test(tok)) return true;
  if (
    /^(?:spf|ipx?|wifi|bt|usb)\d+[a-z]*$/i.test(tok) ||
    /^(?:level|grade|class|book|part|stage|step|unit|page|vol|volume|year|month|age|size|type|gen|series|edition|pack|set|chapter|colou?r|style|design|shade|item|sku|var|variant)\d+[a-z]?$/i.test(tok) ||
    /^(?:m[1-6](?:pro|max|ultra)?|a1[4-9](?:pro|bionic)?|\d+cores?)$/i.test(tok) ||
    /^(?:i[3579]\d{4,5}[a-z]{0,2}|1[0-5]\d{2,3}[a-z]{1,2}|rtx\d{4}[a-z]*|gtx\d{3,4}[a-z]*|rx\d{4}[a-z]*|ryzen\d|r[3579]\d{4}[a-z]*)$/i.test(tok)
  ) {
    return true;
  }
  if (/^\d+in\d+$/i.test(tok) || /^\d+x\d+(?:mm|cm|m|ml|g)?$/i.test(tok) || /^\d+(?:in|x|pcs?)\d*$/i.test(tok)) {
    return true;
  }
  return false;
}

/**
 * Extract canonical base manufacturer model codes (plus core stem tokens like "19hfab"
 * from "HSU-19HFAB/013WUSDC(W)-T3") while ignoring board-revision suffixes, resolutions,
 * capacities, years, and display descriptors.
 */
export function extractCanonicalModelCodes(title: string, brand?: string | null): string[] {
  if (!title) return [];
  const found = new Set<string>();
  const brandClean = brand ? brand.toLowerCase().replace(/[^a-z0-9]/g, '') : '';

  // Strip slash-attached compressor/PCB revision suffixes after base model code (e.g. HSU-19HFAB/013WUSDC -> HSU-19HFAB)
  const cleaned = title
    .toLowerCase()
    .replace(/([a-z]{2,5}-\d{2,}[a-z0-9]*)\s*\/\s*[0-9a-z()_-]+/gi, '$1')
    .replace(/[()[\]/\\,_\s]+/g, ' ');

  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  for (const seg of rawTokens) {
    const parts = seg.split('-').filter((p) => p && !['t3', 'dc', 'w', 'b', 'blk', 'wht', 'grey', 'gray'].includes(p));
    if (parts.length === 0) continue;

    if (parts.length > 1) {
      // Progressive compact join: HSU-19HFAB -> hsu19hfab; TAC-24T3-Pro-C2 -> tac24t3proc2
      const joined = parts.join('').replace(/[^a-z0-9]/g, '');
      if (!isBlacklistedModelToken(joined)) {
        found.add(joined);
      }
      // Emit clean alpha-prefix stripped stem when tail is strong (>=5 chars with letter+digit, e.g. hsu-19hfab -> 19hfab, wf-1000xm5 -> 1000xm5, sm-a075f -> a075f)
      if (/^[a-z]{2,5}$/.test(parts[0]) && parts.length >= 2) {
        const stem = parts.slice(1).join('').replace(/[^a-z0-9]/g, '');
        if (stem.length >= 5 && !isBlacklistedModelToken(stem)) {
          found.add(stem);
        }
      }
    } else {
      const tok = parts[0].replace(/[^a-z0-9]/g, '');
      if (tok === brandClean) continue;
      if (!isBlacklistedModelToken(tok)) {
        found.add(tok);
        // Handle fused hyphenless AC/Samsung codes like "hsu19hfab" -> also add core stem "19hfab"
        const fusedMatch = tok.match(/^(?:hsu|hwm|gs|es|cs|dw|hrf|sm)(\d{2,}[a-z]{2,}\d*)$/);
        if (fusedMatch && fusedMatch[1].length >= 5 && !isBlacklistedModelToken(fusedMatch[1])) {
          found.add(fusedMatch[1]);
        }
      }
    }
  }

  // Fold compact series+tier pairs (e.g. "S11 Ultra" -> "s11ultra", "S9 FE" -> "s9fe")
  const seriesTierMatches = [
    ...title
      .toLowerCase()
      .matchAll(/\b([asmgzf]\d{1,2})\s+(ultra|pro\s*max|pro|plus|fe|lite|mini|max)\b/gi),
  ];
  for (const m of seriesTierMatches) {
    const code = `${m[1]}${m[2].replace(/\s+/g, '')}`.toLowerCase();
    if (!isBlacklistedModelToken(code)) {
      found.add(code);
    }
  }

  return Array.from(found);
}

/**
 * Backward-compatible alias used across matching & indexing.
 */
export function extractSpecificModelCodes(title: string, brand?: string | null): string[] {
  return extractCanonicalModelCodes(title, brand);
}

const CANONICAL_FILLER_PHRASES = [
  /\bwith\s+official\s+(?:brand\s+)?warranty\b/gi,
  /\bofficial\s+(?:brand\s+)?warranty\b/gi,
  /\b(?:1|2)\s*years?\s+(?:official\s+)?warranty\b/gi,
  /\bwith\s+free\s+shipping\b/gi,
  /\bfree\s+shipping\b/gi,
  /\bprice\s+in\s+pakistan\b/gi,
  /\bpta\s+approved\b/gi,
  /\bnon[\s-]?pta\b/gi,
  /\b100%\s*original\b/gi,
  /\bair\s+conditioner\b/gi,
  /\bwashing\s+machine\b/gi,
];

const CANONICAL_STOPWORDS = new Set([
  'with', 'for', 'and', 'the', 'of', 'in', 'by', 'on', 'to', 'a', 'an', 'or', 'from',
  'smart', 'fhd', 'uhd', '4k', '8k', 'inches', 'inch', 'led', 'tv', 'qled', 'oled',
  'inverter', 'split', 't3', 'dc', 'original', '100', 'new', 'latest', 'model', 'official',
  'warranty', 'edition', 'series', 'dual', 'sim', 'pin', 'pack', 'best', 'quality', 'genuine',
  'pakistan', 'ac',
]);

/**
 * Build a filler-word and word-order agnostic canonical fingerprint for deduplicating
 * retailer titles regardless of marketing token shuffling.
 */
export function buildCanonicalSignature(
  title: string,
  brand?: string | null,
  _category?: string | null
): { signature: string; coreTokens: string[] } {
  let s = decodeHtmlEntities(title || '').toLowerCase();
  for (const pat of CANONICAL_FILLER_PHRASES) {
    s = s.replace(pat, ' ');
  }
  s = s
    .replace(/\bsamsung\s+(?:galaxy\s+)?([asmzf]\d{2,3}[a-z]?)\b/gi, 'samsung galaxy $1')
    .replace(/\b(\d{1,2})\s*[\/+]\s*(\d{2,4})\s*(gb|tb)\b/gi, '$1gb $2$3')
    .replace(/\b(\d{1,3})\s*gb\s*[\/+,]\s*(\d{1,4})\s*(gb|tb)\b/gi, '$1gb $2$3')
    .replace(/\b(2|3|4|6|8|12|16|24|32)\s*[\/+]\s*(16|32|64|128|256|512|1024)\b(?!\s*(?:\/|mp|hz|fps|w|watts?|mah|ml|l|g|kg|mm|cm|in|["″]))/gi, '$1gb $2gb')
    .replace(/\b(\d{1,4})\s*(gb|tb)\s*(?:[-–,]\s*|\s+)(\d{1,3})\s*gb\s*ram\b/gi, '$1$2 $3gb')
    .replace(/([a-z]{2,5}-\d{2,}[a-z0-9]*)\s*\/\s*[0-9a-z()_-]+/gi, '$1')
    .replace(/[″”]/g, '"')
    .replace(/\b(\d{1,2}(?:\.\d{1,2})?)\s*(?:-?\s*inch(?:es)?|")/gi, '$1in')
    .replace(/\b(\d(?:\.\d{1,2})?)\s*tons?\b/gi, '$1ton')
    .replace(/\b(\d+(?:\.\d+)?)\s*(?:gms?|grams?)\b/gi, '$1g')
    .replace(/\b(\d+(?:\.\d+)?)\s*(?:ltrs?|liters?|litres?)\b/gi, '$1l')
    .replace(/\b(\d+)\s*(ml|gb|tb|mah|hz|w)\b/gi, '$1$2')
    .replace(/\bsmart[\s-]watch\b/gi, 'smartwatch')
    .replace(/\bpower\s*bank\b/gi, 'powerbank')
    .replace(/([a-z0-9])-([a-z0-9])/gi, '$1$2')
    .replace(/[^a-z0-9.+]+/g, ' ')
    .trim();

  const tokenSet = new Set<string>();
  if (brand && brand.trim()) {
    for (const bt of brand.toLowerCase().split(/\s+/)) {
      const c = bt.replace(/[^a-z0-9]/g, '');
      if (c && !CANONICAL_STOPWORDS.has(c)) tokenSet.add(c);
    }
  }
  for (const raw of s.split(/\s+/)) {
    const clean = raw.replace(/^\.+|\.+$/g, '');
    if (!clean) continue;
    if (CANONICAL_STOPWORDS.has(clean)) continue;
    tokenSet.add(clean);
  }

  const coreTokens = Array.from(tokenSet).sort();
  return { signature: coreTokens.join(' '), coreTokens };
}

/**
 * Detect whether two normalised product names represent conflicting
 * product families. Returns true if they should NOT be merged.
 * False positives are safe (just prevents merge). False negatives corrupt data.
 */
export function isConflictingProductFamily(nameA: string, nameB: string): boolean {
  const a = nameA.toLowerCase().trim();
  const b = nameB.toLowerCase().trim();
  if (a === b) return false;

  // Check subseries keywords (e.g. Amazfit GTR vs Amazfit T-Rex)
  for (const kw of SUBSERIES_KEYWORDS) {
    const hasA = new RegExp(`\\b${kw.replace('-', '[\\s-]')}\\b`, 'i').test(a);
    const hasB = new RegExp(`\\b${kw.replace('-', '[\\s-]')}\\b`, 'i').test(b);
    if (hasA !== hasB) return true;
  }

  // Strict pack size / volume / weight isolation
  if (hasPackSizeConflict(a, b)) return true;

  // Screen size (inches) isolation (43" vs 55")
  if (hasScreenSizeConflict(a, b)) return true;

  // Refrigerator / freezer cubic-feet capacity isolation (18 CFT vs 20 CFT)
  const cftA = a.match(/\b(\d{1,2}(?:\.\d+)?)\s*(?:cft|cu\.?\s*ft)\b/i);
  const cftB = b.match(/\b(\d{1,2}(?:\.\d+)?)\s*(?:cft|cu\.?\s*ft)\b/i);
  if (cftA && cftB && Math.abs(parseFloat(cftA[1]) - parseFloat(cftB[1])) >= 0.5) {
    return true;
  }

  // Soundbar / Home Theater audio system vs Television isolation (e.g. Samsung Q70T Soundbar vs Q70T QLED TV)
  const audioRe = /\b(?:sound\s*bar|home\s*theat(?:er|re)|subwoofer|\d\.\d(?:\.\d)?\s*channel)\b/i;
  const tvRe = /\b(?:qled|oled|uhd|fhd|smart|led|android|google)\s+tv\b|\btelevision\b/i;
  if ((audioRe.test(a) && tvRe.test(b)) || (audioRe.test(b) && tvRe.test(a))) {
    return true;
  }

  // Accessory vs standalone device isolation
  if (hasAccessoryCategoryConflict(a, b)) return true;

  // Men vs Women fragrance/apparel isolation
  const isMen = (s: string) => /\b(?:for\s+men|pour\s+homme|mens|men's)\b/i.test(s);
  const isWomen = (s: string) => /\b(?:for\s+women|pour\s+femme|ladies|womens|women's)\b/i.test(s);
  if ((isMen(a) && isWomen(b)) || (isWomen(a) && isMen(b))) return true;

  // Explicit physical size-word isolation (Small vs Medium vs Large vs XL)
  const szA = a.match(/\b(small|medium|large|x-?large|xxl|xl)\b/i)?.[1].toLowerCase().replace('-', '');
  const szB = b.match(/\b(small|medium|large|x-?large|xxl|xl)\b/i)?.[1].toLowerCase().replace('-', '');
  if (szA && szB && szA !== szB) return true;

  // Printer ink / toner cartridge color isolation (Cyan vs Magenta vs Yellow)
  if (/\b(?:ink|toner|cartridge|officejet|deskjet|laserjet|pixma|ecotank)\b/i.test(`${a} ${b}`)) {
    const inkA = a.match(/\b(cyan|magenta|yellow|black|tri-?colou?r)\b/i)?.[1].toLowerCase();
    const inkB = b.match(/\b(cyan|magenta|yellow|black|tri-?colou?r)\b/i)?.[1].toLowerCase();
    if ((inkA || inkB) && inkA !== inkB) return true;
  }

  // Multi-in-1 hub / appliance conflict (e.g. 6-in-1 vs 11-in-1)
  const in1A = a.match(/\b(\d+)\s*[-\s]?in\s*[-\s]?1\b/i);
  const in1B = b.match(/\b(\d+)\s*[-\s]?in\s*[-\s]?1\b/i);
  if (in1A && in1B && in1A[1] !== in1B[1]) return true;

  // USB connector conflict on chargers/cables (Lightning vs USB-C / Micro USB)
  const connA = a.match(/\b(lightning|type[\s-]?c|usb[\s-]?c|micro[\s-]?usb)\b/i)?.[1].toLowerCase().replace(/[\s-]+/g, '-');
  const connB = b.match(/\b(lightning|type[\s-]?c|usb[\s-]?c|micro[\s-]?usb)\b/i)?.[1].toLowerCase().replace(/[\s-]+/g, '-');
  const normConn = (c?: string) => (c === 'usb-c' ? 'type-c' : c);
  if ((connA && !connB) || (!connA && connB) || (connA && connB && normConn(connA) !== normConn(connB))) {
    return true;
  }

  // Explicit charger/appliance wattage isolation (e.g. 30W vs 65W, 20W vs 45W)
  const wA = a.match(/\b(\d{2,4})\s*w(?:atts?)?\b/i);
  const wB = b.match(/\b(\d{2,4})\s*w(?:atts?)?\b/i);
  if (wA && wB) {
    const valA = parseInt(wA[1], 10);
    const valB = parseInt(wB[1], 10);
    if (valA > 0 && valB > 0 && Math.max(valA, valB) / Math.min(valA, valB) > 1.25) return true;
  }

  // Fragrance concentration isolation (EDP vs EDT vs EDC vs Parfum Extrait)
  const conc = (s: string): string | null => {
    if (/\b(?:eau\s+de\s+parfum|edp)\b/i.test(s)) return 'edp';
    if (/\b(?:eau\s+de\s+toilette|edt)\b/i.test(s)) return 'edt';
    if (/\b(?:eau\s+de\s+cologne|edc)\b/i.test(s)) return 'edc';
    if (/\b(?:extrait|parfum)\b/i.test(s)) return 'parfum';
    return null;
  };
  const cA = conc(a);
  const cB = conc(b);
  if (cA && cB && cA !== cB) return true;

  // Fragrance / FMCG variant flankers (intense, elixir, extreme, absolu, escape, infinite, noir, skincare)
  for (const fk of ['intense', 'elixir', 'extreme', 'absolu', 'escape', 'infinite', 'noir', 'skincare']) {
    const hasA = new RegExp(`\\b${fk}\\b`, 'i').test(a);
    const hasB = new RegExp(`\\b${fk}\\b`, 'i').test(b);
    if (hasA !== hasB) return true;
  }

  // Roman numeral / generation marker isolation (e.g. Nikon Z6 vs Nikon Z6 II)
  const extractGenMarker = (s: string) => {
    const m = s.match(/\b(?:(ii|iii|iv|v)|(mk\s*[2-5])|(gen\s*[2-5]))\b/i);
    return m ? m[0].replace(/\s+/g, '').toLowerCase() : null;
  };
  if (extractGenMarker(a) !== extractGenMarker(b)) return true;

  // Specific alphanumeric model-code isolation when both titles specify distinct codes (e.g. 43s51k vs 43s59k)
  const codesA = extractCanonicalModelCodes(a);
  const codesB = extractCanonicalModelCodes(b);
  let hasExactSpecificModelCodeOverlap = false;
  if (codesA.length > 0 && codesB.length > 0) {
    const setB = new Set(codesB);
    hasExactSpecificModelCodeOverlap = codesA.some((c) => setB.has(c));
    if (!hasExactSpecificModelCodeOverlap) return true;
  }

  // AC tonnage isolation: allow minor 1.5T vs 1.6T discrepancy ONLY when exact AC model code matches identically
  if (hasAcTonnageConflict(a, b, hasExactSpecificModelCodeOverlap)) return true;

  const getTiers = (name: string): string[] => {
    const found: string[] = [];
    for (const mod of TIER_MODIFIERS) {
      const re = new RegExp(`\\b${mod.replace('+', '\\+')}\\b`, 'i');
      if (re.test(name)) found.push(mod);
    }
    return found;
  };

  const tiersA = getTiers(a);
  const tiersB = getTiers(b);

  if (tiersA.length !== tiersB.length) return true;

  const sortedA = [...tiersA].sort().join(',');
  const sortedB = [...tiersB].sort().join(',');
  if (sortedA !== sortedB) return true;

  if (hasExactSpecificModelCodeOverlap) {
    return false;
  }

  const getModelNumbers = (name: string): string[] => {
    // Strip known merchandising, technical specs, screen sizes, resolutions, and metric pack units
    const cleaned = name
      .toLowerCase()
      .replace(/[″”]/g, '"')
      .replace(/''/g, '"')
      .replace(/\bipx?\d+\b/gi, ' ')
      .replace(/\b\d{1,2}(?:\.\d{1,2})?\s*(?:-?\s*inch(?:es)?|\s*in\b|\s*")/gi, ' ')
      .replace(/\b\d+\s*x\s*\d+\b/gi, ' ')
      .replace(/(?<![\d/+])\b(?:2|3|4|6|8|12|16|24|32)\s*[\/+]\s*(?:16|32|64|128|256|512|1024|2048)(?:\s*(?:GB|TB))?\b/gi, ' ')
      .replace(/\b\d+(?:\.\d+)?\s*(?:w|watt|watts|mah|db|hours?|h|hrs?|hz|khz|nits|fps|cft|ton|btu|meter|m|mm|cm|in|inch|inches|gb|tb)\b/gi, ' ')
      .replace(/\b\d+(?:\.\d+)?\s*(?:ml|ltrs?|liters?|litres?|kgs?|gms?|grams?|mg|fl\.?\s*oz|oz|lbs?)\b/gi, ' ')
      .replace(/\b(?:0?\.\d+|[1789]|\d{2,4})\s*(?:l|g)\b/gi, ' ')
      .replace(/\b\d+\s*(?:day|days|month|months|year|years)\b/gi, ' ')
      .replace(/\b(?:upto|up to)\s*\d+\b/gi, ' ');

    const nums = [...cleaned.matchAll(/\b([a-z]?\d{1,4}[a-z]?)\b/gi)];
    return nums.map(m => m[1].toLowerCase());
  };

  const modelsA = getModelNumbers(a);
  const modelsB = getModelNumbers(b);
  if (modelsA.length !== modelsB.length) return true;
  for (let i = 0; i < modelsA.length; i++) {
    if (modelsA[i] !== modelsB[i]) return true;
  }

  return false;
}

// ────────────────────────────────────────────────────────────────────────────
// Variant spec comparison (NULL = unknown semantics)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Compare a scraped spec value against an existing variant spec value.
 *
 * NULL on the scraped side means "unknown" (the source didn't report it),
 * NOT "different". Only explicit conflicting values constitute a mismatch.
 *
 *   (null, 8)   → true   (unknown, compatible)
 *   (8, null)   → true   (unknown, compatible)
 *   (8, 8)      → true   (explicit match)
 *   (8, 12)     → false  (explicit conflict)
 */
export function specsCompatible(
  scrapedValue: number | string | null | undefined,
  existingValue: number | string | null | undefined
): boolean {
  if (scrapedValue === null || scrapedValue === undefined) return true;
  if (existingValue === null || existingValue === undefined) return true;

  if (typeof scrapedValue === 'string' && typeof existingValue === 'string') {
    return scrapedValue.toLowerCase().trim() === existingValue.toLowerCase().trim();
  }

  return scrapedValue === existingValue;
}

// ────────────────────────────────────────────────────────────────────────────
// Canonical Smartphone Key & PTA Status Isolation (Increment 10B.1)
// ────────────────────────────────────────────────────────────────────────────

export type PhonePtaStatus = 'pta' | 'non_pta' | 'jv' | 'cpid' | 'unknown';

export interface CanonicalPhoneKey {
  brandKey: string;
  modelKey: string;
  ptaStatus: PhonePtaStatus;
  modifiers: string[];
}

const PHONE_MODIFIERS = new Set([
  '4g', '5g', 'lte', 'pro', 'max', 'promax', 'proplus', 'ultra', 'plus', 'lite',
  'fe', 'mini', 'se', 'neo', 'turbo', 'gt', 'fold', 'flip', 'air', 'prime',
  'core', 'play', 'power', 'edge', 'racing', 'active', 'youth', 'classic',
]);

const KNOWN_PHONE_BRANDS = [
  'samsung', 'apple', 'xiaomi', 'redmi', 'poco', 'infinix', 'tecno', 'vivo',
  'oppo', 'realme', 'oneplus', 'honor', 'nokia', 'google', 'motorola', 'huawei',
  'itel', 'sparx', 'dcode', 'vgotel', 'sego', 'nothing', 'zte', 'sony', 'meizu',
];

/**
 * Extract canonical smartphone model identity while treating "Galaxy" as optional
 * for Samsung A/S/M/F/Z phones and stripping color words (including common typos
 * like "Voilet") and hardware marketing boilerplate ("Dust Protected", "6.7 Inches",
 * "PLS LCD Display", "5000mAh Battery", etc.), while strictly isolating modifiers
 * (4G/5G/Pro/Pro Max/Ultra/Plus/Lite/FE/etc.) and PTA Approved vs Non-PTA/JV status.
 */
export function extractPhoneModelKey(
  rawName: string,
  brandName?: string | null
): CanonicalPhoneKey | null {
  const decoded = decodeHtmlEntities(rawName || '');
  let s = decoded.toLowerCase();

  let ptaStatus: PhonePtaStatus = 'unknown';
  if (/\b(?:non[\s-]?pta|without\s+pta)\b/i.test(s)) {
    ptaStatus = 'non_pta';
  } else if (/\bcpid(?:\s*approved)?\b/i.test(s)) {
    ptaStatus = 'cpid';
  } else if (/\bjv\b/i.test(s)) {
    ptaStatus = 'jv';
  } else if (/\bpta(?:\s*approved)?\b/i.test(s)) {
    ptaStatus = 'pta';
  }

  // Strip RAM/storage tokens FIRST before converting "+" to " plus "
  s = s
    .replace(/\b(\d{1,2})\s*[\/+]\s*(\d{2,4})\s*(?:gb|tb)?\b/gi, ' ')
    .replace(/\b(\d{1,4})\s*(?:gb|tb)\s*(?:[-–,]\s*|\s+)(\d{1,3})\s*gb\s*ram\b/gi, ' ')
    .replace(/\b(\d{1,3})\s*gb\s*(?:[\/+,]|and)?\s*(\d{1,4})\s*(?:gb|tb)\b/gi, ' ')
    .replace(/\b(\d{1,4})\s*(?:gb|tb)\b(?:\s*(?:ram|rom|storage|ssd|internal))?/gi, ' ')
    .replace(/\(\s*\)/g, ' ');

  // Preserve tier/grade "+" distinction ("Pro+" -> "pro plus", "Z3+" -> "z3 plus")
  s = s.replace(/\bpro\s*\+/g, ' pro plus ').replace(/([a-z0-9])\+(?!\d)/g, '$1 plus ');

  // Strip retailer marketing boilerplate and hardware spec essays (keeping model codes intact)
  const stripPatterns: RegExp[] = [
    /\bwith\s+official\s+(?:brand\s+)?warranty\b/gi,
    /\bofficial\s+(?:brand\s+)?warranty\b/gi,
    /\b(?:brand\s+)?warranty\b/gi,
    /\b\d+\s*years?\s*(?:official\s*)?warranty\b/gi,
    /\b(?:non[\s-]?pta|without\s+pta|cpid(?:\s*approved)?|pta\s*approved|pta)\b/gi,
    /\b(?:dual[\s-]?sim|single[\s-]?sim|hybrid[\s-]?sim|e-?sim)\b/gi,
    /\bfactory\s*unlocked\b/gi,
    /\b(?:pin\s*pack|box\s*pack|100%\s*original|global\s*version|price\s*in\s*pakistan|free\s*shipping)\b/gi,
    /\b(?:smartphone|smart\s+phone|mobile\s+phone|mobile\s+set|cell\s*phone)\b/gi,
    /\b\d{1,2}(?:\.\d{1,2})?\s*(?:-?\s*inch(?:es)?|["″])\s*(?:hd\+?|fhd\+?|uhd|qhd\+?|amoled|super\s*amoled|ips|pls|lcd|oled|ltpo)?\s*(?:display|screen)?\b/gi,
    /\b(?:pls|ips|tft)\s*lcd\s*(?:display|screen)?\b/gi,
    /\b(?:super\s+)?amoled\s*(?:display|screen)?\b/gi,
    /\b(?:lcd|oled|retina|hd\+?)\s*(?:display|screen)\b/gi,
    /\b\d{3,5}\s*mah(?:\s*battery)?\b/gi,
    /\b\d{1,3}\s*w\b(?:\s*fast\s*charg\w*)?/gi,
    /\b\d{1,3}\s*mp\b(?:\s*(?:ai|rear|front|main|selfie|dual|triple|quad)?\s*camera)?/gi,
    /\bip\d{2}\b(?:\s*dust(?:\s+(?:tight|protected))?(?:\s*(?:&|and)\s*water\s*resistant)?|\s*water\s*resistant)?/gi,
    /\bdust\s*(?:tight|protected)?(?:\s*(?:&|and)\s*water\s*resistant)?\b/gi,
    /\bwater\s*resistant\b/gi,
    /\b(?:octa|quad|hexa)[\s-]?core\b/gi,
    /\bandroid\s*\d+(?:\.\d+)?\b/gi,
    /\b(?:5g|4g)\s*smartphone\b/gi,
  ];
  for (const pat of stripPatterns) {
    s = s.replace(pat, ' ');
  }

  // Strip swatch letter artifacts before colors (e.g. ",B Light Voilet" -> "Light Voilet")
  s = s.replace(/(?:^|,)\s*[a-z]\b(?=\s+(?:light|dark|cosmic|deep|natural|desert|midnight|obsidian|onyx|phantom|titanium|awesome|ocean|sand|mist|lime|marble|ice|space|pearl|black|white|silver|gold|blue|green|purple|violet|voilet|gray|grey|pink|red|teal|bronze|cream|mint|coral|orange|yellow))/gi, ' ');

  // Strip parenthesized, multi-word, and trailing retail color names (including typos like "voilet")
  s = s
    .replace(
      /\(\s*(?:cosmic\s+orange|deep\s+blue|midnight\s+black|obsidian\s+black|dark\s+blue|light\s+(?:violet|voilet|green|blue)|ocean\s+blue|sand\s+gold|mist\s+purple|lime\s+green|space\s+gray|natural\s+titanium|desert\s+titanium|black\s+titanium|white\s+titanium|black|white|silver|gold|blue|green|purple|violet|voilet|gray|grey|pink|red|teal|bronze|cream|mint|coral|orange|yellow|titanium|desert|ultramarine|starlight)\s*\)/gi,
      ' '
    )
    .replace(
      /\b(?:midnight\s+black|obsidian\s+black|onyx\s+black|phantom\s+black|cosmic\s+orange|deep\s+blue|natural\s+titanium|desert\s+titanium|black\s+titanium|white\s+titanium|blue\s+titanium|titanium\s+(?:black|gray|grey|white|silver|desert|natural|blue)|awesome\s+(?:black|white|navy|iceblue|lilac|lemon|violet|voilet)|ocean\s+blue|dark\s+blue|light\s+(?:blue|violet|voilet|green)|sand\s+gold|mist\s+purple|lime\s+green|marble\s+gray|ice\s+blue|space\s+gray|pearl\s+white|starlight|ultramarine)\b/gi,
      ' '
    );

  let prevLen = -1;
  while (s.length !== prevLen) {
    prevLen = s.length;
    s = s
      .replace(
        /(?:,|\s-\s|\s+in|\s+)\s*\b(?:black|white|silver|gold|blue|green|purple|violet|voilet|gray|grey|pink|red|teal|bronze|cream|mint|coral|orange|yellow|desert)\b\s*$/gi,
        ''
      )
      .trim();
  }

  // Treat "Galaxy" as optional for Samsung A/S/M/F/Z smartphones
  s = s.replace(/\bsamsung\s+(?:galaxy\s+)?([asmzf]\d{1,3}[a-z]?)\b/gi, 'samsung galaxy $1');
  s = s.replace(/\bpro\s+max\b/g, 'promax').replace(/\bpro\s+plus\b/g, 'proplus');

  const normBrand = brandName ? brandName.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  const cleaned = s.replace(/[^a-z0-9.]+/g, ' ').replace(/(?:^|\s)\.|\.(?=\s|$)/g, ' ').trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  let brandKey = normBrand;
  if (!brandKey) {
    const firstMatch = KNOWN_PHONE_BRANDS.find((b) => tokens.includes(b));
    if (firstMatch) brandKey = firstMatch;
  }
  if (brandKey === 'redmi' || brandKey === 'poco') brandKey = 'xiaomi';
  if (!brandKey) brandKey = tokens[0];

  const stopWords = new Set([
    'with', 'and', 'for', 'the', 'by', 'of', 'in', 'set', 'display', 'battery',
    'camera', 'official', 'warranty', 'sim', 'dual', 'single', 'protected', 'tight',
    'water', 'resistant', 'dust', 'approved',
  ]);
  const modelTokens: string[] = [];
  const modifiers: string[] = [];

  for (const tok of tokens) {
    if (stopWords.has(tok)) continue;
    if (tok === brandKey) continue;
    if (brandKey === 'xiaomi' && tok === 'xiaomi') continue;
    if (PHONE_MODIFIERS.has(tok)) modifiers.push(tok);
    modelTokens.push(tok);
  }

  if (modelTokens.length === 0) return null;
  const joined = modelTokens.join(' ');
  if (!/\d|\b(?:fold|flip|find|magic|pixel|razr|nord)\b/i.test(joined)) return null;

  modifiers.sort();
  return {
    brandKey,
    modelKey: normalizeProductName(joined),
    ptaStatus,
    modifiers,
  };
}

/**
 * PTA Approved vs Non-PTA / JV isolation:
 * Non-PTA and JV listings NEVER compare against PTA Approved or unknown listings.
 */
export function phonePtaCompatible(a: PhonePtaStatus, b: PhonePtaStatus): boolean {
  if (a === 'non_pta' || b === 'non_pta') return a === b;
  if (a === 'jv' || b === 'jv') return a === b;
  if (a === 'cpid' || b === 'cpid') return a === b;
  return true;
}
