import React, {useEffect, useRef, useState} from 'react';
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

  // Close suggestions when clicking outside
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsFocused(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Hybrid zero-latency offline + live OSM suggestions
  useEffect(() => {
    let active = true;
    const abortCtrl = new AbortController();

    async function runSearch() {
      // 1. Instant local IndexedDB + Gazetteer (<5ms)
      const localResults = await searchOfflinePlaces(query, userLocation);
      if (active) {
        setSuggestions(localResults);
      }

      // 2. Live OpenStreetMap Photon/Nominatim enrichment when online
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
            // Prioritize saved/local exact matches first, then live OSM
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
          // Aborted or offline fallback already rendered
        } finally {
          if (active) setIsSearchingOnline(false);
        }
      } else {
        setIsSearchingOnline(false);
      }
    }

    const timer = setTimeout(() => {
      void runSearch();
    }, query.trim().length >= 2 ? 180 : 0);

    return () => {
      active = false;
      clearTimeout(timer);
      abortCtrl.abort();
    };
  }, [query, userLocation, isOnline, isFocused]);

  const handleChoose = (place: PlaceResult) => {
    onSelectPlace(place);
    setIsFocused(false);
    inputRef.current?.blur();
  };

  return (
    <header
      ref={containerRef}
      className="relative z-[1000] w-full bg-white/95 backdrop-blur-md border-b border-slate-200 px-3 py-2 sm:px-5 sm:py-2.5 shadow-sm"
    >
      <div className="mx-auto flex max-w-7xl items-center gap-2.5 sm:gap-4">
        {/* Brand Zone */}
        <div className="hidden md:flex items-center gap-2 shrink-0 pr-1">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-800 text-white shadow-sm">
            <Compass className="h-5 w-5" />
          </div>
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Wayfinder
          </span>
        </div>

        {/* Search Input + Dropdown */}
        <div className="relative flex-1 min-w-0">
          <div className="flex items-center rounded-xl border border-slate-200 bg-slate-50/90 focus-within:bg-white focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-600/15 transition">
            <div className="pl-3 pr-2 flex items-center text-slate-500">
              {isSearchingOnline ? (
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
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
              placeholder="Search any place, landmark, station, or coordinates..."
              aria-label="Search destination"
              className="h-11 w-full bg-transparent text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none truncate"
            />
            {(query || selectedDestination) && (
              <button
                type="button"
                onClick={() => {
                  onQueryChange('');
                  onClearDestination();
                  inputRef.current?.focus();
                }}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-slate-700 transition"
                aria-label="Clear search"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {/* Instant Autocomplete Suggestions Dropdown */}
          {isFocused && (
            <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-[1100] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
              <div className="flex items-center justify-between border-b border-slate-100 px-3.5 py-2 text-xs text-slate-500">
                <span>
                  {query.trim().length > 0
                    ? isOnline
                      ? 'Suggestions · OpenStreetMap & Cached'
                      : 'Offline Suggestions · Cached & Built-in'
                    : 'Saved & Nearby Places'}
                </span>
                {!isOnline && (
                  <span className="font-medium text-amber-700">Offline mode</span>
                )}
              </div>

              {suggestions.length === 0 ? (
                <div className="px-4 py-6 text-center text-sm text-slate-500">
                  No matching places found. Try typing a city, landmark, or coordinates like{' '}
                  <span className="font-mono-nums text-slate-700">28.6139, 77.2090</span>.
                </div>
              ) : (
                <ul className="max-h-[58vh] overflow-y-auto divide-y divide-slate-100 thin-scroll">
                  {suggestions.map((place) => {
                    const dist = userLocation ? haversineMeters(userLocation, place) : null;
                    return (
                      <li key={place.id} className="flex items-center hover:bg-slate-50 transition-colors">
                        <button
                          type="button"
                          onClick={() => handleChoose(place)}
                          className="flex flex-1 min-w-0 items-center gap-3 px-3.5 py-3 text-left min-h-[56px]"
                        >
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
                            {place.saved ? (
                              <Bookmark className="h-4 w-4 text-blue-700 fill-blue-700" />
                            ) : place.source === 'cached' ? (
                              <Clock className="h-4 w-4 text-emerald-700" />
                            ) : (
                              <MapPin className="h-4 w-4 text-slate-600" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-semibold text-slate-900">
                                {place.name}
                              </span>
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500 truncate">
                              <span className="truncate">{place.subtitle}</span>
                              <span aria-hidden="true">·</span>
                              <span className="shrink-0">{place.category}</span>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 pl-1">
                            {dist !== null && (
                              <span className="font-mono-nums text-xs font-medium text-slate-500">
                                {formatDistance(dist)}
                              </span>
                            )}
                            <Navigation className="h-4 w-4 text-blue-600" />
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleSavePlace(place);
                          }}
                          className="min-h-[44px] min-w-[44px] mr-1.5 flex items-center justify-center rounded-xl text-slate-400 hover:text-blue-700 hover:bg-blue-50 transition"
                          aria-label={place.saved ? 'Remove saved place' : 'Save place offline'}
                          title={place.saved ? 'Saved offline' : 'Save place'}
                        >
                          <Bookmark
                            className={`h-4 w-4 ${place.saved ? 'fill-blue-700 text-blue-700' : ''}`}
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Right Utility Actions */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenOfflineManager}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 sm:px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 active:scale-[0.98] transition whitespace-nowrap"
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
