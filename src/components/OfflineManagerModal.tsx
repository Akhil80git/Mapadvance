import React, {useEffect, useRef, useState} from 'react';
import {
  CheckCircle2,
  HardDriveDownload,
  Loader2,
  MapPin,
  Trash2,
  X,
} from 'lucide-react';
import {LatLng, OfflineRegion} from '../types/maps';
import {
  clearOfflineTileCache,
  downloadAreaTilesOffline,
  getOfflineTileStats,
  TileDownloadProgress,
} from '../services/tileCacher';
import {deleteOfflineRegion, listOfflineRegions} from '../services/offlineDb';

interface OfflineManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentMapCenter: LatLng;
  regionLabel: string;
  isOnline: boolean;
  onJumpToRegion: (center: LatLng) => void;
  onStatsUpdated: (tileCount: number) => void;
}

export const OfflineManagerModal: React.FC<OfflineManagerModalProps> = ({
  isOpen,
  onClose,
  currentMapCenter,
  regionLabel,
  isOnline,
  onJumpToRegion,
  onStatsUpdated,
}) => {
  const [regions, setRegions] = useState<OfflineRegion[]>([]);
  const [tileStats, setTileStats] = useState<{tileCount: number; estimatedMb: number}>({
    tileCount: 0,
    estimatedMb: 0,
  });
  const [progress, setProgress] = useState<TileDownloadProgress | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const refreshData = async () => {
    const [rList, stats] = await Promise.all([listOfflineRegions(), getOfflineTileStats()]);
    setRegions(rList);
    setTileStats(stats);
    onStatsUpdated(stats.tileCount);
  };

  useEffect(() => {
    if (isOpen) {
      void refreshData();
      setStatusMessage(null);
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleDownloadArea = async () => {
    if (!isOnline) {
      setStatusMessage('Connect to internet briefly to download new map tiles.');
      return;
    }
    setIsDownloading(true);
    setStatusMessage(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const saved = await downloadAreaTilesOffline(
        regionLabel || `Area (${currentMapCenter.lat.toFixed(2)}, ${currentMapCenter.lng.toFixed(2)})`,
        currentMapCenter,
        (p) => setProgress(p),
        ctrl.signal
      );
      setStatusMessage(`Saved ${saved.tileCount} map tiles for instant offline use.`);
      await refreshData();
    } catch {
      setStatusMessage('Download paused. Cached tiles are kept safely.');
    } finally {
      setIsDownloading(false);
      setProgress(null);
    }
  };

  const handleClearCache = async () => {
    await clearOfflineTileCache();
    for (const r of regions) {
      await deleteOfflineRegion(r.id);
    }
    await refreshData();
    setStatusMessage('Offline map tile cache cleared.');
  };

  const pct =
    progress && progress.total > 0
      ? Math.round((progress.completed / progress.total) * 100)
      : 0;

  return (
    <div className="fixed inset-0 z-[1200] flex items-end sm:items-center justify-center bg-slate-950/50 p-0 sm:p-4 backdrop-blur-sm">
      <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">Offline Maps & Cache</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Zero-API OpenStreetMap tiles stored locally on your device
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close offline manager"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75dvh] overflow-y-auto thin-scroll">
          {/* Storage Summary */}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="text-xs text-slate-500">Cached Map Tiles</div>
              <div className="mt-1 font-mono-nums text-xl font-bold text-slate-900">
                {tileStats.tileCount.toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="text-xs text-slate-500">Offline Storage</div>
              <div className="mt-1 font-mono-nums text-xl font-bold text-slate-900">
                {tileStats.estimatedMb.toFixed(1)} MB
              </div>
            </div>
          </div>

          {/* Save Current Area Action */}
          <div className="rounded-xl border border-slate-200 p-4 space-y-3">
            <div>
              <div className="text-sm font-semibold text-slate-900">
                Save Current View Offline
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Caches zoom levels 12–15 around{' '}
                <span className="font-medium text-slate-700">{regionLabel}</span> so panning and zooming stay fast without internet.
              </p>
            </div>

            {isDownloading && progress && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-medium text-slate-700">
                  <span>Downloading map tiles...</span>
                  <span className="font-mono-nums">
                    {progress.completed}/{progress.total} ({pct}%)
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full bg-emerald-600 transition-all duration-150"
                    style={{width: `${pct}%`}}
                  />
                </div>
              </div>
            )}

            {statusMessage && (
              <div className="flex items-center gap-2 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{statusMessage}</span>
              </div>
            )}

            <button
              type="button"
              onClick={isDownloading ? () => abortRef.current?.abort() : handleDownloadArea}
              className={`w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition ${
                isDownloading
                  ? 'bg-slate-200 text-slate-800 hover:bg-slate-300'
                  : 'bg-emerald-700 text-white hover:bg-emerald-800'
              }`}
            >
              {isDownloading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Cancel Download</span>
                </>
              ) : (
                <>
                  <HardDriveDownload className="h-4 w-4" />
                  <span>Download This Area Offline</span>
                </>
              )}
            </button>
          </div>

          {/* Saved Regions List */}
          <div>
            <div className="flex items-center justify-between pb-2">
              <span className="text-xs font-bold text-slate-700">
                Saved Offline Areas ({regions.length})
              </span>
              {tileStats.tileCount > 0 && (
                <button
                  type="button"
                  onClick={handleClearCache}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 hover:text-red-700 min-h-[36px] px-2"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Clear Cache</span>
                </button>
              )}
            </div>

            {regions.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
                Any area you view on the map is cached automatically. Tap "Download This Area Offline" above to pre-save a full neighborhood.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {regions.map((region) => (
                  <li key={region.id} className="flex items-center justify-between px-3.5 py-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        onJumpToRegion(region.center);
                        onClose();
                      }}
                      className="flex flex-1 items-center gap-2.5 text-left min-h-[44px]"
                    >
                      <MapPin className="h-4 w-4 text-emerald-700 shrink-0" />
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-slate-900">
                          {region.name}
                        </div>
                        <div className="font-mono-nums text-xs text-slate-500">
                          {region.tileCount} tiles · Zoom {region.zoomMin}–{region.zoomMax}
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await deleteOfflineRegion(region.id);
                        await refreshData();
                      }}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-red-600"
                      aria-label="Delete saved region record"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
