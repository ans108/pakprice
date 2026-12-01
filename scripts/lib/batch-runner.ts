import { SupabaseClient } from '@supabase/supabase-js';
import { PriceIngestionService } from '../../apps/scraper/src/services/PriceIngestionService';
import { ScrapedProductSchemaType } from '../../apps/scraper/src/types/scraperTypes';
import {
  CatalogMeta,
  inferBestCategorySlug,
  ingestWithEnrichment,
  resolveBrandName,
  sleep,
} from './ingest-helpers';

/**
 * Extended canonical category mapper ensuring 100% of PriceOye, Shophive & Telemart
 * products resolve to an existing DB category slug (never null/uncategorized).
 */
export function resolveCanonicalCategorySlug(
  name: string,
  hintCategorySlug: string | null | undefined,
  sourceUrl: string | null | undefined,
  meta: CatalogMeta
): string {
  const combined = `${name} ${hintCategorySlug || ''}`;
  let slug = inferBestCategorySlug(combined, hintCategorySlug, sourceUrl);

  if (!meta.categoriesBySlug.has(slug)) {
    const h = (hintCategorySlug || '').toLowerCase();
    const u = (sourceUrl || '').toLowerCase();
    const n = name.toLowerCase();
    const combo = `${h} ${u} ${n}`;

    if (/perfume|fragrance|cologne|edp|edt|spray|deodorant/i.test(combo)) {
      slug = 'fragrances-perfumes';
    } else if (/beauty|makeup|skin|hair|cream|lotion|soap|shampoo|personal[\s-]?care|groom/i.test(combo)) {
      slug = 'beauty-personal-care';
    } else if (/trimmer|shaver|epilator|massager|toothbrush/i.test(combo)) {
      slug = 'home-appliances';
    } else if (/vitamin|supplement|pharmacy|medicine|medical|nutrition/i.test(combo)) {
      slug = 'health-pharmacy';
    } else if (/baby|diaper|toy|kids|feeding/i.test(combo)) {
      slug = 'baby-toys';
    } else if (/grocery|groceries|pantry|food|snack|beverage|spice|tea|coffee|pet|household|laundry/i.test(combo)) {
      slug = 'groceries-pantry';
    } else if (/kitchen|cookware|home|living|bedding|dining/i.test(combo)) {
      slug = 'home-kitchen';
    } else if (/fashion|shoe|footwear|bag|jewel|apparel|clothing/i.test(combo)) {
      slug = 'fashion-accessories';
    } else if (/book|stationery|school/i.test(combo)) {
      slug = 'stationery-books';
    } else if (/cable|charger|adapter|case|cover|accessor|office/i.test(combo)) {
      slug = 'computer-accessories';
    } else if (/bike|scooter|treadmill|dumbbell|fitness|sport/i.test(combo)) {
      slug = 'sports-fitness';
    } else if (/gpu|graphics card|rtx|rx \d{4}/i.test(combo)) {
      slug = 'graphics-cards';
    } else if (/desktop|all-in-one/i.test(combo)) {
      slug = 'desktop-computers';
    } else if (/gaming|chair|controller|console/i.test(combo)) {
      slug = 'gaming-accessories';
    } else {
      slug = 'electronics';
    }
  }

  return meta.categoriesBySlug.has(slug) ? slug : 'electronics';
}

/**
 * Normalize store product URLs into a host-agnostic comparison key so redirects
 * (e.g. telemart.pk <-> telex.pk) and trailing slashes still deduplicate cleanly.
 */
export function normalizeUrlDedupKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    const canonicalHost = host === 'telex.pk' ? 'telemart.pk' : host;
    const pathname = parsed.pathname.replace(/\/+$/, '');
    const variant = parsed.searchParams.get('variant');
    return variant ? `${canonicalHost}${pathname}?variant=${variant}` : `${canonicalHost}${pathname}`;
  } catch {
    return rawUrl.trim().replace(/\/+$/, '').toLowerCase();
  }
}

const GENERIC_NON_BRANDS = new Set([
  'assorted',
  'generic',
  'unbranded',
  'none',
  'other',
  'telemart',
  'shophive',
  'priceoye',
  'naheed',
  'al-fatah',
]);

/**
 * Partition key ensuring items from the same brand/model family never ingest
 * concurrently (preventing duplicate product_slug races), while avoiding serializing
 * mega-brands ("Samsung", "Xiaomi") or generic vendors ("Assorted") behind 1 mutex lock.
 */
export function computeShardKey(
  name: string,
  scrapedBrand: string | null | undefined,
  meta: CatalogMeta
): string {
  const brand = resolveBrandName(name, scrapedBrand, meta);
  const tokens = name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  if (brand && !GENERIC_NON_BRANDS.has(brand.toLowerCase())) {
    const brandLow = brand.toLowerCase();
    const subTok = tokens.find((t) => !brandLow.includes(t)) || 'base';
    return `brand:${brandLow}:${subTok}`;
  }

  const w1 = tokens[0] || 'misc';
  const w2 = tokens[1] || '';
  return `word:${w1}:${w2}`;
}

/**
 * Reorders items round-robin across shard buckets so workers process disjoint
 * brands/prefixes concurrently instead of stalling sequentially behind one brand lock.
 */
export function interleaveByShard<T>(items: T[], getKey: (item: T) => string): T[] {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const k = getKey(item);
    let arr = buckets.get(k);
    if (!arr) {
      arr = [];
      buckets.set(k, arr);
    }
    arr.push(item);
  }
  const queues = [...buckets.values()];
  const result: T[] = [];
  let idx = 0;
  let remaining = true;
  while (remaining) {
    remaining = false;
    for (const q of queues) {
      if (idx < q.length) {
        result.push(q[idx]);
        remaining = true;
      }
    }
    idx++;
  }
  return result;
}

export class ShardLockManager {
  private queues = new Map<string, Promise<void>>();

  async withLock<T>(shardKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(shardKey) || Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((res) => {
      release = res;
    });
    const chained = prev.then(() => next);
    this.queues.set(shardKey, chained);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.queues.get(shardKey) === chained) {
        this.queues.delete(shardKey);
      }
    }
  }
}

/**
 * Polite global request rate gate so multi-worker pools never spike a target store.
 */
export class PoliteRateGate {
  private lastRequestAt = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly minGapMs: number) {}

  async waitTurn(): Promise<void> {
    const prev = this.chain;
    let release!: () => void;
    this.chain = new Promise<void>((res) => {
      release = res;
    });
    await prev;
    try {
      const now = Date.now();
      const elapsed = now - this.lastRequestAt;
      if (elapsed < this.minGapMs) {
        await sleep(this.minGapMs - elapsed);
      }
      this.lastRequestAt = Date.now();
    } finally {
      release();
    }
  }
}

export async function ingestShardedItem(params: {
  supabase: SupabaseClient;
  ingestion: PriceIngestionService;
  lockManager: ShardLockManager;
  scraped: ScrapedProductSchemaType;
  storeId: string;
  meta: CatalogMeta;
  hintCategorySlug?: string;
  onProductMetaSynced?: (
    productId: string,
    updates: { brand_id?: string; category_id?: string; is_active?: boolean }
  ) => void;
}): Promise<{ ok: boolean; action: string; productId?: string; variantId?: string }> {
  const { supabase, ingestion, lockManager, scraped, storeId, meta, hintCategorySlug, onProductMetaSynced } = params;
  const resolvedSlug = resolveCanonicalCategorySlug(
    scraped.name,
    hintCategorySlug,
    scraped.sourceUrl,
    meta
  );
  const shardKey = computeShardKey(scraped.name, scraped.brand, meta);

  return lockManager.withLock(shardKey, async () => {
    const res = await ingestWithEnrichment({
      supabase,
      ingestion,
      scraped,
      storeId,
      meta,
      hintCategorySlug: resolvedSlug,
    });
    if (res.ok && res.action === 'inserted_product' && res.productId && onProductMetaSynced) {
      const cat = meta.categoriesBySlug.get(resolvedSlug);
      const bName = resolveBrandName(scraped.name, scraped.brand, meta);
      const b = bName ? meta.brandsByLowerName.get(bName.toLowerCase()) : undefined;
      onProductMetaSynced(res.productId, {
        brand_id: b?.id,
        category_id: cat?.id,
        is_active: true,
      });
    }
    return res;
  });
}
