export interface LocalLocation {
  label: string; // e.g. "Lake Placid, New York"
  city?: string;
  region?: string; // state / province
  country?: string;
  zip?: string;
}

const GEO_TIMEOUT_MS = 5000;
const USER_AGENT = 'Inquizzitah-Trivia/1.0 (+https://inquizzitah.cfegela.workers.dev)';

function cleanCity(raw: string): string {
  return raw
    .replace(/^(City|Town|Village|Borough) of\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildLabel(city?: string, region?: string, country?: string): string {
  const parts = [city, region].filter(Boolean);
  if (parts.length) return parts.join(', ');
  return country || '';
}

/** Resolve a 5-digit US ZIP code (or international postal code fallback) into a LocalLocation. */
export async function lookupZip(rawZip: string): Promise<LocalLocation | null> {
  const zip = rawZip.trim().replace(/\s+/g, '');
  if (!/^\d{5}$/.test(zip)) return null;

  // Primary: Zippopotam.us (fast, clean US ZIP lookup).
  try {
    const res = await fetch(`https://api.zippopotam.us/us/${encodeURIComponent(zip)}`, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(GEO_TIMEOUT_MS),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        country?: string;
        places?: { 'place name'?: string; state?: string; 'state abbreviation'?: string }[];
      };
      const place = data.places?.[0];
      if (place) {
        const city = cleanCity(String(place['place name'] ?? ''));
        const region = String(place.state ?? place['state abbreviation'] ?? '').trim();
        const country = String(data.country ?? 'United States').trim();
        const label = buildLabel(city, region, country);
        if (label) return { label, city: city || undefined, region: region || undefined, country, zip };
      }
    }
  } catch {}

  // Fallback: OpenStreetMap Nominatim postal code search.
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&postalcode=${encodeURIComponent(zip)}&countrycodes=us&addressdetails=1&limit=1`;
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(GEO_TIMEOUT_MS),
    });
    if (res.ok) {
      const list = (await res.json()) as {
        address?: Record<string, string>;
      }[];
      const addr = list[0]?.address;
      if (addr) {
        const city = cleanCity(addr.city || addr.town || addr.village || addr.hamlet || addr.municipality || addr.county || '');
        const region = (addr.state || addr.region || '').trim();
        const country = (addr.country || 'United States').trim();
        const label = buildLabel(city, region, country);
        if (label) return { label, city: city || undefined, region: region || undefined, country, zip };
      }
    }
  } catch {}

  return null;
}

/** Reverse-geocode browser coordinates (lat, lon) into a LocalLocation. */
export async function lookupCoords(lat: number, lon: number): Promise<LocalLocation | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return null;
  }

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat.toFixed(4))}&lon=${encodeURIComponent(lon.toFixed(4))}&zoom=10`;
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(GEO_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { address?: Record<string, string> };
    const addr = data.address;
    if (!addr) return null;

    const city = cleanCity(addr.city || addr.town || addr.village || addr.hamlet || addr.municipality || addr.county || '');
    const region = (addr.state || addr.region || addr.province || '').trim();
    const country = (addr.country || '').trim();
    const zip = addr.postcode ? String(addr.postcode).split('-')[0].trim() : undefined;
    const label = buildLabel(city, region, country);
    if (!label) return null;

    return {
      label,
      city: city || undefined,
      region: region || undefined,
      country: country || undefined,
      zip,
    };
  } catch {
    return null;
  }
}

export function sanitizeLocalLocation(raw: unknown): LocalLocation | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const label = String(r.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!label) return undefined;
  const city = String(r.city ?? '').replace(/\s+/g, ' ').trim().slice(0, 50) || undefined;
  const region = String(r.region ?? '').replace(/\s+/g, ' ').trim().slice(0, 50) || undefined;
  const country = String(r.country ?? '').replace(/\s+/g, ' ').trim().slice(0, 50) || undefined;
  const zip = String(r.zip ?? '').replace(/\s+/g, '').trim().slice(0, 12) || undefined;
  return { label, city, region, country, zip };
}
