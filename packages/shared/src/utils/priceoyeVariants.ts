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
    if (!colorMap || typeof colorMap !== 'object') continue;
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

        const availStr = String(entry?.product_availability || '').toLowerCase();
        const availIdx =
          entry?.product_availability_index !== undefined && entry?.product_availability_index !== null
            ? String(entry.product_availability_index)
            : '';
        const stockQty =
          entry?.stock_qty !== undefined && entry?.stock_qty !== null ? Number(entry.stock_qty) : null;

        const isExplicitOos =
          availStr.includes('out of stock') ||
          availStr.includes('out_of_stock') ||
          availIdx === '3' ||
          availIdx === '0';
        const hasPositiveQty = stockQty === null || (Number.isFinite(stockQty) && stockQty > 0);
        const hasPositiveStatus =
          availStr.includes('in stock') || availIdx === '1' || (stockQty !== null && stockQty > 0);
        const inStock = !isExplicitOos && hasPositiveQty && hasPositiveStatus;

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
