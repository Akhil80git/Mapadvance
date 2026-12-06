import {useCallback, useEffect, useRef, useState} from 'react';
import {LocateFixed, WifiOff} from 'lucide-react';
import {MapCanvas} from './components/MapCanvas';
import {NavigationHUD} from './components/NavigationHUD';
import {OfflineManagerModal} from './components/OfflineManagerModal';
import {RoutePanel} from './components/RoutePanel';
import {TopSearchBar} from './components/TopSearchBar';
import {useOnlineStatus} from './hooks/useOnlineStatus';
import {savePlaceToOfflineDb, toggleSavedPlace} from './services/offlineDb';
import {calculateFreeOsmRoutes} from './services/osmRouting';
import {reverseGeocodePlace} from './services/osmSearch';
import {getOfflineTileStats} from './services/tileCacher';
import {LatLng, PlaceResult, RouteAlternative, RouteStep, TravelMode} from './types/maps';

const LAST_LOC_STORAGE_KEY = 'wayfinder_last_gps_v1';
const MADHYA_PRADESH_CENTER: LatLng = {lat: 23.4733, lng: 77.9479};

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
  const [targetZoom, setTargetZoom] = useState<number>(7);
  const [viewTrigger, setViewTrigger] = useState<number>(0);
  const [userLocation, setUserLocation] = useState<LatLng | null>(null);
  const [accuracyMeters, setAccuracyMeters] = useState<number | null>(null);
  const [gpsNotice, setGpsNotice] = useState<string | null>(null);
  const [followGps, setFollowGps] = useState<boolean>(false);
  const hasCenteredInitialGpsRef = useRef(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [destination, setDestination] = useState<PlaceResult | null>(null);
  const [viaStops, setViaStops] = useState<PlaceResult[]>([]);
  const [suggestedViaPlaces, setSuggestedViaPlaces] = useState<PlaceResult[]>([]);
  const [travelMode, setTravelMode] = useState<TravelMode>('driving');
  const [routes, setRoutes] = useState<RouteAlternative[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [isRouting, setIsRouting] = useState(false);
  const [routesFromCache, setRoutesFromCache] = useState(false);
  const [highlightedStep, setHighlightedStep] = useState<RouteStep | null>(null);
  const [isNavigationActive, setIsNavigationActive] = useState(false);

  const [isOfflineModalOpen, setIsOfflineModalOpen] = useState(false);
  const [offlineTargetCenter, setOfflineTargetCenter] = useState<LatLng>(loadInitialCenter);
  const [offlineTargetLabel, setOfflineTargetLabel] = useState('Current Map Area');
  const [cachedTileCount, setCachedTileCount] = useState(0);

  // Load initial offline tile stats
  useEffect(() => {
    void getOfflineTileStats().then((stats) => setCachedTileCount(stats.tileCount));
  }, []);

  // Watch live GPS position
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
            setMapCenter(coords);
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

  const routeOrigin = userLocation ?? mapCenter;

  // Compute routes whenever destination, origin, viaStops, or travelMode changes
  useEffect(() => {
    if (!destination) {
      setRoutes([]);
      setSuggestedViaPlaces([]);
      setSelectedRouteId(null);
      setHighlightedStep(null);
      setIsNavigationActive(false);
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
    // Re-route only when origin moves > ~120m to avoid excessive API churn
    Math.round(routeOrigin.lat * 800),
    Math.round(routeOrigin.lng * 800),
  ]);

  const handleSelectPlace = useCallback((place: PlaceResult) => {
    void savePlaceToOfflineDb(place);
    setSearchQuery(place.name);
    setDestination(place);
    setViaStops([]);
    setHighlightedStep(null);
    setFollowGps(false);
  }, []);

  const handleClearDestination = useCallback(() => {
    setDestination(null);
    setViaStops([]);
    setSuggestedViaPlaces([]);
    setRoutes([]);
    setSelectedRouteId(null);
    setHighlightedStep(null);
    setIsNavigationActive(false);
  }, []);

  const handleMapTap = useCallback(async (coord: LatLng) => {
    const place = await reverseGeocodePlace(coord);
    setSearchQuery(place.name);
    setDestination(place);
    setViaStops([]);
    setHighlightedStep(null);
    setFollowGps(false);
  }, []);

  const handleRecenterGps = useCallback(() => {
    if (userLocation) {
      setFollowGps(true);
      setMapCenter(userLocation);
      return;
    }
    if ('geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const coords = {lat: pos.coords.latitude, lng: pos.coords.longitude};
          setUserLocation(coords);
          setAccuracyMeters(pos.coords.accuracy);
          setMapCenter(coords);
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
          setOfflineTargetCenter(destination ? {lat: destination.lat, lng: destination.lng} : mapCenter);
          setOfflineTargetLabel(destination ? destination.name : 'Current Map Area');
          setIsOfflineModalOpen(true);
        }}
        isOnline={isOnline}
        cachedTileCount={cachedTileCount}
        onToggleSavePlace={handleToggleSavePlace}
      />

      {/* Interactive Map Below */}
      <main className="relative flex-1 min-h-0 w-full">
        <MapCanvas
          center={mapCenter}
          targetZoom={targetZoom}
          viewTrigger={viewTrigger}
          userLocation={userLocation}
          accuracyMeters={accuracyMeters}
          origin={routeOrigin}
          viaStops={viaStops}
          destination={destination}
          routes={routes}
          selectedRouteId={selectedRouteId}
          highlightedStep={highlightedStep}
          followGps={followGps}
          isNavigationActive={isNavigationActive}
          onSelectRoute={(id) => {
            setSelectedRouteId(id);
            setHighlightedStep(null);
          }}
          onMapTap={handleMapTap}
          onMapCenterChange={(c) => setMapCenter(c)}
          onUserPanStart={() => setFollowGps(false)}
        />

        {/* Offline Connectivity Indicator */}
        {!isOnline && (
          <div className="fixed top-[70px] left-1/2 -translate-x-1/2 z-[940] flex items-center gap-2 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white shadow-lg whitespace-nowrap">
            <WifiOff className="h-3.5 w-3.5 shrink-0" />
            <span>Offline Mode · Using cached maps & routes</span>
          </div>
        )}

        {/* Quiet GPS Hint when permission denied */}
        {gpsNotice && isOnline && !isNavigationActive && (
          <div className="fixed top-[70px] left-1/2 -translate-x-1/2 z-[930] rounded-xl bg-slate-900/90 backdrop-blur-sm px-3.5 py-2 text-xs font-medium text-white shadow-md whitespace-nowrap">
            {gpsNotice}
          </div>
        )}

        {/* Active Live Turn-by-Turn HUD */}
        {isNavigationActive && activeRoute && (
          <NavigationHUD
            route={activeRoute}
            userLocation={userLocation}
            onStopNavigation={() => {
              setIsNavigationActive(false);
              setFollowGps(false);
            }}
          />
        )}

        {/* Floating GPS Recenter */}
        <button
          type="button"
          onClick={handleRecenterGps}
          className={`fixed right-3.5 z-[880] flex h-12 w-12 items-center justify-center rounded-2xl border shadow-lg transition-all active:scale-95 ${
            destination && !isNavigationActive ? 'bottom-[50dvh] lg:bottom-6' : 'bottom-6'
          } ${
            followGps
              ? 'bg-blue-700 border-blue-700 text-white'
              : 'bg-white/95 border-slate-200 text-slate-800 hover:bg-white'
          }`}
          title="Center on my live location"
          aria-label="Center on my live location"
        >
          <LocateFixed className="h-5 w-5" />
        </button>

        {/* Route & Shortcut Panel (hidden once Start Route is active so full route shows cleanly) */}
        {destination && !isNavigationActive && (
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
            }}
            onChangeTravelMode={setTravelMode}
            onSelectStep={(step) => {
              setFollowGps(false);
              setHighlightedStep(step);
            }}
            onAddViaStop={(place) => {
              setViaStops((prev) =>
                prev.some((p) => p.id === place.id) ? prev : [...prev, place]
              );
            }}
            onRemoveViaStop={(placeId) => {
              setViaStops((prev) => prev.filter((p) => p.id !== placeId));
            }}
            onToggleSaveDestination={() => void handleToggleSavePlace(destination)}
            onStartNavigation={() => {
              setFollowGps(false);
              setIsNavigationActive(true);
            }}
            onCacheDestinationArea={() => {
              setOfflineTargetCenter({lat: destination.lat, lng: destination.lng});
              setOfflineTargetLabel(destination.name);
              setIsOfflineModalOpen(true);
            }}
            onClose={handleClearDestination}
          />
        )}
      </main>

      {/* Offline Map Area Downloader & Cache Manager */}
      <OfflineManagerModal
        isOpen={isOfflineModalOpen}
        onClose={() => setIsOfflineModalOpen(false)}
        currentMapCenter={offlineTargetCenter}
        regionLabel={offlineTargetLabel}
        isOnline={isOnline}
        onJumpToRegion={(c) => {
          setFollowGps(false);
          setDestination(null);
          setMapCenter(c);
          setTargetZoom(13);
          setViewTrigger((v) => v + 1);
        }}
        onStatsUpdated={setCachedTileCount}
      />
    </div>
  );
}
