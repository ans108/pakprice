/**
 * Freshness and availability derivation utilities.
 *
 * Availability is derived at read time from:
 *   - prices.in_stock (raw scraper observation)
 *   - prices.last_scraped_at (timestamp of last valid observation)
 *
 * Freshness is NEVER mutated. in_stock is NEVER changed merely because
 * a timestamp becomes old.
 *
 * Increment 5C — Price & Data Quality Hardening
 */

// ────────────────────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────────────────────

export type AvailabilityStatus = 'in_stock' | 'out_of_stock' | 'stale' | 'unknown';

// ────────────────────────────────────────────────────────────────────────────
// Derivation
// ────────────────────────────────────────────────────────────────────────────

/**
 * Derive availability status from raw database fields.
 *
 * | Database state         | Freshness | Derived status |
 * |------------------------|-----------|----------------|
 * | in_stock = true        | fresh     | 'in_stock'     |
 * | in_stock = false       | fresh     | 'out_of_stock' |
 * | either value           | stale     | 'stale'        |
 * | last_scraped_at = null | —         | 'unknown'      |
 * | no price row           | —         | 'unknown'      |
 *
 * @param inStock        Raw in_stock value from the prices row. Null if no row exists.
 * @param lastScrapedAt  ISO 8601 timestamp of the last validated observation. Null if never scraped.
 * @param freshnessThresholdHours  Hours after which a price is considered stale. Default: 72.
 */
export function deriveAvailabilityStatus(
  inStock: boolean | null,
  lastScrapedAt: string | null,
  freshnessThresholdHours: number = 72
): AvailabilityStatus {
  // No observation ever recorded
  if (lastScrapedAt === null || lastScrapedAt === undefined) {
    return 'unknown';
  }

  // Parse the timestamp safely
  const scraped = new Date(lastScrapedAt);
  if (isNaN(scraped.getTime())) {
    // Malformed timestamp — treat as unknown rather than throwing
    return 'unknown';
  }

  const now = new Date();
  const ageMs = now.getTime() - scraped.getTime();
  const thresholdMs = freshnessThresholdHours * 60 * 60 * 1000;

  // Stale: observation is older than the freshness threshold
  if (ageMs > thresholdMs) {
    return 'stale';
  }

  // Fresh observations
  if (inStock === null || inStock === undefined) {
    return 'unknown';
  }

  return inStock ? 'in_stock' : 'out_of_stock';
}

/**
 * Format a timestamp into a compact human-friendly relative freshness string
 * (e.g., "Updated 3h ago", "Updated today", "Updated 2d ago").
 */
export function formatRelativeFreshness(
  lastScrapedAt: string | null | undefined,
  nowMs: number = Date.now()
): string {
  if (!lastScrapedAt) return '';
  const ts = new Date(lastScrapedAt).getTime();
  if (Number.isNaN(ts)) return '';

  const diffMs = Math.max(0, nowMs - ts);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 5) return 'Updated just now';
  if (mins < 60) return `Updated ${mins}m ago`;

  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Updated ${hours}h ago`;

  const days = Math.floor(hours / 24);
  if (days === 1) return 'Updated yesterday';
  if (days < 30) return `Updated ${days}d ago`;

  const months = Math.floor(days / 30);
  return `Updated ${months}mo ago`;
}

// ────────────────────────────────────────────────────────────────────────────
// Runtime On-Demand Live Refresh Policy (Single Source of Truth)
// ────────────────────────────────────────────────────────────────────────────

export const ON_DEMAND_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes per product/variant
export const ON_DEMAND_STALE_MS = 15 * 60 * 1000;    // 15 minutes
export const ON_DEMAND_TIMEOUT_MS = 5500;            // 5.5s budget (safe inside Vercel Hobby 10s limit)

/**
 * Returns true when an offer timestamp is missing, invalid, or older than `thresholdMs`.
 */
export function isOfferOlderThan(
  lastScrapedAt: string | null | undefined,
  thresholdMs: number = ON_DEMAND_STALE_MS,
  nowMs: number = Date.now()
): boolean {
  if (!lastScrapedAt) return true;
  const ts = new Date(lastScrapedAt).getTime();
  if (Number.isNaN(ts)) return true;
  return ts < nowMs - thresholdMs;
}

/**
 * Builds the cooldown / in-flight deduplication key scoped per product or product+variant.
 */
export function getOnDemandCooldownKey(slug: string, variantId?: string | null): string {
  const cleanVariant = variantId?.trim();
  return cleanVariant ? `${slug}:${cleanVariant}` : slug;
}
