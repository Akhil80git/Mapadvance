import React, {useEffect, useRef, useState} from 'react';
import {motion} from 'motion/react';
import {
  CheckCircle2,
  Database,
  HardDriveDownload,
  Loader2,
  MapPin,
  Trash2,
  X,
} from 'lucide-react';
import {LatLng, OfflineRegion} from '../types/maps';
import {
  buildSatnaRegionTileUrls,
  clearOfflineTileCache,
  downloadAreaTilesOffline,
  downloadSatnaRegionPackTilesOffline,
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
  const [downloadKind, setDownloadKind] = useState<'area' | 'satna' | null>(null);
  const [includeSatellite, setIncludeSatellite] = useState(true);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [packStats, setPackStats] = useState<{
    isCachedOffline: boolean;
    placeCount: number;
    roadCount: number;
  }>({isCachedOffline: false, placeCount: 3481, roadCount: 115063});
  const abortRef = useRef<AbortController | null>(null);

  const satnaTileCount = buildSatnaRegionTileUrls(includeSatellite).length;
  const satnaEstimatedMb = Math.round((satnaTileCount * 16) / 1024) + 12;

  const refreshData = async () => {
    const [{getPackCacheStatus}, rList, stats] = await Promise.all([
      import('../services/satnaOfflinePack'),
      listOfflineRegions(),
      getOfflineTileStats(),
    ]);
    const pStatus = await getPackCacheStatus();
    setPackStats(pStatus);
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

  const isDownloading = downloadKind !== null;

  const handleDownloadArea = async () => {
    if (!isOnline) {
      setStatusMessage('Connect to internet briefly to download new map tiles.');
      return;
    }
    setDownloadKind('area');
    setStatusMessage(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const saved = await downloadAreaTilesOffline(
        regionLabel || `Area (${currentMapCenter.lat.toFixed(2)}, ${currentMapCenter.lng.toFixed(2)})`,
        currentMapCenter,
        (p) => setProgress(p),
        ctrl.signal,
        includeSatellite
      );
      setStatusMessage(`Saved ${saved.tileCount} map tiles for instant offline use.`);
      await refreshData();
    } catch {
      setStatusMessage('Download paused. Cached tiles are kept safely.');
    } finally {
      setDownloadKind(null);
      setProgress(null);
    }
  };

  const handleDownloadSatnaFullPack = async () => {
    if (!isOnline) {
      setStatusMessage(
        'All villages, tehsils & 115,063 roads are already available offline; connect once to cache visual Satellite/Street raster tiles.'
      );
      return;
    }
    setDownloadKind('satna');
    setStatusMessage(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const saved = await downloadSatnaRegionPackTilesOffline(
        (p) => setProgress(p),
        ctrl.signal,
        includeSatellite
      );
      setStatusMessage(
        `Satna, Maihar & Panna offline pack ready (${saved.tileCount.toLocaleString()} map tiles + ${packStats.roadCount.toLocaleString()} road links saved).`
      );
      await refreshData();
    } catch {
      setStatusMessage('Download paused. Downloaded tiles are safely preserved.');
    } finally {
      setDownloadKind(null);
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
    <div className="fixed inset-0 z-[1200] flex items-end sm:items-center justify-center bg-slate-950/55 p-0 sm:p-4">
      <motion.div
        initial={{opacity: 0, y: 20}}
        animate={{opacity: 1, y: 0}}
        exit={{opacity: 0, y: 20}}
        transition={{duration: 0.18, ease: [0.16, 1, 0.3, 1]}}
        className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl bg-white shadow-2xl border border-indigo-100 overflow-hidden"
      >
        <div className="h-1 w-full bg-gradient-to-r from-emerald-500 via-teal-500 to-indigo-600" />
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 bg-gradient-to-r from-emerald-50/40 via-white to-indigo-50/40">
          <div>
            <h2 className="font-display text-base font-extrabold text-slate-900">
              Offline Maps & Regional Packs
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Zero-API OpenStreetMap tiles & village roads stored locally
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

        <div className="p-5 space-y-4 max-h-[78dvh] overflow-y-auto thin-scroll">
          {/* Storage Summary */}
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-indigo-100 bg-gradient-to-br from-indigo-50/75 to-blue-50/60 p-3.5">
              <div className="text-xs font-medium text-indigo-700">Cached Map Tiles</div>
              <div className="mt-1 font-mono-nums text-xl font-bold text-slate-900">
                {tileStats.tileCount.toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl border border-emerald-100 bg-gradient-to-br from-emerald-50/75 to-teal-50/60 p-3.5">
              <div className="text-xs font-medium text-emerald-700">Offline Storage</div>
              <div className="mt-1 font-mono-nums text-xl font-bold text-slate-900">
                {(tileStats.estimatedMb + (packStats.isCachedOffline ? 12.3 : 0)).toFixed(1)} MB
              </div>
            </div>
          </div>

          {/* Dedicated Satna (All Tehsils) + Maihar + Panna Full Offline Pack */}
          <div className="rounded-2xl border border-indigo-200 bg-gradient-to-br from-indigo-50/80 via-white to-emerald-50/70 p-4 space-y-3 shadow-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5 font-display text-sm font-extrabold text-indigo-950">
                  <Database className="h-4 w-4 text-indigo-600 shrink-0" />
                  <span>Satna, Maihar & Panna (All Tehsils & Villages)</span>
                </div>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  Covers all Satna tehsils (Nagod 370+ villages, Unchehara, Satna, Rampur Baghelan,
                  Kotar, Birsinghpur, Majhgawan, Chitrakoot), Maihar (Maihar, Amarpatan, Ramnagar)
                  & Panna (Panna, Devendranagar, Ajaygarh, Gunnor, Amanganj, Pawai, Shahnagar).
                </p>
                <div className="mt-1.5 font-mono-nums text-[11px] font-bold text-emerald-700">
                  {packStats.placeCount.toLocaleString()} Villages & Hubs ·{' '}
                  {packStats.roadCount.toLocaleString()} Village & Highway Roads{' '}
                  {packStats.isCachedOffline ? '· Saved Offline ✓' : ''}
                </div>
              </div>
            </div>

            <label className="flex items-center gap-2.5 rounded-xl bg-white/80 border border-indigo-100 px-3 py-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeSatellite}
                disabled={isDownloading}
                onChange={(e) => setIncludeSatellite(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span className="text-xs font-semibold text-slate-800">
                Include Satellite + Color Street + OSM tiles
              </span>
            </label>

            {downloadKind === 'satna' && progress && (
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                  <span>Saving full Satna + border district tiles...</span>
                  <span className="font-mono-nums text-indigo-700">
                    {progress.completed}/{progress.total} ({pct}%)
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full bg-gradient-to-r from-indigo-600 via-teal-500 to-emerald-500 transition-all duration-150"
                    style={{width: `${pct}%`}}
                  />
                </div>
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={
                  downloadKind === 'satna'
                    ? () => abortRef.current?.abort()
                    : handleDownloadSatnaFullPack
                }
                disabled={downloadKind === 'area'}
                className={`flex-1 min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs sm:text-sm font-bold transition shadow-md ${
                  downloadKind === 'satna'
                    ? 'bg-slate-200 text-slate-800 hover:bg-slate-300 shadow-none'
                    : 'bg-gradient-to-r from-indigo-600 via-blue-600 to-teal-600 text-white hover:brightness-105 shadow-indigo-600/20 disabled:opacity-50'
                }`}
              >
                {downloadKind === 'satna' ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                    <span>Pause District Download</span>
                  </>
                ) : (
                  <>
                    <HardDriveDownload className="h-4 w-4 shrink-0" />
                    <span>
                      Download Full District Map (~{satnaEstimatedMb} MB ·{' '}
                      {satnaTileCount.toLocaleString()} tiles)
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Save Current Area Action */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div>
              <div className="font-display text-sm font-bold text-slate-900">
                Save Current View Offline
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Caches zoom levels 12–15 around{' '}
                <span className="font-semibold text-indigo-700">{regionLabel}</span> for quick
                street-level zoom without internet.
              </p>
            </div>

            {downloadKind === 'area' && progress && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                  <span>Downloading map tiles...</span>
                  <span className="font-mono-nums text-emerald-700">
                    {progress.completed}/{progress.total} ({pct}%)
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500 transition-all duration-150"
                    style={{width: `${pct}%`}}
                  />
                </div>
              </div>
            )}

            {statusMessage && (
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{statusMessage}</span>
              </div>
            )}

            <button
              type="button"
              onClick={
                downloadKind === 'area'
                  ? () => abortRef.current?.abort()
                  : handleDownloadArea
              }
              disabled={downloadKind === 'satna'}
              className={`w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition shadow-sm ${
                downloadKind === 'area'
                  ? 'bg-slate-200 text-slate-800 hover:bg-slate-300 shadow-none'
                  : 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white hover:brightness-105 disabled:opacity-50'
              }`}
            >
              {downloadKind === 'area' ? (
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
                  className="inline-flex items-center gap-1 text-xs font-bold text-rose-600 hover:text-rose-700 min-h-[36px] px-2"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Clear Cache</span>
                </button>
              )}
            </div>

            {regions.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
                Any area you view on the map is cached automatically. Tap "Download Full District Map" above to save Satna + border districts completely offline.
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
                        <div className="truncate text-sm font-bold text-slate-900">
                          {region.name}
                        </div>
                        <div className="font-mono-nums text-xs text-slate-500">
                          {region.tileCount.toLocaleString()} tiles · Zoom {region.zoomMin}–
                          {region.zoomMax}
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await deleteOfflineRegion(region.id);
                        await refreshData();
                      }}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-400 hover:text-rose-600"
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
      </motion.div>
    </div>
  );
};
