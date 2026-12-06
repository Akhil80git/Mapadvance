import React from 'react';
import {
  ArrowUp,
  CornerUpLeft,
  CornerUpRight,
  MapPin,
  RotateCw,
  X,
} from 'lucide-react';
import {LatLng, RouteAlternative} from '../types/maps';
import {haversineMeters} from '../services/offlineDb';
import {formatDistance, formatDuration} from '../services/osmRouting';

interface NavigationHUDProps {
  route: RouteAlternative;
  userLocation: LatLng | null;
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
  onStopNavigation,
}) => {
  // Find nearest upcoming step to user's live GPS location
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
  if (!currentStep) return null;

  return (
    <div className="fixed top-[68px] lg:top-[76px] left-3 right-3 lg:left-auto lg:right-14 lg:w-[420px] z-[950] rounded-2xl bg-slate-900 text-white shadow-2xl border border-slate-700/80 px-4 py-3">
      <div className="flex items-center gap-3">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-700">
          <StepIcon type={currentStep.maneuverType} modifier={currentStep.maneuverModifier} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-mono-nums text-xs font-semibold text-emerald-300">
            In {formatDistance(distToNext)} · {formatDuration(route.durationSeconds)} left
          </div>
          <div className="truncate text-sm font-bold text-white mt-0.5">
            {currentStep.instruction}
          </div>
        </div>
        <button
          type="button"
          onClick={onStopNavigation}
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white transition shrink-0"
          aria-label="Exit live navigation"
          title="Exit navigation"
        >
          <X className="h-5 w-5" />
        </button>
      </div>
    </div>
  );
};
