/**
 * Authoritative 5 core configured stores for PakPrice.
 * Aligned with the database `stores` table sort_order and slugs.
 * Focused on zero-anti-bot, high-reliability Pakistani stores.
 */

export interface ConfiguredStoreDefinition {
  id?: string;
  name: string;
  slug: string;
  tier: 1 | 2 | 3;
  sort_order: number;
  base_url: string;
  logo_url?: string | null;
  specialization?: 'laptops' | 'all' | 'hypermarket';
}

export const CONFIGURED_STORES: readonly ConfiguredStoreDefinition[] = [
  {
    name: 'PriceOye',
    slug: 'priceoye',
    tier: 1,
    sort_order: 1,
    base_url: 'https://priceoye.pk',
    logo_url: null,
    specialization: 'all',
  },
  {
    name: 'Telemart',
    slug: 'telemart',
    tier: 1,
    sort_order: 2,
    base_url: 'https://www.telemart.pk',
    logo_url: null,
    specialization: 'all',
  },
  {
    name: 'Shophive',
    slug: 'shophive',
    tier: 1,
    sort_order: 3,
    base_url: 'https://www.shophive.com',
    logo_url: null,
    specialization: 'all',
  },
  {
    name: 'Naheed',
    slug: 'naheed',
    tier: 1,
    sort_order: 4,
    base_url: 'https://www.naheed.pk',
    logo_url: null,
    specialization: 'hypermarket',
  },
  {
    name: 'Al-Fatah',
    slug: 'al-fatah',
    tier: 1,
    sort_order: 5,
    base_url: 'https://www.alfatah.com.pk',
    logo_url: null,
    specialization: 'hypermarket',
  },
] as const;

export type StoreCoverageStatus =
  | 'verified'
  | 'stale'
  | 'out_of_stock'
  | 'no_listing'
  | 'not_checked'
  | 'unsupported'
  | 'not_applicable';

export interface StoreCoverageItem {
  store: ConfiguredStoreDefinition;
  status: StoreCoverageStatus;
  statusLabel: string;
  subtext: string;
  price: number | null;
  inStock: boolean | null;
  isStale: boolean;
  productUrl: string | null;
  lastScrapedAt: string | null;
}
