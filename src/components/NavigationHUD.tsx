import React from 'react';
import {motion} from 'motion/react';
import {
  ArrowUp,
  CornerUpLeft,
  CornerUpRight,
  MapPin,
  Navigation,
  RotateCw,
  X,
} from 'lucide-react';
import {InspectedRoutePoint, LatLng, RouteAlternative} from '../types/maps';
import {haversineMeters} from '../services/offlineDb';
import {formatDistance, formatDuration} from '../services/osmRouting';

interface NavigationHUDProps {
  route: RouteAlternative;
  userLocation: LatLng | null;
  inspectedPoint: InspectedRoutePoint | null;
  isNavigationActive: boolean;
  onClearInspectedPoint: () => void;
  onStopNavigation: () => void;
}

function StepIcon({type, modifier}: {type: string; modifier?: string}) {
  const m = modifier?.toLowerCase() ?? '';
  if (type === 'arrive') return <MapPin className="h-6 w-6 text-emerald-300 shrink-0" />;
  if (type === 'roundabout' || type === 'rotary') {
    return <RotateCw className="h-6 w-6 text-white shrink-0" />;
  }
  if (m.includes('left')) return <CornerUpLeft className="h-6 w-6 text-white shrink-0" />;
  if (m.includes('right')) return <CornerUpRight className="h-6 w-6 text-white shrink-0" />;
  return <ArrowUp className="h-6 w-6 text-white shrink-0" />;
}

export const NavigationHUD: React.FC<NavigationHUDProps> = ({
  route,
  userLocation,
  inspectedPoint,
  isNavigationActive,
  onClearInspectedPoint,
  onStopNavigation,
}) => {
  if (!isNavigationActive && !inspectedPoint) return null;

  let activeStepIdx = 0;
  let distToNext = route.steps[0]?.distanceMeters ?? 0;

  if (userLocation && route.steps.length > 1) {
    let minD = Infinity;
    route.steps.forEach((s, idx) => {
      const d = haversineMeters(userLocation, {lat: s.location[0], lng: s.location[1]});
      if (d < minD) {
        minD = d;
        activeStepIdx = idx;
      }
    });
    const nextIdx = Math.min(activeStepIdx + 1, route.steps.length - 1);
    const nextStep = route.steps[nextIdx];
    distToNext = haversineMeters(userLocation, {
      lat: nextStep.location[0],
      lng: nextStep.location[1],
    });
    activeStepIdx = nextIdx;
  }

  const currentStep = route.steps[activeStepIdx] ?? route.steps[0];
  const isShowingPoint = Boolean(inspectedPoint);

  const inspectedPct =
    inspectedPoint && inspectedPoint.coveredMeters + inspectedPoint.remainingMeters > 0
      ? Math.round(
          (inspectedPoint.coveredMeters /
            (inspectedPoint.coveredMeters + inspectedPoint.remainingMeters)) *
            100
        )
      : 0;

  return (
    <motion.div
      initial={{opacity: 0, y: -14, scale: 0.97}}
      animate={{opacity: 1, y: 0, scale: 1}}
      exit={{opacity: 0, y: -14, scale: 0.97}}
      transition={{duration: 0.22, ease: [0.16, 1, 0.3, 1]}}
      className="fixed top-[68px] lg:top-[78px] left-3 right-3 lg:left-auto lg:right-14 lg:w-[450px] z-[950] overflow-hidden rounded-2xl bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white shadow-2xl shadow-indigo-950/35 border border-indigo-400/25"
    >
      {/* Top gradient bar matching mode */}
      <div
        className={`h-1 w-full bg-gradient-to-r ${
          isShowingPoint
            ? 'from-amber-400 via-orange-500 to-rose-500'
            : 'from-emerald-400 via-cyan-400 to-blue-500'
        }`}
      />

      <div className="px-4 py-3">
        <div className="flex items-center gap-3">
          <div
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl shadow-md ${
              isShowingPoint
                ? 'bg-gradient-to-br from-amber-500 to-orange-600 shadow-amber-500/30'
                : 'bg-gradient-to-br from-blue-600 to-indigo-600 shadow-blue-500/30'
            }`}
          >
            {isShowingPoint ? (
              <Navigation className="h-5 w-5 text-white shrink-0" />
            ) : currentStep ? (
              <StepIcon type={currentStep.maneuverType} modifier={currentStep.maneuverModifier} />
            ) : (
              <Navigation className="h-5 w-5 text-white shrink-0" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            {inspectedPoint ? (
              <>
                <div className="font-mono-nums text-xs font-bold text-amber-300 truncate">
                  From here: {formatDistance(inspectedPoint.remainingMeters)} left (
                  {formatDuration(inspectedPoint.remainingSeconds)}) · Covered{' '}
                  {formatDistance(inspectedPoint.coveredMeters)}
                </div>
                <div className="font-display truncate text-sm font-bold text-white mt-0.5">
                  {route.label} · {formatDistance(route.distanceMeters)} (
                  {formatDuration(route.durationSeconds)})
                </div>
                <div className="truncate text-[11px] text-indigo-200 mt-0.5">
                  via {route.viaSummary}
                </div>
              </>
            ) : (
              <>
                <div className="font-mono-nums text-xs font-bold text-emerald-300 truncate">
                  In {formatDistance(distToNext)} · {formatDistance(route.distanceMeters)} ·{' '}
                  {formatDuration(route.durationSeconds)}
                </div>
                <div className="font-display truncate text-sm font-bold text-white mt-0.5">
                  {currentStep?.instruction || `${route.label} via ${route.viaSummary}`}
                </div>
                <div className="truncate text-[11px] text-indigo-200 mt-0.5">
                  {route.label} · via {route.viaSummary} · Tap any route for distance
                </div>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={isShowingPoint ? onClearInspectedPoint : onStopNavigation}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-white/10 text-slate-200 hover:bg-white/20 hover:text-white transition shrink-0"
            aria-label={isShowingPoint ? 'Clear selected route point' : 'Exit live navigation'}
            title={isShowingPoint ? 'Clear point' : 'Exit navigation'}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Visual Route Progress Bar when tapping any spot on the route */}
        {inspectedPoint && (
          <div className="mt-2.5 flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/15">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-cyan-400 to-amber-400 transition-all duration-200"
                style={{width: `${inspectedPct}%`}}
              />
            </div>
            <span className="font-mono-nums text-[10px] font-bold text-amber-300 shrink-0">
              {inspectedPct}%
            </span>
          </div>
        )}
      </div>
    </motion.div>
  );
};
