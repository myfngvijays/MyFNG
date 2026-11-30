import { NextRequest, NextResponse } from 'next/server';
import { findNearestWorkshop } from '@/lib/workshop/findNearestWorkshop';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const lat = Number(request.nextUrl.searchParams.get('lat'));
  const lng = Number(request.nextUrl.searchParams.get('lng'));

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return NextResponse.json({ error: 'Valid lat and lng are required' }, { status: 400 });
  }

  try {
    const nearest = await findNearestWorkshop({ lat, lng });
    if (!nearest) {
      return NextResponse.json({ nearest: null });
    }
    return NextResponse.json({ nearest });
  } catch (e) {
    console.error('[nearest-workshop]', e);
    return NextResponse.json({ nearest: null, error: 'lookup_failed' }, { status: 500 });
  }
}