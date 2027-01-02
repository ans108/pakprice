import { VALID_TV_SIZES, parseTvIdentity } from '@pakprice/shared';

const NON_TV_SHOPIFY_RE =
  /(?<!with\s)(?<!free\s)(?<!includes?\s)(?<!voice\s)(?<!smart\s)\b(?:monitor|projector|remote(?:\s*control)?|presenter|extension|power\s*strip|power\s*socket|socket\s*box|cord\s*organizer|cable|laptop|omnibook|lamp|laser\s*pen|projector\s*screen|wall\s*mount|bracket|soundbar)\b/i;

const TV_SHOPIFY_RE =
  /\b(?:tv|television|qled|oled|google\s+tv|smart\s+tv|led\s+tv|android\s+tv)\b/i;

/**
 * Pure helper to extract an authoritative TV screen size in inches directly from a
 * Shopify `/products.json` product + matched variant (ZERO extra HTTP requests, ZERO price guessing).
 *
 * Rules:
 *   - Only inspects genuine TVs (excludes monitors, laptops, projectors, mounts, remotes, etc.).
 *   - Reads ONLY from the matched variant (`option1`/`option2`/`option3`/`title`/`sku`)
 *     — never from sibling variants or conflicting prices.
 *   - Falls back to `body_html` explicit `Screen Size: XX` ONLY when the product has a single variant.
 *   - Returns `null` if absent or conflicting.
 */
export function extractShopifyTvVariantScreenSize(
  rawProduct: any,
  matchedVariant: any | null | undefined
): number | null {
  if (!rawProduct || typeof rawProduct !== 'object') return null;

  const titleAndType = [rawProduct.title, rawProduct.product_type].filter(Boolean).join(' ');
  if (!TV_SHOPIFY_RE.test(titleAndType) || NON_TV_SHOPIFY_RE.test(titleAndType)) {
    return null;
  }

  const allVariants: any[] = Array.isArray(rawProduct.variants) ? rawProduct.variants : [];
  const target = matchedVariant || (allVariants.length === 1 ? allVariants[0] : null);
  if (!target) return null;

  const foundSizes = new Set<number>();

  const optionNames: string[] = Array.isArray(rawProduct.options)
    ? rawProduct.options.map((o: any) => String(o?.name || '').toLowerCase())
    : [];

  const fields: Array<{ name: string; val: string; isSizeOption?: boolean }> = [
    { name: 'option1', val: String(target.option1 || ''), isSizeOption: /size|inch|screen|display/i.test(optionNames[0] || '') },
    { name: 'option2', val: String(target.option2 || ''), isSizeOption: /size|inch|screen|display/i.test(optionNames[1] || '') },
    { name: 'option3', val: String(target.option3 || ''), isSizeOption: /size|inch|screen|display/i.test(optionNames[2] || '') },
    { name: 'title', val: String(target.title || ''), isSizeOption: false },
  ];

  for (const f of fields) {
    const clean = f.val.replace(/&nbsp;|&#160;/gi, ' ').trim();
    if (!clean || /^default\s*title$/i.test(clean)) continue;

    // 1. Explicit inch syntax: 32", 43”, 43 inch, 43inch, 50-inch, 55″, 65'', 65′′, 43in
    let matchedExplicit = false;
    for (const m of clean.matchAll(/\b(\d{2,3})\s*(?:-?\s*inch(?:es)?\b|\s*in\b|["\u201d\u2033]{1,2}|''|\u2019\u2019|\u2032\u2032)/gi)) {
      const n = parseInt(m[1], 10);
      if (VALID_TV_SIZES.has(n)) {
        foundSizes.add(n);
        matchedExplicit = true;
      }
    }

    // 2. Embedded model code size (e.g. 43S51K, H50S80EUX)
    if (!matchedExplicit) {
      const parsed = parseTvIdentity(clean);
      if (parsed.screenSizeInches !== null && VALID_TV_SIZES.has(parsed.screenSizeInches)) {
        foundSizes.add(parsed.screenSizeInches);
        matchedExplicit = true;
      }
    }

    // 3. Bare integer option (e.g. option1="43" or title="55") when in VALID_TV_SIZES
    if (!matchedExplicit && /^\d{2,3}$/.test(clean)) {
      const n = parseInt(clean, 10);
      if (VALID_TV_SIZES.has(n) && (f.isSizeOption || f.name !== 'title' || allVariants.length > 1)) {
        foundSizes.add(n);
      }
    }
  }

    // 4. Matched variant's own SKU trailing size (e.g. TM-TCL-S51K-43 -> 43, NEVER -1 / -2)
  if (foundSizes.size === 0 && typeof target.sku === 'string' && target.sku.trim()) {
    const sku = target.sku.trim();
    const skuParsed = parseTvIdentity(sku);
    if (skuParsed.screenSizeInches !== null && VALID_TV_SIZES.has(skuParsed.screenSizeInches)) {
      foundSizes.add(skuParsed.screenSizeInches);
    } else {
      const trailing = sku.match(/[-_](\d{2,3})(?:[-_][A-Z]+)?$/i);
      if (trailing) {
        const n = parseInt(trailing[1], 10);
        if (VALID_TV_SIZES.has(n)) foundSizes.add(n);
      }
    }
  }

  if (foundSizes.size === 1) {
    return Array.from(foundSizes)[0];
  }
  if (foundSizes.size > 1) {
    return null; // Conflicting size signals — never guess
  }

  // 5. Fallback to body_html explicit Screen Size spec ONLY when single-variant product
  if (allVariants.length === 1 && typeof rawProduct.body_html === 'string' && rawProduct.body_html.trim()) {
    const plain = rawProduct.body_html
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;|&#160;/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const bodySizes = new Set<number>();
    for (const m of plain.matchAll(/(?:screen|display|panel)\s*size\s*[:\-]?\s*(\d{2,3})\s*(?:inch(?:es)?|in|["″])?/gi)) {
      const n = parseInt(m[1], 10);
      if (VALID_TV_SIZES.has(n)) bodySizes.add(n);
    }
    if (bodySizes.size === 1) {
      return Array.from(bodySizes)[0];
    }
  }

  return null;
}
