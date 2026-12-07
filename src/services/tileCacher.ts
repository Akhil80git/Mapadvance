import {LatLng, MapThemeStyle, OfflineRegion} from '../types/maps';
import {saveOfflineRegion} from './offlineDb';

export const TILE_CACHE_NAME = 'wayfinder-tiles-v2';

export interface TileStyleConfig {
  id: MapThemeStyle;
  label: string;
  urlTemplate: string;
  subdomains?: string;
  yxOrder?: boolean;
  maxZoom: number;
  maxNativeZoom: number;
  attribution: string;
}

export const MAP_TILE_CONFIG: Record<MapThemeStyle, TileStyleConfig> = {
  vibrant: {
    id: 'vibrant',
    label: 'Color Street',
    urlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    yxOrder: true,
    maxZoom: 19,
    maxNativeZoom: 18,
    attribution: '&copy; Esri &amp; OpenStreetMap contributors',
  },
  osm: {
    id: 'osm',
    label: 'OSM Map',
    urlTemplate: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png',
    maxZoom: 19,
    maxNativeZoom: 18,
    attribution: '&copy; OpenStreetMap contributors',
  },
  terrain: {
    id: 'terrain',
    label: 'Terrain Hills',
    urlTemplate: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    subdomains: 'abc',
    maxZoom: 18,
    maxNativeZoom: 16,
    attribution: '&copy; OpenStreetMap &copy; OpenTopoMap',
  },
  satellite: {
    id: 'satellite',
    label: 'Satellite',
    urlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    yxOrder: true,
    maxZoom: 19,
    maxNativeZoom: 17,
    attribution: 'Imagery &copy; Esri &amp; OpenStreetMap',
  },
};

export function buildTileUrl(style: MapThemeStyle, z: number, x: number, y: number): string {
  const cfg = MAP_TILE_CONFIG[style];
  const n = Math.pow(2, z);
  const wrappedX = ((x % n) + n) % n;
  const clampedY = Math.max(0, Math.min(n - 1, y));

  let url = cfg.urlTemplate
    .replace('{z}', String(z))
    .replace('{x}', String(wrappedX))
    .replace('{y}', String(clampedY));

  if (cfg.subdomains && cfg.subdomains.length > 0) {
    const subIdx = (Math.abs(wrappedX) + Math.abs(clampedY)) % cfg.subdomains.length;
    url = url.replace('{s}', cfg.subdomains[subIdx]);
  }
  return url;
}

function latLngToTile(lat: number, lng: number, zoom: number): {x: number; y: number} {
  const n = Math.pow(2, zoom);
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return {
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

function addTileRect(
  urlSet: Set<string>,
  south: number,
  west: number,
  north: number,
  east: number,
  zooms: number[],
  styles: MapThemeStyle[]
) {
  for (const z of zooms) {
    const nw = latLngToTile(north, west, z);
    const se = latLngToTile(south, east, z);
    const minX = Math.min(nw.x, se.x);
    const maxX = Math.max(nw.x, se.x);
    const minY = Math.min(nw.y, se.y);
    const maxY = Math.max(nw.y, se.y);

    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (const style of styles) {
          urlSet.add(buildTileUrl(style, z, x, y));
        }
      }
    }
  }
}

export function buildAreaTileUrls(
  center: LatLng,
  zoomLevels: number[] = [12, 13, 14, 15],
  radiusKm = 3.0,
  includeSatellite = false
): string[] {
  const urlSet = new Set<string>();
  const dLat = radiusKm / 111;
  const dLng = radiusKm / (111 * Math.max(0.2, Math.cos((center.lat * Math.PI) / 180)));
  const styles: MapThemeStyle[] = includeSatellite
    ? ['vibrant', 'osm', 'satellite']
    : ['vibrant', 'osm'];

  addTileRect(
    urlSet,
    center.lat - dLat,
    center.lng - dLng,
    center.lat + dLat,
    center.lng + dLng,
    zoomLevels,
    styles
  );
  return Array.from(urlSet);
}

// Covers ALL of Satna District (8+ tehsils incl. Nagod), Maihar District, and Panna District
export function buildSatnaRegionTileUrls(includeSatellite = false): string[] {
  const urlSet = new Set<string>();
  const overviewStyles: MapThemeStyle[] = includeSatellite
    ? ['vibrant', 'osm', 'satellite']
    : ['vibrant', 'osm'];

  // 1. Full Satna + Maihar + Panna Districts overview & rural roads (Zoom 9 to 12/13)
  addTileRect(urlSet, 23.72, 79.62, 25.30, 81.50, [9, 10, 11, 12], overviewStyles);
  addTileRect(
    urlSet,
    23.72,
    79.62,
    25.30,
    81.50,
    [13],
    includeSatellite ? ['vibrant', 'satellite'] : ['vibrant']
  );

  // 2. High-detail Zoom 14 street tiles around EVERY tehsil & hub of Satna, Maihar & Panna
  const hubs: LatLng[] = [
    // Satna District Tehsils
    {lat: 24.6005, lng: 80.8322}, // Satna City / Raghurajnagar
    {lat: 24.5700, lng: 80.5900}, // Nagod (300+ villages)
    {lat: 24.3820, lng: 80.7850}, // Unchehara
    {lat: 24.5380, lng: 81.0550}, // Rampur Baghelan
    {lat: 24.7560, lng: 80.9710}, // Kotar & Jaitwara
    {lat: 24.8050, lng: 80.9600}, // Birsinghpur
    {lat: 24.9150, lng: 80.8150}, // Majhgawan
    {lat: 25.1780, lng: 80.8650}, // Chitrakoot Dham
    {lat: 24.7500, lng: 80.6650}, // Kothi
    // Maihar District Tehsils
    {lat: 24.2650, lng: 80.7570}, // Maihar & Sharda Mandir
    {lat: 24.3160, lng: 80.9850}, // Amarpatan
    {lat: 24.2050, lng: 81.2050}, // Ramnagar
    {lat: 24.3550, lng: 80.6050}, // Surdaha & Parsmaniya Corridor
    // Panna District Tehsils
    {lat: 24.7215, lng: 80.1880}, // Panna
    {lat: 24.6550, lng: 80.3750}, // Devendranagar
    {lat: 24.9020, lng: 80.2650}, // Ajaygarh
    {lat: 24.4750, lng: 80.2850}, // Gunnor
    {lat: 24.4350, lng: 79.9050}, // Amanganj
    {lat: 24.2680, lng: 80.1650}, // Pawai
    {lat: 23.9880, lng: 80.1850}, // Shahnagar
    // Border links
    {lat: 24.5362, lng: 81.3037}, // Rewa Border
    {lat: 23.8343, lng: 80.3917}, // Katni Border
  ];

  for (const h of hubs) {
    const dLat = 4.2 / 111;
    const dLng = 4.2 / (111 * 0.91);
    addTileRect(
      urlSet,
      h.lat - dLat,
      h.lng - dLng,
      h.lat + dLat,
      h.lng + dLng,
      [14],
      includeSatellite ? ['vibrant', 'satellite'] : ['vibrant', 'osm']
    );
  }

  return Array.from(urlSet);
}

export interface TileDownloadProgress {
  completed: number;
  total: number;
  cachedNew: number;
  failed: number;
}

async function ensurePersistentStorage(): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      await navigator.storage.persist();
    }
  } catch {
    // Best-effort permission
  }
}

async function cacheUrlList(
  urls: string[],
  onProgress: (progress: TileDownloadProgress) => void,
  signal?: AbortSignal
): Promise<{total: number; failed: number}> {
  await ensurePersistentStorage();
  const total = urls.length;
  let completed = 0;
  let cachedNew = 0;
  let failed = 0;

  const cache = 'caches' in window ? await caches.open(TILE_CACHE_NAME) : null;
  const concurrency = 6;
  let idx = 0;

  async function worker() {
    while (idx < urls.length) {
      if (signal?.aborted) break;
      const currentIdx = idx++;
      const url = urls[currentIdx];

      try {
        if (cache) {
          const existing = await cache.match(url);
          if (!existing) {
            const resp = await fetch(url, {mode: 'cors', signal});
            if (resp.ok) {
              await cache.put(url, resp.clone());
              cachedNew++;
            } else {
              failed++;
            }
          }
        }
      } catch {
        failed++;
      } finally {
        completed++;
        if (completed % 5 === 0 || completed === total) {
          onProgress({completed, total, cachedNew, failed});
        }
      }
    }
  }

  onProgress({completed: 0, total, cachedNew: 0, failed: 0});
  await Promise.all(Array.from({length: concurrency}, () => worker()));
  return {total, failed};
}

export async function downloadAreaTilesOffline(
  regionName: string,
  center: LatLng,
  onProgress: (progress: TileDownloadProgress) => void,
  signal?: AbortSignal,
  includeSatellite = false
): Promise<OfflineRegion> {
  const urls = buildAreaTileUrls(center, [12, 13, 14, 15], 2.8, includeSatellite);
  const {total, failed} = await cacheUrlList(urls, onProgress, signal);

  const region: OfflineRegion = {
    id: `region-${center.lat.toFixed(3)}-${center.lng.toFixed(3)}`,
    name: regionName,
    center,
    zoomMin: 12,
    zoomMax: 15,
    tileCount: total - failed,
    savedAt: Date.now(),
  };
  await saveOfflineRegion(region);
  return region;
}

export async function downloadSatnaRegionPackTilesOffline(
  onProgress: (progress: TileDownloadProgress) => void,
  signal?: AbortSignal,
  includeSatellite = false
): Promise<OfflineRegion> {
  // Ensure the full 12.28 MB village + road graph JSON pack is stored in CacheStorage too
  try {
    const {loadSatnaRegionPack} = await import('./satnaOfflinePack');
    await loadSatnaRegionPack(true);
  } catch {
    // Best-effort refresh
  }

  const urls = buildSatnaRegionTileUrls(includeSatellite);
  const {total, failed} = await cacheUrlList(urls, onProgress, signal);

  const region: OfflineRegion = {
    id: 'satna-panna-maihar-full-pack',
    name: 'Satna (All Tehsils & Nagod) + Maihar + Panna Offline Pack',
    center: {lat: 24.5700, lng: 80.5900},
    zoomMin: 9,
    zoomMax: 14,
    tileCount: total - failed,
    savedAt: Date.now(),
  };
  await saveOfflineRegion(region);
  return region;
}

export async function getOfflineTileStats(): Promise<{
  tileCount: number;
  estimatedMb: number;
}> {
  if (typeof window === 'undefined' || !('caches' in window)) {
    return {tileCount: 0, estimatedMb: 0};
  }
  try {
    const cache = await caches.open(TILE_CACHE_NAME);
    const keys = await cache.keys();
    const estimatedMb = (keys.length * 16) / 1024;
    return {tileCount: keys.length, estimatedMb};
  } catch {
    return {tileCount: 0, estimatedMb: 0};
  }
}

export async function clearOfflineTileCache(): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  await caches.delete(TILE_CACHE_NAME);
}
