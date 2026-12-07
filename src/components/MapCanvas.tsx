import React, {memo, useEffect, useRef} from 'react';
import L from 'leaflet';
import {OFFLINE_GAZETTEER, OFFLINE_ROAD_LINKS} from '../data/offlinePlaces';
import {getSatnaVectorRenderData, VectorRenderData} from '../services/satnaOfflinePack';
import {buildTileUrl, MAP_TILE_CONFIG, TILE_CACHE_NAME} from '../services/tileCacher';
import {
  InspectedRoutePoint,
  LatLng,
  MapThemeStyle,
  PlaceResult,
  RouteAlternative,
  RouteStep,
} from '../types/maps';

interface MapCanvasProps {
  center: LatLng;
  targetZoom: number;
  viewTrigger: number;
  mapStyle: MapThemeStyle;
  userLocation: LatLng | null;
  accuracyMeters: number | null;
  origin: LatLng | null;
  viaStops: PlaceResult[];
  destination: PlaceResult | null;
  routes: RouteAlternative[];
  selectedRouteId: string | null;
  highlightedStep: RouteStep | null;
  inspectedPoint: InspectedRoutePoint | null;
  followGps: boolean;
  isNavigationActive: boolean;
  onSelectRouteAtPoint: (routeId: string, coord: LatLng) => void;
  onMapTap: (coord: LatLng) => void;
  onMapCenterChange: (center: LatLng, zoom: number) => void;
  onUserPanStart: () => void;
}

const MADHYA_PRADESH_OUTLINE: [number, number][] = [
  [26.87, 77.95],
  [26.62, 78.80],
  [25.60, 78.65],
  [25.25, 79.80],
  [24.95, 80.90],
  [24.55, 82.65],
  [23.90, 82.55],
  [23.20, 81.65],
  [22.45, 81.10],
  [21.75, 80.55],
  [21.55, 79.20],
  [21.25, 77.60],
  [21.15, 76.20],
  [21.45, 74.70],
  [22.25, 74.15],
  [23.25, 74.35],
  [24.45, 74.85],
  [24.85, 75.95],
  [25.45, 76.60],
  [26.25, 77.15],
];

const FALLBACK_STYLE_ORDER: Record<MapThemeStyle, MapThemeStyle[]> = {
  vibrant: ['vibrant', 'osm', 'terrain', 'satellite'],
  osm: ['osm', 'vibrant', 'terrain', 'satellite'],
  terrain: ['terrain', 'vibrant', 'osm', 'satellite'],
  satellite: ['satellite', 'vibrant', 'osm', 'terrain'],
};

let sharedTileCachePromise: Promise<Cache | null> | null = null;
function getTileCache(): Promise<Cache | null> {
  if (typeof window === 'undefined' || !('caches' in window)) return Promise.resolve(null);
  if (!sharedTileCachePromise) {
    sharedTileCachePromise = caches.open(TILE_CACHE_NAME).catch(() => null);
  }
  return sharedTileCachePromise;
}

function tile2lng(x: number, z: number): number {
  return (x / Math.pow(2, z)) * 360 - 180;
}

function tile2lat(y: number, z: number): number {
  const n = Math.PI - (2 * Math.PI * y) / Math.pow(2, z);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

function projectToTilePx(
  lat: number,
  lng: number,
  coords: {z: number; x: number; y: number}
): [number, number] {
  const worldSize = 256 * Math.pow(2, coords.z);
  const wx = ((lng + 180) / 360) * worldSize;
  const sinLat = Math.max(-0.9999, Math.min(0.9999, Math.sin((lat * Math.PI) / 180)));
  const wy = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldSize;
  return [wx - coords.x * 256, wy - coords.y * 256];
}

async function decodeBlobAndDraw(
  blob: Blob,
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  sw: number,
  sh: number
): Promise<boolean> {
  if (blob.size < 120) return false;
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (sw === 0 || sh === 0) {
        ctx.drawImage(bmp, 0, 0, 256, 256);
      } else {
        ctx.drawImage(
          bmp,
          sx * bmp.width,
          sy * bmp.height,
          sw * bmp.width,
          sh * bmp.height,
          0,
          0,
          256,
          256
        );
      }
      bmp.close();
      return true;
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  const objUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = objUrl;
    });
    ctx.imageSmoothingEnabled = true;
    if (sw === 0 || sh === 0) {
      ctx.drawImage(img, 0, 0, 256, 256);
    } else {
      ctx.drawImage(
        img,
        sx * img.width,
        sy * img.height,
        sw * img.width,
        sh * img.height,
        0,
        0,
        256,
        256
      );
    }
    return true;
  } catch {
    return false;
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

function drawOfflineVectorTile(
  ctx: CanvasRenderingContext2D,
  coords: {z: number; x: number; y: number},
  style: MapThemeStyle,
  vectorData: VectorRenderData | null,
  hasRasterBackdrop: boolean
) {
  const z = coords.z;
  const n = Math.pow(2, z);
  const tx = ((coords.x % n) + n) % n;
  const ty = coords.y;

  const north = tile2lat(ty, z);
  const south = tile2lat(ty + 1, z);
  const west = tile2lng(tx, z);
  const east = tile2lng(tx + 1, z);
  const latMargin = (north - south) * 0.25;
  const lngMargin = (east - west) * 0.25;

  const isSat = style === 'satellite';
  const isTerrain = style === 'terrain';
  const isOsm = style === 'osm';

  if (!hasRasterBackdrop) {
    // Rich map background per chosen theme
    ctx.fillStyle = isSat ? '#152522' : isTerrain ? '#eef3e6' : isOsm ? '#f2efe9' : '#f4f7fb';
    ctx.fillRect(0, 0, 256, 256);

    // Subtle elevation/land grid for offline geographic orientation
    ctx.strokeStyle = isSat
      ? 'rgba(56, 189, 248, 0.10)'
      : isTerrain
      ? 'rgba(101, 163, 13, 0.14)'
      : 'rgba(148, 163, 184, 0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let g = 64; g < 256; g += 64) {
      ctx.moveTo(g, 0);
      ctx.lineTo(g, 256);
      ctx.moveTo(0, g);
      ctx.lineTo(256, g);
    }
    ctx.stroke();

    // Draw national/MP inter-city highways at regional zoom levels
    const nodeById = new Map<string, PlaceResult>();
    for (const p of OFFLINE_GAZETTEER) nodeById.set(p.id, p);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [aId, bId] of OFFLINE_ROAD_LINKS) {
      const a = nodeById.get(aId);
      const b = nodeById.get(bId);
      if (!a || !b) continue;
      if (
        Math.max(a.lat, b.lat) < south - latMargin ||
        Math.min(a.lat, b.lat) > north + latMargin ||
        Math.max(a.lng, b.lng) < west - lngMargin ||
        Math.min(a.lng, b.lng) > east + lngMargin
      ) {
        continue;
      }
      const [ax, ay] = projectToTilePx(a.lat, a.lng, coords);
      const [bx, by] = projectToTilePx(b.lat, b.lng, coords);
      ctx.strokeStyle = isSat ? 'rgba(250, 204, 21, 0.45)' : 'rgba(249, 115, 22, 0.35)';
      ctx.lineWidth = z >= 10 ? 4 : 2.5;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    }
  }

  // Draw detailed 115,063-segment Satna + Nagod + Maihar + Panna vector roads via O(1) spatial grid lookup
  if (vectorData && z >= 8) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const boxRoads = vectorData.queryRoadsInBounds(
      south - latMargin,
      west - lngMargin,
      north + latMargin,
      east + lngMargin
    );
    const drawnRoads =
      z < 11
        ? boxRoads.filter((r) => r.penalty <= 1.15)
        : z < 13
        ? boxRoads.filter((r) => r.penalty <= 1.25)
        : boxRoads;

    if (!hasRasterBackdrop || z >= 14) {
      const alpha = hasRasterBackdrop ? 0.55 : 0.95;
      for (const road of drawnRoads) {
        const isTrunk = road.penalty <= 1.02;
        const isPrimary = road.penalty <= 1.12;
        const isTertiary = road.penalty <= 1.25;
        const baseW = isTrunk
          ? z >= 13
            ? 5.5
            : 3.2
          : isPrimary
          ? z >= 13
            ? 4
            : 2.4
          : isTertiary
          ? 2.2
          : 1.5;

        ctx.beginPath();
        road.points.forEach(([lat, lng], idx) => {
          const [px, py] = projectToTilePx(lat, lng, coords);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });

        ctx.strokeStyle = isSat ? `rgba(15, 23, 42, ${alpha})` : `rgba(255, 255, 255, ${alpha})`;
        ctx.lineWidth = baseW + 1.8;
        ctx.stroke();

        ctx.strokeStyle = isTrunk
          ? isSat
            ? `rgba(251, 191, 36, ${alpha})`
            : `rgba(249, 115, 22, ${alpha})`
          : isPrimary
          ? isSat
            ? `rgba(56, 189, 248, ${alpha})`
            : `rgba(250, 204, 21, ${alpha})`
          : isTertiary
          ? isSat
            ? `rgba(148, 163, 184, ${alpha})`
            : `rgba(100, 116, 139, ${alpha * 0.72})`
          : isSat
          ? `rgba(148, 163, 184, ${alpha * 0.65})`
          : `rgba(148, 163, 184, ${alpha * 0.75})`;
        ctx.lineWidth = baseW;
        ctx.stroke();
      }
    }
  }

  // Draw crisp place markers & village/town labels when no raster tile exists
  if (!hasRasterBackdrop) {
    const labelPool: PlaceResult[] = OFFLINE_GAZETTEER.filter(
      (p) =>
        p.lat >= south - 0.01 &&
        p.lat <= north + 0.01 &&
        p.lng >= west - 0.01 &&
        p.lng <= east + 0.01
    );
    if (vectorData && z >= 10) {
      const localPlaces = vectorData.queryPlacesInBounds(
        south - 0.01,
        west - 0.01,
        north + 0.01,
        east + 0.01
      );
      for (const p of localPlaces) {
        const cat = p.category.toLowerCase();
        if (z < 12 && cat !== 'city' && cat !== 'town') continue;
        labelPool.push(p);
      }
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    let drawnCount = 0;

    for (const p of labelPool) {
      if (drawnCount >= 14) break;
      const [px, py] = projectToTilePx(p.lat, p.lng, coords);
      if (px < 14 || px > 242 || py < 16 || py > 248) continue;

      const isMajor =
        p.category.toLowerCase().includes('city') || p.category.toLowerCase().includes('town');

      ctx.beginPath();
      ctx.arc(px, py, isMajor ? 3.5 : 2.3, 0, Math.PI * 2);
      ctx.fillStyle = isMajor ? '#4f46e5' : '#059669';
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.font = isMajor
        ? '700 11px "Plus Jakarta Sans", system-ui, sans-serif'
        : '600 9.5px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.lineWidth = 3;
      ctx.strokeStyle = isSat ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.95)';
      ctx.strokeText(p.name, px, py - 5);
      ctx.fillStyle = isSat ? '#f8fafc' : isMajor ? '#0f172a' : '#334155';
      ctx.fillText(p.name, px, py - 5);
      drawnCount++;
    }
  }
}

function createOfflineFirstTileLayer(style: MapThemeStyle): L.GridLayer {
  const cfg = MAP_TILE_CONFIG[style];

  const OfflineLayer = L.GridLayer.extend({
    createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
      const tile = document.createElement('canvas');
      tile.width = 256;
      tile.height = 256;
      tile.style.width = '256px';
      tile.style.height = '256px';

      let cancelled = false;
      const cleanup = () => {
        cancelled = true;
      };
      this.once('tileunload', (e: L.TileEvent) => {
        if ((e.tile as unknown) === tile) cleanup();
      });

      const ctx = tile.getContext('2d');
      if (!ctx) {
        done(undefined, tile);
        return tile;
      }

      void (async () => {
        try {
          const cache = await getTileCache();
          const vectorDataPromise = getSatnaVectorRenderData().catch(() => null);

          // Respect native max zoom of the provider (e.g. zoom 18/19 upscales cleanly from native zoom)
          const nativeZ = Math.min(coords.z, cfg.maxNativeZoom);
          const dzNative = coords.z - nativeZ;
          const reqX = coords.x >> dzNative;
          const reqY = coords.y >> dzNative;
          const exactUrl = buildTileUrl(style, nativeZ, reqX, reqY);

          const calcCrop = (dz: number) => {
            if (dz <= 0) return {sx: 0, sy: 0, sw: 0, sh: 0};
            const scale = 1 << dz;
            const subX = ((coords.x % scale) + scale) % scale;
            const subY = ((coords.y % scale) + scale) % scale;
            return {
              sx: subX / scale,
              sy: subY / scale,
              sw: 1 / scale,
              sh: 1 / scale,
            };
          };

          // 1. Exact tile check in CacheStorage (works offline immediately, even in dev preview!)
          if (cache) {
            const cachedResp = await cache.match(exactUrl);
            if (cachedResp && !cancelled) {
              const blob = await cachedResp.blob();
              const {sx, sy, sw, sh} = calcCrop(dzNative);
              const ok = await decodeBlobAndDraw(blob, ctx, sx, sy, sw, sh);
              if (ok) {
                if (!cancelled) done(undefined, tile);
                return;
              }
            }
          }

          // 2. If Online -> fetch with CORS, cache into wayfinder-tiles-v2, and render
          if (typeof navigator !== 'undefined' && navigator.onLine && !cancelled) {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 5000);
            try {
              const resp = await fetch(exactUrl, {mode: 'cors', signal: ctrl.signal});
              if (resp.ok && !cancelled) {
                const cloneForCache = resp.clone();
                const blob = await resp.blob();
                if (blob.size > 200) {
                  if (cache) void cache.put(exactUrl, cloneForCache);
                  const {sx, sy, sw, sh} = calcCrop(dzNative);
                  const ok = await decodeBlobAndDraw(blob, ctx, sx, sy, sw, sh);
                  if (ok) {
                    if (!cancelled) done(undefined, tile);
                    return;
                  }
                }
              }
            } catch {
              // Network timeout or offline mid-flight -> fall through cleanly to offline pyramid/vector
            } finally {
              clearTimeout(timer);
            }
          }

          if (cancelled) return;

          // 3. Offline Pyramid Fallback: look up cached parent zoom levels across active style + fallback styles
          let drewRaster = false;
          if (cache) {
            const stylesToTry = FALLBACK_STYLE_ORDER[style];
            outer: for (const tryStyle of stylesToTry) {
              const tryMaxNative = MAP_TILE_CONFIG[tryStyle].maxNativeZoom;
              for (let dz = Math.max(0, coords.z - tryMaxNative); dz <= 5; dz++) {
                const parentZ = coords.z - dz;
                if (parentZ < 4) break;
                const px = coords.x >> dz;
                const py = coords.y >> dz;
                const parentUrl = buildTileUrl(tryStyle, parentZ, px, py);
                const parentResp = await cache.match(parentUrl);
                if (parentResp && !cancelled) {
                  const blob = await parentResp.blob();
                  const {sx, sy, sw, sh} = calcCrop(dz);
                  const ok = await decodeBlobAndDraw(blob, ctx, sx, sy, sw, sh);
                  if (ok) {
                    drewRaster = true;
                    break outer;
                  }
                }
              }
            }
          }

          if (cancelled) return;

          // 4. Crisp Live Vector Overlay / Vector Base Map from Satna + Border Districts Offline Pack
          const vectorData = await vectorDataPromise;
          if (!drewRaster || coords.z >= 14) {
            drawOfflineVectorTile(ctx, coords, style, vectorData, drewRaster);
          }

          if (!cancelled) done(undefined, tile);
        } catch {
          if (!cancelled) done(undefined, tile);
        }
      })();

      return tile;
    },
  });

  return new (OfflineLayer as unknown as new (opts: L.GridLayerOptions) => L.GridLayer)({
    tileSize: 256,
    maxZoom: cfg.maxZoom,
    minZoom: 4,
    keepBuffer: 3,
    updateWhenZooming: false,
    updateWhenIdle: false,
    attribution: cfg.attribution,
  });
}

const MapCanvasInner: React.FC<MapCanvasProps> = ({
  center,
  targetZoom,
  viewTrigger,
  mapStyle,
  userLocation,
  accuracyMeters,
  origin,
  viaStops,
  destination,
  routes,
  selectedRouteId,
  highlightedStep,
  inspectedPoint,
  followGps,
  isNavigationActive,
  onSelectRouteAtPoint,
  onMapTap,
  onMapCenterChange,
  onUserPanStart,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.GridLayer | null>(null);
  const appliedMapStyleRef = useRef<MapThemeStyle | null>(null);
  const gpsLayerRef = useRef<L.LayerGroup | null>(null);
  const gpsMarkerRef = useRef<L.Marker | null>(null);
  const gpsCircleRef = useRef<L.Circle | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const originMarkerRef = useRef<L.Marker | null>(null);
  const originLayerRef = useRef<L.LayerGroup | null>(null);
  const viaLayerRef = useRef<L.LayerGroup | null>(null);
  const destLayerRef = useRef<L.LayerGroup | null>(null);
  const stepLayerRef = useRef<L.LayerGroup | null>(null);
  const inspectedLayerRef = useRef<L.LayerGroup | null>(null);
  const lastFittedRouteKeyRef = useRef<string>('');
  const lastViewTriggerRef = useRef<number>(viewTrigger);

  const hasActiveDestinationRef = useRef<boolean>(Boolean(destination));
  hasActiveDestinationRef.current = Boolean(destination);
  const onMapTapRef = useRef(onMapTap);
  onMapTapRef.current = onMapTap;
  const onCenterChangeRef = useRef(onMapCenterChange);
  onCenterChangeRef.current = onMapCenterChange;
  const onUserPanStartRef = useRef(onUserPanStart);
  onUserPanStartRef.current = onUserPanStart;
  const onSelectRouteAtPointRef = useRef(onSelectRouteAtPoint);
  onSelectRouteAtPointRef.current = onSelectRouteAtPoint;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const el = containerRef.current;
    const indiaFocusBounds = L.latLngBounds([4.5, 62.0], [39.5, 102.0]);

    // preferCanvas draws all routes & polygons on a hardware-friendly Canvas (<1ms frame time)
    const map = L.map(el, {
      center: [center.lat, center.lng],
      zoom: targetZoom,
      minZoom: 4,
      maxZoom: 19,
      maxBounds: indiaFocusBounds,
      maxBoundsViscosity: 0.75,
      zoomControl: false,
      attributionControl: true,
      preferCanvas: true,
      inertia: true,
      inertiaDeceleration: 3200,
      zoomAnimation: true,
      fadeAnimation: true,
      markerZoomAnimation: true,
    });

    L.control.zoom({position: 'topright'}).addTo(map);

    tileLayerRef.current = createOfflineFirstTileLayer(mapStyle).addTo(map);
    appliedMapStyleRef.current = mapStyle;

    L.polygon(MADHYA_PRADESH_OUTLINE, {
      color: '#4f46e5',
      weight: 2.5,
      opacity: 0.45,
      dashArray: '8 6',
      fillColor: '#6366f1',
      fillOpacity: 0.04,
      interactive: false,
    }).addTo(map);

    gpsLayerRef.current = L.layerGroup().addTo(map);
    routeLayerRef.current = L.layerGroup().addTo(map);
    originLayerRef.current = L.layerGroup().addTo(map);
    viaLayerRef.current = L.layerGroup().addTo(map);
    destLayerRef.current = L.layerGroup().addTo(map);
    stepLayerRef.current = L.layerGroup().addTo(map);
    inspectedLayerRef.current = L.layerGroup().addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (hasActiveDestinationRef.current) return;
      onMapTapRef.current({lat: e.latlng.lat, lng: e.latlng.lng});
    });

    map.on('dragstart', () => {
      onUserPanStartRef.current();
    });

    map.on('moveend', () => {
      const c = map.getCenter();
      onCenterChangeRef.current({lat: c.lat, lng: c.lng}, map.getZoom());
    });

    mapRef.current = map;

    const rafId = requestAnimationFrame(() => {
      map.invalidateSize({pan: false});
    });

    let lastW = el.clientWidth;
    let lastH = el.clientHeight;
    let resizeRaf = 0;
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        const w = el.clientWidth;
        const h = el.clientHeight;
        if (w === lastW && h === lastH) return;
        lastW = w;
        lastH = h;
        cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(() => {
          map.invalidateSize({pan: false});
        });
      });
      resizeObserver.observe(el);
    }

    const handleResumeSize = () => {
      if (document.visibilityState === 'visible') {
        requestAnimationFrame(() => {
          map.invalidateSize({pan: false});
        });
      }
    };
    document.addEventListener('visibilitychange', handleResumeSize);

    return () => {
      document.removeEventListener('visibilitychange', handleResumeSize);
      cancelAnimationFrame(rafId);
      cancelAnimationFrame(resizeRaf);
      resizeObserver?.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      appliedMapStyleRef.current = null;
    };
  }, []);

  // Switch tile theme dynamically only when user changes style
  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedMapStyleRef.current === mapStyle) return;
    appliedMapStyleRef.current = mapStyle;

    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }

    tileLayerRef.current = createOfflineFirstTileLayer(mapStyle).addTo(map);
    tileLayerRef.current.bringToBack();
  }, [mapStyle]);

  // Fast crisp recenter on live GPS
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (followGps && userLocation) {
      map.setView([userLocation.lat, userLocation.lng], Math.max(map.getZoom(), 15), {
        animate: true,
        duration: 0.35,
      });
    }
  }, [followGps, userLocation]);

  // Explicit programmatic zoom/pan trigger
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (lastViewTriggerRef.current !== viewTrigger) {
      lastViewTriggerRef.current = viewTrigger;
      map.setView([center.lat, center.lng], targetZoom, {
        animate: true,
        duration: 0.35,
      });
    }
  }, [viewTrigger, center, targetZoom]);

  // Smoothly update Live GPS Sonar Puck in-place without recreating DOM on every tick
  useEffect(() => {
    const layer = gpsLayerRef.current;
    if (!layer) return;

    if (!userLocation) {
      layer.clearLayers();
      gpsMarkerRef.current = null;
      gpsCircleRef.current = null;
      return;
    }

    if (accuracyMeters && accuracyMeters > 10) {
      const clampedRadius = Math.min(accuracyMeters, 250);
      if (gpsCircleRef.current) {
        gpsCircleRef.current.setLatLng([userLocation.lat, userLocation.lng]);
        gpsCircleRef.current.setRadius(clampedRadius);
      } else {
        gpsCircleRef.current = L.circle([userLocation.lat, userLocation.lng], {
          radius: clampedRadius,
          color: '#4f46e5',
          weight: 1.5,
          opacity: 0.35,
          fillColor: '#6366f1',
          fillOpacity: 0.12,
          interactive: false,
        }).addTo(layer);
      }
    } else if (gpsCircleRef.current) {
      layer.removeLayer(gpsCircleRef.current);
      gpsCircleRef.current = null;
    }

    if (gpsMarkerRef.current) {
      gpsMarkerRef.current.setLatLng([userLocation.lat, userLocation.lng]);
    } else {
      const puckIcon = L.divIcon({
        className: 'gps-user-puck',
        iconSize: [30, 30],
        iconAnchor: [15, 15],
        html: `<div style="position:relative;width:30px;height:30px;display:flex;align-items:center;justify-content:center;">
          <span class="gps-sonar-ring" style="position:absolute;width:24px;height:24px;border-radius:9999px;background:rgba(59,130,246,0.35);border:1.5px solid rgba(59,130,246,0.5);"></span>
          <span style="position:relative;width:15px;height:15px;border-radius:9999px;background:linear-gradient(135deg,#2563eb,#06b6d4);border:2.5px solid #ffffff;box-shadow:0 2px 6px rgba(37,99,235,0.45);"></span>
        </div>`,
      });

      gpsMarkerRef.current = L.marker([userLocation.lat, userLocation.lng], {
        icon: puckIcon,
        zIndexOffset: 900,
      })
        .bindTooltip('Your Live Location', {direction: 'top', offset: [0, -12]})
        .addTo(layer);
    }
  }, [userLocation, accuracyMeters]);

  // Update Start Point (Origin) smoothly without touching Destination Pin
  useEffect(() => {
    const layer = originLayerRef.current;
    if (!layer) return;

    const showOrigin =
      Boolean(origin) &&
      (!userLocation ||
        Math.hypot(origin!.lat - userLocation.lat, origin!.lng - userLocation.lng) > 0.0004);

    if (!showOrigin || !origin) {
      layer.clearLayers();
      originMarkerRef.current = null;
      return;
    }

    if (originMarkerRef.current) {
      originMarkerRef.current.setLatLng([origin.lat, origin.lng]);
    } else {
      const originIcon = L.divIcon({
        className: 'origin-pin',
        iconSize: [20, 20],
        iconAnchor: [10, 10],
        html: `<div style="width:20px;height:20px;border-radius:9999px;background:linear-gradient(135deg,#10b981,#0d9488);border:3px solid #ffffff;box-shadow:0 2px 6px rgba(13,148,136,0.4);"></div>`,
      });
      originMarkerRef.current = L.marker([origin.lat, origin.lng], {icon: originIcon})
        .bindTooltip('Start Point', {direction: 'top', offset: [0, -10]})
        .addTo(layer);
    }
  }, [origin?.lat, origin?.lng, userLocation?.lat, userLocation?.lng]);

  // Render Via Stops independently
  useEffect(() => {
    const layer = viaLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    viaStops.forEach((stop, idx) => {
      const viaIcon = L.divIcon({
        className: 'via-stop-pin',
        iconSize: [26, 26],
        iconAnchor: [13, 13],
        html: `<div style="width:26px;height:26px;border-radius:9999px;background:linear-gradient(135deg,#0d9488,#059669);color:#ffffff;font-weight:800;font-size:11px;display:flex;align-items:center;justify-content:center;border:2px solid #ffffff;box-shadow:0 2px 8px rgba(13,148,136,0.4);">${idx + 1}</div>`,
      });
      L.marker([stop.lat, stop.lng], {icon: viaIcon, zIndexOffset: 920})
        .bindTooltip(`Via: ${stop.name}`, {direction: 'top', offset: [0, -10]})
        .addTo(layer);
    });
  }, [viaStops]);

  // Render rock-steady Destination (Point B) pin — strictly keyed on destination identity & coords
  useEffect(() => {
    const layer = destLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    if (!destination) return;

    const destIcon = L.divIcon({
      className: 'dest-pin',
      iconSize: [38, 46],
      iconAnchor: [19, 44],
      html: `<div style="display:flex;flex-direction:column;align-items:center;">
        <svg width="38" height="46" viewBox="0 0 40 48" fill="none" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <linearGradient id="destGrad" x1="4" y1="0" x2="36" y2="44" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#f43f5e"/>
              <stop offset="55%" stop-color="#e11d48"/>
              <stop offset="100%" stop-color="#9333ea"/>
            </linearGradient>
          </defs>
          <path d="M20 0C9.506 0 1 8.506 1 19C1 33.25 20 46 20 46C20 46 39 33.25 39 19C39 8.506 30.494 0 20 0Z" fill="url(#destGrad)" stroke="#ffffff" stroke-width="2"/>
          <circle cx="20" cy="19" r="7" fill="#ffffff"/>
          <circle cx="20" cy="19" r="3" fill="#e11d48"/>
        </svg>
      </div>`,
    });
    L.marker([destination.lat, destination.lng], {
      icon: destIcon,
      zIndexOffset: 950,
    })
      .bindTooltip(destination.name, {direction: 'top', offset: [0, -40]})
      .addTo(layer);
  }, [destination?.id, destination?.lat, destination?.lng, destination?.name]);

  // Render High-Speed Canvas Vector Route Alternatives & Active Ribbon
  useEffect(() => {
    const layer = routeLayerRef.current;
    const map = mapRef.current;
    if (!layer || !map) return;
    layer.clearLayers();

    if (!routes.length) {
      lastFittedRouteKeyRef.current = '';
      if (destination) {
        map.setView([destination.lat, destination.lng], Math.max(map.getZoom(), 14), {
          animate: true,
          duration: 0.3,
        });
      }
      return;
    }

    const inactive = routes.filter((r) => r.id !== selectedRouteId);
    const active = routes.find((r) => r.id === selectedRouteId) ?? routes[0];

    for (const r of inactive) {
      if (r.coordinates.length < 2) continue;
      const altColor =
        r.label === 'Shortest Shortcut' || r.label === 'Local Road Shortcut'
          ? '#10b981'
          : r.label === 'Via Custom Stop'
          ? '#0d9488'
          : '#6366f1';

      L.polyline(r.coordinates, {
        color: '#ffffff',
        weight: 8,
        opacity: 0.78,
        smoothFactor: 1.4,
        interactive: false,
      }).addTo(layer);

      const line = L.polyline(r.coordinates, {
        color: altColor,
        weight: 5,
        opacity: 0.82,
        smoothFactor: 1.4,
        dashArray: r.isOfflineEstimate ? '8 8' : undefined,
      });
      const hitLine = L.polyline(r.coordinates, {
        color: altColor,
        weight: 22,
        opacity: 0.01,
        smoothFactor: 1.8,
      });
      const onTapAlt = (e: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(e);
        onSelectRouteAtPointRef.current(r.id, {lat: e.latlng.lat, lng: e.latlng.lng});
      };
      line.on('click', onTapAlt);
      hitLine.on('click', onTapAlt);
      line.bindTooltip(
        `${r.label} (${r.viaSummary}): ${Math.round(r.durationSeconds / 60)} min · ${(r.distanceMeters / 1000).toFixed(1)} km`,
        {sticky: true}
      );
      line.addTo(layer);
      hitLine.addTo(layer);
    }

    if (active && active.coordinates.length >= 2) {
      const isShortcutRoute =
        active.label === 'Shortest Shortcut' ||
        active.label === 'Local Road Shortcut' ||
        active.label === 'Fastest & Shortest';

      const haloColor = isShortcutRoute
        ? '#6ee7b7'
        : active.label === 'Via Custom Stop'
        ? '#5eead4'
        : active.isOfflineEstimate
        ? '#fcd34d'
        : '#93c5fd';

      const coreColor = isShortcutRoute
        ? '#059669'
        : active.label === 'Via Custom Stop'
        ? '#0f766e'
        : active.isOfflineEstimate
        ? '#d97706'
        : '#2563eb';

      L.polyline(active.coordinates, {
        color: haloColor,
        weight: 13,
        opacity: 0.42,
        smoothFactor: 1.4,
        interactive: false,
      }).addTo(layer);

      L.polyline(active.coordinates, {
        color: '#ffffff',
        weight: 9.5,
        opacity: 0.96,
        smoothFactor: 1.4,
        interactive: false,
      }).addTo(layer);

      const activeLine = L.polyline(active.coordinates, {
        color: coreColor,
        weight: 6,
        opacity: 0.98,
        smoothFactor: 1.2,
        dashArray: active.isOfflineEstimate ? '10 8' : undefined,
      }).addTo(layer);

      const activeHitLine = L.polyline(active.coordinates, {
        color: coreColor,
        weight: 24,
        opacity: 0.01,
        smoothFactor: 1.8,
      }).addTo(layer);

      const onTapActive = (e: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(e);
        onSelectRouteAtPointRef.current(active.id, {lat: e.latlng.lat, lng: e.latlng.lng});
      };
      activeLine.on('click', onTapActive);
      activeHitLine.on('click', onTapActive);

      const fitKey = `${destination?.id ?? ''}|${routes.map((r) => r.id).join(',')}|${isNavigationActive}`;
      if (lastFittedRouteKeyRef.current !== fitKey && !followGps) {
        lastFittedRouteKeyRef.current = fitKey;
        const bounds = L.latLngBounds(active.coordinates);
        if (bounds.isValid()) {
          const isDesktop = window.innerWidth >= 1024;
          map.fitBounds(bounds, {
            paddingTopLeft: isNavigationActive ? [36, 128] : isDesktop ? [430, 52] : [36, 52],
            paddingBottomRight: isNavigationActive ? [36, 108] : isDesktop ? [52, 52] : [36, 240],
            maxZoom: 16,
            animate: true,
          });
        }
      }
    }
  }, [routes, selectedRouteId, destination, followGps, isNavigationActive]);

  // Highlight clicked turn-by-turn step on the map
  useEffect(() => {
    const layer = stepLayerRef.current;
    const map = mapRef.current;
    if (!layer || !map) return;
    layer.clearLayers();

    if (!highlightedStep) return;

    const stepIcon = L.divIcon({
      className: 'step-focus-marker',
      iconSize: [22, 22],
      iconAnchor: [11, 11],
      html: `<div style="width:22px;height:22px;border-radius:9999px;background:linear-gradient(135deg,#f59e0b,#ea580c);border:2.5px solid #ffffff;box-shadow:0 3px 8px rgba(234,88,12,0.45);"></div>`,
    });

    L.marker(highlightedStep.location, {icon: stepIcon, zIndexOffset: 1000})
      .bindTooltip(highlightedStep.instruction, {permanent: true, direction: 'top', offset: [0, -10]})
      .addTo(layer);

    map.setView(highlightedStep.location, Math.max(map.getZoom(), 16), {
      animate: true,
      duration: 0.3,
    });
  }, [highlightedStep]);

  // Render crisp amber marker at inspected point along a tapped route
  useEffect(() => {
    const layer = inspectedLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    if (!inspectedPoint) return;

    const ptIcon = L.divIcon({
      className: 'inspected-route-point',
      iconSize: [22, 22],
      iconAnchor: [11, 11],
      html: `<div style="width:22px;height:22px;border-radius:9999px;background:linear-gradient(135deg,#f59e0b,#ea580c);border:3px solid #ffffff;box-shadow:0 3px 8px rgba(217,119,6,0.5);"></div>`,
    });

    const remText =
      inspectedPoint.remainingMeters < 1000
        ? `${Math.round(inspectedPoint.remainingMeters)} m left`
        : `${(inspectedPoint.remainingMeters / 1000).toFixed(1)} km left`;

    L.marker([inspectedPoint.point.lat, inspectedPoint.point.lng], {
      icon: ptIcon,
      zIndexOffset: 1010,
    })
      .bindTooltip(remText, {permanent: true, direction: 'top', offset: [0, -12]})
      .addTo(layer);
  }, [inspectedPoint]);

  return <div ref={containerRef} className="absolute inset-0 h-full w-full z-0" />;
};

export const MapCanvas = memo(MapCanvasInner);
