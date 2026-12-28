import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, ExternalLink, ShieldCheck, Store as StoreIcon } from 'lucide-react';
import { storeService } from '@/services/storeService';
import { safeExternalUrl } from '@/utils/url';
import type { Store } from '@/types';

export const revalidate = 300;

export const metadata: Metadata = {
  title: 'Verified Pakistani Stores',
  description:
    'Browse all 5 core verified Pakistani retailers tracked continuously on PakPrice: PriceOye, Telemart, Shophive, Naheed, and Al-Fatah.',
  alternates: { canonical: '/stores' },
};

const CORE_STORE_META: Record<
  string,
  { specialty: string; description: string; highlight: string }
> = {
  priceoye: {
    specialty: 'Phones, Watches & Electronics',
    description:
      'Authorized smartphones, smartwatches, wireless audio, laptops, and sealed consumer tech with nationwide delivery.',
    highlight: 'High electronics coverage',
  },
  telemart: {
    specialty: 'Electronics, Home & Gadgets',
    description:
      'Major Pakistani online superstore spanning smartphones, TVs, home appliances, accessories, and smart tech.',
    highlight: 'Wide electronics catalog',
  },
  shophive: {
    specialty: 'Computing, Audio & Appliances',
    description:
      'Established tech retailer featuring Apple products, laptops, inverter ACs, tablets, and home electronics.',
    highlight: 'Official brand warranties',
  },
  naheed: {
    specialty: 'Supermarket, Beauty & Care',
    description:
      'Trusted hypermarket offering genuine fragrances, skincare, groceries, baby care, and small home appliances.',
    highlight: 'Hypermarket essentials',
  },
  'al-fatah': {
    specialty: 'Department Store & Appliances',
    description:
      'Major retail chain for LED TVs, home appliances, authentic perfumes, cookware, and everyday household staples.',
    highlight: 'Electronics + retail',
  },
};

type StoreCardItem = Pick<Store, 'id' | 'name' | 'slug' | 'base_url'>;

const FALLBACK_STORES: StoreCardItem[] = [
  { id: 'priceoye', name: 'PriceOye', slug: 'priceoye', base_url: 'https://priceoye.pk' },
  { id: 'telemart', name: 'Telemart', slug: 'telemart', base_url: 'https://telemart.pk' },
  { id: 'shophive', name: 'Shophive', slug: 'shophive', base_url: 'https://www.shophive.com' },
  { id: 'naheed', name: 'Naheed', slug: 'naheed', base_url: 'https://www.naheed.pk' },
  { id: 'al-fatah', name: 'Al-Fatah', slug: 'al-fatah', base_url: 'https://alfatah.com.pk' },
];

export default async function StoresPage() {
  let stores: StoreCardItem[] = [];
  try {
    const live = await storeService.getStores();
    stores = live.filter((s) => s.slug in CORE_STORE_META);
  } catch {
    stores = [];
  }

  const displayStores: StoreCardItem[] = stores.length >= 5 ? stores : FALLBACK_STORES;

  return (
    <div className="container-section py-8 sm:py-12 lg:py-16">
      <div className="max-w-2xl mb-8 sm:mb-12">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#F0FDF4] text-[#16A34A] border border-[#16A34A]/15 text-xs font-semibold mb-4">
          <ShieldCheck className="w-3.5 h-3.5" />
          5 Verified Retailers
        </div>
        <h1 className="font-display text-3xl sm:text-5xl font-extrabold text-[#111111] tracking-tight">
          Trusted Pakistani Stores
        </h1>
        <p className="text-base sm:text-lg text-[#57534E] mt-3 leading-relaxed">
          Every PKR price and stock status on PakPrice comes directly from live store catalogs and product pages — updated regularly so you can shop with confidence.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {displayStores.map((store) => {
          const meta = CORE_STORE_META[store.slug] ?? {
            specialty: 'Online Retailer',
            description: 'Verified Pakistani retail catalog tracked continuously on PakPrice.',
            highlight: 'Live PKR pricing',
          };
          const initials = store.name
            .split(/[\s.\-_]/)
            .filter(Boolean)
            .slice(0, 2)
            .map((w) => w[0].toUpperCase())
            .join('');

          return (
            <div
              key={store.slug}
              className="rounded-2xl border border-[#E7E5E4] bg-white p-5 sm:p-6 flex flex-col justify-between hover:border-[#D6D3D1] hover:shadow-[0_12px_32px_-12px_rgba(17,17,17,0.1)] transition-all"
            >
              <div>
                <div className="flex items-start justify-between gap-4 mb-5">
                  <div className="flex items-center gap-3.5">
                    <div className="w-12 h-12 rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center font-display font-bold text-base text-[#111111]">
                      {initials}
                    </div>
                    <div>
                      <h2 className="font-display text-xl font-bold text-[#111111]">
                        {store.name}
                      </h2>
                      <p className="text-xs font-medium text-[#78716C]">{meta.specialty}</p>
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[#F0FDF4] text-[#16A34A]">
                    <StoreIcon className="w-3 h-3" />
                    Active
                  </span>
                </div>

                <p className="text-sm text-[#57534E] leading-relaxed mb-5">
                  {meta.description}
                </p>

                <p className="text-xs font-medium text-[#78716C] mb-6">
                  {meta.highlight} &middot; {store.base_url.replace(/^https?:\/\//, '')}
                </p>
              </div>

              <div className="pt-4 border-t border-[#F5F5F4] flex items-center justify-between gap-3">
                <Link
                  href={`/search?store=${encodeURIComponent(store.slug)}`}
                  className="inline-flex items-center justify-center gap-1.5 px-4 h-11 sm:h-9 rounded-full bg-[#111111] text-white text-xs font-semibold hover:bg-[#27272A] transition-colors"
                >
                  <span>Browse Catalog</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>

                <a
                  href={safeExternalUrl(store.base_url) || '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2 h-11 sm:h-9 text-xs font-medium text-[#57534E] hover:text-[#111111] transition-colors"
                >
                  <span>Visit Store</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
