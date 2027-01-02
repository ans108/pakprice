/**
 * Enrich Active Sizeless TV Listings from Live Store Specs / Shopify Variant JSON.
 *
 * Strictly scoped to active TV products in the `tvs` category whose title + URL have NO
 * detectable screen size (`buildConsolidationPlan().skippedSizeless`), filtering out
 * misclassified non-TVs (monitors, projectors, power strips, presenters, laptops, cables).
 *
 * Authoritative Extraction Rules (ZERO price-based guessing):
 *   - Telemart / Telex / Al-Fatah (Shopify):
 *       1. Fetch `/products/<handle>.json` (polite pacing + Retry-After respect).
 *       2. If `product_url` has `?variant=<id>`, match that EXACT Shopify variant and
 *          extract size from its option1/option2/option3/title/sku.
 *       3. If NO `?variant=<id>` and the product has ONLY 1 variant, extract from that
 *          variant or from `body_html` specs/description.
 *       4. If NO `?variant=<id>` and multiple size variants exist -> SKIP (ambiguous).
 *       5. Fall back to live HTML PDP JSON-LD / specs table / description if needed.
 *   - Shophive / PriceOye / Naheed (HTML PDP):
 *       Extract from JSON-LD, specs table rows (`Screen Size`, `Display Size`, etc.),
 *       or description explicit inch/model patterns.
 *   - Conflict Guard: if conflicting sizes are detected, SKIP safely.
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/resolve-sizeless-tvs.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/resolve-sizeless-tvs.ts --apply
 */

import dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import * as cheerio from 'cheerio';
import {
  VALID_TV_SIZES,
  parseTvIdentity,
} from '@pakprice/shared';
import {
  BULK_BROWSER_USER_AGENT,
  createBulkSupabaseClient,
  extractTelemartHandleAndVariant,
  finalizeBulkRun,
} from '../utils/bulkRefreshHelpers';
import { delay } from '../utils/scraperUtils';
import {
  applyConsolidationPlan,
  buildConsolidationPlan,
  loadActiveTvProducts,
  type ConsolidationBucket,
  type SizeBucket,
  type TvProductRow,
} from './consolidate-tv-variants';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const NON_TV_RE =
  /\b(?:monitor|projector|remote(?:\s*control)?|presenter|extension|power\s*strip|power\s*socket|socket\s*box|cord\s*organizer|cable|laptop|omnibook|lamp|laser\s*pen|projector\s*screen|wall\s*mount|bracket|soundbar)\b/i;

const SPEC_LABEL_RE =
  /\b(?:screen\s*size|display\s*size|panel\s*size|diagonal(?:\s*size)?|tv\s*size|class\s*size|size\s*\(\s*inch(?:es)?\s*\)|size)\b/i;

const REQUEST_DELAY_MS = 1800;

interface SizeEvidence {
  size: number;
  source: string;
  rawText: string;
}

interface ResolutionOutcome {
  product: TvProductRow;
  status:
    | 'resolved'
    | 'skipped_ambiguous_multi_variant'
    | 'skipped_conflict'
    | 'skipped_no_size_found'
    | 'skipped_rate_limited'
    | 'skipped_fetch_error';
  detectedSize: number | null;
  source: string | null;
  evidenceText: string | null;
  availableVariants?: string[];
  note?: string;
  targetParentTitle?: string | null;
  targetParentSlug?: string | null;
  mergesIntoExistingParent?: boolean;
  existingParentSizes?: string[];
}

function isGenuineTv(p: TvProductRow): boolean {
  return /\b(?:tv|television)\b/i.test(p.name) && !NON_TV_RE.test(p.name);
}

function extractSizesFromText(text: string): number[] {
  const clean = text.replace(/&nbsp;|&#160;/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const found = new Set<number>();

  // Explicit inch phrases: 32", 43 inch, 55-inch, 50″, 65''
  for (const m of clean.matchAll(/\b(\d{2,3})\s*(?:-?\s*inch(?:es)?\b|\s*in\b|["″]{1,2}|''\b)/gi)) {
    const n = parseInt(m[1], 10);
    if (VALID_TV_SIZES.has(n)) found.add(n);
  }

  // Model-code embedded size (e.g. 43S51K, H50S80EUX, UA55U8000)
  const parsed = parseTvIdentity(clean);
  if (parsed.screenSizeInches !== null && VALID_TV_SIZES.has(parsed.screenSizeInches)) {
    found.add(parsed.screenSizeInches);
  }

  // Bare 2-3 digit TV size inside a strict variant option/SKU (handled by caller separately)
  return Array.from(found).sort((a, b) => a - b);
}

function extractSizeFromVariantFields(variant: any): SizeEvidence | null {
  const candidates: Array<{ field: string; val: string }> = [
    { field: 'option1', val: String(variant?.option1 || '') },
    { field: 'option2', val: String(variant?.option2 || '') },
    { field: 'option3', val: String(variant?.option3 || '') },
    { field: 'title', val: String(variant?.title || '') },
    { field: 'sku', val: String(variant?.sku || '') },
  ].filter((c) => c.val.trim() && !/^default\s*title$/i.test(c.val.trim()));

  const sizes = new Set<number>();
  const evidenceParts: string[] = [];

  for (const c of candidates) {
    const text = c.val.trim();
    const explicit = extractSizesFromText(text);
    for (const s of explicit) {
      sizes.add(s);
      evidenceParts.push(`${c.field}="${text}"`);
    }

    // SKU trailing size pattern like TM-TCL-S51K-43 or TM-ES-Q873-32 (NOT -1 or -2)
    if (c.field === 'sku' && explicit.length === 0) {
      const skuM = text.match(/[-_](\d{2,3})(?:[-_][A-Z]+)?$/i);
      if (skuM) {
        const n = parseInt(skuM[1], 10);
        if (VALID_TV_SIZES.has(n)) {
          sizes.add(n);
          evidenceParts.push(`sku="${text}"`);
        }
      }
    }

    // Bare integer option like option1="43" or title="55"
    if (c.field !== 'sku' && explicit.length === 0 && /^\d{2,3}$/.test(text)) {
      const n = parseInt(text, 10);
      if (VALID_TV_SIZES.has(n)) {
        sizes.add(n);
        evidenceParts.push(`${c.field}="${text}"`);
      }
    }
  }

  if (sizes.size === 1) {
    return {
      size: Array.from(sizes)[0],
      source: `shopify_variant:${variant.id}`,
      rawText: evidenceParts.join(', '),
    };
  }
  return null;
}

function extractSizeFromHtml(html: string): { evidence: SizeEvidence | null; conflict: number[] | null } {
  const $ = cheerio.load(html);
  const jsonLdSizes = new Set<number>();
  const specTableSizes = new Set<number>();
  const descSizes = new Set<number>();
  const sampleTexts: Record<string, string> = {};

  // 1. JSON-LD
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      const nodes = Array.isArray(parsed) ? parsed : [parsed];
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        const additionalProps = Array.isArray(node.additionalProperty) ? node.additionalProperty : [];
        for (const prop of additionalProps) {
          if (SPEC_LABEL_RE.test(String(prop?.name || ''))) {
            for (const s of extractSizesFromText(String(prop?.value || ''))) {
              jsonLdSizes.add(s);
              sampleTexts.json_ld = `${prop.name}: ${prop.value}`;
            }
          }
        }
        const nameAndDesc = [node.name, node.description].filter(Boolean).join(' ');
        if (nameAndDesc) {
          for (const s of extractSizesFromText(nameAndDesc)) {
            jsonLdSizes.add(s);
            if (!sampleTexts.json_ld) sampleTexts.json_ld = nameAndDesc.slice(0, 140);
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });

  // 2. Specs table rows (tr, dl, li)
  $('tr').each((_, tr) => {
    const cells = $(tr).find('th, td');
    if (cells.length < 2) return;
    const label = $(cells[0]).text().replace(/\s+/g, ' ').trim();
    const val = $(cells[1]).text().replace(/\s+/g, ' ').trim();
    if (!SPEC_LABEL_RE.test(label) || !val) return;
    for (const s of extractSizesFromText(val)) {
      specTableSizes.add(s);
      sampleTexts.spec_table = `${label}: ${val}`;
    }
    const bare = val.match(/^\s*(\d{2,3})\s*$/);
    if (bare) {
      const n = parseInt(bare[1], 10);
      if (VALID_TV_SIZES.has(n)) {
        specTableSizes.add(n);
        sampleTexts.spec_table = `${label}: ${val}`;
      }
    }
  });

  $('dt').each((_, dt) => {
    const label = $(dt).text().replace(/\s+/g, ' ').trim();
    const dd = $(dt).next('dd').text().replace(/\s+/g, ' ').trim();
    if (!SPEC_LABEL_RE.test(label) || !dd) return;
    for (const s of extractSizesFromText(dd)) {
      specTableSizes.add(s);
      sampleTexts.spec_table = `${label}: ${dd}`;
    }
  });

  // 3. Plain-text body description (strip nav/header/footer/related boilerplate first)
  const $body = cheerio.load(html);
  $body('script, style, noscript, header, footer, nav, [class*="related"], [class*="recommend"]').remove();
  const plainText = $body
    .root()
    .text()
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  for (const m of plainText.matchAll(/(?:screen|display|panel)\s*size\s*[:\-]?\s*(\d{2,3})\s*(?:inch(?:es)?|in|["″])?/gi)) {
    const n = parseInt(m[1], 10);
    if (VALID_TV_SIZES.has(n)) {
      specTableSizes.add(n);
      sampleTexts.spec_table = m[0];
    }
  }

  for (const s of extractSizesFromText(plainText)) {
    descSizes.add(s);
    if (!sampleTexts.description) sampleTexts.description = plainText.slice(0, 140);
  }

  // Prioritize structured specs table -> JSON-LD -> description
  if (specTableSizes.size === 1) {
    return {
      evidence: {
        size: Array.from(specTableSizes)[0],
        source: 'spec_table',
        rawText: sampleTexts.spec_table || '',
      },
      conflict: null,
    };
  }
  if (specTableSizes.size > 1) {
    return { evidence: null, conflict: Array.from(specTableSizes).sort((a, b) => a - b) };
  }

  if (jsonLdSizes.size === 1) {
    return {
      evidence: {
        size: Array.from(jsonLdSizes)[0],
        source: 'json_ld',
        rawText: sampleTexts.json_ld || '',
      },
      conflict: null,
    };
  }
  if (jsonLdSizes.size > 1) {
    return { evidence: null, conflict: Array.from(jsonLdSizes).sort((a, b) => a - b) };
  }

  if (descSizes.size === 1) {
    return {
      evidence: {
        size: Array.from(descSizes)[0],
        source: 'description',
        rawText: sampleTexts.description || '',
      },
      conflict: null,
    };
  }
  if (descSizes.size > 1) {
    return { evidence: null, conflict: Array.from(descSizes).sort((a, b) => a - b) };
  }

  return { evidence: null, conflict: null };
}

async function fetchUrlPolite(
  url: string,
  accept: string
): Promise<{ status: number; data: any; retryAfterSec: number | null; errorMsg?: string }> {
  const headers = {
    'User-Agent': BULK_BROWSER_USER_AGENT,
    Accept: accept,
    'Accept-Language': 'en-US,en;q=0.9',
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await axios.get(url, {
        headers,
        timeout: 15000,
        validateStatus: () => true,
      });
      const raRaw = res.headers?.['retry-after'];
      const retryAfterSec = raRaw ? Math.min(Math.max(parseInt(String(raRaw), 10) || 60, 5), 120) : null;
      if (res.status === 429 && attempt === 0 && retryAfterSec !== null && retryAfterSec <= 15) {
        await delay(retryAfterSec * 1000);
        continue;
      }
      return { status: res.status, data: res.data, retryAfterSec };
    } catch (err: any) {
      if (attempt === 0) {
        await delay(2000);
        continue;
      }
      return { status: 0, data: null, retryAfterSec: null, errorMsg: err?.message || String(err) };
    }
  }
  return { status: 0, data: null, retryAfterSec: null, errorMsg: 'Exhausted retries' };
}

async function resolveOneProduct(product: TvProductRow): Promise<ResolutionOutcome> {
  const offer = product.variants.flatMap((v) => v.prices).find((p) => p.product_url);
  if (!offer?.product_url) {
    return {
      product,
      status: 'skipped_no_size_found',
      detectedSize: null,
      source: null,
      evidenceText: null,
      note: 'No live product_url available',
    };
  }

  const url = offer.product_url.trim();
  const isShopifyStore = offer.store_slug === 'telemart' || offer.store_slug === 'al-fatah' || /telemart\.pk|telex\.pk|alfatah\.com\.pk/i.test(url);

  if (isShopifyStore) {
    const parsedUrl = new URL(url);
    const { handle, variantId } = extractTelemartHandleAndVariant(url);
    if (handle) {
      const origin = parsedUrl.origin.includes('telex.pk') ? 'https://www.telemart.pk' : parsedUrl.origin;
      const jsonUrl = `${origin}/products/${encodeURIComponent(handle)}.json`;
      const res = await fetchUrlPolite(jsonUrl, 'application/json');

      if (res.status === 429) {
        return {
          product,
          status: 'skipped_rate_limited',
          detectedSize: null,
          source: null,
          evidenceText: null,
          note: `HTTP 429 Too Many Requests from ${origin} (Retry-After: ${res.retryAfterSec ?? 60}s)`,
        };
      }

      if (res.status === 200 && res.data?.product) {
        const sp = res.data.product;
        const variants: any[] = Array.isArray(sp.variants) ? sp.variants : [];
        const variantSummaries = variants.map((v) => `${v.id}:${v.title || v.option1 || 'Default'}:${v.sku || ''}`);

        // 1. Authoritative match by ?variant=<id>
        if (variantId) {
          const matched = variants.find((v) => String(v?.id) === String(variantId));
          if (!matched) {
            return {
              product,
              status: 'skipped_no_size_found',
              detectedSize: null,
              source: null,
              evidenceText: null,
              availableVariants: variantSummaries,
              note: `?variant=${variantId} not found in live Shopify product`,
            };
          }
          const ev = extractSizeFromVariantFields(matched);
          if (ev) {
            return {
              product,
              status: 'resolved',
              detectedSize: ev.size,
              source: ev.source,
              evidenceText: ev.rawText,
              availableVariants: variantSummaries,
            };
          }
          // Fall back to body_html ONLY if the product has a single variant
          if (variants.length === 1 && sp.body_html) {
            const htmlRes = extractSizeFromHtml(String(sp.body_html));
            if (htmlRes.evidence) {
              return {
                product,
                status: 'resolved',
                detectedSize: htmlRes.evidence.size,
                source: `shopify_body_${htmlRes.evidence.source}`,
                evidenceText: htmlRes.evidence.rawText,
                availableVariants: variantSummaries,
              };
            }
            if (htmlRes.conflict) {
              return {
                product,
                status: 'skipped_conflict',
                detectedSize: null,
                source: null,
                evidenceText: `Conflicting sizes in body_html: ${htmlRes.conflict.join('", ')}"`,
                availableVariants: variantSummaries,
              };
            }
          }
          return {
            product,
            status: 'skipped_no_size_found',
            detectedSize: null,
            source: null,
            evidenceText: null,
            availableVariants: variantSummaries,
            note: `Matched variant ${variantId} has no detectable inch size`,
          };
        }

        // 2. No ?variant=<id>: ONLY resolve if product has 1 single variant (never guess from price!)
        if (variants.length === 1) {
          const ev = extractSizeFromVariantFields(variants[0]);
          if (ev) {
            return {
              product,
              status: 'resolved',
              detectedSize: ev.size,
              source: 'shopify_single_variant',
              evidenceText: ev.rawText,
              availableVariants: variantSummaries,
            };
          }
          if (sp.body_html) {
            const htmlRes = extractSizeFromHtml(String(sp.body_html));
            if (htmlRes.evidence) {
              return {
                product,
                status: 'resolved',
                detectedSize: htmlRes.evidence.size,
                source: `shopify_body_${htmlRes.evidence.source}`,
                evidenceText: htmlRes.evidence.rawText,
                availableVariants: variantSummaries,
              };
            }
            if (htmlRes.conflict) {
              return {
                product,
                status: 'skipped_conflict',
                detectedSize: null,
                source: null,
                evidenceText: `Conflicting sizes in body_html: ${htmlRes.conflict.join('", ')}"`,
                availableVariants: variantSummaries,
              };
            }
          }
          return {
            product,
            status: 'skipped_no_size_found',
            detectedSize: null,
            source: null,
            evidenceText: null,
            availableVariants: variantSummaries,
            note: 'Single Shopify variant has no detectable size in options or body_html',
          };
        }

        if (variants.length > 1) {
          return {
            product,
            status: 'skipped_ambiguous_multi_variant',
            detectedSize: null,
            source: null,
            evidenceText: null,
            availableVariants: variantSummaries,
            note: `Live Shopify product has ${variants.length} variants but DB URL has no ?variant= ID (refusing to guess from price)`,
          };
        }
      } else if (res.status !== 404) {
        return {
          product,
          status: 'skipped_fetch_error',
          detectedSize: null,
          source: null,
          evidenceText: null,
          note: `Shopify JSON HTTP ${res.status || res.errorMsg}`,
        };
      }
    }
  }

  // Non-Shopify HTML PDP fallback (Shophive, PriceOye, Naheed, or Shopify 404 fallback)
  const htmlRes = await fetchUrlPolite(url, 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8');
  if (htmlRes.status === 429) {
    return {
      product,
      status: 'skipped_rate_limited',
      detectedSize: null,
      source: null,
      evidenceText: null,
      note: `HTTP 429 Too Many Requests (Retry-After: ${htmlRes.retryAfterSec ?? 60}s)`,
    };
  }
  if (htmlRes.status !== 200 || typeof htmlRes.data !== 'string') {
    return {
      product,
      status: 'skipped_fetch_error',
      detectedSize: null,
      source: null,
      evidenceText: null,
      note: `HTML PDP HTTP ${htmlRes.status || htmlRes.errorMsg}`,
    };
  }

  const parsedHtml = extractSizeFromHtml(htmlRes.data);
  if (parsedHtml.evidence) {
    return {
      product,
      status: 'resolved',
      detectedSize: parsedHtml.evidence.size,
      source: parsedHtml.evidence.source,
      evidenceText: parsedHtml.evidence.rawText,
    };
  }
  if (parsedHtml.conflict) {
    return {
      product,
      status: 'skipped_conflict',
      detectedSize: null,
      source: null,
      evidenceText: `Conflicting sizes: ${parsedHtml.conflict.join('", ')}"`,
    };
  }

  return {
    product,
    status: 'skipped_no_size_found',
    detectedSize: null,
    source: null,
    evidenceText: null,
    note: 'No authoritative screen size found in JSON-LD, specs table, or description',
  };
}

async function main() {
  const apply = process.argv.includes('--apply');
  const dryRun = !apply;
  const supabase = createBulkSupabaseClient();

  console.log(`=== Resolve Sizeless TVs from Live Store Specs | mode=${dryRun ? 'DRY-RUN' : 'APPLY'} ===`);
  const allTvs = await loadActiveTvProducts(supabase);
  const basePlan = buildConsolidationPlan(allTvs);

  const genuineSizelessTvs = basePlan.skippedSizeless.filter(isGenuineTv);
  const nonTvSkipped = basePlan.skippedSizeless.filter((p) => !isGenuineTv(p));

  console.log(
    JSON.stringify({
      totalSkippedSizelessInTvsCategory: basePlan.skippedSizeless.length,
      genuineSizelessTvsToInspect: genuineSizelessTvs.length,
      misclassifiedNonTvsSkipped: nonTvSkipped.length,
    })
  );

  // Map existing sized parent TVs by parentGroupKey so we can preview merge targets cleanly
  const parentByGroupKey = new Map<string, TvProductRow>();
  for (const p of allTvs) {
    if (!p.tvId.parentGroupKey) continue;
    if (p.tvId.screenSizeInches === null && !p.variants.some((v) => v.sizeInches !== null)) continue;
    const prev = parentByGroupKey.get(p.tvId.parentGroupKey);
    if (!prev || p.variants.length > prev.variants.length || p.totalOffers > prev.totalOffers) {
      parentByGroupKey.set(p.tvId.parentGroupKey, p);
    }
  }

  const outcomes: ResolutionOutcome[] = [];
  let consecutiveRateLimits = 0;
  let rateLimitOriginPaused = false;

  for (let i = 0; i < genuineSizelessTvs.length; i++) {
    const prod = genuineSizelessTvs[i];
    if (rateLimitOriginPaused) {
      outcomes.push({
        product: prod,
        status: 'skipped_rate_limited',
        detectedSize: null,
        source: null,
        evidenceText: null,
        note: 'Paused remaining Telemart/Shopify requests cleanly to respect HTTP 429 Retry-After: 60',
      });
      continue;
    }

    const res = await resolveOneProduct(prod);
    if (res.detectedSize !== null && prod.tvId.parentGroupKey) {
      const parent = parentByGroupKey.get(prod.tvId.parentGroupKey);
      if (parent && parent.id !== prod.id) {
        const sizes = parent.variants
          .map((v) => v.sizeInches ?? parent.tvId.screenSizeInches)
          .filter((n): n is number => n !== null)
          .sort((a, b) => a - b)
          .map((s) => `${s}"`);
        res.targetParentTitle = parent.name;
        res.targetParentSlug = parent.slug;
        res.mergesIntoExistingParent = true;
        res.existingParentSizes = Array.from(new Set(sizes));
      } else {
        res.targetParentTitle = prod.tvId.parentTitle || prod.name;
        res.targetParentSlug = prod.slug;
        res.mergesIntoExistingParent = false;
        res.existingParentSizes = [];
      }
    }
    outcomes.push(res);

    if (res.status === 'skipped_rate_limited') {
      consecutiveRateLimits++;
      if (consecutiveRateLimits >= 2) {
        rateLimitOriginPaused = true;
      }
    } else {
      consecutiveRateLimits = 0;
    }

    if (i < genuineSizelessTvs.length - 1 && !rateLimitOriginPaused) {
      await delay(REQUEST_DELAY_MS);
    }
  }

  const resolved = outcomes.filter((o) => o.status === 'resolved');
  const ambiguous = outcomes.filter((o) => o.status === 'skipped_ambiguous_multi_variant');
  const conflicts = outcomes.filter((o) => o.status === 'skipped_conflict');
  const rateLimited = outcomes.filter((o) => o.status === 'skipped_rate_limited');
  const noSize = outcomes.filter((o) => o.status === 'skipped_no_size_found');
  const errors = outcomes.filter((o) => o.status === 'skipped_fetch_error');

  console.log('\n=== SUMMARY ===');
  console.log(
    JSON.stringify(
      {
        mode: dryRun ? 'dry-run' : 'apply',
        resolvedCount: resolved.length,
        skippedAmbiguousMultiVariant: ambiguous.length,
        skippedConflict: conflicts.length,
        skippedNoSizeFound: noSize.length,
        skippedRateLimited: rateLimited.length,
        skippedFetchError: errors.length,
        misclassifiedNonTvsIgnored: nonTvSkipped.length,
      },
      null,
      2
    )
  );

  if (resolved.length > 0) {
    console.log('\n--- Resolved Sizeless TVs ---');
    for (const r of resolved) {
      const target = r.mergesIntoExistingParent
        ? `MERGE -> "${r.targetParentTitle}" (${r.targetParentSlug}) existing=[${(r.existingParentSizes || []).join(' | ')}] + pill [${r.detectedSize}"]`
        : `STANDALONE -> update variant pill to [${r.detectedSize}"]`;
      console.log(`  [${r.detectedSize}"] "${r.product.name}" (${r.product.slug}) | src=${r.source} (${r.evidenceText}) | ${target}`);
    }
  }

  if (ambiguous.length > 0) {
    console.log('\n--- Skipped (Ambiguous Multi-Variant, No ?variant= ID) ---');
    for (const r of ambiguous) {
      console.log(`  "${r.product.name}" | ${r.note} | variants=${JSON.stringify(r.availableVariants)}`);
    }
  }

  if (conflicts.length > 0) {
    console.log('\n--- Skipped (Conflicting Sizes) ---');
    for (const r of conflicts) {
      console.log(`  "${r.product.name}" | ${r.evidenceText}`);
    }
  }

  if (rateLimited.length > 0) {
    console.log('\n--- Skipped (HTTP 429 Rate Limited) ---');
    for (const r of rateLimited) {
      console.log(`  "${r.product.name}" (${r.product.slug}) | ${r.note}`);
    }
  }

  if (noSize.length > 0 || errors.length > 0) {
    console.log('\n--- Skipped (No Size Found / Fetch Error) ---');
    for (const r of [...noSize, ...errors]) {
      console.log(`  "${r.product.name}" | ${r.status}: ${r.note}`);
    }
  }

  if (dryRun) {
    console.log('\n[DRY-RUN] Zero database changes made. Re-run with --apply after reviewing.');
    return;
  }

  if (resolved.length === 0) {
    console.log('\n[APPLY] No resolved sizeless TVs to update.');
    return;
  }

  const nowIso = new Date().toISOString();
  const bucketMap = new Map<string, ConsolidationBucket>();

  for (const r of resolved) {
    const size = r.detectedSize!;
    const seriesClean = (r.product.tvId.seriesCode || '').replace(/\s+/g, '-');
    const canonicalModelCode = seriesClean ? `${size}${seriesClean}` : null;

    // 1. Update single variant row to authoritative screen size
    for (const v of r.product.variants) {
      await supabase
        .from('product_variants')
        .update({
          name: `${size}"`,
          normalized_name: `${size}-inch`,
          ...(canonicalModelCode ? { model_number: canonicalModelCode } : {}),
          updated_at: nowIso,
        })
        .eq('id', v.id);
    }

    // 2. If matching an existing parent TV series, merge into a single bucket per parentGroupKey
    const gKey = r.product.tvId.parentGroupKey;
    if (r.mergesIntoExistingParent && gKey) {
      const parent = parentByGroupKey.get(gKey);
      if (parent && parent.id !== r.product.id) {
        let bucket = bucketMap.get(gKey);
        if (!bucket) {
          const bySize = new Map<number, SizeBucket>();
          for (const v of parent.variants) {
            const sz = v.sizeInches ?? parent.tvId.screenSizeInches;
            if (sz === null) continue;
            const sb = bySize.get(sz) || {
              screenSizeInches: sz,
              variantLabel: `${sz}"`,
              canonicalModelCode: `${sz}${seriesClean}`,
              offers: [],
              duplicateStoreConflicts: 0,
            };
            for (const pr of v.prices) {
              sb.offers.push({ offer: pr, sourceProductName: parent.name, sourceProductSlug: parent.slug });
            }
            bySize.set(sz, sb);
          }
          bucket = {
            parentGroupKey: gKey,
            parentTitle: parent.name,
            panelType: parent.tvId.panelType,
            canonicalProduct: parent,
            sourceProducts: [parent],
            bySize,
          };
          bucketMap.set(gKey, bucket);
        }

        if (!bucket.sourceProducts.some((p) => p.id === r.product.id)) {
          bucket.sourceProducts.push(r.product);
        }
        const childSb = bucket.bySize.get(size) || {
          screenSizeInches: size,
          variantLabel: `${size}"`,
          canonicalModelCode: `${size}${seriesClean}`,
          offers: [],
          duplicateStoreConflicts: 0,
        };
        for (const v of r.product.variants) {
          for (const pr of v.prices) {
            childSb.offers.push({ offer: pr, sourceProductName: r.product.name, sourceProductSlug: r.product.slug });
          }
        }
        bucket.bySize.set(size, childSb);
      }
    }
  }

  const bucketsToMerge = Array.from(bucketMap.values());
  if (bucketsToMerge.length > 0) {
    await applyConsolidationPlan(supabase, bucketsToMerge, []);
  } else {
    await finalizeBulkRun(supabase, 'Resolve Sizeless TVs');
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Resolve Sizeless TVs] Fatal error:', err?.message || err);
      process.exit(1);
    });
}
