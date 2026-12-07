import {OFFLINE_GAZETTEER} from '../data/offlinePlaces';
import {LatLng, PlaceResult} from '../types/maps';
import {haversineMeters, savePlaceToOfflineDb, searchOfflinePlaces} from './offlineDb';

interface PhotonFeature {
  geometry?: {coordinates?: [number, number]};
  properties?: {
    osm_id?: number;
    osm_type?: string;
    name?: string;
    street?: string;
    housenumber?: string;
    city?: string;
    town?: string;
    village?: string;
    district?: string;
    state?: string;
    country?: string;
    osm_value?: string;
    osm_key?: string;
  };
}

interface NominatimItem {
  place_id: number;
  osm_id?: number;
  display_name: string;
  lat: string;
  lon: string;
  type?: string;
  class?: string;
  address?: Record<string, string>;
}

function formatCategory(raw?: string): string {
  if (!raw) return 'Place';
  return raw
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function mapPhotonFeature(f: PhotonFeature): PlaceResult | null {
  const coords = f.geometry?.coordinates;
  const p = f.properties;
  if (!coords || coords.length < 2 || !p) return null;

  const [lng, lat] = coords;
  const primaryName =
    p.name ||
    [p.housenumber, p.street].filter(Boolean).join(' ') ||
    p.city ||
    p.town ||
    p.village ||
    'Selected Location';

  const subtitleParts = [
    p.street && p.name ? p.street : '',
    p.district,
    p.city || p.town || p.village,
    p.state,
    p.country,
  ].filter((part, index, arr) => Boolean(part) && part !== primaryName && arr.indexOf(part) === index);

  return {
    id: `osm-${p.osm_type ?? 'n'}-${p.osm_id ?? `${lat.toFixed(5)}-${lng.toFixed(5)}`}`,
    name: primaryName,
    subtitle: subtitleParts.join(', ') || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
    category: formatCategory(p.osm_value || p.osm_key),
    lat,
    lng,
    source: 'osm',
  };
}

function mapNominatimItem(item: NominatimItem): PlaceResult {
  const parts = item.display_name.split(',').map((s) => s.trim());
  const name = parts[0] || 'Selected Location';
  const subtitle = parts.slice(1, 5).join(', ');
  return {
    id: `nom-${item.osm_id ?? item.place_id}`,
    name,
    subtitle: subtitle || item.display_name,
    category: formatCategory(item.type || item.class),
    lat: parseFloat(item.lat),
    lng: parseFloat(item.lon),
    source: 'osm',
  };
}

const MP_BIAS_CENTER: LatLng = {lat: 23.4733, lng: 77.9479};

function isInMadhyaPradesh(place: PlaceResult): boolean {
  const s = place.subtitle.toLowerCase();
  return (
    s.includes('madhya pradesh') ||
    (place.lat >= 21.05 && place.lat <= 26.9 && place.lng >= 74.0 && place.lng <= 82.85)
  );
}

function isInIndia(place: PlaceResult): boolean {
  const s = place.subtitle.toLowerCase();
  return (
    s.includes('india') ||
    (place.lat >= 6.5 && place.lat <= 37.2 && place.lng >= 68.0 && place.lng <= 97.5)
  );
}

function prioritizeIndiaAndMp(places: PlaceResult[]): PlaceResult[] {
  return [...places].sort((a, b) => {
    const score = (p: PlaceResult) =>
      (isInMadhyaPradesh(p) ? 2 : 0) + (isInIndia(p) ? 1 : 0);
    return score(b) - score(a);
  });
}

function normalizeQueryForOsm(raw: string): string {
  return raw
    .trim()
    .replace(/\bmahir\b/gi, 'maihar')
    .replace(/\buchara\b|\buchehra\b|\buchhara\b/gi, 'unchehara')
    .replace(/\bsurdha\b/gi, 'surdaha')
    .replace(/\bparsmania\b|\bparasmaniya\b/gi, 'parsmaniya')
    .replace(/\bmandir\b/gi, 'temple');
}

export async function fetchOnlineSuggestions(
  query: string,
  userLocation?: LatLng | null,
  signal?: AbortSignal
): Promise<PlaceResult[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2 || !navigator.onLine) return [];

  const normalizedQ = normalizeQueryForOsm(trimmed);
  const biasPoint = userLocation ?? MP_BIAS_CENTER;

  // 1. Try Photon (fast OSM autocomplete) biased to Madhya Pradesh / user GPS + India bbox
  try {
    const params = new URLSearchParams({
      q: normalizedQ,
      limit: '10',
      lang: 'en',
      lat: biasPoint.lat.toFixed(4),
      lon: biasPoint.lng.toFixed(4),
      bbox: '68.0,6.5,97.5,37.2',
    });

    const res = await fetch(`https://photon.komoot.io/api/?${params.toString()}`, {
      signal,
    });
    if (res.ok) {
      const data = (await res.json()) as {features?: PhotonFeature[]};
      const rawResults = (data.features ?? [])
        .map(mapPhotonFeature)
        .filter((item): item is PlaceResult => item !== null);
      const results = prioritizeIndiaAndMp(rawResults).slice(0, 7);
      if (results.length > 0) {
        results.slice(0, 4).forEach((r) => void savePlaceToOfflineDb(r));
        return results;
      }
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
  }

  // 2. Fallback to free Nominatim OSM search restricted to India (in) & biased to Madhya Pradesh
  try {
    const params = new URLSearchParams({
      q: normalizedQ,
      format: 'jsonv2',
      addressdetails: '1',
      countrycodes: 'in',
      viewbox: '74.0,26.9,82.85,21.05',
      limit: '7',
    });

    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      signal,
      headers: {Accept: 'application/json'},
    });
    if (res.ok) {
      const data = (await res.json()) as NominatimItem[];
      const mapped = prioritizeIndiaAndMp(data.map(mapNominatimItem));
      mapped.slice(0, 4).forEach((r) => void savePlaceToOfflineDb(r));
      return mapped;
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
  }

  return [];
}

export async function reverseGeocodePlace(coord: LatLng): Promise<PlaceResult> {
  // Check local places within 120m first
  const local = await searchOfflinePlaces('', coord);
  const near = local.find((p) => haversineMeters(p, coord) < 120);
  if (near) return near;

  if (navigator.onLine) {
    try {
      const params = new URLSearchParams({
        lat: coord.lat.toFixed(6),
        lon: coord.lng.toFixed(6),
        format: 'jsonv2',
      });
      const res = await fetch(`https://nominatim.openstreetmap.org/reverse?${params.toString()}`, {
        headers: {Accept: 'application/json'},
      });
      if (res.ok) {
        const data = (await res.json()) as NominatimItem & {name?: string};
        if (data && data.display_name) {
          const parts = data.display_name.split(',').map((s) => s.trim());
          const place: PlaceResult = {
            id: `tap-${coord.lat.toFixed(4)}-${coord.lng.toFixed(4)}`,
            name: data.name || parts[0] || 'Dropped Pin',
            subtitle: parts.slice(1, 4).join(', ') || 'OpenStreetMap Location',
            category: 'Pinned Location',
            lat: coord.lat,
            lng: coord.lng,
            source: 'osm',
          };
          void savePlaceToOfflineDb(place);
          return place;
        }
      }
    } catch {
      // Fallback to offline coordinate pin
    }
  }

  return {
    id: `tap-${coord.lat.toFixed(4)}-${coord.lng.toFixed(4)}`,
    name: `Pinned Point (${coord.lat.toFixed(4)}, ${coord.lng.toFixed(4)})`,
    subtitle: navigator.onLine ? 'Map Tap Location' : 'Offline Map Coordinate',
    category: 'Pinned Location',
    lat: coord.lat,
    lng: coord.lng,
    source: 'map-tap',
  };
}

interface OverpassElement {
  id: number;
  lat: number;
  lon: number;
  tags?: {
    name?: string;
    'name:en'?: string;
    place?: string;
  };
}

/**
 * Discovers intermediate towns/villages/road junctions around the corridor between origin and destination.
 * Used both to automatically probe alternative rural/state-road shortcuts via OSRM
 * and to offer 1-tap "Via / Hoker Jao" stops to the user.
 */
export async function fetchCorridorJunctions(
  origin: LatLng,
  dest: LatLng,
  signal?: AbortSignal
): Promise<PlaceResult[]> {
  const straightMeters = haversineMeters(origin, dest);
  if (straightMeters < 1500) return [];

  const minLat = Math.min(origin.lat, dest.lat);
  const maxLat = Math.max(origin.lat, dest.lat);
  const minLng = Math.min(origin.lng, dest.lng);
  const maxLng = Math.max(origin.lng, dest.lng);

  // Expand corridor box laterally so parallel village/town roads (e.g. Unchehara, Parsmaniya, Surdaha, Satna) are included
  const latSpan = Math.max(0.14, (maxLat - minLat) * 0.45);
  const lngSpan = Math.max(0.14, (maxLng - minLng) * 0.45);
  const south = minLat - latSpan;
  const north = maxLat + latSpan;
  const west = minLng - lngSpan;
  const east = maxLng + lngSpan;

  const candidates = new Map<string, PlaceResult>();

  // 1. Always include local gazetteer towns/villages inside corridor (zero latency, works offline!)
  for (const p of OFFLINE_GAZETTEER) {
    if (p.lat >= south && p.lat <= north && p.lng >= west && p.lng <= east) {
      const dOrig = haversineMeters(origin, p);
      const dDest = haversineMeters(dest, p);
      if (dOrig > 1200 && dDest > 1200 && dOrig + dDest < straightMeters * 1.85) {
        candidates.set(p.name.toLowerCase(), p);
      }
    }
  }

  // 2. When online and corridor is regional (< 250 km), query free Overpass API for connecting towns & villages
  if (navigator.onLine && straightMeters < 250_000) {
    const ovpCtrl = new AbortController();
    const ovpTimer = setTimeout(() => ovpCtrl.abort(), 2500);
    const onParentAbort = () => ovpCtrl.abort();
    signal?.addEventListener('abort', onParentAbort, {once: true});
    try {
      const placeFilter =
        straightMeters > 45_000 ? 'city|town' : 'town|village|suburb';
      const query = `[out:json][timeout:4];node["place"~"${placeFilter}"]["name"](${south.toFixed(4)},${west.toFixed(4)},${north.toFixed(4)},${east.toFixed(4)});out 28;`;
      const res = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: `data=${encodeURIComponent(query)}`,
        signal: ovpCtrl.signal,
      });
      if (res.ok) {
        const data = (await res.json()) as {elements?: OverpassElement[]};
        for (const el of data.elements ?? []) {
          const name = el.tags?.['name:en'] || el.tags?.name;
          if (!name || typeof el.lat !== 'number' || typeof el.lon !== 'number') continue;
          const pt = {lat: el.lat, lng: el.lon};
          const dOrig = haversineMeters(origin, pt);
          const dDest = haversineMeters(dest, pt);
          if (dOrig > 1500 && dDest > 1500 && dOrig + dDest < straightMeters * 1.75) {
            const key = name.toLowerCase();
            if (!candidates.has(key)) {
              candidates.set(key, {
                id: `ovp-${el.id}`,
                name,
                subtitle: 'Connecting Road Town / Village',
                category: formatCategory(el.tags?.place || 'Town'),
                lat: el.lat,
                lng: el.lon,
                source: 'osm',
              });
            }
          }
        }
      }
    } catch {
      // Offline or Overpass timeout; local gazetteer candidates remain ready
    } finally {
      clearTimeout(ovpTimer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  // Rank candidates by lateral spread + closeness to midpoint so we get diverse left/center/right corridors
  const midLat = (origin.lat + dest.lat) / 2;
  const midLng = (origin.lng + dest.lng) / 2;
  const list = Array.from(candidates.values());
  list.sort((a, b) => {
    const aTownBoost = a.category.toLowerCase().includes('town') || a.category.toLowerCase().includes('city') ? -8000 : 0;
    const bTownBoost = b.category.toLowerCase().includes('town') || b.category.toLowerCase().includes('city') ? -8000 : 0;
    const dA = haversineMeters({lat: midLat, lng: midLng}, a) + aTownBoost;
    const dB = haversineMeters({lat: midLat, lng: midLng}, b) + bTownBoost;
    return dA - dB;
  });

  return list.slice(0, 10);
}
