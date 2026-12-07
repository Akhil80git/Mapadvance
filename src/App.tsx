import {useCallback, useEffect, useRef, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {ChevronUp, Layers, LocateFixed, WifiOff} from 'lucide-react';
import {BottomNavCockpit} from './components/BottomNavCockpit';
import {MapCanvas} from './components/MapCanvas';
import {NavigationHUD} from './components/NavigationHUD';
import {OfflineManagerModal} from './components/OfflineManagerModal';
import {RoutePanel} from './components/RoutePanel';
import {TopSearchBar} from './components/TopSearchBar';
import {useOnlineStatus} from './hooks/useOnlineStatus';
import {haversineMeters, savePlaceToOfflineDb, toggleSavedPlace} from './services/offlineDb';
import {
  clearLiveNavNotification,
  ensureNavNotificationRegistration,
  getNotificationPermissionState,
  NavNotificationPermission,
  pushLiveNavNotification,
  requestNavNotificationPermission,
} from './services/liveNavNotification';
import {
  calculateFreeOsmRoutes,
  computeLiveNavigationProgress,
  measurePointAlongRoute,
} from './services/osmRouting';
import {reverseGeocodePlace} from './services/osmSearch';
import {getOfflineTileStats} from './services/tileCacher';
import {
  InspectedRoutePoint,
  LatLng,
  MapThemeStyle,
  PlaceResult,
  RouteAlternative,
  RouteStep,
  TravelMode,
} from './types/maps';

const LAST_LOC_STORAGE_KEY = 'wayfinder_last_gps_v1';
const WAYFINDER_SESSION_KEY = 'wayfinder_active_session_v1';
const MADHYA_PRADESH_CENTER: LatLng = {lat: 23.4733, lng: 77.9479};

interface PersistedNavSession {
  version: 1;
  savedAt: number;
  mapCenter: LatLng;
  targetZoom: number;
  mapStyle: MapThemeStyle;
  followGps: boolean;
  searchQuery: string;
  destination: PlaceResult | null;
  lockedOrigin: LatLng;
  viaStops: PlaceResult[];
  suggestedViaPlaces: PlaceResult[];
  travelMode: TravelMode;
  routes: RouteAlternative[];
  selectedRouteId: string | null;
  isNavigationActive: boolean;
  isRouteDrawerOpen: boolean;
  lastKnownUserLocation: LatLng | null;
}

const MAP_STYLE_OPTIONS: {
  id: MapThemeStyle;
  label: string;
  swatch: string;
}[] = [
  {id: 'vibrant', label: 'Color Street', swatch: 'from-cyan-400 via-emerald-400 to-indigo-500'},
  {id: 'osm', label: 'OSM Map', swatch: 'from-amber-300 via-lime-400 to-sky-500'},
  {id: 'terrain', label: 'Terrain Hills', swatch: 'from-emerald-600 via-lime-500 to-amber-500'},
  {id: 'satellite', label: 'Satellite', swatch: 'from-slate-700 via-emerald-800 to-blue-900'},
];

function isInsideIndia(c: LatLng): boolean {
  return c.lat >= 6.5 && c.lat <= 37.2 && c.lng >= 68.0 && c.lng <= 97.5;
}

function isValidCoord(c: unknown): c is LatLng {
  if (!c || typeof c !== 'object') return false;
  const pt = c as Partial<LatLng>;
  return (
    typeof pt.lat === 'number' &&
    typeof pt.lng === 'number' &&
    Number.isFinite(pt.lat) &&
    Number.isFinite(pt.lng)
  );
}

function loadInitialCenter(): LatLng {
  try {
    const raw = localStorage.getItem(LAST_LOC_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as LatLng;
      if (isValidCoord(parsed) && isInsideIndia(parsed)) {
        return parsed;
      }
    }
  } catch {
    // Ignore storage parse error
  }
  return MADHYA_PRADESH_CENTER;
}

function loadInitialSession(): PersistedNavSession | null {
  try {
    const raw = localStorage.getItem(WAYFINDER_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedNavSession>;
    if (!parsed || parsed.version !== 1) return null;
    if (!isValidCoord(parsed.mapCenter)) return null;
    return {
      version: 1,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      mapCenter: parsed.mapCenter,
      targetZoom: typeof parsed.targetZoom === 'number' ? parsed.targetZoom : 7,
      mapStyle:
        parsed.mapStyle === 'vibrant' ||
        parsed.mapStyle === 'osm' ||
        parsed.mapStyle === 'terrain' ||
        parsed.mapStyle === 'satellite'
          ? parsed.mapStyle
          : 'vibrant',
      followGps: Boolean(parsed.followGps),
      searchQuery: typeof parsed.searchQuery === 'string' ? parsed.searchQuery : '',
      destination: parsed.destination ?? null,
      lockedOrigin: isValidCoord(parsed.lockedOrigin) ? parsed.lockedOrigin : parsed.mapCenter,
      viaStops: Array.isArray(parsed.viaStops) ? parsed.viaStops : [],
      suggestedViaPlaces: Array.isArray(parsed.suggestedViaPlaces) ? parsed.suggestedViaPlaces : [],
      travelMode:
        parsed.travelMode === 'driving' ||
        parsed.travelMode === 'cycling' ||
        parsed.travelMode === 'walking'
          ? parsed.travelMode
          : 'driving',
      routes: Array.isArray(parsed.routes) ? parsed.routes : [],
      selectedRouteId: typeof parsed.selectedRouteId === 'string' ? parsed.selectedRouteId : null,
      isNavigationActive: Boolean(parsed.isNavigationActive && parsed.destination),
      isRouteDrawerOpen: parsed.isRouteDrawerOpen ?? true,
      lastKnownUserLocation: isValidCoord(parsed.lastKnownUserLocation)
        ? parsed.lastKnownUserLocation
        : null,
    };
  } catch {
    return null;
  }
}

function persistSessionSnapshot(session: PersistedNavSession) {
  try {
    localStorage.setItem(WAYFINDER_SESSION_KEY, JSON.stringify(session));
  } catch {
    try {
      const compact: PersistedNavSession = {
        ...session,
        routes: [],
      };
      localStorage.setItem(WAYFINDER_SESSION_KEY, JSON.stringify(compact));
    } catch {
      // Ignore storage error
    }
  }
}

function makeRouteSignature(
  destination: PlaceResult | null,
  travelMode: TravelMode,
  viaStops: PlaceResult[]
): string {
  if (!destination) return '';
  return `${destination.id}|${destination.lat.toFixed(5)},${destination.lng.toFixed(5)}|${travelMode}|${viaStops
    .map((v) => v.id)
    .join(',')}`;
}

export default function App() {
  const isOnline = useOnlineStatus();
  const initialSessionRef = useRef<PersistedNavSession | null | undefined>(undefined);
  if (initialSessionRef.current === undefined) {
    initialSessionRef.current = loadInitialSession();
  }
  const initialSession = initialSessionRef.current;
  const fallbackCenter = initialSession?.mapCenter ?? loadInitialCenter();

  const [mapCenter, setMapCenter] = useState<LatLng>(fallbackCenter);
  const latestViewportCenterRef = useRef<LatLng>(fallbackCenter);
  const [targetZoom, setTargetZoom] = useState<number>(initialSession?.targetZoom ?? 7);
  const latestViewportZoomRef = useRef<number>(initialSession?.targetZoom ?? 7);
  const [viewTrigger, setViewTrigger] = useState<number>(0);
  const [mapStyle, setMapStyle] = useState<MapThemeStyle>(initialSession?.mapStyle ?? 'vibrant');
  const [showLayerPicker, setShowLayerPicker] = useState(false);

  const [userLocation, setUserLocation] = useState<LatLng | null>(
    initialSession?.lastKnownUserLocation ?? null
  );
  const [accuracyMeters, setAccuracyMeters] = useState<number | null>(null);
  const [liveSpeedKmh, setLiveSpeedKmh] = useState<number>(0);
  const [gpsNotice, setGpsNotice] = useState<string | null>(null);
  const [followGps, setFollowGps] = useState<boolean>(initialSession?.followGps ?? false);
  const hasCenteredInitialGpsRef = useRef(
    Boolean(initialSession?.destination || initialSession?.isNavigationActive)
  );
  const lastGpsFixRef = useRef<{coords: LatLng; time: number} | null>(null);
  const lastMovingFixAtRef = useRef<number>(0);

  const [searchQuery, setSearchQuery] = useState(initialSession?.searchQuery ?? '');
  const [destination, setDestination] = useState<PlaceResult | null>(
    initialSession?.destination ?? null
  );
  const [lockedOrigin, setLockedOrigin] = useState<LatLng>(
    initialSession?.lockedOrigin ?? fallbackCenter
  );
  const [viaStops, setViaStops] = useState<PlaceResult[]>(initialSession?.viaStops ?? []);
  const [suggestedViaPlaces, setSuggestedViaPlaces] = useState<PlaceResult[]>(
    initialSession?.suggestedViaPlaces ?? []
  );
  const [travelMode, setTravelMode] = useState<TravelMode>(
    initialSession?.travelMode ?? 'driving'
  );
  const [routes, setRoutes] = useState<RouteAlternative[]>(initialSession?.routes ?? []);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(
    initialSession?.selectedRouteId ?? null
  );
  const [isRouting, setIsRouting] = useState(false);
  const [routesFromCache, setRoutesFromCache] = useState(false);
  const [highlightedStep, setHighlightedStep] = useState<RouteStep | null>(null);
  const [inspectedPoint, setInspectedPoint] = useState<InspectedRoutePoint | null>(null);
  const [isNavigationActive, setIsNavigationActive] = useState(
    initialSession?.isNavigationActive ?? false
  );
  const [isRouteDrawerOpen, setIsRouteDrawerOpen] = useState(
    initialSession?.isRouteDrawerOpen ?? true
  );

  const computedRouteSignatureRef = useRef<string>(
    initialSession?.routes?.length
      ? makeRouteSignature(
          initialSession.destination,
          initialSession.travelMode,
          initialSession.viaStops
        )
      : ''
  );
  const routesRef = useRef<RouteAlternative[]>(routes);
  routesRef.current = routes;
  const isNavActiveRef = useRef<boolean>(isNavigationActive);
  isNavActiveRef.current = isNavigationActive;
  const lastOffRouteRerouteAtRef = useRef<number>(0);

  const [isOfflineModalOpen, setIsOfflineModalOpen] = useState(false);
  const [offlineTargetCenter, setOfflineTargetCenter] = useState<LatLng>(fallbackCenter);
  const [offlineTargetLabel, setOfflineTargetLabel] = useState('Current Map Area');
  const [cachedTileCount, setCachedTileCount] = useState(0);

  const [notifPermission, setNotifPermission] = useState<NavNotificationPermission>(
    getNotificationPermissionState
  );
  const [notifEnabled, setNotifEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('wayfinder_live_notif_enabled') !== 'false';
    } catch {
      return true;
    }
  });

  const liveSpeedRef = useRef<number>(liveSpeedKmh);
  liveSpeedRef.current = liveSpeedKmh;
  const userLocationRef = useRef<LatLng | null>(userLocation);
  userLocationRef.current = userLocation;
  const destinationRef = useRef<PlaceResult | null>(destination);
  destinationRef.current = destination;
  const notifEnabledRef = useRef<boolean>(notifEnabled);
  notifEnabledRef.current = notifEnabled;

  useEffect(() => {
    void getOfflineTileStats().then((stats) => setCachedTileCount(stats.tileCount));
    void import('./services/satnaOfflinePack').then((m) => m.loadSatnaRegionPack());
    void ensureNavNotificationRegistration();
  }, []);

  const applyGpsPosition = useCallback((pos: GeolocationPosition) => {
    const coords: LatLng = {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
    };
    const now =
      typeof pos.timestamp === 'number' && Number.isFinite(pos.timestamp)
        ? pos.timestamp
        : Date.now();

    let rawSpeedKmh: number | null = null;
    if (
      typeof pos.coords.speed === 'number' &&
      Number.isFinite(pos.coords.speed) &&
      pos.coords.speed >= 0
    ) {
      rawSpeedKmh = pos.coords.speed * 3.6;
    } else if (lastGpsFixRef.current) {
      const dtSec = (now - lastGpsFixRef.current.time) / 1000;
      const movedMeters = haversineMeters(lastGpsFixRef.current.coords, coords);
      if (dtSec >= 0.4 && dtSec <= 25 && (pos.coords.accuracy ?? 25) <= 65 && movedMeters >= 2.2) {
        rawSpeedKmh = (movedMeters / dtSec) * 3.6;
      } else if (dtSec >= 0.4) {
        rawSpeedKmh = 0;
      }
    }

    lastGpsFixRef.current = {coords, time: now};

    if (rawSpeedKmh !== null) {
      const cleaned = rawSpeedKmh < 1.8 ? 0 : Math.min(180, rawSpeedKmh);
      if (cleaned > 0) {
        lastMovingFixAtRef.current = now;
      }
      setLiveSpeedKmh((prev) =>
        cleaned === 0 ? 0 : Math.round(prev > 0 ? prev * 0.35 + cleaned * 0.65 : cleaned)
      );
    }

    setUserLocation(coords);
    setAccuracyMeters(pos.coords.accuracy);
    setGpsNotice(null);
    try {
      localStorage.setItem(LAST_LOC_STORAGE_KEY, JSON.stringify(coords));
    } catch {
      // Ignore storage error
    }
    if (!hasCenteredInitialGpsRef.current) {
      hasCenteredInitialGpsRef.current = true;
      if (isInsideIndia(coords)) {
        latestViewportCenterRef.current = coords;
        latestViewportZoomRef.current = 14;
        setMapCenter(coords);
        setLockedOrigin(coords);
        setTargetZoom(14);
        setViewTrigger((v) => v + 1);
      }
    }
  }, []);

  useEffect(() => {
    if (!('geolocation' in navigator)) {
      setGpsNotice('GPS unavailable — routing from map center');
      return;
    }

    const watchId = navigator.geolocation.watchPosition(
      applyGpsPosition,
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGpsNotice('Location permission off — tap GPS button or route from map center');
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 2500,
        timeout: 15000,
      }
    );

    // When returning from another app (e.g. YouTube), resolve cached fused fix in <10ms AND fire fresh GNSS fix
    const refreshGpsOnResume = () => {
      if (document.visibilityState === 'visible') {
        setNotifPermission(getNotificationPermissionState());
        navigator.geolocation.getCurrentPosition(
          applyGpsPosition,
          () => {},
          {enableHighAccuracy: false, maximumAge: 10000, timeout: 2500}
        );
        navigator.geolocation.getCurrentPosition(
          applyGpsPosition,
          () => {},
          {enableHighAccuracy: true, maximumAge: 0, timeout: 8000}
        );
      }
    };

    document.addEventListener('visibilitychange', refreshGpsOnResume);
    window.addEventListener('pageshow', refreshGpsOnResume);
    window.addEventListener('focus', refreshGpsOnResume);

    return () => {
      navigator.geolocation.clearWatch(watchId);
      document.removeEventListener('visibilitychange', refreshGpsOnResume);
      window.removeEventListener('pageshow', refreshGpsOnResume);
      window.removeEventListener('focus', refreshGpsOnResume);
    };
  }, [applyGpsPosition]);

  // Smoothly decay live speed to 0 km/h when stationary > 5 seconds
  useEffect(() => {
    if (!isNavigationActive) {
      setLiveSpeedKmh(0);
      return;
    }
    const timer = setInterval(() => {
      if (Date.now() - lastMovingFixAtRef.current > 5000) {
        setLiveSpeedKmh((prev) => (prev === 0 ? 0 : 0));
      }
    }, 2200);
    return () => clearInterval(timer);
  }, [isNavigationActive]);

  // Keep screen awake cleanly during live navigation and re-acquire upon switching back
  useEffect(() => {
    if (!isNavigationActive) return;
    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;

    const acquireWakeLock = async () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      try {
        const nav = navigator as Navigator & {
          wakeLock?: {request: (type: 'screen') => Promise<WakeLockSentinel>};
        };
        if (nav.wakeLock) {
          sentinel = await nav.wakeLock.request('screen');
        }
      } catch {
        // Optional on unsupported browsers
      }
    };

    void acquireWakeLock();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void acquireWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (sentinel) {
        void sentinel.release().catch(() => {});
      }
    };
  }, [isNavigationActive]);

  // Synchronously persist active session state so app switching or background discard never refreshes/loses progress
  const sessionDraftRef = useRef<PersistedNavSession | null>(null);
  sessionDraftRef.current = {
    version: 1,
    savedAt: Date.now(),
    mapCenter: latestViewportCenterRef.current,
    targetZoom: latestViewportZoomRef.current,
    mapStyle,
    followGps,
    searchQuery,
    destination,
    lockedOrigin,
    viaStops,
    suggestedViaPlaces,
    travelMode,
    routes,
    selectedRouteId,
    isNavigationActive,
    isRouteDrawerOpen,
    lastKnownUserLocation: userLocation,
  };

  useEffect(() => {
    if (sessionDraftRef.current) {
      persistSessionSnapshot(sessionDraftRef.current);
    }
  }, [
    mapStyle,
    followGps,
    searchQuery,
    destination,
    lockedOrigin,
    viaStops,
    suggestedViaPlaces,
    travelMode,
    routes,
    selectedRouteId,
    isNavigationActive,
    isRouteDrawerOpen,
    userLocation,
  ]);

  useEffect(() => {
    const flushOnBackground = () => {
      if (sessionDraftRef.current) {
        persistSessionSnapshot({
          ...sessionDraftRef.current,
          mapCenter: latestViewportCenterRef.current,
          targetZoom: latestViewportZoomRef.current,
          savedAt: Date.now(),
        });
      }
    };
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') flushOnBackground();
    };
    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('pagehide', flushOnBackground);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('pagehide', flushOnBackground);
    };
  }, []);

  const routeOrigin = userLocation ?? lockedOrigin;

  useEffect(() => {
    if (!destination) {
      computedRouteSignatureRef.current = '';
      setRoutes([]);
      setSuggestedViaPlaces([]);
      setSelectedRouteId(null);
      setHighlightedStep(null);
      setInspectedPoint(null);
      setIsNavigationActive(false);
      setIsRouteDrawerOpen(true);
      return;
    }

    const sig = makeRouteSignature(destination, travelMode, viaStops);

    // While actively navigating, do NOT wipe/recompute routes on small GPS shifts or app resume;
    // only reroute silently if user genuinely went >650m off the active polyline.
    if (
      isNavActiveRef.current &&
      routesRef.current.length > 0 &&
      computedRouteSignatureRef.current === sig
    ) {
      const currentActive =
        routesRef.current.find((r) => r.id === selectedRouteId) ?? routesRef.current[0];
      const offRouteDist = currentActive
        ? haversineMeters(routeOrigin, measurePointAlongRoute(currentActive, routeOrigin).point)
        : 0;
      const now = Date.now();
      if (offRouteDist <= 650 || now - lastOffRouteRerouteAtRef.current < 30_000) {
        return;
      }
      lastOffRouteRerouteAtRef.current = now;
    }

    let active = true;
    const abortCtrl = new AbortController();
    const isSilentNavReroute =
      isNavActiveRef.current &&
      routesRef.current.length > 0 &&
      computedRouteSignatureRef.current === sig;

    async function compute() {
      if (!destination) return;
      if (!isSilentNavReroute) setIsRouting(true);
      try {
        const res = await calculateFreeOsmRoutes(
          routeOrigin,
          {lat: destination.lat, lng: destination.lng},
          travelMode,
          viaStops,
          abortCtrl.signal
        );
        if (!active) return;
        computedRouteSignatureRef.current = sig;
        setRoutes(res.routes);
        setSuggestedViaPlaces(res.suggestedViaPlaces);
        setRoutesFromCache(res.fromCache);
        setSelectedRouteId((prev) =>
          res.routes.some((r) => r.id === prev) ? prev : (res.routes[0]?.id ?? null)
        );
      } catch {
        // Aborted
      } finally {
        if (active && !isSilentNavReroute) setIsRouting(false);
      }
    }

    void compute();
    return () => {
      active = false;
      abortCtrl.abort();
    };
  }, [
    destination?.id,
    destination?.lat,
    destination?.lng,
    travelMode,
    viaStops,
    Math.round(routeOrigin.lat * 800),
    Math.round(routeOrigin.lng * 800),
  ]);

  const handleSelectPlace = useCallback((place: PlaceResult) => {
    void savePlaceToOfflineDb(place);
    setLockedOrigin(latestViewportCenterRef.current);
    setSearchQuery(place.name);
    setDestination(place);
    setViaStops([]);
    setHighlightedStep(null);
    setInspectedPoint(null);
    setIsNavigationActive(false);
    setIsRouteDrawerOpen(true);
    setFollowGps(false);
  }, []);

  const handleClearDestination = useCallback(() => {
    setDestination(null);
    setViaStops([]);
    setSuggestedViaPlaces([]);
    setRoutes([]);
    setSelectedRouteId(null);
    setHighlightedStep(null);
    setInspectedPoint(null);
    setIsNavigationActive(false);
    setIsRouteDrawerOpen(true);
    void clearLiveNavNotification();
  }, []);

  const handleMapTap = useCallback(
    async (coord: LatLng) => {
      if (destination) return;
      setLockedOrigin(latestViewportCenterRef.current);
      const place = await reverseGeocodePlace(coord);
      setSearchQuery(place.name);
      setDestination(place);
      setViaStops([]);
      setHighlightedStep(null);
      setInspectedPoint(null);
      setIsNavigationActive(false);
      setIsRouteDrawerOpen(true);
      setFollowGps(false);
    },
    [destination]
  );

  const handleSelectRouteAtPoint = useCallback(
    (routeId: string, coord: LatLng) => {
      setSelectedRouteId(routeId);
      setHighlightedStep(null);
      const targetRoute = routes.find((r) => r.id === routeId);
      if (targetRoute) {
        setInspectedPoint(measurePointAlongRoute(targetRoute, coord));
      }
    },
    [routes]
  );

  const handleRecenterGps = useCallback(() => {
    if (userLocation) {
      setFollowGps(true);
      latestViewportCenterRef.current = userLocation;
      setMapCenter(userLocation);
      return;
    }
    if ('geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const coords = {lat: pos.coords.latitude, lng: pos.coords.longitude};
          setUserLocation(coords);
          setAccuracyMeters(pos.coords.accuracy);
          latestViewportCenterRef.current = coords;
          setMapCenter(coords);
          setLockedOrigin(coords);
          setFollowGps(true);
          setGpsNotice(null);
        },
        () => {
          setGpsNotice('Enable GPS in browser settings to track live location');
        },
        {enableHighAccuracy: true, timeout: 8000}
      );
    }
  }, [userLocation]);

  const handleToggleSavePlace = useCallback(
    async (place: PlaceResult) => {
      const nextSaved = await toggleSavedPlace(place);
      if (destination && destination.id === place.id) {
        setDestination({...destination, saved: nextSaved});
      }
    },
    [destination]
  );

  const handleMapCenterChange = useCallback((c: LatLng, zoom?: number) => {
    latestViewportCenterRef.current = c;
    if (typeof zoom === 'number') {
      latestViewportZoomRef.current = zoom;
    }
  }, []);

  const handleUserPanStart = useCallback(() => {
    setFollowGps(false);
  }, []);

  const activeRoute = routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null;
  const activeRouteRef = useRef<RouteAlternative | null>(activeRoute);
  activeRouteRef.current = activeRoute;

  // Listen to Stop Nav button clicks from OS notification shade
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      if (event.data && (event.data as {type?: string}).type === 'WAYFINDER_STOP_NAV') {
        setIsNavigationActive(false);
        setIsRouteDrawerOpen(true);
        setFollowGps(false);
        void clearLiveNavNotification();
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
  }, []);

  // Push live speed + next-turn notification updates smoothly while navigating (and force push when switching to another app)
  useEffect(() => {
    if (!isNavigationActive || !activeRoute || !destination || !notifEnabled) {
      void clearLiveNavNotification();
      return;
    }
    if (notifPermission !== 'granted') return;

    const progress = computeLiveNavigationProgress(activeRoute, userLocation);
    void pushLiveNavNotification({
      speedKmh: liveSpeedKmh,
      distanceToTurnMeters: progress.distanceToTurnMeters,
      turnTypeLabel: progress.turnTypeLabel,
      roadName: progress.nextStep.roadName || progress.nextStep.instruction,
      remainingMeters: progress.remainingMeters,
      remainingSeconds: progress.remainingSeconds,
      destinationName: destination.name,
    });
  }, [
    isNavigationActive,
    activeRoute,
    destination,
    userLocation,
    liveSpeedKmh,
    notifEnabled,
    notifPermission,
  ]);

  useEffect(() => {
    const onVisibilityPush = () => {
      if (
        document.visibilityState === 'hidden' &&
        isNavActiveRef.current &&
        activeRouteRef.current &&
        destinationRef.current &&
        notifEnabledRef.current &&
        getNotificationPermissionState() === 'granted'
      ) {
        const prog = computeLiveNavigationProgress(
          activeRouteRef.current,
          userLocationRef.current
        );
        void pushLiveNavNotification({
          speedKmh: liveSpeedRef.current,
          distanceToTurnMeters: prog.distanceToTurnMeters,
          turnTypeLabel: prog.turnTypeLabel,
          roadName: prog.nextStep.roadName || prog.nextStep.instruction,
          remainingMeters: prog.remainingMeters,
          remainingSeconds: prog.remainingSeconds,
          destinationName: destinationRef.current.name,
          force: true,
        });
      }
    };
    document.addEventListener('visibilitychange', onVisibilityPush);
    return () => document.removeEventListener('visibilitychange', onVisibilityPush);
  }, []);

  const handleToggleNotifications = useCallback(async () => {
    if (notifPermission !== 'granted') {
      const nextPerm = await requestNavNotificationPermission();
      setNotifPermission(nextPerm);
      if (nextPerm === 'granted') {
        setNotifEnabled(true);
        try {
          localStorage.setItem('wayfinder_live_notif_enabled', 'true');
        } catch {}
        if (activeRouteRef.current && destinationRef.current) {
          const prog = computeLiveNavigationProgress(
            activeRouteRef.current,
            userLocationRef.current
          );
          void pushLiveNavNotification({
            speedKmh: liveSpeedRef.current,
            distanceToTurnMeters: prog.distanceToTurnMeters,
            turnTypeLabel: prog.turnTypeLabel,
            roadName: prog.nextStep.roadName || prog.nextStep.instruction,
            remainingMeters: prog.remainingMeters,
            remainingSeconds: prog.remainingSeconds,
            destinationName: destinationRef.current.name,
            force: true,
          });
        }
      }
      return;
    }

    const next = !notifEnabled;
    setNotifEnabled(next);
    try {
      localStorage.setItem('wayfinder_live_notif_enabled', next ? 'true' : 'false');
    } catch {}

    if (!next) {
      void clearLiveNavNotification();
    } else if (activeRouteRef.current && destinationRef.current) {
      const prog = computeLiveNavigationProgress(
        activeRouteRef.current,
        userLocationRef.current
      );
      void pushLiveNavNotification({
        speedKmh: liveSpeedRef.current,
        distanceToTurnMeters: prog.distanceToTurnMeters,
        turnTypeLabel: prog.turnTypeLabel,
        roadName: prog.nextStep.roadName || prog.nextStep.instruction,
        remainingMeters: prog.remainingMeters,
        remainingSeconds: prog.remainingSeconds,
        destinationName: destinationRef.current.name,
        force: true,
      });
    }
  }, [notifEnabled, notifPermission]);

  return (
    <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-slate-50">
      {/* Top Search Bar */}
      <TopSearchBar
        query={searchQuery}
        onQueryChange={setSearchQuery}
        userLocation={userLocation}
        selectedDestination={destination}
        onSelectPlace={handleSelectPlace}
        onClearDestination={handleClearDestination}
        onOpenOfflineManager={() => {
          const cur = destination
            ? {lat: destination.lat, lng: destination.lng}
            : latestViewportCenterRef.current;
          setOfflineTargetCenter(cur);
          setOfflineTargetLabel(destination ? destination.name : 'Current Map Area');
          setIsOfflineModalOpen(true);
        }}
        isOnline={isOnline}
        cachedTileCount={cachedTileCount}
        onToggleSavePlace={handleToggleSavePlace}
      />

      {/* Interactive High-Speed Map Below */}
      <main className="relative flex-1 min-h-0 w-full">
        <MapCanvas
          center={mapCenter}
          targetZoom={targetZoom}
          viewTrigger={viewTrigger}
          mapStyle={mapStyle}
          userLocation={userLocation}
          accuracyMeters={accuracyMeters}
          origin={routeOrigin}
          viaStops={viaStops}
          destination={destination}
          routes={routes}
          selectedRouteId={selectedRouteId}
          highlightedStep={highlightedStep}
          inspectedPoint={inspectedPoint}
          followGps={followGps}
          isNavigationActive={isNavigationActive}
          onSelectRouteAtPoint={handleSelectRouteAtPoint}
          onMapTap={handleMapTap}
          onMapCenterChange={handleMapCenterChange}
          onUserPanStart={handleUserPanStart}
        />

        {/* Offline Connectivity Indicator */}
        <AnimatePresence>
          {!isOnline && (
            <motion.div
              initial={{opacity: 0, y: -8}}
              animate={{opacity: 1, y: 0}}
              exit={{opacity: 0, y: -8}}
              className="fixed top-[72px] left-1/2 -translate-x-1/2 z-[940] flex items-center gap-2 rounded-xl bg-gradient-to-r from-amber-600 to-orange-600 px-3.5 py-2 text-xs font-bold text-white shadow-lg whitespace-nowrap"
            >
              <WifiOff className="h-3.5 w-3.5 shrink-0" />
              <span>Offline Mode · Using cached maps & routes</span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Quiet GPS Hint when permission denied */}
        {gpsNotice && isOnline && !isNavigationActive && !inspectedPoint && (
          <div className="fixed top-[72px] left-1/2 -translate-x-1/2 z-[930] rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-medium text-white shadow-md whitespace-nowrap">
            {gpsNotice}
          </div>
        )}

        {/* Top Nav HUD: Active Route + Tapped Route Point Distance */}
        <AnimatePresence>
          {activeRoute && (isNavigationActive || inspectedPoint) && (
            <NavigationHUD
              route={activeRoute}
              userLocation={userLocation}
              inspectedPoint={inspectedPoint}
              isNavigationActive={isNavigationActive}
              notifPermission={notifPermission}
              notifEnabled={notifEnabled}
              onToggleNotifications={() => void handleToggleNotifications()}
              onClearInspectedPoint={() => setInspectedPoint(null)}
              onStopNavigation={() => {
                setIsNavigationActive(false);
                setIsRouteDrawerOpen(true);
                setFollowGps(false);
                void clearLiveNavNotification();
              }}
            />
          )}
        </AnimatePresence>

        {/* Colorful Map Style Picker + Live GPS Recenter Stack */}
        <div
          className={`fixed right-3.5 z-[880] flex flex-col items-end gap-2.5 transition-[bottom] duration-150 ${
            destination && isRouteDrawerOpen
              ? 'bottom-[50dvh] lg:bottom-6'
              : activeRoute && isNavigationActive && !isRouteDrawerOpen
              ? 'bottom-[96px]'
              : 'bottom-6'
          }`}
        >
          <AnimatePresence>
            {showLayerPicker && (
              <motion.div
                initial={{opacity: 0, scale: 0.94, y: 6}}
                animate={{opacity: 1, scale: 1, y: 0}}
                exit={{opacity: 0, scale: 0.94, y: 6}}
                transition={{duration: 0.14, ease: [0.16, 1, 0.3, 1]}}
                className="rounded-2xl border border-indigo-100 bg-white p-2 shadow-xl grid grid-cols-2 gap-1.5 w-[212px]"
              >
                {MAP_STYLE_OPTIONS.map((opt) => {
                  const active = mapStyle === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setMapStyle(opt.id);
                        setShowLayerPicker(false);
                      }}
                      className={`min-h-[44px] flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs font-bold transition ${
                        active
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'bg-slate-50 text-slate-800 hover:bg-indigo-50'
                      }`}
                    >
                      <span
                        className={`h-5 w-5 shrink-0 rounded-md bg-gradient-to-br ${opt.swatch} border border-white/80 shadow-xs`}
                      />
                      <span className="truncate">{opt.label}</span>
                    </button>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>

          <button
            type="button"
            onClick={() => setShowLayerPicker((v) => !v)}
            className={`flex h-12 w-12 items-center justify-center rounded-2xl border shadow-lg transition-transform active:scale-95 ${
              showLayerPicker
                ? 'bg-gradient-to-br from-indigo-600 to-teal-600 border-indigo-500 text-white'
                : 'bg-white border-indigo-100 text-indigo-700 hover:bg-indigo-50'
            }`}
            title="Switch map colors & view style"
            aria-label="Switch map view style"
          >
            <Layers className="h-5 w-5" />
          </button>

          <button
            type="button"
            onClick={handleRecenterGps}
            className={`flex h-12 w-12 items-center justify-center rounded-2xl border shadow-lg transition-transform active:scale-95 ${
              followGps
                ? 'bg-gradient-to-br from-blue-600 to-indigo-600 border-blue-500 text-white shadow-blue-600/30'
                : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50'
            }`}
            title="Center on my live location"
            aria-label="Center on my live location"
          >
            <LocateFixed className="h-5 w-5" />
          </button>
        </div>

        {/* Bottom Cockpit during Active Navigation OR Drawer Toggle Pill when minimized */}
        <AnimatePresence>
          {destination && !isRouteDrawerOpen && isNavigationActive && activeRoute ? (
            <BottomNavCockpit
              key="bottom-nav-cockpit"
              route={activeRoute}
              userLocation={userLocation}
              speedKmh={liveSpeedKmh}
              onOpenRoutesDrawer={() => setIsRouteDrawerOpen(true)}
            />
          ) : (
            destination &&
            !isRouteDrawerOpen && (
              <motion.button
                key="routes-drawer-pill"
                type="button"
                initial={{opacity: 0, y: 18, scale: 0.95}}
                animate={{opacity: 1, y: 0, scale: 1}}
                exit={{opacity: 0, y: 18, scale: 0.95}}
                transition={{duration: 0.2, ease: [0.16, 1, 0.3, 1]}}
                onClick={() => setIsRouteDrawerOpen(true)}
                className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[890] min-h-[46px] inline-flex items-center gap-2 rounded-2xl bg-gradient-to-r from-indigo-700 via-blue-700 to-teal-600 px-5 py-2.5 text-xs font-bold text-white shadow-xl shadow-indigo-950/30 border border-white/25 hover:brightness-110 active:scale-[0.98] transition whitespace-nowrap"
                aria-label="Open routes and shortcuts drawer"
              >
                <ChevronUp className="h-4 w-4 text-amber-300 shrink-0" />
                <span className="font-display tracking-wide">Routes & Details</span>
              </motion.button>
            )
          )}
        </AnimatePresence>

        {/* Route & Shortcut Panel */}
        <AnimatePresence>
          {destination && isRouteDrawerOpen && (
            <RoutePanel
              destination={destination}
              userLocation={userLocation}
              routes={routes}
              selectedRouteId={selectedRouteId}
              travelMode={travelMode}
              viaStops={viaStops}
              suggestedViaPlaces={suggestedViaPlaces}
              isRouting={isRouting}
              routesFromCache={routesFromCache}
              isNavigationActive={isNavigationActive}
              isOnline={isOnline}
              onSelectRoute={(id) => {
                setSelectedRouteId(id);
                setHighlightedStep(null);
                setInspectedPoint(null);
              }}
              onChangeTravelMode={(m) => {
                setTravelMode(m);
                setInspectedPoint(null);
              }}
              onSelectStep={(step) => {
                setFollowGps(false);
                setHighlightedStep(step);
              }}
              onAddViaStop={(place) => {
                setInspectedPoint(null);
                setViaStops((prev) =>
                  prev.some((p) => p.id === place.id) ? prev : [...prev, place]
                );
              }}
              onRemoveViaStop={(placeId) => {
                setInspectedPoint(null);
                setViaStops((prev) => prev.filter((p) => p.id !== placeId));
              }}
              onToggleSaveDestination={() => void handleToggleSavePlace(destination)}
              onStartNavigation={() => {
                setFollowGps(false);
                setIsNavigationActive(true);
                setIsRouteDrawerOpen(false);
                if (notifEnabledRef.current) {
                  void requestNavNotificationPermission().then((perm) => {
                    setNotifPermission(perm);
                    if (perm === 'granted' && activeRoute && destination) {
                      const prog = computeLiveNavigationProgress(activeRoute, userLocation);
                      void pushLiveNavNotification({
                        speedKmh: liveSpeedRef.current,
                        distanceToTurnMeters: prog.distanceToTurnMeters,
                        turnTypeLabel: prog.turnTypeLabel,
                        roadName: prog.nextStep.roadName || prog.nextStep.instruction,
                        remainingMeters: prog.remainingMeters,
                        remainingSeconds: prog.remainingSeconds,
                        destinationName: destination.name,
                        force: true,
                      });
                    }
                  });
                }
              }}
              onCacheDestinationArea={() => {
                setOfflineTargetCenter({lat: destination.lat, lng: destination.lng});
                setOfflineTargetLabel(destination.name);
                setIsOfflineModalOpen(true);
              }}
              onMinimize={() => setIsRouteDrawerOpen(false)}
              onClose={handleClearDestination}
            />
          )}
        </AnimatePresence>
      </main>

      {/* Offline Map Area Downloader & Cache Manager */}
      <AnimatePresence>
        {isOfflineModalOpen && (
          <OfflineManagerModal
            isOpen={isOfflineModalOpen}
            onClose={() => setIsOfflineModalOpen(false)}
            currentMapCenter={offlineTargetCenter}
            regionLabel={offlineTargetLabel}
            isOnline={isOnline}
            onJumpToRegion={(c) => {
              setFollowGps(false);
              setDestination(null);
              latestViewportCenterRef.current = c;
              setMapCenter(c);
              setLockedOrigin(c);
              setTargetZoom(13);
              setViewTrigger((v) => v + 1);
            }}
            onStatsUpdated={setCachedTileCount}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
