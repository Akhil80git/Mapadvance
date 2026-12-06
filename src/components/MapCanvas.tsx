import React, {useEffect, useRef} from 'react';
import L from 'leaflet';
import {
  InspectedRoutePoint,
  LatLng,
  PlaceResult,
  RouteAlternative,
  RouteStep,
} from '../types/maps';

interface MapCanvasProps {
  center: LatLng;
  targetZoom: number;
  viewTrigger: number;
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

// Clean SVG grid tile fallback so offline unvisited areas render neatly instead of broken icons
const OFFLINE_GRID_TILE =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
      <rect width="256" height="256" fill="#eef2f6"/>
      <path d="M64 0V256M128 0V256M192 0V256M0 64H256M0 128H256M0 192H256" stroke="#dfe6ee" stroke-width="1"/>
      <text x="128" y="132" text-anchor="middle" font-family="sans-serif" font-size="10" fill="#94a3b8">Offline Grid</text>
    </svg>`
  );

// Simplified geographic outline of Madhya Pradesh to visually highlight primary focus state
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

export const MapCanvas: React.FC<MapCanvasProps> = ({
  center,
  targetZoom,
  viewTrigger,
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
  const gpsLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const pinLayerRef = useRef<L.LayerGroup | null>(null);
  const stepLayerRef = useRef<L.LayerGroup | null>(null);
  const inspectedLayerRef = useRef<L.LayerGroup | null>(null);
  const lastFittedRouteKeyRef = useRef<string>('');
  const lastViewTriggerRef = useRef<number>(viewTrigger);

  // Keep latest state/callbacks in refs to avoid re-initializing Leaflet map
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

    const indiaFocusBounds = L.latLngBounds([4.5, 62.0], [39.5, 102.0]);

    const map = L.map(containerRef.current, {
      center: [center.lat, center.lng],
      zoom: targetZoom,
      minZoom: 4,
      maxBounds: indiaFocusBounds,
      maxBoundsViscosity: 0.75,
      zoomControl: false,
      attributionControl: true,
    });

    L.control.zoom({position: 'topright'}).addTo(map);

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      crossOrigin: true,
      errorTileUrl: OFFLINE_GRID_TILE,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    // Subtle Madhya Pradesh focus highlight
    L.polygon(MADHYA_PRADESH_OUTLINE, {
      color: '#1d4ed8',
      weight: 2,
      opacity: 0.45,
      dashArray: '6 6',
      fillColor: '#2563eb',
      fillOpacity: 0.04,
      interactive: false,
    }).addTo(map);

    gpsLayerRef.current = L.layerGroup().addTo(map);
    routeLayerRef.current = L.layerGroup().addTo(map);
    pinLayerRef.current = L.layerGroup().addTo(map);
    stepLayerRef.current = L.layerGroup().addTo(map);
    inspectedLayerRef.current = L.layerGroup().addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      // Do NOT overwrite active destination on random background map clicks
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

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Follow live GPS or recenter requests
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (followGps && userLocation) {
      map.setView([userLocation.lat, userLocation.lng], Math.max(map.getZoom(), 15), {
        animate: true,
      });
    }
  }, [followGps, userLocation]);

  // Explicit programmatic zoom/pan trigger (e.g. MP button, India button, offline region, or GPS locate)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (lastViewTriggerRef.current !== viewTrigger) {
      lastViewTriggerRef.current = viewTrigger;
      map.setView([center.lat, center.lng], targetZoom, {animate: true});
    }
  }, [viewTrigger, center, targetZoom]);

  // Render Live GPS User Location Puck
  useEffect(() => {
    const layer = gpsLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    if (!userLocation) return;

    if (accuracyMeters && accuracyMeters > 10) {
      L.circle([userLocation.lat, userLocation.lng], {
        radius: Math.min(accuracyMeters, 250),
        color: '#2563eb',
        weight: 1,
        opacity: 0.35,
        fillColor: '#3b82f6',
        fillOpacity: 0.12,
        interactive: false,
      }).addTo(layer);
    }

    const puckIcon = L.divIcon({
      className: 'gps-user-puck',
      iconSize: [24, 24],
      iconAnchor: [12, 12],
      html: `<div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center;">
        <span style="position:absolute;width:22px;height:22px;border-radius:9999px;background:rgba(37,99,235,0.22);"></span>
        <span style="width:14px;height:14px;border-radius:9999px;background:#2563eb;border:2.5px solid #ffffff;box-shadow:0 2px 6px rgba(15,23,42,0.35);"></span>
      </div>`,
    });

    L.marker([userLocation.lat, userLocation.lng], {
      icon: puckIcon,
      zIndexOffset: 900,
    })
      .bindTooltip('Your Live Location', {direction: 'top', offset: [0, -10]})
      .addTo(layer);
  }, [userLocation, accuracyMeters]);

  // Render Origin, Via Stops & Destination Pins
  useEffect(() => {
    const layer = pinLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    if (origin && (!userLocation || Math.hypot(origin.lat - userLocation.lat, origin.lng - userLocation.lng) > 0.0004)) {
      const originIcon = L.divIcon({
        className: 'origin-pin',
        iconSize: [18, 18],
        iconAnchor: [9, 9],
        html: `<div style="width:18px;height:18px;border-radius:9999px;background:#ffffff;border:4px solid #0f172a;box-shadow:0 2px 6px rgba(0,0,0,0.28);"></div>`,
      });
      L.marker([origin.lat, origin.lng], {icon: originIcon}).addTo(layer);
    }

    viaStops.forEach((stop, idx) => {
      const viaIcon = L.divIcon({
        className: 'via-stop-pin',
        iconSize: [24, 24],
        iconAnchor: [12, 12],
        html: `<div style="width:24px;height:24px;border-radius:9999px;background:#0f766e;color:#ffffff;font-weight:700;font-size:11px;display:flex;align-items:center;justify-content:center;border:2.5px solid #ffffff;box-shadow:0 2px 6px rgba(15,23,42,0.32);">${idx + 1}</div>`,
      });
      L.marker([stop.lat, stop.lng], {icon: viaIcon, zIndexOffset: 920})
        .bindTooltip(`Via: ${stop.name}`, {direction: 'top', offset: [0, -10]})
        .addTo(layer);
    });

    if (destination) {
      const destIcon = L.divIcon({
        className: 'dest-pin',
        iconSize: [34, 42],
        iconAnchor: [17, 40],
        html: `<div style="display:flex;flex-direction:column;align-items:center;">
          <svg width="34" height="42" viewBox="0 0 34 42" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M17 0C7.611 0 0 7.611 0 17C0 29.75 17 42 17 42C17 42 34 29.75 34 17C34 7.611 26.389 0 17 0Z" fill="#DC2626"/>
            <circle cx="17" cy="17" r="6.5" fill="#FFFFFF"/>
          </svg>
        </div>`,
      });
      L.marker([destination.lat, destination.lng], {
        icon: destIcon,
        zIndexOffset: 950,
      })
        .bindTooltip(destination.name, {direction: 'top', offset: [0, -36]})
        .addTo(layer);
    }
  }, [origin, userLocation, viaStops, destination]);

  // Render Route Alternatives & Shortcut Polylines
  useEffect(() => {
    const layer = routeLayerRef.current;
    const map = mapRef.current;
    if (!layer || !map) return;
    layer.clearLayers();

    if (!routes.length) {
      lastFittedRouteKeyRef.current = '';
      if (destination) {
        map.setView([destination.lat, destination.lng], Math.max(map.getZoom(), 14), {animate: true});
      }
      return;
    }

    const inactive = routes.filter((r) => r.id !== selectedRouteId);
    const active = routes.find((r) => r.id === selectedRouteId) ?? routes[0];

    // Draw inactive alternate/shortcut routes first so active route renders cleanly on top
    for (const r of inactive) {
      if (r.coordinates.length < 2) continue;
      const altColor =
        r.label === 'Shortest Shortcut' || r.label === 'Local Road Shortcut'
          ? '#0d9488'
          : '#64748b';
      const line = L.polyline(r.coordinates, {
        color: altColor,
        weight: 5,
        opacity: 0.65,
        dashArray: r.isOfflineEstimate ? '8 8' : undefined,
        lineCap: 'round',
        lineJoin: 'round',
      });
      const hitLine = L.polyline(r.coordinates, {
        color: altColor,
        weight: 24,
        opacity: 0.01,
        lineCap: 'round',
        lineJoin: 'round',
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

    // Draw active route casing + bright foreground line + wide touch hitbox
    if (active && active.coordinates.length >= 2) {
      const mainColor =
        active.label === 'Shortest Shortcut' || active.label === 'Local Road Shortcut'
          ? '#059669'
          : active.label === 'Via Custom Stop'
          ? '#0f766e'
          : '#2563eb';
      L.polyline(active.coordinates, {
        color: '#ffffff',
        weight: 10,
        opacity: 0.92,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(layer);

      const activeLine = L.polyline(active.coordinates, {
        color: mainColor,
        weight: 6,
        opacity: 0.98,
        dashArray: active.isOfflineEstimate ? '10 8' : undefined,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(layer);

      const activeHitLine = L.polyline(active.coordinates, {
        color: mainColor,
        weight: 24,
        opacity: 0.01,
        lineCap: 'round',
        lineJoin: 'round',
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
            paddingTopLeft: isNavigationActive ? [36, 108] : isDesktop ? [420, 48] : [36, 48],
            paddingBottomRight: isNavigationActive ? [36, 68] : isDesktop ? [48, 48] : [36, 240],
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
      html: `<div style="width:22px;height:22px;border-radius:9999px;background:#f59e0b;border:3px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,0.35);"></div>`,
    });

    L.marker(highlightedStep.location, {icon: stepIcon, zIndexOffset: 1000})
      .bindTooltip(highlightedStep.instruction, {permanent: true, direction: 'top', offset: [0, -10]})
      .addTo(layer);

    map.setView(highlightedStep.location, Math.max(map.getZoom(), 16), {animate: true});
  }, [highlightedStep]);

  // Render marker at inspected point along a tapped route
  useEffect(() => {
    const layer = inspectedLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    if (!inspectedPoint) return;

    const ptIcon = L.divIcon({
      className: 'inspected-route-point',
      iconSize: [22, 22],
      iconAnchor: [11, 11],
      html: `<div style="width:22px;height:22px;border-radius:9999px;background:#d97706;border:3px solid #ffffff;box-shadow:0 2px 8px rgba(15,23,42,0.4);"></div>`,
    });

    const remText =
      inspectedPoint.remainingMeters < 1000
        ? `${Math.round(inspectedPoint.remainingMeters)} m left`
        : `${(inspectedPoint.remainingMeters / 1000).toFixed(1)} km left`;

    L.marker([inspectedPoint.point.lat, inspectedPoint.point.lng], {
      icon: ptIcon,
      zIndexOffset: 1010,
    })
      .bindTooltip(remText, {permanent: true, direction: 'top', offset: [0, -10]})
      .addTo(layer);
  }, [inspectedPoint]);

  return <div ref={containerRef} className="h-full w-full z-0" />;
};
