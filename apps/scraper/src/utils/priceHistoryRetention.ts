/**
 * Pure Retention & Deduplication Logic for `price_history`.
 *
 * Guarantees:
 *   - 100% of rows within the retention window (`scraped_at >= cutoffIso`) are NEVER pruned.
 *   - Within older rows (`scraped_at < cutoffIso`), ONLY redundant consecutive unchanged
 *     snapshots (same `variant_id`, `store_id`, `price` within 0.01 PKR, and `in_stock`
 *     as the immediately preceding row) are selected for deletion.
 *   - Always keeps:
 *       1. The earliest snapshot of each `(variant_id, store_id)` series.
 *       2. The latest snapshot of each `(variant_id, store_id)` series.
 *       3. The last pre-cutoff anchor snapshot immediately preceding a `<90d` row.
 *       4. Every real price change (`|delta| > 0.01 PKR`) or `in_stock` transition.
 */

export interface PriceHistoryPoint {
  id: string;
  variant_id: string;
  store_id: string;
  price: number;
  in_stock: boolean;
  scraped_at: string;
}

export interface RetentionPlan {
  totalEvaluated: number;
  protectedRecentCount: number;
  keptOlderCount: number;
  pruneIds: string[];
  prunedBySeries: number;
}

const PRICE_EPSILON = 0.01;

function comparePoints(a: PriceHistoryPoint, b: PriceHistoryPoint): number {
  const tA = Date.parse(a.scraped_at) || 0;
  const tB = Date.parse(b.scraped_at) || 0;
  if (tA !== tB) return tA - tB;
  return a.id.localeCompare(b.id);
}

function isSameState(prev: PriceHistoryPoint, cur: PriceHistoryPoint): boolean {
  return (
    Math.abs(Number(prev.price) - Number(cur.price)) <= PRICE_EPSILON &&
    Boolean(prev.in_stock) === Boolean(cur.in_stock)
  );
}

/**
 * Pure function returning exact `price_history.id` values safe to prune.
 */
export function selectRedundantOlderPriceHistoryIds(
  rows: PriceHistoryPoint[],
  cutoffIso: string
): RetentionPlan {
  const cutoffMs = Date.parse(cutoffIso);
  if (!Number.isFinite(cutoffMs)) {
    throw new Error(`Invalid cutoffIso passed to selectRedundantOlderPriceHistoryIds: ${cutoffIso}`);
  }

  const bySeries = new Map<string, PriceHistoryPoint[]>();
  for (const row of rows) {
    const key = `${row.variant_id}|${row.store_id}`;
    const list = bySeries.get(key);
    if (list) list.push(row);
    else bySeries.set(key, [row]);
  }

  const pruneIds: string[] = [];
  let protectedRecentCount = 0;
  let keptOlderCount = 0;
  let prunedBySeries = 0;

  for (const seriesRows of bySeries.values()) {
    seriesRows.sort(comparePoints);
    const n = seriesRows.length;
    let prunedInSeries = 0;

    for (let i = 0; i < n; i++) {
      const cur = seriesRows[i];
      const curMs = Date.parse(cur.scraped_at) || 0;

      // Hard guardrail: NEVER prune anything inside the recent retention window (< 90 days)
      if (curMs >= cutoffMs) {
        protectedRecentCount++;
        continue;
      }

      // Always keep the earliest row and the latest row of the entire series
      if (i === 0 || i === n - 1) {
        keptOlderCount++;
        continue;
      }

      const prev = seriesRows[i - 1];
      const next = seriesRows[i + 1];
      const nextMs = Date.parse(next.scraped_at) || 0;

      // Always keep the last pre-cutoff anchor row directly before a recent (<90d) row
      if (nextMs >= cutoffMs) {
        keptOlderCount++;
        continue;
      }

      // Keep every real price or stock transition; prune ONLY consecutive unchanged middle rows
      if (isSameState(prev, cur)) {
        pruneIds.push(cur.id);
        prunedInSeries++;
      } else {
        keptOlderCount++;
      }
    }

    if (prunedInSeries > 0) prunedBySeries++;
  }

  return {
    totalEvaluated: rows.length,
    protectedRecentCount,
    keptOlderCount,
    pruneIds,
    prunedBySeries,
  };
}
