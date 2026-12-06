import {useCallback, useEffect, useRef, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {ChevronUp, Layers, LocateFixed, WifiOff} from 'lucide-react';
import {MapCanvas} from './components/MapCanvas';
import {NavigationHUD} from './components/NavigationHUD';
import {OfflineManagerModal} from './components/OfflineManagerModal';
import {RoutePanel} from './components/RoutePanel';
import {TopSearchBar} from './components/TopSearchBar';
import {useOnlineStatus} from './hooks/useOnlineStatus';
import {savePlaceToOfflineDb, toggleSavedPlace} from './services/offlineDb';
import {calculateFreeOsmRoutes, measurePointAlongRoute} from './services/osmRouting';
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
const MADHYA_PRADESH_CENTER: LatLng = {lat: 23.4733, lng: 77.9479};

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

function loadInitialCenter(): LatLng {
  try {
    const raw = localStorage.getItem(LAST_LOC_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as LatLng;
      if (typeof parsed.lat === 'number' && typeof parsed.lng === 'number' && isInsideIndia(parsed)) {
        return parsed;
      }
    }
  } catch {
    // Ignore storage parse error
  }
  return MADHYA_PRADESH_CENTER;
}

export default function App() {
  const isOnline = useOnlineStatus();

  const [mapCenter, setMapCenter] = useState<LatLng>(loadInitialCenter);
  const latestViewportCenterRef = useRef<LatLng>(mapCenter);
  const [targetZoom, setTargetZoom] = useState<number>(7);
  const [viewTrigger, setViewTrigger] = useState<number>(0);
  const [mapStyle, setMapStyle] = useState<MapThemeStyle>('vibrant');
  const [showLayerPicker, setShowLayerPicker] = useState(false);

  const [userLocation, setUserLocation] = useState<LatLng | null>(null);
  const [accuracyMeters, setAccuracyMeters] = useState<number | null>(null);
  const [gpsNotice, setGpsNotice] = useState<string | null>(null);
  const [followGps, setFollowGps] = useState<boolean>(false);
  const hasCenteredInitialGpsRef = useRef(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [destination, setDestination] = useState<PlaceResult | null>(null);
  const [lockedOrigin, setLockedOrigin] = useState<LatLng>(loadInitialCenter);
  const [viaStops, setViaStops] = useState<PlaceResult[]>([]);
  const [suggestedViaPlaces, setSuggestedViaPlaces] = useState<PlaceResult[]>([]);
  const [travelMode, setTravelMode] = useState<TravelMode>('driving');
  const [routes, setRoutes] = useState<RouteAlternative[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [isRouting, setIsRouting] = useState(false);
  const [routesFromCache, setRoutesFromCache] = useState(false);
  const [highlightedStep, setHighlightedStep] = useState<RouteStep | null>(null);
  const [inspectedPoint, setInspectedPoint] = useState<InspectedRoutePoint | null>(null);
  const [isNavigationActive, setIsNavigationActive] = useState(false);
  const [isRouteDrawerOpen, setIsRouteDrawerOpen] = useState(true);

  const [isOfflineModalOpen, setIsOfflineModalOpen] = useState(false);
  const [offlineTargetCenter, setOfflineTargetCenter] = useState<LatLng>(loadInitialCenter);
  const [offlineTargetLabel, setOfflineTargetLabel] = useState('Current Map Area');
  const [cachedTileCount, setCachedTileCount] = useState(0);

  useEffect(() => {
    void getOfflineTileStats().then((stats) => setCachedTileCount(stats.tileCount));
    void import('./services/satnaOfflinePack').then((m) => m.loadSatnaRegionPack());
  }, []);

  useEffect(() => {
    if (!('geolocation' in navigator)) {
      setGpsNotice('GPS unavailable — routing from map center');
      return;
    }

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const coords: LatLng = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
        };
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
            setMapCenter(coords);
            setLockedOrigin(coords);
            setTargetZoom(14);
            setViewTrigger((v) => v + 1);
          }
        }
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGpsNotice('Location permission off — tap GPS button or route from map center');
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 10000,
        timeout: 12000,
      }
    );

    return () => navigator.geolocation.clearWatch(watchId);
  }, []);

  const routeOrigin = userLocation ?? lockedOrigin;

  useEffect(() => {
    if (!destination) {
      setRoutes([]);
      setSuggestedViaPlaces([]);
      setSelectedRouteId(null);
      setHighlightedStep(null);
      setInspectedPoint(null);
      setIsNavigationActive(false);
      setIsRouteDrawerOpen(true);
      return;
    }

    let active = true;
    const abortCtrl = new AbortController();

    async function compute() {
      if (!destination) return;
      setIsRouting(true);
      try {
        const res = await calculateFreeOsmRoutes(
          routeOrigin,
          {lat: destination.lat, lng: destination.lng},
          travelMode,
          viaStops,
          abortCtrl.signal
        );
        if (!active) return;
        setRoutes(res.routes);
        setSuggestedViaPlaces(res.suggestedViaPlaces);
        setRoutesFromCache(res.fromCache);
        setSelectedRouteId((prev) =>
          res.routes.some((r) => r.id === prev) ? prev : (res.routes[0]?.id ?? null)
        );
      } catch {
        // Aborted
      } finally {
        if (active) setIsRouting(false);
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

  const handleMapCenterChange = useCallback((c: LatLng) => {
    latestViewportCenterRef.current = c;
  }, []);

  const handleUserPanStart = useCallback(() => {
    setFollowGps(false);
  }, []);

  const activeRoute = routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null;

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
              onClearInspectedPoint={() => setInspectedPoint(null)}
              onStopNavigation={() => {
                setIsNavigationActive(false);
                setIsRouteDrawerOpen(true);
                setFollowGps(false);
              }}
            />
          )}
        </AnimatePresence>

        {/* Colorful Map Style Picker + Live GPS Recenter Stack */}
        <div
          className={`fixed right-3.5 z-[880] flex flex-col items-end gap-2.5 transition-[bottom] duration-150 ${
            destination && isRouteDrawerOpen ? 'bottom-[50dvh] lg:bottom-6' : 'bottom-6'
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

        {/* Bottom Drawer Toggle Icon when RoutePanel is minimized/hidden */}
        <AnimatePresence>
          {destination && !isRouteDrawerOpen && (
            <motion.button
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
