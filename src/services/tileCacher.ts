import {LatLng, OfflineRegion} from '../types/maps';
import {saveOfflineRegion} from './offlineDb';

export const TILE_CACHE_NAME = 'osm-tiles-offline';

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

export function buildAreaTileUrls(
  center: LatLng,
  zoomLevels: number[] = [12, 13, 14, 15],
  radiusKm = 3.2
): string[] {
  const urls: string[] = [];
  const dLat = radiusKm / 111;
  const dLng = radiusKm / (111 * Math.max(0.2, Math.cos((center.lat * Math.PI) / 180)));

  for (const z of zoomLevels) {
    const nw = latLngToTile(center.lat + dLat, center.lng - dLng, z);
    const se = latLngToTile(center.lat - dLat, center.lng + dLng, z);

    const minX = Math.min(nw.x, se.x);
    const maxX = Math.max(nw.x, se.x);
    const minY = Math.min(nw.y, se.y);
    const maxY = Math.max(nw.y, se.y);

    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        urls.push(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`);
      }
    }
  }
  return urls;
}

export interface TileDownloadProgress {
  completed: number;
  total: number;
  cachedNew: number;
  failed: number;
}

export async function downloadAreaTilesOffline(
  regionName: string,
  center: LatLng,
  onProgress: (progress: TileDownloadProgress) => void,
  signal?: AbortSignal
): Promise<OfflineRegion> {
  const urls = buildAreaTileUrls(center, [12, 13, 14, 15], 2.8);
  const total = urls.length;
  let completed = 0;
  let cachedNew = 0;
  let failed = 0;

  const cache = 'caches' in window ? await caches.open(TILE_CACHE_NAME) : null;
  const concurrency = 4;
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
        onProgress({completed, total, cachedNew, failed});
      }
    }
  }

  onProgress({completed: 0, total, cachedNew: 0, failed: 0});
  await Promise.all(Array.from({length: concurrency}, () => worker()));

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
    // Average OSM PNG tile size is ~22 KB
    const estimatedMb = (keys.length * 22) / 1024;
    return {tileCount: keys.length, estimatedMb};
  } catch {
    return {tileCount: 0, estimatedMb: 0};
  }
}

export async function clearOfflineTileCache(): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  await caches.delete(TILE_CACHE_NAME);
}
