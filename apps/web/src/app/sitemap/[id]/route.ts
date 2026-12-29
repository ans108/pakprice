import { NextResponse } from 'next/server';
import {
  fetchSitemapShardEntries,
  renderUrlsetXml,
  SitemapNotFoundError,
} from '@/lib/sitemapData';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const match = /^(\d+)\.xml$/.exec(id);
  if (!match) {
    return new NextResponse('Sitemap shard not found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  const chunkId = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(chunkId) || chunkId < 0 || String(chunkId) !== match[1]) {
    return new NextResponse('Sitemap shard not found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  try {
    const { entries, productCount } = await fetchSitemapShardEntries(chunkId);

    // Defensive guard: never emit HTTP 200 with an empty <urlset>.
    if (entries.length === 0 || productCount === 0) {
      throw new Error(`Sitemap shard ${chunkId} unexpectedly returned 0 entries`);
    }

    const xml = renderUrlsetXml(entries);
    return new NextResponse(xml, {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
      },
    });
  } catch (err) {
    if (err instanceof SitemapNotFoundError) {
      return new NextResponse('Sitemap shard not found', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    console.error(`[sitemap/${id}] Failed to generate sitemap shard:`, err);
    return new NextResponse('Sitemap shard temporarily unavailable', {
      status: 503,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Retry-After': '60',
      },
    });
  }
}
