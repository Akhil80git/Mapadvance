import React, {memo, useEffect, useRef} from 'react';
import L from 'leaflet';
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

const OFFLINE_GRID_TILE =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
      <rect width="256" height="256" fill="#eef2f6"/>
      <path d="M64 0V256M128 0V256M192 0V256M0 64H256M0 128H256M0 192H256" stroke="#d8e1eb" stroke-width="1"/>
      <text x="128" y="132" text-anchor="middle" font-family="sans-serif" font-size="10" fill="#64748b">Offline Grid</text>
    </svg>`
  );

const MAP_TILE_CONFIG: Record<
  MapThemeStyle,
  {url: string; subdomains?: string; maxZoom: number; attribution: string}
> = {
  vibrant: {
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png',
    subdomains: 'abcd',
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
  },
  osm: {
    url: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png',
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  },
  terrain: {
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    subdomains: 'abc',
    maxZoom: 17,
    attribution: '&copy; OpenStreetMap &copy; OpenTopoMap',
  },
  satellite: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{x}/{y}',
    maxZoom: 18,
    attribution: 'Imagery &copy; Esri &amp; OpenStreetMap',
  },
};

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
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const appliedMapStyleRef = useRef<MapThemeStyle | null>(null);
  const gpsLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const pinLayerRef = useRef<L.LayerGroup | null>(null);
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

    const cfg = MAP_TILE_CONFIG[mapStyle];
    tileLayerRef.current = L.tileLayer(cfg.url, {
      subdomains: cfg.subdomains ?? 'abc',
      maxZoom: cfg.maxZoom,
      keepBuffer: 4,
      updateWhenZooming: false,
      errorTileUrl: OFFLINE_GRID_TILE,
      attribution: cfg.attribution,
    }).addTo(map);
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
    pinLayerRef.current = L.layerGroup().addTo(map);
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

    return () => {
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

    const cfg = MAP_TILE_CONFIG[mapStyle];
    tileLayerRef.current = L.tileLayer(cfg.url, {
      subdomains: cfg.subdomains ?? 'abc',
      maxZoom: cfg.maxZoom,
      keepBuffer: 4,
      updateWhenZooming: false,
      errorTileUrl: OFFLINE_GRID_TILE,
      attribution: cfg.attribution,
    }).addTo(map);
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

  // Lightweight Live GPS Sonar Puck
  useEffect(() => {
    const layer = gpsLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    if (!userLocation) return;

    if (accuracyMeters && accuracyMeters > 10) {
      L.circle([userLocation.lat, userLocation.lng], {
        radius: Math.min(accuracyMeters, 250),
        color: '#4f46e5',
        weight: 1.5,
        opacity: 0.35,
        fillColor: '#6366f1',
        fillOpacity: 0.12,
        interactive: false,
      }).addTo(layer);
    }

    const puckIcon = L.divIcon({
      className: 'gps-user-puck',
      iconSize: [30, 30],
      iconAnchor: [15, 15],
      html: `<div style="position:relative;width:30px;height:30px;display:flex;align-items:center;justify-content:center;">
        <span class="gps-sonar-ring" style="position:absolute;width:24px;height:24px;border-radius:9999px;background:rgba(59,130,246,0.35);border:1.5px solid rgba(59,130,246,0.5);"></span>
        <span style="position:relative;width:15px;height:15px;border-radius:9999px;background:linear-gradient(135deg,#2563eb,#06b6d4);border:2.5px solid #ffffff;box-shadow:0 2px 6px rgba(37,99,235,0.45);"></span>
      </div>`,
    });

    L.marker([userLocation.lat, userLocation.lng], {
      icon: puckIcon,
      zIndexOffset: 900,
    })
      .bindTooltip('Your Live Location', {direction: 'top', offset: [0, -12]})
      .addTo(layer);
  }, [userLocation, accuracyMeters]);

  // Render Origin, Via Stops & Animated Drop Destination Pin
  useEffect(() => {
    const layer = pinLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    if (
      origin &&
      (!userLocation ||
        Math.hypot(origin.lat - userLocation.lat, origin.lng - userLocation.lng) > 0.0004)
    ) {
      const originIcon = L.divIcon({
        className: 'origin-pin',
        iconSize: [20, 20],
        iconAnchor: [10, 10],
        html: `<div style="width:20px;height:20px;border-radius:9999px;background:linear-gradient(135deg,#10b981,#0d9488);border:3px solid #ffffff;box-shadow:0 2px 6px rgba(13,148,136,0.4);"></div>`,
      });
      L.marker([origin.lat, origin.lng], {icon: originIcon})
        .bindTooltip('Start Point', {direction: 'top', offset: [0, -10]})
        .addTo(layer);
    }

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

    if (destination) {
      const destIcon = L.divIcon({
        className: 'dest-pin',
        iconSize: [38, 46],
        iconAnchor: [19, 44],
        html: `<div class="dest-pin-animate" style="display:flex;flex-direction:column;align-items:center;">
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
    }
  }, [origin, userLocation, viaStops, destination]);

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
            paddingTopLeft: isNavigationActive ? [36, 114] : isDesktop ? [430, 52] : [36, 52],
            paddingBottomRight: isNavigationActive ? [36, 76] : isDesktop ? [52, 52] : [36, 240],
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
