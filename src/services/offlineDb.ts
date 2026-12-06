import {OFFLINE_GAZETTEER} from '../data/offlinePlaces';
import {LatLng, OfflineRegion, PlaceResult, RouteAlternative, TravelMode} from '../types/maps';

const DB_NAME = 'wayfinder_offline_v1';
const DB_VERSION = 1;

interface CachedRouteEntry {
  key: string;
  origin: LatLng;
  dest: LatLng;
  mode: TravelMode;
  routes: RouteAlternative[];
  savedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('places')) {
        const placeStore = db.createObjectStore('places', {keyPath: 'id'});
        placeStore.createIndex('timestamp', 'timestamp', {unique: false});
      }
      if (!db.objectStoreNames.contains('routes')) {
        db.createObjectStore('routes', {keyPath: 'key'});
      }
      if (!db.objectStoreNames.contains('regions')) {
        db.createObjectStore('regions', {keyPath: 'id'});
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export function haversineMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const x =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.sin(dLng / 2) * Math.sin(dLng / 2) * Math.cos(lat1) * Math.cos(lat2);
  return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

export async function savePlaceToOfflineDb(place: PlaceResult): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction('places', 'readwrite');
    const store = tx.objectStore('places');
    const existingReq = store.get(place.id);
    await new Promise<void>((resolve) => {
      existingReq.onsuccess = () => {
        const existing = existingReq.result as PlaceResult | undefined;
        store.put({
          ...place,
          saved: existing?.saved ?? place.saved ?? false,
          timestamp: Date.now(),
        });
        resolve();
      };
      existingReq.onerror = () => {
        store.put({...place, timestamp: Date.now()});
        resolve();
      };
    });
  } catch {
    // Graceful no-op in restricted storage environments
  }
}

export async function toggleSavedPlace(place: PlaceResult): Promise<boolean> {
  try {
    const db = await openDb();
    const tx = db.transaction('places', 'readwrite');
    const store = tx.objectStore('places');
    return await new Promise<boolean>((resolve) => {
      const req = store.get(place.id);
      req.onsuccess = () => {
        const existing = req.result as PlaceResult | undefined;
        const nextSaved = !(existing?.saved ?? place.saved ?? false);
        store.put({
          ...place,
          saved: nextSaved,
          source: existing?.source ?? place.source,
          timestamp: Date.now(),
        });
        resolve(nextSaved);
      };
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

export async function getAllStoredPlaces(): Promise<PlaceResult[]> {
  try {
    const db = await openDb();
    const tx = db.transaction('places', 'readonly');
    const store = tx.objectStore('places');
    return await new Promise<PlaceResult[]>((resolve) => {
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result as PlaceResult[]) || [];
        items.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
        resolve(items);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function searchOfflinePlaces(
  query: string,
  userLocation?: LatLng | null
): Promise<PlaceResult[]> {
  const q = query.trim().toLowerCase();
  const {getSatnaPackPlaces} = await import('./satnaOfflinePack');
  const [stored, satnaPlaces] = await Promise.all([
    getAllStoredPlaces(),
    getSatnaPackPlaces(),
  ]);

  // Deduplicate stored + built-in gazetteer + Satna & Border Districts regional pack
  const map = new Map<string, PlaceResult>();
  for (const item of stored) {
    map.set(item.id, {...item, source: item.source === 'osm' ? 'cached' : item.source});
  }
  for (const gz of OFFLINE_GAZETTEER) {
    if (!map.has(gz.id)) {
      map.set(gz.id, gz);
    }
  }
  for (const sp of satnaPlaces) {
    if (!map.has(sp.id)) {
      map.set(sp.id, sp);
    }
  }

  const all = Array.from(map.values());
  if (!q) {
    // Return saved places first, then recent searches, then nearby Satna/MP/India places
    return all
      .sort((a, b) => {
        if (Boolean(a.saved) !== Boolean(b.saved)) return a.saved ? -1 : 1;
        if ((a.timestamp ?? 0) !== (b.timestamp ?? 0)) {
          return (b.timestamp ?? 0) - (a.timestamp ?? 0);
        }
        const aMp =
          a.subtitle.toLowerCase().includes('satna') ||
          a.subtitle.toLowerCase().includes('madhya pradesh')
            ? 1
            : 0;
        const bMp =
          b.subtitle.toLowerCase().includes('satna') ||
          b.subtitle.toLowerCase().includes('madhya pradesh')
            ? 1
            : 0;
        if (aMp !== bMp) return bMp - aMp;
        if (userLocation) {
          return haversineMeters(userLocation, a) - haversineMeters(userLocation, b);
        }
        return 0;
      })
      .slice(0, 10);
  }

  // Coordinate direct match e.g. "23.2599, 77.4126"
  const coordMatch = q.match(/^(-?\d{1,2}\.\d+)[,\s]+(-?\d{1,3}\.\d+)$/);
  if (coordMatch) {
    const lat = parseFloat(coordMatch[1]);
    const lng = parseFloat(coordMatch[2]);
    if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return [
        {
          id: `coord-${lat.toFixed(5)}-${lng.toFixed(5)}`,
          name: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
          subtitle: 'Exact GPS Coordinates',
          category: 'Coordinates',
          lat,
          lng,
          source: 'cached',
        },
      ];
    }
  }

  const normalizePhonetic = (s: string) =>
    s
      .toLowerCase()
      .replace(/mahir/g, 'maihar')
      .replace(/uchara|uchehra|uchhara/g, 'unchehara')
      .replace(/surdha/g, 'surdaha')
      .replace(/parsmania|parasmaniya/g, 'parsmaniya')
      .replace(/aa/g, 'a')
      .replace(/ee/g, 'i')
      .replace(/oo/g, 'u');

  const qNorm = normalizePhonetic(q);
  const tokens = q.split(/\s+/).filter(Boolean);
  const tokensNorm = qNorm.split(/\s+/).filter(Boolean);
  const scored: {place: PlaceResult; score: number}[] = [];

  for (const place of all) {
    const nameL = place.name.toLowerCase();
    const subL = place.subtitle.toLowerCase();
    const catL = place.category.toLowerCase();
    const aliasL = (place.aliases ?? []).join(' ').toLowerCase();
    const hay = `${nameL} ${subL} ${catL} ${aliasL}`;
    const hayNorm = normalizePhonetic(hay);

    const matchesAll =
      tokens.every((t) => hay.includes(t)) || tokensNorm.every((t) => hayNorm.includes(t));
    if (!matchesAll) continue;

    let score = 0;
    if (nameL === q || normalizePhonetic(nameL) === qNorm) score += 120;
    else if (nameL.startsWith(q) || normalizePhonetic(nameL).startsWith(qNorm)) score += 90;
    else if (nameL.includes(q) || aliasL.includes(q)) score += 68;
    else score += 32;

    if (subL.includes('madhya pradesh')) score += 28;
    else if (subL.includes('india')) score += 14;

    if (place.saved) score += 25;
    if (place.timestamp) score += 15;
    if (userLocation) {
      const km = haversineMeters(userLocation, place) / 1000;
      score += Math.max(0, 20 - Math.min(20, km / 25));
    }

    scored.push({place, score});
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 8).map((s) => s.place);
}

function makeRouteKey(
  origin: LatLng,
  dest: LatLng,
  mode: TravelMode,
  viaStops: LatLng[] = []
): string {
  const o = `${origin.lat.toFixed(3)},${origin.lng.toFixed(3)}`;
  const d = `${dest.lat.toFixed(3)},${dest.lng.toFixed(3)}`;
  const v = viaStops.map((p) => `${p.lat.toFixed(3)},${p.lng.toFixed(3)}`).join(';');
  return `${o}|${v}->${d}|${mode}`;
}

export async function saveRouteToOfflineDb(
  origin: LatLng,
  dest: LatLng,
  mode: TravelMode,
  routes: RouteAlternative[],
  viaStops: LatLng[] = []
): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction('routes', 'readwrite');
    const store = tx.objectStore('routes');
    const entry: CachedRouteEntry = {
      key: makeRouteKey(origin, dest, mode, viaStops),
      origin,
      dest,
      mode,
      routes,
      savedAt: Date.now(),
    };
    store.put(entry);
  } catch {
    // Ignore storage quota issues gracefully
  }
}

export async function getRouteFromOfflineDb(
  origin: LatLng,
  dest: LatLng,
  mode: TravelMode,
  viaStops: LatLng[] = []
): Promise<RouteAlternative[] | null> {
  try {
    const db = await openDb();
    const tx = db.transaction('routes', 'readonly');
    const store = tx.objectStore('routes');
    const exactKey = makeRouteKey(origin, dest, mode, viaStops);

    const exact = await new Promise<CachedRouteEntry | undefined>((resolve) => {
      const req = store.get(exactKey);
      req.onsuccess = () => resolve(req.result as CachedRouteEntry | undefined);
      req.onerror = () => resolve(undefined);
    });
    if (exact?.routes?.length) return exact.routes;
    if (viaStops.length > 0) return null;

    // Fuzzy nearby cached route lookup within 400m of origin & destination
    const all = await new Promise<CachedRouteEntry[]>((resolve) => {
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as CachedRouteEntry[]) || []);
      req.onerror = () => resolve([]);
    });

    for (const entry of all) {
      if (entry.mode !== mode) continue;
      if (
        haversineMeters(entry.origin, origin) < 400 &&
        haversineMeters(entry.dest, dest) < 400
      ) {
        return entry.routes;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function listOfflineRegions(): Promise<OfflineRegion[]> {
  try {
    const db = await openDb();
    const tx = db.transaction('regions', 'readonly');
    const store = tx.objectStore('regions');
    return await new Promise<OfflineRegion[]>((resolve) => {
      const req = store.getAll();
      req.onsuccess = () => {
        const list = (req.result as OfflineRegion[]) || [];
        list.sort((a, b) => b.savedAt - a.savedAt);
        resolve(list);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function saveOfflineRegion(region: OfflineRegion): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction('regions', 'readwrite');
    tx.objectStore('regions').put(region);
  } catch {
    // No-op
  }
}

export async function deleteOfflineRegion(id: string): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction('regions', 'readwrite');
    tx.objectStore('regions').delete(id);
  } catch {
    // No-op
  }
}
