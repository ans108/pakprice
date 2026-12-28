export interface RecentProductSummary {
  slug: string;
  name: string;
  categorySlug?: string;
  brandName?: string;
}

export interface RecentActivityState {
  recentQueries: string[];
  recentProducts: RecentProductSummary[];
}

const STORAGE_KEY = 'pakprice_recent_activity';
export const RECENT_ACTIVITY_EVENT = 'pakprice:recent-activity-updated';
const MAX_QUERIES = 6;
const MAX_PRODUCTS = 8;

const EMPTY_ACTIVITY: RecentActivityState = {
  recentQueries: [],
  recentProducts: [],
};

function notifyUpdate(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(RECENT_ACTIVITY_EVENT));
  } catch {
    // Ignore event errors in restricted environments
  }
}

function writeActivity(state: RecentActivityState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    notifyUpdate();
  } catch {
    // Ignore quota or private-browsing storage failures
  }
}

export function getRecentActivity(): RecentActivityState {
  if (typeof window === 'undefined') return EMPTY_ACTIVITY;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY_ACTIVITY;
    const parsed = JSON.parse(raw);
    const recentQueries = Array.isArray(parsed?.recentQueries)
      ? parsed.recentQueries
          .filter((q: unknown): q is string => typeof q === 'string' && q.trim().length >= 2)
          .slice(0, MAX_QUERIES)
      : [];
    const recentProducts = Array.isArray(parsed?.recentProducts)
      ? parsed.recentProducts
          .filter(
            (p: unknown): p is RecentProductSummary =>
              Boolean(
                p &&
                  typeof p === 'object' &&
                  typeof (p as RecentProductSummary).slug === 'string' &&
                  typeof (p as RecentProductSummary).name === 'string'
              )
          )
          .slice(0, MAX_PRODUCTS)
      : [];
    return { recentQueries, recentProducts };
  } catch {
    return EMPTY_ACTIVITY;
  }
}

export function recordRecentQuery(query: string): void {
  if (typeof window === 'undefined') return;
  const cleaned = query.trim().replace(/\s+/g, ' ');
  if (cleaned.length < 2) return;

  const current = getRecentActivity();
  const deduped = [
    cleaned,
    ...current.recentQueries.filter((q) => q.toLowerCase() !== cleaned.toLowerCase()),
  ].slice(0, MAX_QUERIES);

  writeActivity({
    recentQueries: deduped,
    recentProducts: current.recentProducts,
  });
}

export function recordRecentProduct(product: RecentProductSummary): void {
  if (typeof window === 'undefined') return;
  if (!product?.slug || !product?.name) return;

  const current = getRecentActivity();
  const entry: RecentProductSummary = {
    slug: product.slug.trim(),
    name: product.name.trim(),
    ...(product.categorySlug ? { categorySlug: product.categorySlug } : {}),
    ...(product.brandName ? { brandName: product.brandName } : {}),
  };

  const deduped = [
    entry,
    ...current.recentProducts.filter((p) => p.slug !== entry.slug),
  ].slice(0, MAX_PRODUCTS);

  writeActivity({
    recentQueries: current.recentQueries,
    recentProducts: deduped,
  });
}

export function clearRecentActivity(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    notifyUpdate();
  } catch {
    // Ignore storage removal errors
  }
}

export const HOME_SEARCH_QUERY_KEY = 'pakprice:home_search_query';
export const HOME_SEARCH_FROM_DROPDOWN_KEY = 'pakprice:home_search_from_dropdown';
export const HOME_SEARCH_CLEARED_EVENT = 'pakprice:home-search-cleared';

export function saveHomeSearchQuery(query: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (query.trim().length > 0) {
      window.sessionStorage.setItem(HOME_SEARCH_QUERY_KEY, query);
    } else {
      window.sessionStorage.removeItem(HOME_SEARCH_QUERY_KEY);
      window.sessionStorage.removeItem(HOME_SEARCH_FROM_DROPDOWN_KEY);
    }
  } catch {
    // Ignore sessionStorage errors in restricted environments
  }
}

export function getHomeSearchQuery(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.sessionStorage.getItem(HOME_SEARCH_QUERY_KEY) ?? '';
  } catch {
    return '';
  }
}

export function markHomeSearchFromDropdown(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(HOME_SEARCH_FROM_DROPDOWN_KEY, '1');
  } catch {
    // Ignore sessionStorage errors
  }
}

export function clearHomeSearchFromDropdown(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(HOME_SEARCH_FROM_DROPDOWN_KEY);
  } catch {
    // Ignore sessionStorage errors
  }
}

export function consumeHomeSearchFromDropdown(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const flag = window.sessionStorage.getItem(HOME_SEARCH_FROM_DROPDOWN_KEY);
    window.sessionStorage.removeItem(HOME_SEARCH_FROM_DROPDOWN_KEY);
    return flag === '1';
  } catch {
    return false;
  }
}

export function clearHomeSearchState(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(HOME_SEARCH_QUERY_KEY);
    window.sessionStorage.removeItem(HOME_SEARCH_FROM_DROPDOWN_KEY);
  } catch {
    // Ignore sessionStorage errors
  }
  try {
    window.dispatchEvent(new CustomEvent(HOME_SEARCH_CLEARED_EVENT));
  } catch {
    // Ignore event errors
  }
}
