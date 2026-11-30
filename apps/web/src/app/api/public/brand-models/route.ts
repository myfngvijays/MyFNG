import { NextRequest, NextResponse } from 'next/server';
import { getPopularBrandBySlug } from '@/lib/popular-brands';
import { fetchBrandModelCards, toPublicBrandModelCards } from '@/lib/popular-brand-models';

export const revalidate = 300;

const CACHE_HEADERS = {
  'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
};

export async function GET(request: NextRequest) {
  const slug = String(request.nextUrl.searchParams.get('slug') || '').trim().toLowerCase();
  if (!slug) {
    return NextResponse.json({ error: 'slug is required', models: [] }, { status: 400 });
  }

  const brand = getPopularBrandBySlug(slug);
  if (!brand) {
    return NextResponse.json({ error: 'Brand not found', models: [] }, { status: 404 });
  }

  try {
    const cards = await fetchBrandModelCards(brand);
    const models = toPublicBrandModelCards(cards);
    return NextResponse.json({ slug, brandName: brand.name, models }, { headers: CACHE_HEADERS });
  } catch (e) {
    console.error('[brand-models]', slug, e);
    return NextResponse.json({ slug, brandName: brand.name, models: [] }, { headers: CACHE_HEADERS });
  }
}