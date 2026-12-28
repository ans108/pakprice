import type { MetadataRoute } from 'next';
import { createClient } from '@supabase/supabase-js';

export const revalidate = 3600;

const PRODUCTS_PER_CHUNK = 5000;
const PAGE_SIZE = 1000;

function getSupabaseClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) return null;
  return createClient(supabaseUrl, supabaseKey);
}

export async function generateSitemaps(): Promise<Array<{ id: number }>> {
  try {
    const supabase = getSupabaseClient();
    if (!supabase) return [{ id: 0 }];

    const { count, error } = await supabase
      .from('products')
      .select('id', { count: 'exact', head: true })
      .eq('is_active', true);

    if (error || !count || count <= 0) return [{ id: 0 }];
    const chunkCount = Math.max(1, Math.ceil(count / PRODUCTS_PER_CHUNK));
    return Array.from({ length: chunkCount }, (_, id) => ({ id }));
  } catch {
    return [{ id: 0 }];
  }
}

export default async function sitemap({
  id,
}: {
  id: number | string;
}): Promise<MetadataRoute.Sitemap> {
  const chunkId = Number.isFinite(Number(id)) && Number(id) >= 0 ? Math.floor(Number(id)) : 0;
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://pakprice.pk').replace(/\/+$/, '');
  const now = new Date();

  const staticRoutes: MetadataRoute.Sitemap =
    chunkId === 0
      ? [
          { url: `${siteUrl}`, lastModified: now, changeFrequency: 'hourly', priority: 1.0 },
          { url: `${siteUrl}/search`, lastModified: now, changeFrequency: 'daily', priority: 0.9 },
          { url: `${siteUrl}/stores`, lastModified: now, changeFrequency: 'weekly', priority: 0.8 },
          { url: `${siteUrl}/compare`, lastModified: now, changeFrequency: 'daily', priority: 0.8 },
          { url: `${siteUrl}/coupons`, lastModified: now, changeFrequency: 'weekly', priority: 0.7 },
          { url: `${siteUrl}/bank-offers`, lastModified: now, changeFrequency: 'weekly', priority: 0.7 },
          { url: `${siteUrl}/about`, lastModified: now, changeFrequency: 'monthly', priority: 0.5 },
          { url: `${siteUrl}/contact`, lastModified: now, changeFrequency: 'monthly', priority: 0.5 },
          { url: `${siteUrl}/privacy`, lastModified: now, changeFrequency: 'yearly', priority: 0.3 },
          { url: `${siteUrl}/terms`, lastModified: now, changeFrequency: 'yearly', priority: 0.3 },
        ]
      : [];

  try {
    const supabase = getSupabaseClient();
    if (!supabase) return staticRoutes;

    const products: Array<{ slug: string; updated_at: string | null }> = [];
    const chunkStart = chunkId * PRODUCTS_PER_CHUNK;
    const chunkEnd = chunkStart + PRODUCTS_PER_CHUNK;
    let offset = chunkStart;

    while (offset < chunkEnd) {
      const fetchEnd = Math.min(offset + PAGE_SIZE - 1, chunkEnd - 1);
      const { data: batch, error } = await supabase
        .from('products')
        .select('slug, updated_at')
        .eq('is_active', true)
        .order('slug', { ascending: true })
        .range(offset, fetchEnd);

      if (error || !batch || batch.length === 0) break;
      products.push(...batch);
      if (batch.length < fetchEnd - offset + 1) break;
      offset += PAGE_SIZE;
    }

    const productRoutes: MetadataRoute.Sitemap = products.map((p) => ({
      url: `${siteUrl}/products/${p.slug}`,
      lastModified: p.updated_at ? new Date(p.updated_at) : now,
      changeFrequency: 'daily',
      priority: 0.8,
    }));

    return [...staticRoutes, ...productRoutes];
  } catch {
    return staticRoutes;
  }
}
