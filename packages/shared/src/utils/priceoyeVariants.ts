import { extractRamFromTitle, extractStorageFromTitle } from './normalize';

export interface PriceOyeVariantOffer {
  sizeKey: string;
  storageSlug: string;
  ramGb: number | null;
  storageGb: number | null;
  price: number;
  originalPrice: number | null;
  discountPercent: number | null;
  inStock: boolean;
  productId: string | null;
  flavorId: string | null;
}

function parsePkrPriceValue(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : null;
  }
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\.\d{1,2}$/, '').replace(/[^\d]/g, '');
  if (!cleaned) return null;
  const parsed = parseInt(cleaned, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Extract the JSON object assigned to `window.product_data = { ... }` via
 * balanced-brace scanning so nested strings or semicolons never truncate it.
 */
export function extractPriceOyeWindowProductData(html: string): any | null {
  if (!html) return null;
  const marker = html.match(/window\.product_data\s*=\s*/);
  if (!marker || marker.index === undefined) return null;

  const startSearch = marker.index + marker[0].length;
  const openIdx = html.indexOf('{', startSearch);
  if (openIdx === -1) return null;

  let depth = 0;
  let inString = false;
  let stringChar = '';
  let escaped = false;

  for (let i = openIdx; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === stringChar) {
        inString = false;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = true;
      stringChar = ch;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const jsonSlice = html.slice(openIdx, i + 1);
        try {
          return JSON.parse(jsonSlice);
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

function slugifyStorageKey(sizeKey: string): string {
  return sizeKey
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export interface PriceOyePageStatus {
  isDiscontinued: boolean;
  inStock: boolean;
  ldOutOfStock: boolean;
  ldDiscontinued: boolean;
  orderAvailIndex: string | null;
  allColorsSoldOut: boolean;
  allSizesSoldOut: boolean;
  hasExplicitOosButton: boolean;
  hasActiveBuyButton: boolean;
  hasOrderFormInStock: boolean;
  dataPriceInStock: boolean | null;
  fbAvailability: string | null;
}

function stripHtmlScripts(html: string): string {
  return html.replace(/<script\b[\s\S]*?<\/script>/gi, ' ');
}

function flattenJsonLdProductOffers(html: string): any[] {
  const offers: any[] = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    try {
      const parsed = JSON.parse((m[1] || '').trim());
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.['@graph'])
          ? parsed['@graph']
          : [parsed];
      for (const node of list) {
        if (String(node?.['@type'] || '').includes('Product')) {
          const rawOffers = node.offers;
          if (Array.isArray(rawOffers)) offers.push(...rawOffers);
          else if (rawOffers && typeof rawOffers === 'object') offers.push(rawOffers);
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks cleanly
    }
  }
  return offers;
}

function isDataPriceEntryInStock(entry: any): boolean {
  if (!entry || typeof entry !== 'object') return false;
  const availStr = String(entry?.product_availability || '').toLowerCase();
  const availIdx =
    entry?.product_availability_index !== undefined && entry?.product_availability_index !== null
      ? String(entry.product_availability_index)
      : '';
  const stockQty =
    entry?.stock_qty !== undefined && entry?.stock_qty !== null && String(entry.stock_qty) !== ''
      ? Number(entry.stock_qty)
      : null;

  const isExplicitOos =
    availStr.includes('out of stock') ||
    availStr.includes('out_of_stock') ||
    availStr.includes('sold out') ||
    availStr.includes('discontinued') ||
    availIdx === '3' ||
    availIdx === '0';
  // Note: PriceOye sets warehouse `stock_qty: 0` even on in-stock distributor-fulfilled items
  // (`product_availability: "In Stock"`, `product_availability_index: "1"`), so never reject on `stock_qty === 0`.
  const hasPositiveStatus =
    availStr.includes('in stock') ||
    availStr.includes('preorder') ||
    availStr.includes('pre-order') ||
    availIdx === '1' ||
    availIdx === '4' ||
    (stockQty !== null && stockQty > 0);
  return !isExplicitOos && hasPositiveStatus;
}

function inspectDataPricesOverallStock(pd: any): boolean | null {
  const dataPrices = pd?.product_config?.dataPrices;
  if (!dataPrices || typeof dataPrices !== 'object') return null;

  const entries: any[] = [];
  const collect = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) {
        if (Array.isArray(item)) collect(item);
        else if (
          item &&
          typeof item === 'object' &&
          ('product_price' in item || 'product_availability' in item || 'product_availability_index' in item)
        ) {
          entries.push(item);
        }
      }
    } else if (node && typeof node === 'object') {
      for (const v of Object.values(node as Record<string, unknown>)) collect(v);
    }
  };
  collect(dataPrices);

  if (entries.length === 0) return null;
  // Prefer PriceOye's own listings (store_id 9999) when present so stale 3rd-party quotes never inflate stock
  const poEntries = entries.filter((e) => String(e?.store_id ?? '') === '9999');
  const pool = poEntries.length > 0 ? poEntries : entries;
  return pool.some((e) => isDataPriceEntryInStock(e));
}

function extractChipSoldOutFlags(htmlNoScripts: string): {
  allColorsSoldOut: boolean;
  allSizesSoldOut: boolean;
} {
  const soldRe = /\bsold-out(?:-tag)?\b|\bsold\s*out\b|\bout\s*of\s*stock\b|\bdisabled\b/i;

  const sizeLis: string[] =
    htmlNoScripts.match(/<li\b[^>]*class=["'][^"']*\bsize-item\b[^"']*["'][^>]*>[\s\S]*?<\/li>/gi) || [];
  if (sizeLis.length === 0) {
    const sizeUls = htmlNoScripts.match(/<ul\b[^>]*class=["'][^"']*\bsizes\b[^"']*["'][^>]*>[\s\S]*?<\/ul>/gi) || [];
    for (const ul of sizeUls) {
      const items = ul.match(/<li\b[\s\S]*?<\/li>/gi) || [];
      sizeLis.push(...items);
    }
  }
  const allSizesSoldOut = sizeLis.length > 0 && sizeLis.every((li) => soldRe.test(li));

  const colorLis: string[] = [];
  const variantBlocks =
    htmlNoScripts.match(/<div\b[^>]*class=["'][^"']*\bproduct-variant\b[^"']*["'][^>]*>[\s\S]*?<\/ul>/gi) || [];
  for (const blk of variantBlocks) {
    if (/\bsize-item\b/i.test(blk) || /<ul\b[^>]*class=["'][^"']*\bsizes\b/i.test(blk)) continue;
    const items = blk.match(/<li\b[\s\S]*?<\/li>/gi) || [];
    for (const li of items) colorLis.push(li);
  }
  if (colorLis.length === 0) {
    const colorUls =
      htmlNoScripts.match(/<ul\b[^>]*class=["'][^"']*\bcolors\b(?![^"']*\bsizes\b)[^"']*["'][^>]*>[\s\S]*?<\/ul>/gi) ||
      [];
    for (const ul of colorUls) {
      const items = ul.match(/<li\b[\s\S]*?<\/li>/gi) || [];
      for (const li of items) colorLis.push(li);
    }
  }
  if (colorLis.length === 0) {
    // Support `.color-swatch` items and standalone color selector chips
    const swatchMatches =
      htmlNoScripts.match(
        /<(?:li|div|a|button)\b[^>]*class=["'][^"']*\bcolor-swatch\b[^"']*["'][^>]*>[\s\S]*?<\/(?:li|div|a|button)>/gi
      ) ||
      htmlNoScripts.match(/<a\b[^>]*class=["'][^"']*\bMYcolors\b[^"']*["'][^>]*>[\s\S]*?<\/a>/gi) ||
      [];
    for (const sw of swatchMatches) colorLis.push(sw);
  }
  const allColorsSoldOut = colorLis.length > 0 && colorLis.every((li) => soldRe.test(li));

  return { allColorsSoldOut, allSizesSoldOut };
}

/**
 * Inspect whether a PriceOye PDP HTML document represents a permanently discontinued item.
 * Checks visible ribbon/badge classes, top-level `window.product_data.product_status`, and JSON-LD `Discontinued`.
 */
export function isPriceOyeDiscontinued(html: string): boolean {
  if (!html) return false;
  const htmlNoScripts = stripHtmlScripts(html);

  if (
    /class=["'][^"']*\b(?:ribbon_discontinued|po-discontinued|badge-discontinued|product-ribbon-discontinued|discontinued)\b[^"']*["']/i.test(
      htmlNoScripts
    )
  ) {
    return true;
  }

  if (
    /<(?:div|span|p|a|strong)[^>]*class=["'][^"']*(?:ribbon|badge|status|label)[^"']*["'][^>]*>[^<]*\bdiscontinued\b/i.test(
      htmlNoScripts
    )
  ) {
    return true;
  }

  const ldOffers = flattenJsonLdProductOffers(html);
  if (
    ldOffers.length > 0 &&
    ldOffers.some((o) => String(o?.availability || '').toLowerCase().includes('discontinued'))
  ) {
    return true;
  }

  const pd = extractPriceOyeWindowProductData(html);
  if (pd) {
    if (String(pd.product_status || '').toLowerCase().includes('discontinued')) return true;
    if (pd.is_discontinued === true) return true;
    if (/\bdiscontinued\b/i.test(String(pd.po_product_status_text || ''))) return true;
  }

  return false;
}

/**
 * Inspect PriceOye PDP HTML for strict discontinued & stock state without external DOM dependencies.
 */
export function inspectPriceOyePageStatus(html: string): PriceOyePageStatus {
  const htmlNoScripts = stripHtmlScripts(html);
  const pd = extractPriceOyeWindowProductData(html);
  const isDiscontinued = isPriceOyeDiscontinued(html);

  const ldOffers = flattenJsonLdProductOffers(html);
  const ldAvailList = ldOffers.map((o) => String(o?.availability || '').toLowerCase()).filter(Boolean);
  const ldDiscontinued = ldAvailList.some((a) => a.includes('discontinued'));
  const ldOutOfStock =
    ldAvailList.length > 0 &&
    ldAvailList.every((a) => a.includes('outofstock') || a.includes('soldout') || a.includes('discontinued'));

  const orderAvailMatch =
    htmlNoScripts.match(/<input[^>]*name=["']product_avail_index["'][^>]*value=["']?([^"'\s>]+)/i) ||
    htmlNoScripts.match(/<input[^>]*value=["']?([^"'\s>]+)["'][^>]*name=["']product_avail_index["']/i);
  const orderAvailIndex = orderAvailMatch?.[1]?.trim() || null;

  const { allColorsSoldOut, allSizesSoldOut } = extractChipSoldOutFlags(htmlNoScripts);
  const dataPriceInStock = inspectDataPricesOverallStock(pd);
  const fbAvailability =
    typeof pd?.fb_metadata?.availability === 'string' ? pd.fb_metadata.availability.toLowerCase() : null;
  const fbOutOfStock = Boolean(
    fbAvailability && (fbAvailability.includes('out of stock') || fbAvailability.includes('discontinued'))
  );

  const btnTags = htmlNoScripts.match(/<(?:button|a)\b[^>]*>[\s\S]*?<\/(?:button|a)>/gi) || [];
  let hasExplicitOosButton = false;
  let hasActiveBuyButton = false;

  for (const tag of btnTags) {
    const isAddCartBtn = /\b(?:btn-add-to-cart|add-to-cart|add-cart-btn|buy-now)\b/i.test(tag);
    const isRequestLink = /\brequest_(?:mobile|product|item)s?\b/i.test(tag);
    const plain = tag.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    const isDisabled = /\bdisabled\b/i.test(tag);
    const hasOosOrRequestText =
      /\b(?:out\s*of\s*stock|sold\s*out|notify\s*me|request\s+(?:mobiles?|products?|items?|stock)|discontinued)\b/.test(
        plain
      );

    if (
      isRequestLink ||
      ((isAddCartBtn || hasOosOrRequestText) && (isDisabled || hasOosOrRequestText))
    ) {
      hasExplicitOosButton = true;
      continue;
    }

    if (
      !isDisabled &&
      ((isAddCartBtn && !/\b(?:out\s*of\s*stock|sold\s*out|notify|request)\b/.test(plain)) ||
        /\b(?:buy\s*now|add\s*to\s*cart|pre\s*-?\s*order)\b/.test(plain))
    ) {
      hasActiveBuyButton = true;
    }
  }

  // PriceOye Nuxt SSR renders `#order-desktop-button` wrapping `#order-form` + `<!---->` hydration slot when active (`product_avail_index="1"` for in-stock or `"4"` for live Preorder).
  // If Compare or Request Mobiles is shown without an enabled Add to Cart / Preorder button AND without Nuxt's unhydrated SSR `<!---->` slot (or if any chip rules fail), treat as not purchasable.
  const hasCompareBtn = /id=["']compare-desktop-btn["']|>\s*compare\s*<\//i.test(htmlNoScripts);
  const hasOrderFormSsrSlot =
    /id=["']order-desktop-button["'][\s\S]*?<\/form>\s*(?:<!--\[?-->|<!---->)/i.test(htmlNoScripts) ||
    (/id=["']order-form["']/i.test(htmlNoScripts) && !hasCompareBtn && !/id=["']order-desktop-button["']/i.test(htmlNoScripts));
  const hasOrderFormInStock =
    !hasExplicitOosButton && (orderAvailIndex === '1' || orderAvailIndex === '4') && hasOrderFormSsrSlot;

  const isPriceOyeStructuredPdp =
    pd !== null ||
    /id=["'](?:order-form|order-desktop-button|compare-desktop-btn)["']|class=["'][^"']*(?:po-variant-card|color-swatch)/i.test(
      htmlNoScripts
    );

  // Ironclad DOM Purchasability Rule (overrides lying JSON-LD / window.product_data):
  // All-sold-out color/size chips or missing Add-to-Cart/SSR-order-form ALWAYS marks inStock = false.
  let inStock = true;
  if (
    isDiscontinued ||
    ldDiscontinued ||
    ldOutOfStock ||
    hasExplicitOosButton ||
    allColorsSoldOut ||
    allSizesSoldOut ||
    orderAvailIndex === '3' ||
    orderAvailIndex === '0' ||
    fbOutOfStock ||
    dataPriceInStock === false
  ) {
    inStock = false;
  } else if (isPriceOyeStructuredPdp && !hasActiveBuyButton && !hasOrderFormInStock) {
    inStock = false;
  }

  return {
    isDiscontinued,
    inStock,
    ldOutOfStock,
    ldDiscontinued,
    orderAvailIndex,
    allColorsSoldOut,
    allSizesSoldOut,
    hasExplicitOosButton,
    hasActiveBuyButton,
    hasOrderFormInStock,
    dataPriceInStock,
    fbAvailability,
  };
}

/**
 * Parse all distinct Storage/RAM tiers from PriceOye's embedded
 * `window.product_data.product_config.dataPrices` map, aggregating all colors
 * per storage/RAM tier and selecting the lowest in-stock price (or lowest
 * price when all colors for that tier are out of stock).
 */
export function extractPriceOyeVariantsFromDataPrices(html: string): PriceOyeVariantOffer[] {
  const pd = extractPriceOyeWindowProductData(html);
  const dataPrices = pd?.product_config?.dataPrices;
  if (!dataPrices || typeof dataPrices !== 'object') return [];

  const pageStatus = inspectPriceOyePageStatus(html);
  const htmlNoScripts = stripHtmlScripts(html);
  const soldSizeSet = new Set<string>();
  const sizeLis =
    htmlNoScripts.match(/<li\b[^>]*class=["'][^"']*\bsize-item\b[^"']*["'][^>]*>[\s\S]*?<\/li>/gi) || [];
  for (const li of sizeLis) {
    if (/\bsold-out(?:-tag)?\b|\bdisabled\b|\bsold\s*out\b/i.test(li)) {
      const label = li.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
      if (label) soldSizeSet.add(slugifyStorageKey(label));
    }
  }

  type RawEntryCandidate = {
    sizeKey: string;
    price: number;
    originalPrice: number | null;
    inStock: boolean;
    productId: string | null;
    flavorId: string | null;
  };

  const groups = new Map<
    string,
    {
      ramGb: number | null;
      storageGb: number | null;
      candidates: RawEntryCandidate[];
    }
  >();

  for (const colorMap of Object.values(dataPrices)) {
    if (!colorMap || typeof colorMap !== 'object' || Array.isArray(colorMap)) continue;
    for (const [rawSizeKey, entries] of Object.entries(colorMap as Record<string, unknown>)) {
      if (!Array.isArray(entries)) continue;

      const sizeKey = String(rawSizeKey || '').trim();
      const ramGb = extractRamFromTitle(sizeKey);
      const storageGb = extractStorageFromTitle(sizeKey);

      // Skip entries without any storage/RAM signal when grouping tiers;
      // non-tiered items are handled cleanly by the single-product extractor.
      if (ramGb === null && storageGb === null) continue;

      const tierKey = `${ramGb ?? 'null'}:${storageGb ?? 'null'}`;
      let group = groups.get(tierKey);
      if (!group) {
        group = { ramGb, storageGb, candidates: [] };
        groups.set(tierKey, group);
      }

      for (const entry of entries as any[]) {
        const price = parsePkrPriceValue(entry?.product_price);
        if (!price || price <= 0) continue;

        const retail = parsePkrPriceValue(entry?.retail_price);
        const originalPrice = retail && retail > price ? retail : null;

        const cleanSizeSlug = slugifyStorageKey(String(entry?.product_size || sizeKey));
        const pageLevelOos =
          pageStatus.isDiscontinued ||
          pageStatus.ldDiscontinued ||
          pageStatus.ldOutOfStock ||
          pageStatus.hasExplicitOosButton ||
          pageStatus.allColorsSoldOut ||
          pageStatus.allSizesSoldOut ||
          (!pageStatus.hasActiveBuyButton && !pageStatus.hasOrderFormInStock);
        const chipSoldOut =
          pageLevelOos ||
          (cleanSizeSlug ? soldSizeSet.has(cleanSizeSlug) : false);
        const inStock = !chipSoldOut && isDataPriceEntryInStock(entry);

        group.candidates.push({
          sizeKey: String(entry?.product_size || sizeKey).trim() || sizeKey,
          price,
          originalPrice,
          inStock,
          productId: entry?.product_id ? String(entry.product_id) : null,
          flavorId: entry?.flavor_id ? String(entry.flavor_id) : null,
        });
      }
    }
  }

  const offers: PriceOyeVariantOffer[] = [];
  for (const group of groups.values()) {
    if (group.candidates.length === 0) continue;
    const inStockCands = group.candidates.filter((c) => c.inStock);
    const pool = inStockCands.length > 0 ? inStockCands : group.candidates;
    pool.sort((a, b) => a.price - b.price);
    const best = pool[0];

    const discountPercent =
      best.originalPrice && best.originalPrice > best.price
        ? Math.round(((best.originalPrice - best.price) / best.originalPrice) * 100)
        : null;

    offers.push({
      sizeKey: best.sizeKey,
      storageSlug: slugifyStorageKey(best.sizeKey) || `${group.ramGb ?? 0}gb-${group.storageGb ?? 0}gb`,
      ramGb: group.ramGb,
      storageGb: group.storageGb,
      price: best.price,
      originalPrice: best.originalPrice,
      discountPercent,
      inStock: best.inStock,
      productId: best.productId,
      flavorId: best.flavorId,
    });
  }

  offers.sort((a, b) => (a.storageGb ?? 0) - (b.storageGb ?? 0) || (a.ramGb ?? 0) - (b.ramGb ?? 0));
  return offers;
}

/**
 * Select the PriceOye variant offer matching the target URL `?storage=` param
 * or DB variant `(ramGb, storageGb)`. Returns null if ambiguous when multiple
 * storage/RAM tiers exist, preventing cross-variant price corruption.
 */
export function matchPriceOyeVariantOffer(
  offers: PriceOyeVariantOffer[],
  target: {
    ramGb?: number | null;
    storageGb?: number | null;
    productUrl?: string | null;
  }
): PriceOyeVariantOffer | null {
  if (offers.length === 0) return null;

  let storageParam: string | null = null;
  if (target.productUrl) {
    try {
      const u = new URL(target.productUrl);
      const raw = u.searchParams.get('storage');
      if (raw) storageParam = raw.toLowerCase().trim();
    } catch {
      // Ignore invalid URL strings cleanly
    }
  }

  if (storageParam) {
    const exactSlug = offers.find((o) => o.storageSlug === storageParam);
    if (exactSlug) return exactSlug;

    const slugText = storageParam.replace(/-/g, ' ');
    const slugRam = extractRamFromTitle(slugText);
    const slugStorage = extractStorageFromTitle(slugText);
    if (slugStorage !== null) {
      const bySlugSpec = offers.find(
        (o) => o.storageGb === slugStorage && (slugRam === null || o.ramGb === slugRam)
      );
      if (bySlugSpec) return bySlugSpec;
    }
  }

  const ram = target.ramGb ?? null;
  const storage = target.storageGb ?? null;

  if (ram !== null && storage !== null) {
    const exactBoth = offers.find((o) => o.ramGb === ram && o.storageGb === storage);
    if (exactBoth) return exactBoth;
    // Storage-only offer fallback (e.g. Apple iPhone "128gb" where PriceOye omits RAM)
    const storageMatches = offers.filter((o) => o.storageGb === storage && o.ramGb === null);
    if (storageMatches.length === 1) return storageMatches[0];
    return null;
  }

  if (storage !== null && ram === null) {
    const storageMatches = offers.filter((o) => o.storageGb === storage);
    if (storageMatches.length === 1) return storageMatches[0];
    return null;
  }

  if (ram !== null && storage === null) {
    const ramMatches = offers.filter((o) => o.ramGb === ram);
    if (ramMatches.length === 1) return ramMatches[0];
    return null;
  }

  return offers.length === 1 ? offers[0] : null;
}
