import React, {useEffect, useState} from 'react';
import {motion} from 'motion/react';
import {
  ArrowUp,
  Bike,
  Bookmark,
  Car,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  CornerUpRight,
  Footprints,
  GitBranch,
  HardDriveDownload,
  Loader2,
  MapPin,
  Navigation,
  Plus,
  RotateCw,
  Route,
  Sparkles,
  X,
} from 'lucide-react';
import {LatLng, PlaceResult, RouteAlternative, RouteStep, TravelMode} from '../types/maps';
import {searchOfflinePlaces} from '../services/offlineDb';
import {fetchOnlineSuggestions} from '../services/osmSearch';
import {formatDistance, formatDuration} from '../services/osmRouting';

interface RoutePanelProps {
  destination: PlaceResult;
  userLocation: LatLng | null;
  routes: RouteAlternative[];
  selectedRouteId: string | null;
  travelMode: TravelMode;
  viaStops: PlaceResult[];
  suggestedViaPlaces: PlaceResult[];
  isRouting: boolean;
  routesFromCache: boolean;
  isNavigationActive: boolean;
  isOnline: boolean;
  onSelectRoute: (routeId: string) => void;
  onChangeTravelMode: (mode: TravelMode) => void;
  onSelectStep: (step: RouteStep) => void;
  onAddViaStop: (place: PlaceResult) => void;
  onRemoveViaStop: (placeId: string) => void;
  onToggleSaveDestination: () => void;
  onStartNavigation: () => void;
  onCacheDestinationArea: () => void;
  onMinimize: () => void;
  onClose: () => void;
}

function renderManeuverIcon(type: string, modifier?: string) {
  const m = modifier?.toLowerCase() ?? '';
  if (type === 'arrive') return <MapPin className="h-4 w-4 text-rose-600 shrink-0" />;
  if (type === 'roundabout' || type === 'rotary') {
    return <RotateCw className="h-4 w-4 text-indigo-600 shrink-0" />;
  }
  if (m.includes('left')) return <CornerUpLeft className="h-4 w-4 text-emerald-700 shrink-0" />;
  if (m.includes('right')) return <CornerUpRight className="h-4 w-4 text-blue-700 shrink-0" />;
  return <ArrowUp className="h-4 w-4 text-slate-700 shrink-0" />;
}

export const RoutePanel: React.FC<RoutePanelProps> = ({
  destination,
  userLocation,
  routes,
  selectedRouteId,
  travelMode,
  viaStops,
  suggestedViaPlaces,
  isRouting,
  routesFromCache,
  isNavigationActive,
  isOnline,
  onSelectRoute,
  onChangeTravelMode,
  onSelectStep,
  onAddViaStop,
  onRemoveViaStop,
  onToggleSaveDestination,
  onStartNavigation,
  onCacheDestinationArea,
  onMinimize,
  onClose,
}) => {
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [showSteps, setShowSteps] = useState(true);
  const [showViaPicker, setShowViaPicker] = useState(false);
  const [viaQuery, setViaQuery] = useState('');
  const [viaSuggestions, setViaSuggestions] = useState<PlaceResult[]>([]);

  useEffect(() => {
    if (!showViaPicker) return;
    let active = true;
    const ctrl = new AbortController();

    async function loadVia() {
      const local = await searchOfflinePlaces(viaQuery, userLocation ?? destination);
      if (active) setViaSuggestions(local);

      if (viaQuery.trim().length >= 2 && isOnline) {
        try {
          const online = await fetchOnlineSuggestions(
            viaQuery,
            userLocation ?? destination,
            ctrl.signal
          );
          if (active && online.length > 0) {
            const seen = new Set<string>();
            const merged: PlaceResult[] = [];
            for (const item of [...local.slice(0, 2), ...online]) {
              const key = `${item.name.toLowerCase()}|${item.lat.toFixed(3)}`;
              if (!seen.has(key)) {
                seen.add(key);
                merged.push(item);
              }
            }
            setViaSuggestions(merged.slice(0, 6));
          }
        } catch {
          // Offline fallback
        }
      }
    }

    const t = setTimeout(() => void loadVia(), viaQuery.trim().length >= 2 ? 180 : 0);
    return () => {
      active = false;
      clearTimeout(t);
      ctrl.abort();
    };
  }, [viaQuery, showViaPicker, userLocation, destination, isOnline]);

  const activeRoute = routes.find((r) => r.id === selectedRouteId) ?? routes[0] ?? null;

  const availableQuickCorridors = suggestedViaPlaces.filter(
    (p) => !viaStops.some((v) => v.id === p.id || v.name.toLowerCase() === p.name.toLowerCase())
  );

  return (
    <motion.aside
      initial={{opacity: 0, y: 20}}
      animate={{opacity: 1, y: 0}}
      exit={{opacity: 0, y: 20}}
      transition={{duration: 0.18, ease: [0.16, 1, 0.3, 1]}}
      className={`fixed z-[900] left-0 right-0 bottom-0 lg:left-4 lg:right-auto lg:top-[78px] lg:bottom-4 lg:w-[416px] flex flex-col bg-white border-t lg:border border-indigo-100 rounded-t-3xl lg:rounded-2xl shadow-xl overflow-hidden transition-[height,max-height] duration-150 ${
        mobileExpanded ? 'h-[82dvh] lg:h-auto' : 'max-h-[48dvh] lg:max-h-none'
      }`}
    >
      {/* Top gradient border strip */}
      <div className="hidden lg:block h-1 w-full bg-gradient-to-r from-indigo-600 via-teal-500 to-amber-500 shrink-0" />

      {/* Mobile Drag/Expand Handle */}
      <button
        type="button"
        onClick={() => setMobileExpanded((prev) => !prev)}
        className="lg:hidden flex w-full flex-col items-center pt-2.5 pb-1.5"
        aria-label={mobileExpanded ? 'Collapse route details' : 'Expand route details'}
      >
        <span className="h-1.5 w-11 rounded-full bg-gradient-to-r from-indigo-400 to-teal-400" />
      </button>

      {/* Destination Header */}
      <div className="flex items-start justify-between gap-2 px-4 pt-2 lg:pt-3.5 pb-3 border-b border-slate-100 bg-gradient-to-r from-indigo-50/40 via-white to-teal-50/35">
        <div className="min-w-0 flex-1">
          <h2 className="font-display truncate text-base font-extrabold text-slate-900">
            {destination.name}
          </h2>
          <p className="mt-0.5 truncate text-xs font-medium text-slate-500">
            {destination.subtitle}
            {routesFromCache ? ' · Cached offline' : ''}
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onToggleSaveDestination}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-indigo-50 hover:text-indigo-700 transition"
            title={destination.saved ? 'Saved for offline' : 'Save place'}
            aria-label="Save place"
          >
            <Bookmark
              className={`h-4 w-4 ${destination.saved ? 'fill-indigo-700 text-indigo-700' : ''}`}
            />
          </button>
          <button
            type="button"
            onClick={onCacheDestinationArea}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-emerald-50 hover:text-emerald-700 transition"
            title="Save destination map tiles offline"
            aria-label="Download area offline"
          >
            <HardDriveDownload className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onMinimize}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition"
            title="Minimize panel to view full map"
            aria-label="Minimize route panel"
          >
            <ChevronDown className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:bg-rose-50 hover:text-rose-600 transition"
            aria-label="Close directions"
            title="Clear destination"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Colorful Travel Mode Segmented Controls */}
      <div className="px-4 py-2.5 border-b border-slate-100">
        <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-slate-100/90 p-1">
          {(
            [
              {
                id: 'driving',
                label: 'Drive',
                icon: Car,
                activeClass:
                  'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-md shadow-indigo-600/20',
              },
              {
                id: 'cycling',
                label: 'Bike',
                icon: Bike,
                activeClass:
                  'bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-md shadow-teal-600/20',
              },
              {
                id: 'walking',
                label: 'Walk',
                icon: Footprints,
                activeClass:
                  'bg-gradient-to-r from-amber-500 to-orange-600 text-white shadow-md shadow-orange-500/20',
              },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = travelMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeTravelMode(item.id)}
                className={`min-h-[40px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                  active
                    ? item.activeClass
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Routes, Via-Road Connectors & Turn Steps */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 thin-scroll">
        {/* Via / Connecting Road Selector ("Hoker Jao") */}
        <div className="rounded-xl border border-teal-200/80 bg-gradient-to-br from-teal-50/75 via-emerald-50/45 to-white p-3 space-y-2 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-teal-900">
              <GitBranch className="h-3.5 w-3.5 text-teal-600 shrink-0" />
              <span>Via Connecting Road (Hoker Jao)</span>
            </div>
            <button
              type="button"
              onClick={() => setShowViaPicker((v) => !v)}
              className="min-h-[34px] inline-flex items-center gap-1 rounded-lg bg-white border border-teal-200 px-2.5 py-1 text-xs font-bold text-teal-700 hover:bg-teal-50 transition whitespace-nowrap shadow-xs"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{showViaPicker ? 'Hide' : 'Add Via'}</span>
            </button>
          </div>

          {viaStops.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {viaStops.map((stop, idx) => (
                <button
                  key={stop.id}
                  type="button"
                  onClick={() => onRemoveViaStop(stop.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-teal-600 to-emerald-600 px-2.5 py-1.5 text-xs font-bold text-white hover:from-teal-700 hover:to-emerald-700 shadow-sm transition"
                  title="Tap to remove this via stop"
                >
                  <span className="font-mono-nums">{idx + 1}.</span>
                  <span className="max-w-[160px] truncate">{stop.name}</span>
                  <X className="h-3.5 w-3.5 shrink-0" />
                </button>
              ))}
            </div>
          )}

          {showViaPicker && (
            <div className="space-y-1.5 pt-1">
              <input
                type="text"
                value={viaQuery}
                onChange={(e) => setViaQuery(e.target.value)}
                placeholder="Type village or road (e.g. Unchehara, Parsmaniya, Surdaha)..."
                className="h-9 w-full rounded-lg border border-teal-200 bg-white px-3 text-xs font-semibold text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:outline-none"
              />
              {viaSuggestions.length > 0 && (
                <ul className="max-h-36 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white thin-scroll">
                  {viaSuggestions.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => {
                          onAddViaStop(item);
                          setViaQuery('');
                          setShowViaPicker(false);
                        }}
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-teal-50/60 transition"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-xs font-bold text-slate-900">
                            {item.name}
                          </div>
                          <div className="truncate text-[11px] text-slate-500">
                            {item.subtitle}
                          </div>
                        </div>
                        <Plus className="h-3.5 w-3.5 text-teal-700 shrink-0" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {availableQuickCorridors.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {availableQuickCorridors.slice(0, 6).map((place) => (
                <button
                  key={place.id}
                  type="button"
                  onClick={() => onAddViaStop(place)}
                  className="inline-flex items-center gap-1 rounded-lg border border-teal-200/80 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:border-teal-500 hover:bg-teal-50 hover:text-teal-800 transition whitespace-nowrap shadow-xs"
                >
                  <Plus className="h-3 w-3 text-teal-600" />
                  <span>{place.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {isRouting ? (
          <div className="flex items-center justify-center gap-2.5 py-8 text-sm font-medium text-indigo-700">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
            <span>Connecting all road corridors & shortcuts...</span>
          </div>
        ) : (
          <>
            {/* Colorful Route Alternative Cards */}
            <div className="space-y-2">
              {routes.map((r) => {
                const isSelected = activeRoute?.id === r.id;
                const isShortcut =
                  r.label === 'Shortest Shortcut' ||
                  r.label === 'Fastest & Shortest' ||
                  r.label === 'Local Road Shortcut' ||
                  r.label === 'Via Custom Stop';
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => onSelectRoute(r.id)}
                    className={`w-full rounded-xl border p-3.5 text-left transition-all ${
                      isSelected
                        ? isShortcut && r.label !== 'Fastest'
                          ? 'border-emerald-500 bg-gradient-to-r from-emerald-50/90 via-teal-50/60 to-white ring-2 ring-emerald-500/20 shadow-sm'
                          : r.isOfflineEstimate
                          ? 'border-amber-500 bg-gradient-to-r from-amber-50/90 via-orange-50/50 to-white ring-2 ring-amber-500/20 shadow-sm'
                          : 'border-indigo-500 bg-gradient-to-r from-indigo-50/90 via-blue-50/60 to-white ring-2 ring-indigo-500/20 shadow-sm'
                        : 'border-slate-200 bg-white hover:border-indigo-200 hover:bg-slate-50/80'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`font-display text-xs font-extrabold tracking-tight whitespace-nowrap ${
                            r.label === 'Shortest Shortcut' || r.label === 'Local Road Shortcut'
                              ? 'text-emerald-700'
                              : r.label === 'Via Custom Stop'
                              ? 'text-teal-700'
                              : r.isOfflineEstimate
                              ? 'text-amber-700'
                              : 'text-indigo-700'
                          }`}
                        >
                          {r.label}
                        </span>
                        {r.savedDistanceMeters && (
                          <span className="text-xs font-semibold text-emerald-700 whitespace-nowrap">
                            · {formatDistance(r.savedDistanceMeters)} shorter
                          </span>
                        )}
                      </div>

                      <div className="flex items-baseline gap-1.5 shrink-0">
                        <span className="font-mono-nums text-base font-bold text-slate-900">
                          {formatDuration(r.durationSeconds)}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="font-mono-nums text-xs font-bold text-slate-600">
                          {formatDistance(r.distanceMeters)}
                        </span>
                      </div>
                    </div>

                    <p className="mt-1 text-xs font-medium text-slate-600 truncate">
                      via {r.viaSummary}
                    </p>
                  </button>
                );
              })}
            </div>

            {/* Turn-by-turn Steps Accordion */}
            {activeRoute && (
              <div className="pt-1">
                <div className="flex items-center justify-between gap-2 pb-2">
                  <button
                    type="button"
                    onClick={() => setShowSteps((s) => !s)}
                    className="min-h-[40px] inline-flex items-center gap-1.5 text-xs font-bold text-slate-800 hover:text-indigo-700 transition"
                  >
                    <Route className="h-4 w-4 text-indigo-600" />
                    <span>Connected Turns & Roads ({activeRoute.steps.length})</span>
                    {showSteps ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>

                  {!mobileExpanded && (
                    <button
                      type="button"
                      onClick={() => setMobileExpanded(true)}
                      className="lg:hidden text-xs font-bold text-indigo-700 min-h-[40px] px-2"
                    >
                      Expand
                    </button>
                  )}
                </div>

                {showSteps && (
                  <ol className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white overflow-hidden">
                    {activeRoute.steps.map((step, idx) => (
                      <li key={`${idx}-${step.instruction}`}>
                        <button
                          type="button"
                          onClick={() => onSelectStep(step)}
                          className="flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-indigo-50/45 transition min-h-[52px]"
                        >
                          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-slate-100 to-indigo-50 border border-slate-200/70">
                            {renderManeuverIcon(step.maneuverType, step.maneuverModifier)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-slate-900 leading-snug">
                              {step.instruction}
                            </p>
                            {step.distanceMeters > 0 && (
                              <p className="mt-0.5 font-mono-nums text-[11px] font-medium text-indigo-700/80">
                                {formatDistance(step.distanceMeters)} · {formatDuration(step.durationSeconds)}
                              </p>
                            )}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Vibrant Primary Action Bar */}
      {activeRoute && !isRouting && (
        <div className="border-t border-slate-100 px-4 py-3 bg-white/95 flex items-center gap-2">
          <button
            type="button"
            onClick={isNavigationActive ? onMinimize : onStartNavigation}
            className={`min-h-[48px] flex-1 inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold shadow-lg transition active:scale-[0.98] whitespace-nowrap ${
              isNavigationActive
                ? 'bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 text-white hover:brightness-105 shadow-emerald-600/25'
                : 'bg-gradient-to-r from-blue-600 via-indigo-600 to-violet-600 text-white hover:brightness-105 shadow-indigo-600/25'
            }`}
          >
            {isNavigationActive ? (
              <>
                <Sparkles className="h-4 w-4 shrink-0" />
                <span>View Full Route Map</span>
              </>
            ) : (
              <>
                <Navigation className="h-4 w-4 shrink-0" />
                <span>Start Route</span>
              </>
            )}
          </button>
        </div>
      )}
    </motion.aside>
  );
};
