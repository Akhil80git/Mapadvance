import React from 'react';
import {motion} from 'motion/react';
import {
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  ChevronUp,
  CornerUpLeft,
  CornerUpRight,
  MapPin,
  RotateCcw,
  RotateCw,
} from 'lucide-react';
import {LatLng, RouteAlternative} from '../types/maps';
import {computeLiveNavigationProgress, formatDistance} from '../services/osmRouting';

interface BottomNavCockpitProps {
  route: RouteAlternative;
  userLocation: LatLng | null;
  speedKmh: number;
  onOpenRoutesDrawer: () => void;
}

function TurnTypeIcon({
  maneuverType,
  maneuverModifier,
  turnTypeLabel,
}: {
  maneuverType: string;
  maneuverModifier?: string;
  turnTypeLabel: string;
}) {
  const mod = (maneuverModifier || '').toLowerCase();
  const label = turnTypeLabel.toLowerCase();

  if (maneuverType === 'arrive' || label.includes('destination')) {
    return <MapPin className="h-6 w-6 text-white shrink-0" />;
  }
  if (maneuverType === 'roundabout' || maneuverType === 'rotary' || label.includes('roundabout')) {
    return <RotateCw className="h-6 w-6 text-white shrink-0" />;
  }
  if (mod.includes('uturn') || label.includes('u-turn')) {
    return <RotateCcw className="h-6 w-6 text-white shrink-0" />;
  }
  if (mod.includes('slight left') || label.includes('slight left') || label.includes('fork left')) {
    return <ArrowUpLeft className="h-6 w-6 text-white shrink-0" />;
  }
  if (mod.includes('slight right') || label.includes('slight right') || label.includes('fork right')) {
    return <ArrowUpRight className="h-6 w-6 text-white shrink-0" />;
  }
  if (mod.includes('left') || label.includes('left')) {
    return <CornerUpLeft className="h-6 w-6 text-white shrink-0" />;
  }
  if (mod.includes('right') || label.includes('right')) {
    return <CornerUpRight className="h-6 w-6 text-white shrink-0" />;
  }
  return <ArrowUp className="h-6 w-6 text-white shrink-0" />;
}

export const BottomNavCockpit: React.FC<BottomNavCockpitProps> = ({
  route,
  userLocation,
  speedKmh,
  onOpenRoutesDrawer,
}) => {
  const progress = computeLiveNavigationProgress(route, userLocation);
  const clampedSpeed = Math.max(0, Math.min(180, Math.round(speedKmh)));
  const gaugePct = Math.min(1, clampedSpeed / 100);

  const radius = 25;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - gaugePct);

  const ringColor =
    clampedSpeed >= 75 ? '#f59e0b' : clampedSpeed >= 40 ? '#34d399' : '#22d3ee';

  const turnMetersDisplay =
    progress.distanceToTurnMeters < 1000
      ? `${Math.max(0, Math.round(progress.distanceToTurnMeters))} m`
      : formatDistance(progress.distanceToTurnMeters);

  const isArrive = progress.maneuverType === 'arrive';

  return (
    <motion.nav
      aria-label="Live speed and next turn"
      initial={{opacity: 0, y: 20}}
      animate={{opacity: 1, y: 0}}
      exit={{opacity: 0, y: 20}}
      transition={{duration: 0.2, ease: [0.16, 1, 0.3, 1]}}
      className="fixed bottom-3 left-2.5 right-2.5 z-[900] mx-auto max-w-2xl"
    >
      <div className="flex items-center justify-between gap-2 rounded-[26px] border border-white/15 bg-slate-950/92 px-2.5 py-2 text-white shadow-2xl shadow-slate-950/50 backdrop-blur-md">
        {/* Bottom-Left: Compact Live Circular Speedometer */}
        <div
          className="relative flex h-[60px] w-[60px] shrink-0 items-center justify-center rounded-full bg-slate-900 shadow-inner"
          aria-label={`Live speed ${clampedSpeed} kilometers per hour`}
        >
          <svg
            viewBox="0 0 60 60"
            className="absolute inset-0 h-full w-full -rotate-90"
            aria-hidden="true"
          >
            <circle
              cx="30"
              cy="30"
              r={radius}
              fill="none"
              stroke="rgba(255,255,255,0.12)"
              strokeWidth="4.5"
            />
            <circle
              cx="30"
              cy="30"
              r={radius}
              fill="none"
              stroke={ringColor}
              strokeWidth="4.5"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              style={{transition: 'stroke-dashoffset 220ms ease-out, stroke 200ms ease'}}
            />
          </svg>
          <div className="relative flex flex-col items-center justify-center leading-none">
            <span className="font-mono-nums text-[19px] font-black tracking-tight text-white">
              {clampedSpeed}
            </span>
            <span className="mt-0.5 text-[8px] font-bold uppercase tracking-wider text-cyan-300">
              km/h
            </span>
          </div>
        </div>

        {/* Center: Compact Routes Drawer Toggle */}
        <button
          type="button"
          onClick={onOpenRoutesDrawer}
          className="flex min-h-[52px] min-w-[54px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-2xl border border-white/10 bg-white/10 px-2.5 py-1.5 text-white transition hover:bg-white/15 active:scale-95"
          aria-label="Open routes and turn details"
          title="Routes & Details"
        >
          <ChevronUp className="h-4 w-4 text-amber-300 shrink-0" />
          <span className="text-[10px] font-bold tracking-wide text-slate-100">Routes</span>
        </button>

        {/* Bottom-Right: Live Next Turn Meters + Turn Type */}
        <button
          type="button"
          onClick={onOpenRoutesDrawer}
          className={`flex min-h-[60px] min-w-0 flex-1 items-center justify-end gap-2.5 rounded-2xl border px-3 py-1.5 text-right transition active:scale-[0.99] ${
            isArrive
              ? 'border-emerald-400/35 bg-gradient-to-r from-emerald-950/85 to-teal-900/75'
              : 'border-cyan-400/30 bg-gradient-to-r from-indigo-950/85 via-blue-950/80 to-cyan-950/75'
          }`}
          aria-label={`Next turn ${progress.turnTypeLabel} in ${turnMetersDisplay}`}
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-end gap-1.5 truncate">
              <span className="font-mono-nums text-[17px] font-black leading-none text-amber-300">
                {turnMetersDisplay}
              </span>
              <span className="text-xs font-extrabold text-white truncate">
                {progress.turnTypeLabel}
              </span>
            </div>
            <div className="mt-1 truncate text-[11px] font-medium text-cyan-100/90">
              {progress.nextStep.roadName || progress.nextStep.instruction}
            </div>
          </div>

          <div
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/25 shadow-lg ${
              isArrive
                ? 'bg-gradient-to-br from-emerald-500 to-teal-600 shadow-emerald-950/40'
                : 'bg-gradient-to-br from-blue-500 via-indigo-600 to-cyan-600 shadow-indigo-950/50'
            }`}
          >
            <TurnTypeIcon
              maneuverType={progress.maneuverType}
              maneuverModifier={progress.maneuverModifier}
              turnTypeLabel={progress.turnTypeLabel}
            />
          </div>
        </button>
      </div>
    </motion.nav>
  );
};
