import { getSupabaseAdmin } from '@/lib/push/supabaseAdmin';
import { extractLatLngFromMapLink, haversineKm } from '@/lib/workshop/geoDistance';

export type NearestWorkshopResult = {
  id: string;
  name: string;
  km: number;
};

type WorkshopRow = {
  id: string;
  name: string;
  workshop_name: string | null;
  latitude: number | null;
  longitude: number | null;
  map_link: string | null;
};

export async function findNearestWorkshop(
  user: { lat: number; lng: number },
  options?: { limit?: number },
): Promise<NearestWorkshopResult | null> {
  const rowLimit = Math.min(Math.max(options?.limit ?? 200, 50), 250);
  const { supabaseAdmin } = getSupabaseAdmin();
  if (!supabaseAdmin) return null;

  const { data, error } = await supabaseAdmin
    .from('workshops')
    .select('id,name,workshop_name,latitude,longitude,map_link,is_verified,is_active')
    .eq('is_verified', true)
    .eq('is_active', true)
    .limit(rowLimit);

  if (error || !data?.length) return null;

  let best: NearestWorkshopResult | null = null;
  for (const w of data as WorkshopRow[]) {
    let lat = w.latitude;
    let lng = w.longitude;
    if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) {
      const fromLink = extractLatLngFromMapLink(w.map_link);
      if (fromLink) {
        lat = fromLink.lat;
        lng = fromLink.lng;
      }
    }
    if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) {
      continue;
    }
    const km = haversineKm(user, { lat, lng });
    if (!Number.isFinite(km)) continue;
    const name = String(w.workshop_name || w.name || '').trim() || 'Workshop';
    if (!best || km < best.km) {
      best = { id: w.id, name, km: Math.max(0, km) };
    }
  }

  return best;
}