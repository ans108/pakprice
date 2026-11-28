/**
 * Shared helpers for Increment 8B Phase 2 deep catalog ingestion scripts.
 * Centralizes brand/category lookup & enrichment, existing offer deduplication,
 * variant/product reactivation, and structured ingestion summary logging.
 */

import { SupabaseClient } from '@supabase/supabase-js';
import { PriceIngestionService } from '../../apps/scraper/src/services/PriceIngestionService';
import { ScrapedProductSchemaType } from '../../apps/scraper/src/types/scraperTypes';

export const USER_AGENT =
  process.env.SCRAPER_USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface CatalogMeta {
  brandsByLowerName: Map<string, { id: string; name: string; slug: string }>;
  brandListDesc: Array<{ id: string; name: string; slug: string; regex: RegExp }>;
  categoriesBySlug: Map<string, { id: string; name: string; slug: string }>;
}

export async function loadCatalogMeta(supabase: SupabaseClient): Promise<CatalogMeta> {
  const [{ data: brands }, { data: categories }] = await Promise.all([
    supabase.from('brands').select('id, name, slug'),
    supabase.from('categories').select('id, name, slug'),
  ]);

  const brandsByLowerName = new Map<string, { id: string; name: string; slug: string }>();
  const brandListDesc: Array<{ id: string; name: string; slug: string; regex: RegExp }> = [];

  for (const b of brands || []) {
    brandsByLowerName.set(b.name.toLowerCase(), b);
    brandsByLowerName.set(b.slug.toLowerCase(), b);
    const escaped = b.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    brandListDesc.push({
      ...b,
      regex: new RegExp(`\\b${escaped}\\b`, 'i'),
    });
  }

  // Match longer brand names first (e.g. "VGO TEL" before "LG")
  brandListDesc.sort((a, b) => b.name.length - a.name.length);

  // Common Pakistani store brand aliases (e.g. Redmi -> Xiaomi, Mibro/Soundpeats/etc. if in DB)
  const categoriesBySlug = new Map<string, { id: string; name: string; slug: string }>();
  for (const c of categories || []) {
    categoriesBySlug.set(c.slug, c);
  }

  return { brandsByLowerName, brandListDesc, categoriesBySlug };
}

export function resolveBrandName(
  productName: string,
  scrapedBrand: string | null | undefined,
  meta: CatalogMeta
): string | null {
  if (scrapedBrand) {
    const clean = scrapedBrand.trim();
    const low = clean.toLowerCase();
    // Ignore non-brand vendor strings often seen on Shopify
    if (low && low !== 'telemart' && low !== 'unknown' && low !== 'naheed' && low !== 'al-fatah') {
      const exact = meta.brandsByLowerName.get(low);
      if (exact) return exact.name;
      if (low === 'redmi' || low === 'poco') {
        const xiaomi = meta.brandsByLowerName.get('xiaomi');
        if (xiaomi) return xiaomi.name;
      }
      return clean;
    }
  }

  for (const b of meta.brandListDesc) {
    if (b.name.length >= 2 && b.regex.test(productName)) {
      return b.name;
    }
  }

  if (/\b(?:redmi|mi band|poco)\b/i.test(productName)) return 'Xiaomi';
  if (/\biphone|ipad|macbook|airpods|apple watch\b/i.test(productName)) return 'Apple';
  if (/\bgalaxy\b/i.test(productName)) return 'Samsung';

  return null;
}

export function inferBestCategorySlug(
  name: string,
  hintCategorySlug?: string | null,
  sourceUrl?: string | null
): string {
  const n = name.toLowerCase();
  const u = (sourceUrl || '').toLowerCase();

  if (/\b(iphone|smartphone|galaxy [asmfz]\d|redmi\s+(?:note|a\d|1\d|c\d)|infinix\s+(?:hot|note|smart|zero|gt)|tecno\s+(?:spark|camon|pova|pop|phantom)|vivo\s+[vyx]\d|oppo\s+[akrf]\d|realme\s+(?:c\d|gt|\d)|oneplus\s+\d|pixel\s+\d|mobile phone|5g phone)\b/i.test(n) || u.includes('/mobiles') || u.includes('/mobile-phones') || u.includes('/apple/iphone')) {
    if (!/\b(case|cover|protector|charger|cable|adapter|holder|power\s*bank|earbud|watch|stand)\b/i.test(n)) {
      return 'mobiles';
    }
  }

  if (/\b(macbook|laptop|thinkpad|ideapad|vivobook|zenbook|pavilion|elitebook|probook|envy|spectre|latitude|inspiron|vostro|xps|nitro|aspire|legion|omen|victus|katana|notebook)\b/i.test(n) || u.includes('/laptops') || u.includes('/apple/mac')) {
    if (!/\b(bag|backpack|sleeve|cooling pad|stand|charger|adapter)\b/i.test(n)) {
      if (/\b(gaming|rtx|gtx|nitro|omen|victus|legion|rog|tuf)\b/i.test(n)) {
        return 'gaming-laptops';
      }
      return 'laptops';
    }
  }

  if (/\b(ipad|galaxy tab|redmi pad|mi pad|lenovo tab|tablet)\b/i.test(n) || u.includes('/tablets') || u.includes('/apple/ipad')) {
    if (!/\b(cover|case|stylus|pen)\b/i.test(n)) {
      return 'tablets';
    }
  }

  if (/\b(smart[\s-]?watch|apple watch|galaxy watch|band \d+|watch ultra|mibro|kieslect|amazfit|fitbit|huawei watch)\b/i.test(n) || u.includes('/smart-watches') || u.includes('/apple/watch')) {
    if (!/\b(strap|band only|charger)\b/i.test(n)) {
      return 'smart-watches';
    }
  }

  if (/\b(earbuds?|airpods?|headphones?|headset|neckband|handsfree|earphones?|bluetooth speaker|portable speaker|soundbar|subwoofer|tws|anc)\b/i.test(n) || u.includes('/wireless-earbuds') || u.includes('/earbuds') || u.includes('/audio') || u.includes('/apple/airpod')) {
    return 'headphones-audio';
  }

  if (/\b(power[\s-]?bank|usb[\s-]?c|flash drive|pendrive|ssd|nvme|hard drive|keyboard|mouse|webcam|hub|adapter|gan charger|charger|cable)\b/i.test(n) || u.includes('/power-banks')) {
    return 'computer-accessories';
  }

  if (/\b(refrigerator|fridge|deep freezer|freezer)\b/i.test(n)) return 'refrigerators';
  if (/\b(washing machine|washer|spinner|twin tub|front load|top load)\b/i.test(n)) return 'washing-machines';
  if (/\b(air conditioner|inverter ac|split ac|ton.*ac|\bac\b.*ton|floor standing ac)\b/i.test(n)) return 'air-conditioners';
  if (/\b(microwave|oven|air fryer|toaster|sandwich maker|baking oven|otg)\b/i.test(n)) return 'microwave-ovens';
  if (/\b(steam iron|dry iron|garment steamer|iron)\b/i.test(n)) return 'iron-steamers';
  if (/\b(vacuum cleaner|robot vacuum|handheld vacuum)\b/i.test(n)) return 'vacuum-cleaners';
  if (/\b(water dispenser|dispenser)\b/i.test(n)) return 'water-dispensers';
  if (/\b(qled|oled|uhd|4k.*tv|smart tv|led tv|android tv|television)\b/i.test(n)) return 'tvs';
  if (/\b(blender|juicer|chopper|grinder|kettle|coffee maker|food processor|mixer|hand mixer|kitchen robot|citrus press|rice cooker)\b/i.test(n)) return 'kitchen';
  if (/\b(geyser|water heater|air cooler|room cooler|air purifier|fan|exhaust fan|dishwasher|cooking range|hob|hood|heater)\b/i.test(n)) return 'home-appliances';
  if (/\b(playstation|ps5|ps4|xbox|nintendo switch|dualsense|gaming console)\b/i.test(n)) return 'gaming-consoles';
  if (/\b(printer|scanner|toner|inktank)\b/i.test(n) || u.includes('/printers')) return 'printers';
  if (/\b(dslr|mirrorless|gopro|action camera|webcam|camera)\b/i.test(n) || u.includes('/cameras')) return 'cameras';
  if (/\b(router|mesh wifi|modem|switch|extender)\b/i.test(n)) return 'networking';
  if (/\b(monitor|gaming monitor)\b/i.test(n)) return 'monitors';

  if (hintCategorySlug && hintCategorySlug.trim()) {
    return hintCategorySlug.trim();
  }

  return 'electronics';
}

export async function getExistingStoreOfferUrls(
  supabase: SupabaseClient,
  storeId: string
): Promise<Set<string>> {
  const urls = new Set<string>();
  const PAGE = 1000;
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from('prices')
      .select('product_url')
      .eq('store_id', storeId)
      .range(offset, offset + PAGE - 1);

    if (error || !data || data.length === 0) break;
    for (const row of data) {
      if (row.product_url) urls.add(row.product_url);
    }
    if (data.length < PAGE) break;
    offset += PAGE;
  }

  return urls;
}

export async function getStoreOfferCount(supabase: SupabaseClient, storeId: string): Promise<number> {
  const { count } = await supabase
    .from('prices')
    .select('*', { count: 'exact', head: true })
    .eq('store_id', storeId);
  return count || 0;
}

export async function ingestWithEnrichment(params: {
  supabase: SupabaseClient;
  ingestion: PriceIngestionService;
  scraped: ScrapedProductSchemaType;
  storeId: string;
  meta: CatalogMeta;
  hintCategorySlug?: string;
}): Promise<{ ok: boolean; action: string; productId?: string; variantId?: string }> {
  const { supabase, ingestion, scraped, storeId, meta, hintCategorySlug } = params;

  const resolvedBrand = resolveBrandName(scraped.name, scraped.brand, meta);
  const enrichedScraped: ScrapedProductSchemaType = {
    ...scraped,
    brand: resolvedBrand,
  };

  const result = await ingestion.ingest(enrichedScraped, storeId, false, { allowCreate: true });

  const acceptedActions = new Set([
    'inserted_product',
    'inserted_variant',
    'updated_price',
    'validation_corrected',
  ]);

  if (!acceptedActions.has(result.action)) {
    return { ok: false, action: result.action };
  }

  // Ensure matched product & variant are active and missing taxonomy is populated cleanly
  // (validation_corrected can occur on newly created products when discountPercent was computed)
  if ((result.action === 'inserted_product' || result.action === 'validation_corrected') && result.productId) {
    const inferredCatSlug = inferBestCategorySlug(scraped.name, hintCategorySlug, scraped.sourceUrl);
    const cat = meta.categoriesBySlug.get(inferredCatSlug);
    const brandObj = resolvedBrand ? meta.brandsByLowerName.get(resolvedBrand.toLowerCase()) : undefined;

    if (result.action === 'inserted_product') {
      const updatePayload: Record<string, any> = { is_active: true };
      if (cat) updatePayload.category_id = cat.id;
      if (brandObj) updatePayload.brand_id = brandObj.id;
      await supabase.from('products').update(updatePayload).eq('id', result.productId);
    } else {
      await supabase.from('products').update({ is_active: true }).eq('id', result.productId).eq('is_active', false);
      if (cat) {
        await supabase.from('products').update({ category_id: cat.id }).eq('id', result.productId).is('category_id', null);
      }
      if (brandObj) {
        await supabase.from('products').update({ brand_id: brandObj.id }).eq('id', result.productId).is('brand_id', null);
      }
    }
  }
  if (result.action === 'updated_price' || result.action === 'validation_corrected') {
    if (result.action === 'updated_price' && result.productId) {
      await supabase.from('products').update({ is_active: true }).eq('id', result.productId).eq('is_active', false);
    }
    if (result.variantId) {
      await supabase.from('product_variants').update({ is_active: true }).eq('id', result.variantId).eq('is_active', false);
    }
  }

  return {
    ok: true,
    action: result.action,
    productId: result.productId,
    variantId: result.variantId,
  };
}
