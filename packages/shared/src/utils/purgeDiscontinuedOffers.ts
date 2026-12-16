/**
 * Shared Discontinued / Permanently 404/410 Offer Purge Helper
 *
 * Safely removes a discontinued store offer `(variant_id, store_id)` and deletes
 * the parent `product_variant` and/or `product` ONLY when 0 remaining store offers
 * exist across all tracked retailers (preserving multi-store products cleanly).
 */

export type DiscontinuedPurgeReason = 'discontinued' | 'http_404_410';

export interface PurgeDiscontinuedOfferInput {
  priceId?: string | null;
  variantId: string;
  productId?: string | null;
  storeId: string;
  reason: DiscontinuedPurgeReason;
  dryRun?: boolean;
}

export interface PurgeDiscontinuedOfferResult {
  purged: boolean;
  deletedPrice: boolean;
  deletedHistoryRows: number;
  deletedIdentifierRows: number;
  deletedVariant: boolean;
  deletedProduct: boolean;
  reason: DiscontinuedPurgeReason;
  error?: string;
}

export interface PurgeSupabaseClientLike {
  from(table: string): any;
}

async function safeDeleteVariantDependents(
  db: PurgeSupabaseClientLike,
  variantId: string
): Promise<void> {
  for (const table of [
    'price_alerts',
    'favorites',
    'store_product_identifiers',
    'price_history',
    'prices',
  ]) {
    const { error } = await db.from(table).delete().eq('variant_id', variantId);
    if (error && !String(error.message || '').includes('does not exist')) {
      throw new Error(`Failed cleaning ${table} for variant ${variantId}: ${error.message}`);
    }
  }
}

/**
 * Purge a single store's discontinued / permanently 404/410 offer cleanly:
 * 1. Delete `prices` row + matching `(variant_id, store_id)` rows in `price_history` & `store_product_identifiers`.
 * 2. Check remaining `prices` rows on `variantId`; if 0 across all stores, delete dependent alerts/favorites & `product_variants` row.
 * 3. Check remaining `product_variants` & `prices` rows on `productId`; if 0 across all stores, delete orphaned `products` row.
 */
export async function purgeDiscontinuedOffer(
  db: PurgeSupabaseClientLike,
  input: PurgeDiscontinuedOfferInput
): Promise<PurgeDiscontinuedOfferResult> {
  const result: PurgeDiscontinuedOfferResult = {
    purged: false,
    deletedPrice: false,
    deletedHistoryRows: 0,
    deletedIdentifierRows: 0,
    deletedVariant: false,
    deletedProduct: false,
    reason: input.reason,
  };

  try {
    let productId = input.productId || null;
    if (!productId) {
      const { data: vRow, error: vErr } = await db
        .from('product_variants')
        .select('product_id')
        .eq('id', input.variantId)
        .maybeSingle();
      if (vErr) throw new Error(`Lookup product_id failed: ${vErr.message}`);
      productId = vRow?.product_id || null;
    }

    if (input.dryRun) {
      result.purged = true;
      result.deletedPrice = true;
      const { count: otherVarPrices } = await db
        .from('prices')
        .select('id', { count: 'exact', head: true })
        .eq('variant_id', input.variantId)
        .neq('store_id', input.storeId);
      if ((otherVarPrices ?? 0) === 0) {
        result.deletedVariant = true;
        if (productId) {
          const { data: siblings } = await db
            .from('product_variants')
            .select('id')
            .eq('product_id', productId)
            .neq('id', input.variantId);
          const sibIds: string[] = (siblings || []).map((s: any) => s.id);
          if (sibIds.length === 0) {
            result.deletedProduct = true;
          } else {
            const { count: sibPrices } = await db
              .from('prices')
              .select('id', { count: 'exact', head: true })
              .in('variant_id', sibIds);
            result.deletedProduct = (sibPrices ?? 0) === 0;
          }
        }
      }
      return result;
    }

    // 1 & 2. Delete the discontinued store offer + matching `(variant_id, store_id)` history & identifiers in parallel
    let priceDel = db.from('prices').delete({ count: 'exact' });
    if (input.priceId) {
      priceDel = priceDel.eq('id', input.priceId);
    } else {
      priceDel = priceDel.eq('variant_id', input.variantId).eq('store_id', input.storeId);
    }

    const [pRes, hRes, iRes] = await Promise.all([
      priceDel,
      db.from('price_history').delete({ count: 'exact' }).eq('variant_id', input.variantId).eq('store_id', input.storeId),
      db
        .from('store_product_identifiers')
        .delete({ count: 'exact' })
        .eq('variant_id', input.variantId)
        .eq('store_id', input.storeId),
    ]);
    if (pRes.error) throw new Error(`Failed deleting price row: ${pRes.error.message}`);
    if (hRes.error) throw new Error(`Failed deleting price_history rows: ${hRes.error.message}`);
    if (iRes.error) throw new Error(`Failed deleting store_product_identifiers: ${iRes.error.message}`);

    result.deletedPrice = (pRes.count ?? 0) > 0;
    result.deletedHistoryRows = hRes.count ?? 0;
    result.deletedIdentifierRows = iRes.count ?? 0;

    // 3. Check remaining offers on this variant across ALL stores
    const { data: remVarPrices, error: remVarErr } = await db
      .from('prices')
      .select('id')
      .eq('variant_id', input.variantId)
      .limit(1);
    if (remVarErr) throw new Error(`Check remaining variant prices failed: ${remVarErr.message}`);

    if (!remVarPrices || remVarPrices.length === 0) {
      let { error: dvErr } = await db.from('product_variants').delete().eq('id', input.variantId);
      if (dvErr) {
        // Fallback explicit dependent cleanup if cascade is absent on any table
        await safeDeleteVariantDependents(db, input.variantId);
        const retry = await db.from('product_variants').delete().eq('id', input.variantId);
        dvErr = retry.error;
      }
      if (dvErr) throw new Error(`Failed deleting orphaned variant ${input.variantId}: ${dvErr.message}`);
      result.deletedVariant = true;

      // 4. Check remaining variants / offers on the parent product across ALL stores
      if (productId) {
        const { data: remVars, error: rvErr } = await db
          .from('product_variants')
          .select('id')
          .eq('product_id', productId);
        if (rvErr) throw new Error(`Check remaining product variants failed: ${rvErr.message}`);

        const remVarIds: string[] = (remVars || []).map((v: any) => v.id);
        let hasAnyRemainingPrice = false;
        if (remVarIds.length > 0) {
          const { data: anyProdPrices, error: apErr } = await db
            .from('prices')
            .select('id')
            .in('variant_id', remVarIds)
            .limit(1);
          if (apErr) throw new Error(`Check remaining product prices failed: ${apErr.message}`);
          hasAnyRemainingPrice = Boolean(anyProdPrices && anyProdPrices.length > 0);
        }

        if (!hasAnyRemainingPrice) {
          let { error: dpErr } = await db.from('products').delete().eq('id', productId);
          if (dpErr) {
            for (const emptyVarId of remVarIds) {
              await safeDeleteVariantDependents(db, emptyVarId);
              await db.from('product_variants').delete().eq('id', emptyVarId);
            }
            const retryProd = await db.from('products').delete().eq('id', productId);
            dpErr = retryProd.error;
          }
          if (dpErr) throw new Error(`Failed deleting orphaned product ${productId}: ${dpErr.message}`);
          result.deletedProduct = true;
        }
      }
    }

    result.purged = true;
    return result;
  } catch (err: any) {
    result.error = err?.message || String(err);
    return result;
  }
}

/**
 * Shared Soft-404 detector across all 5 Pakistani store platforms (Shopify/TeleX, Al-Fatah, Shophive/Magento, Naheed, PriceOye).
 * Strips <script>/<style> before checking titles/copy so JSON config noise never triggers false positives.
 */
export function isSoft404Html(html: string, finalUrl?: string): boolean {
  if (finalUrl) {
    try {
      const p = new URL(finalUrl).pathname.toLowerCase().replace(/\/+$/, '');
      if (p === '/404' || p === '/404.html' || p === '/not-found' || p === '/page-not-found') {
        return true;
      }
    } catch {
      if (/\/404(?:\.html)?(?:$|[?#])/i.test(finalUrl)) return true;
    }
  }

  if (!html || typeof html !== 'string') return false;
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = (titleMatch?.[1] || '').replace(/\s+/g, ' ').trim();
  if (/^(?:404\b|page\s+not\s+found\b|not\s+found\b|error\s*404\b)/i.test(title) || /\b404\s*(?:not\s*found|error)\b/i.test(title)) {
    return true;
  }

  const bodyOnly = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (
    /\b404\s+not\s+found\b/i.test(bodyOnly) ||
    /oops!\s*(?:page\s+not\s+found|that\s+page\s+can['’]?t\s+be\s+found)/i.test(bodyOnly) ||
    /the\s+page\s+you\s+(?:requested|were\s+looking\s+for)\s+does\s+not\s+exist/i.test(bodyOnly) ||
    /whoops,\s*our\s*bad[\s\S]{0,60}page\s+you\s+requested\s+was\s+not\s+found/i.test(bodyOnly) ||
    /sorry,\s+the\s+page\s+you\s+are\s+looking\s+for\s+(?:could\s+not\s+be\s+found|is\s+not\s+available)/i.test(bodyOnly)
  ) {
    return true;
  }

  return false;
}
