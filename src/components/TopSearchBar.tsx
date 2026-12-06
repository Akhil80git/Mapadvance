import React, {useEffect, useRef, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {
  Bookmark,
  Clock,
  Compass,
  HardDriveDownload,
  Loader2,
  MapPin,
  Navigation,
  Search,
  X,
} from 'lucide-react';
import {LatLng, PlaceResult} from '../types/maps';
import {haversineMeters, searchOfflinePlaces} from '../services/offlineDb';
import {fetchOnlineSuggestions} from '../services/osmSearch';
import {formatDistance} from '../services/osmRouting';
import {PWAInstallButton} from './PWAInstallButton';

interface TopSearchBarProps {
  query: string;
  onQueryChange: (q: string) => void;
  userLocation: LatLng | null;
  selectedDestination: PlaceResult | null;
  onSelectPlace: (place: PlaceResult) => void;
  onClearDestination: () => void;
  onOpenOfflineManager: () => void;
  isOnline: boolean;
  cachedTileCount: number;
  onToggleSavePlace: (place: PlaceResult) => void;
}

export const TopSearchBar: React.FC<TopSearchBarProps> = ({
  query,
  onQueryChange,
  userLocation,
  selectedDestination,
  onSelectPlace,
  onClearDestination,
  onOpenOfflineManager,
  isOnline,
  cachedTileCount,
  onToggleSavePlace,
}) => {
  const [isFocused, setIsFocused] = useState(false);
  const [suggestions, setSuggestions] = useState<PlaceResult[]>([]);
  const [isSearchingOnline, setIsSearchingOnline] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsFocused(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    let active = true;
    const abortCtrl = new AbortController();

    async function runSearch() {
      const localResults = await searchOfflinePlaces(query, userLocation);
      if (active) {
        setSuggestions(localResults);
      }

      if (query.trim().length >= 2 && isOnline) {
        setIsSearchingOnline(true);
        try {
          const onlineResults = await fetchOnlineSuggestions(
            query,
            userLocation,
            abortCtrl.signal
          );
          if (!active) return;

          if (onlineResults.length > 0) {
            const seen = new Set<string>();
            const merged: PlaceResult[] = [];
            for (const item of [...localResults.slice(0, 3), ...onlineResults]) {
              const coordKey = `${item.name.toLowerCase()}|${item.lat.toFixed(3)}|${item.lng.toFixed(3)}`;
              if (!seen.has(coordKey)) {
                seen.add(coordKey);
                merged.push(item);
              }
            }
            setSuggestions(merged.slice(0, 8));
          }
        } catch {
          // Offline fallback already displayed
        } finally {
          if (active) setIsSearchingOnline(false);
        }
      } else {
        setIsSearchingOnline(false);
      }
    }

    const timer = setTimeout(() => {
      void runSearch();
    }, query.trim().length >= 2 ? 150 : 0);

    return () => {
      active = false;
      clearTimeout(timer);
      abortCtrl.abort();
    };
  }, [query, userLocation, isOnline]);

  const handleChoose = (place: PlaceResult) => {
    onSelectPlace(place);
    setIsFocused(false);
    inputRef.current?.blur();
  };

  return (
    <header
      ref={containerRef}
      className="relative z-[1000] w-full bg-white border-b border-slate-200 shadow-sm"
    >
      {/* Vibrant Spectrum Top Hairline */}
      <div className="h-[3px] w-full bg-gradient-to-r from-indigo-600 via-emerald-500 to-amber-500" />

      <div className="mx-auto flex max-w-7xl items-center gap-2.5 sm:gap-4 px-3 py-2 sm:px-5 sm:py-2.5">
        {/* Vibrant Brand Zone */}
        <div className="hidden md:flex items-center gap-2.5 shrink-0 pr-1">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 via-blue-600 to-teal-500 text-white shadow-md shadow-indigo-600/25">
            <Compass className="h-5 w-5" />
          </div>
          <span className="font-display text-lg font-extrabold tracking-tight bg-gradient-to-r from-indigo-700 via-blue-700 to-teal-600 bg-clip-text text-transparent whitespace-nowrap">
            Wayfinder
          </span>
        </div>

        {/* Colorful Search Input + Animated Dropdown */}
        <div className="relative flex-1 min-w-0">
          <div className="flex items-center rounded-xl border border-slate-200/90 bg-slate-50 focus-within:bg-white focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/20 transition-colors">
            <div className="pl-3.5 pr-2.5 flex items-center text-indigo-600">
              {isSearchingOnline ? (
                <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
              ) : (
                <Search className="h-4 w-4" />
              )}
            </div>
            <input
              ref={inputRef}
              type="text"
              value={query}
              onFocus={() => setIsFocused(true)}
              onChange={(e) => {
                onQueryChange(e.target.value);
                setIsFocused(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && suggestions.length > 0) {
                  e.preventDefault();
                  handleChoose(suggestions[0]);
                } else if (e.key === 'Escape') {
                  setIsFocused(false);
                  inputRef.current?.blur();
                }
              }}
              placeholder="Search place, temple, station, or village..."
              aria-label="Search destination"
              className="h-11 w-full bg-transparent text-sm font-semibold text-slate-900 placeholder:text-slate-400 focus:outline-none truncate"
            />
            {(query || selectedDestination) && (
              <button
                type="button"
                onClick={() => {
                  onQueryChange('');
                  onClearDestination();
                  inputRef.current?.focus();
                }}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-rose-600 transition"
                aria-label="Clear search"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {/* Animated Autocomplete Suggestions Dropdown */}
          <AnimatePresence>
            {isFocused && (
              <motion.div
                initial={{opacity: 0, y: -6}}
                animate={{opacity: 1, y: 0}}
                exit={{opacity: 0, y: -6}}
                transition={{duration: 0.14, ease: [0.16, 1, 0.3, 1]}}
                className="absolute left-0 right-0 top-[calc(100%+8px)] z-[1100] overflow-hidden rounded-2xl border border-indigo-100 bg-white shadow-xl"
              >
                <div className="flex items-center justify-between border-b border-slate-100 bg-gradient-to-r from-indigo-50/70 via-white to-emerald-50/60 px-4 py-2 text-xs font-medium text-slate-600">
                  <span>
                    {query.trim().length > 0
                      ? isOnline
                        ? 'Suggestions · OpenStreetMap & Cached'
                        : 'Offline Suggestions · Cached & Built-in'
                      : 'Saved & Nearby Places'}
                  </span>
                  {!isOnline && (
                    <span className="font-semibold text-amber-700">Offline mode</span>
                  )}
                </div>

                {suggestions.length === 0 ? (
                  <div className="px-4 py-6 text-center text-sm text-slate-500">
                    No matching places found. Try typing a city, temple, or coordinates like{' '}
                    <span className="font-mono-nums text-indigo-700 font-semibold">
                      24.26, 80.75
                    </span>
                    .
                  </div>
                ) : (
                  <ul className="max-h-[58vh] overflow-y-auto divide-y divide-slate-100 thin-scroll">
                    {suggestions.map((place) => {
                      const dist = userLocation ? haversineMeters(userLocation, place) : null;
                      return (
                        <li
                          key={place.id}
                          className="flex items-center hover:bg-gradient-to-r hover:from-indigo-50/50 hover:to-teal-50/40 transition-colors"
                        >
                          <button
                            type="button"
                            onClick={() => handleChoose(place)}
                            className="flex flex-1 min-w-0 items-center gap-3 px-3.5 py-3 text-left min-h-[58px]"
                          >
                            <div
                              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl shadow-sm ${
                                place.saved
                                  ? 'bg-gradient-to-br from-indigo-600 to-blue-600 text-white'
                                  : place.source === 'cached'
                                  ? 'bg-gradient-to-br from-emerald-500 to-teal-600 text-white'
                                  : 'bg-gradient-to-br from-amber-500 to-orange-500 text-white'
                              }`}
                            >
                              {place.saved ? (
                                <Bookmark className="h-4 w-4 fill-white" />
                              ) : place.source === 'cached' ? (
                                <Clock className="h-4 w-4" />
                              ) : (
                                <MapPin className="h-4 w-4" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-sm font-bold text-slate-900">
                                  {place.name}
                                </span>
                              </div>
                              <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500 truncate">
                                <span className="truncate">{place.subtitle}</span>
                                <span aria-hidden="true">·</span>
                                <span className="shrink-0 font-medium text-indigo-700">
                                  {place.category}
                                </span>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0 pl-1">
                              {dist !== null && (
                                <span className="font-mono-nums text-xs font-bold text-slate-600">
                                  {formatDistance(dist)}
                                </span>
                              )}
                              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-700">
                                <Navigation className="h-3.5 w-3.5" />
                              </span>
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onToggleSavePlace(place);
                            }}
                            className="min-h-[44px] min-w-[44px] mr-1.5 flex items-center justify-center rounded-xl text-slate-400 hover:text-indigo-700 hover:bg-indigo-50 transition"
                            aria-label={place.saved ? 'Remove saved place' : 'Save place offline'}
                            title={place.saved ? 'Saved offline' : 'Save place'}
                          >
                            <Bookmark
                              className={`h-4 w-4 ${place.saved ? 'fill-indigo-700 text-indigo-700' : ''}`}
                            />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Right Utility Actions */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenOfflineManager}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-gradient-to-r from-emerald-50 to-teal-50 px-2.5 sm:px-3.5 py-2 text-xs font-bold text-emerald-800 hover:from-emerald-100 hover:to-teal-100 active:scale-[0.98] transition whitespace-nowrap shadow-sm"
            title="Offline Map Cache & Saved Areas"
          >
            <HardDriveDownload className="h-4 w-4 text-emerald-700 shrink-0" />
            <span className="hidden sm:inline">
              Offline Map{cachedTileCount > 0 ? ` (${cachedTileCount})` : ''}
            </span>
          </button>

          <PWAInstallButton />
        </div>
      </div>
    </header>
  );
};
