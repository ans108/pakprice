/**
 * Increment 15 — Leading-Token Brand Extractor & Collision Guardlist
 *
 * Eliminates brand hijacking where generic-word brands (e.g. "Noise", "Max",
 * "Pure", "Prime", "Royal", "Nothing", "Nova", "Aura", "Boss") steal products
 * made by real brands whenever those words appear mid-title (such as
 * "QCY T13 Active Noise Cancelling Wireless Earbuds" being misassigned to Noise).
 */

export const COLLISION_BRAND_GUARDLIST = new Set<string>([
  'noise', 'nothing', 'one', 'air', 'smart', 'classic', 'star', 'royal', 'master',
  'power', 'prime', 'focus', 'wave', 'pure', 'touch', 'black', 'red', 'gold',
  'boss', 'pro', 'max', 'mini', 'plus', 'ultra', 'lite', 'basic', 'select',
  'choice', 'home', 'life', 'style', 'time', 'nova', 'aura', 'edge', 'core',
]);

/** Common product-line prefixes that resolve unambiguously to their parent brand. */
const PRODUCT_LINE_BRAND_ALIASES: Record<string, string> = {
  iphone: 'apple',
  ipad: 'apple',
  macbook: 'apple',
  airpods: 'apple',
  galaxy: 'samsung',
  redmi: 'xiaomi',
  poco: 'xiaomi',
  mi: 'xiaomi',
};

const NOISE_CONTEXT_RE = /\b(?:noise[\s-]*cancell?(?:ing|ation)|low[\s-]*noise|anti[\s-]*noise|active[\s-]*noise)\b/gi;

export function normalizeBrandKey(raw: string | null | undefined): string {
  if (!raw) return '';
  return String(raw)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '');
}

export function slugifyBrandKey(raw: string | null | undefined): string {
  if (!raw) return '';
  return String(raw)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]+/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function isGuardlistBrand(brandOrSlug: string | null | undefined): boolean {
  const norm = normalizeBrandKey(brandOrSlug);
  return norm.length > 0 && COLLISION_BRAND_GUARDLIST.has(norm);
}

/**
 * Check whether the word "noise" appears inside a noise-cancellation context
 * rather than as a standalone brand token.
 */
export function hasNoiseOnlyInAcousticContext(title: string): boolean {
  if (!title) return false;
  const stripped = title.replace(NOISE_CONTEXT_RE, ' ');
  return !/\bnoise\b/i.test(stripped);
}

function tokenizeLeading(title: string): string[] {
  const cleaned = String(title || '')
    .replace(/^[\s"'“”‘’([{\-–—•|]+/, '')
    .replace(/[,:;()[\]{}|•–—/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return [];
  return cleaned.split(' ').filter(Boolean);
}

export interface LeadingBrandResult {
  /** Normalized brand slug (e.g., 'qcy', 'sony', 'noise', 'apple') or null */
  brandSlug: string | null;
  /** How the brand was resolved */
  reason:
    | 'leading_bigram'
    | 'leading_token'
    | 'leading_alias'
    | 'structured_brand'
    | 'none';
}

/**
 * Resolve the true brand of a product strictly prioritizing the leading 1–2 tokens
 * of `title`, and enforcing the Collision Brand Guardlist on mid-title hits.
 *
 * Rules:
 *   1. If token[0..1] matches a known 2-word brand (e.g., "Black Decker", "TP Link"), return it.
 *   2. If token[0] matches a known brand OR canonical product-line alias ("iPhone" -> "apple",
 *      "Galaxy" -> "samsung", "Redmi" -> "xiaomi"), return it — including guardlist brands
 *      like "Noise ColorFit Pro 5 Smartwatch" -> "noise" because it IS at position 0!
 *   3. Otherwise, accept `structuredBrand` ONLY if:
 *      - It is NOT `"noise"` in a title where `"noise"` only appears in acoustic/cancellation context, AND
 *      - If it IS on the guardlist, it is explicitly passed via `structuredBrand` while token[0] is NOT a different known brand.
 */
const KNOWN_BRAND_MAP_CACHE = new WeakMap<Set<string>, { size: number; map: Map<string, string> }>();

function getKnownBrandNormMap(knownBrands: Iterable<string>): Map<string, string> {
  if (knownBrands instanceof Set) {
    const cached = KNOWN_BRAND_MAP_CACHE.get(knownBrands);
    if (cached && cached.size === knownBrands.size) return cached.map;
    const map = new Map<string, string>();
    for (const b of knownBrands) {
      const slug = slugifyBrandKey(b);
      const norm = normalizeBrandKey(b);
      if (slug && norm) map.set(norm, slug);
    }
    KNOWN_BRAND_MAP_CACHE.set(knownBrands, { size: knownBrands.size, map });
    return map;
  }
  const map = new Map<string, string>();
  for (const b of knownBrands) {
    const slug = slugifyBrandKey(b);
    const norm = normalizeBrandKey(b);
    if (slug && norm) map.set(norm, slug);
  }
  return map;
}

export function extractLeadingBrand(
  title: string,
  knownBrands: Iterable<string>,
  structuredBrand?: string | null
): LeadingBrandResult {
  const knownByNorm = getKnownBrandNormMap(knownBrands);

  const tokens = tokenizeLeading(title);
  if (tokens.length >= 2) {
    const bigramRaw = `${tokens[0]} ${tokens[1]}`;
    const bigramNorm = normalizeBrandKey(bigramRaw);
    if (bigramNorm.length >= 4 && knownByNorm.has(bigramNorm)) {
      const slug = knownByNorm.get(bigramNorm)!;
      // Only accept a guardlist bigram? Guardlist entries are single-word, so safe!
      return { brandSlug: slug, reason: 'leading_bigram' };
    }
  }

  if (tokens.length >= 1) {
    const tok0Raw = tokens[0];
    const tok0Norm = normalizeBrandKey(tok0Raw);

    // Sub-brand/product-line aliases take priority for unambiguous flagship families
    if (tok0Norm in PRODUCT_LINE_BRAND_ALIASES) {
      const target = PRODUCT_LINE_BRAND_ALIASES[tok0Norm];
      return { brandSlug: knownByNorm.get(target) || target, reason: 'leading_alias' };
    }

    // Leading token matches a known brand (guardlist brands ARE allowed at position 0!)
    if (tok0Norm && knownByNorm.has(tok0Norm)) {
      // Extra acoustic guard: "Noise cancelling ..." at position 0 is a descriptor, NOT brand Noise!
      if (tok0Norm === 'noise' && tokens.length >= 2 && /^cancell?(?:ing|ation)$/i.test(tokens[1])) {
        // Fall through to structuredBrand check
      } else {
        return { brandSlug: knownByNorm.get(tok0Norm)!, reason: 'leading_token' };
      }
    }
  }

  // Fallback to explicit retailer structured brand when title did NOT start with another known brand
  if (structuredBrand) {
    const sNorm = normalizeBrandKey(structuredBrand);
    const sSlug = slugifyBrandKey(structuredBrand);
    if (sNorm) {
      if (sNorm in PRODUCT_LINE_BRAND_ALIASES) {
        const target = PRODUCT_LINE_BRAND_ALIASES[sNorm];
        return { brandSlug: knownByNorm.get(target) || target, reason: 'structured_brand' };
      }
      if (sNorm === 'noise' && hasNoiseOnlyInAcousticContext(title) && /\bnoise\b/i.test(title)) {
        return { brandSlug: null, reason: 'none' };
      }
      return { brandSlug: knownByNorm.get(sNorm) || sSlug, reason: 'structured_brand' };
    }
  }

  return { brandSlug: null, reason: 'none' };
}

/**
 * Determine whether an existing DB product's `brand_id` was hijacked by a generic/mid-title
 * brand (e.g., "Noise" stealing "QCY T13 Active Noise Cancelling Wireless Earbuds", or
 * "Max" stealing "Pitaka iPhone 18 Pro Max Edge Case").
 */
export function detectHijackedBrand(
  title: string,
  currentBrandSlug: string | null | undefined,
  knownBrandSlugs: Set<string>
): { hijacked: boolean; trueBrandSlug: string | null; reason: string } {
  const curSlug = slugifyBrandKey(currentBrandSlug);
  const tokens = tokenizeLeading(title);
  if (tokens.length === 0) return { hijacked: false, trueBrandSlug: null, reason: 'empty_title' };

  const tok0Norm = normalizeBrandKey(tokens[0]);
  const bigramNorm = tokens.length >= 2 ? normalizeBrandKey(`${tokens[0]} ${tokens[1]}`) : '';

  const knownByNorm = getKnownBrandNormMap(knownBrandSlugs);

  // Ignore if leading token is generic stopword or not a known brand
  let leadingSlug: string | null = null;
  if (bigramNorm && bigramNorm.length >= 4 && knownByNorm.has(bigramNorm)) {
    leadingSlug = knownByNorm.get(bigramNorm)!;
  } else if (tok0Norm in PRODUCT_LINE_BRAND_ALIASES) {
    const aliased = PRODUCT_LINE_BRAND_ALIASES[tok0Norm];
    leadingSlug = knownByNorm.get(aliased) || aliased;
  } else if (tok0Norm && knownByNorm.has(tok0Norm)) {
    // Guard against "Noise cancelling" descriptor starting a title
    if (!(tok0Norm === 'noise' && tokens.length >= 2 && /^cancell?(?:ing|ation)$/i.test(tokens[1]))) {
      leadingSlug = knownByNorm.get(tok0Norm)!;
    }
  }

  if (!leadingSlug) {
    // Check acoustic-only Noise hijack even if leading brand isn't in DB
    if (curSlug === 'noise' && hasNoiseOnlyInAcousticContext(title) && /\bnoise\b/i.test(title)) {
      return { hijacked: true, trueBrandSlug: null, reason: 'noise_acoustic_context' };
    }
    return { hijacked: false, trueBrandSlug: null, reason: 'no_known_leading_brand' };
  }

  if (!curSlug || curSlug === 'unknown' || curSlug === 'generic' || curSlug === 'unbranded') {
    return { hijacked: false, trueBrandSlug: null, reason: 'unassigned_or_generic' };
  }

  // Normalize sub-brand parity (redmi/poco/mi vs xiaomi shouldn't trigger false hijack churn)
  const curNorm = normalizeBrandKey(curSlug);
  const leadNorm = normalizeBrandKey(leadingSlug);
  if (curNorm === leadNorm) return { hijacked: false, trueBrandSlug: null, reason: 'already_matches' };
  if (
    (PRODUCT_LINE_BRAND_ALIASES[curNorm] && PRODUCT_LINE_BRAND_ALIASES[curNorm] === leadNorm) ||
    (PRODUCT_LINE_BRAND_ALIASES[leadNorm] && PRODUCT_LINE_BRAND_ALIASES[leadNorm] === curNorm)
  ) {
    return { hijacked: false, trueBrandSlug: null, reason: 'same_parent_family' };
  }

  // Also avoid flipping legitimate co-branded titles like "Apple iPhone ... Pitaka" if current brand is Apple/Samsung/etc.
  // UNLESS currentBrandSlug IS on the collision guardlist (definite hijack!) OR currentBrandSlug appears later in title
  // while leadingSlug is a real brand at position 0.
  const isCurGuardlist = isGuardlistBrand(curSlug);
  if (isCurGuardlist) {
    return {
      hijacked: true,
      trueBrandSlug: leadingSlug,
      reason: `guardlist_brand_${curSlug}_hijacked_leading_${leadingSlug}`,
    };
  }

  // Non-guardlist mismatch: flag ONLY when leadingSlug is explicitly different AND curSlug is a mid-title collision
  // (e.g. curSlug does NOT start the title AND is found after word 0).
  const curWordRe = new RegExp(`\\b${curSlug.replace(/-/g, '[\\s-]?')}\\b`, 'i');
  const titleWithoutFirst = tokens.slice(1).join(' ');
  if (curWordRe.test(titleWithoutFirst) && !COLLISION_BRAND_GUARDLIST.has(leadNorm)) {
    return {
      hijacked: true,
      trueBrandSlug: leadingSlug,
      reason: `mid_title_${curSlug}_overrode_leading_${leadingSlug}`,
    };
  }

  return { hijacked: false, trueBrandSlug: null, reason: 'ambiguous_non_guardlist' };
}
