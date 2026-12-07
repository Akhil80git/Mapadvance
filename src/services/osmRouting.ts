import {OFFLINE_GAZETTEER, OFFLINE_ROAD_LINKS} from '../data/offlinePlaces';
import {
  InspectedRoutePoint,
  LatLng,
  LiveNavigationProgress,
  PlaceResult,
  RouteAlternative,
  RouteStep,
  TravelMode,
} from '../types/maps';
import {getRouteFromOfflineDb, haversineMeters, saveRouteToOfflineDb} from './offlineDb';
import {fetchCorridorJunctions} from './osmSearch';

interface OsrmManeuver {
  type?: string;
  modifier?: string;
  location?: [number, number]; // [lng, lat]
  exit?: number;
}

interface OsrmStep {
  name?: string;
  ref?: string;
  distance: number;
  duration: number;
  maneuver: OsrmManeuver;
}

interface OsrmLeg {
  summary?: string;
  steps?: OsrmStep[];
}

interface OsrmRoute {
  distance: number;
  duration: number;
  geometry: {
    coordinates: [number, number][]; // [lng, lat][]
  };
  legs?: OsrmLeg[];
}

interface OsrmResponse {
  code?: string;
  routes?: OsrmRoute[];
}

interface ValhallaManeuver {
  type: number;
  instruction: string;
  street_names?: string[];
  time: number;
  length: number; // in km when units='km'
  begin_shape_index: number;
}

interface ValhallaLeg {
  shape: string;
  maneuvers: ValhallaManeuver[];
  summary?: {
    time: number;
    length: number; // km
  };
}

interface ValhallaTrip {
  legs: ValhallaLeg[];
  summary: {
    time: number;
    length: number; // km
  };
}

interface ValhallaResponse {
  trip?: ValhallaTrip;
  alternates?: {trip: ValhallaTrip}[];
}

export interface RoutingBundleResult {
  routes: RouteAlternative[];
  suggestedViaPlaces: PlaceResult[];
  fromCache: boolean;
}

function decodePolyline6(encoded: string): [number, number][] {
  let index = 0;
  let lat = 0;
  let lng = 0;
  const coords: [number, number][] = [];

  while (index < encoded.length) {
    let b: number;
    let shift = 0;
    let result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;

    coords.push([lat / 1e6, lng / 1e6]);
  }
  return coords;
}

function mapValhallaManeuverType(type: number): {type: string; modifier?: string} {
  if (type >= 1 && type <= 3) return {type: 'depart'};
  if (type >= 4 && type <= 6) return {type: 'arrive'};
  if (type === 26 || type === 27) return {type: 'roundabout'};
  if (type >= 9 && type <= 13) return {type: 'turn', modifier: 'right'};
  if (type >= 14 && type <= 18) return {type: 'turn', modifier: 'left'};
  if (type === 20 || type === 21 || type === 23) return {type: 'fork', modifier: 'right'};
  if (type === 19 || type === 22 || type === 24) return {type: 'fork', modifier: 'left'};
  return {type: 'continue'};
}

function findPassingPlacesOnRoute(
  coords: [number, number][],
  origin: LatLng,
  dest: LatLng,
  corridorPool: PlaceResult[]
): string[] {
  if (coords.length < 2 || corridorPool.length === 0) return [];
  const stepStride = Math.max(1, Math.floor(coords.length / 80));
  const hits: {name: string; order: number}[] = [];

  for (const place of corridorPool) {
    if (
      haversineMeters(origin, place) < 1600 ||
      haversineMeters(dest, place) < 1600
    ) {
      continue;
    }
    let bestDist = Infinity;
    let bestIdx = 0;
    for (let i = 0; i < coords.length; i += stepStride) {
      const d = haversineMeters({lat: coords[i][0], lng: coords[i][1]}, place);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestDist <= 3400) {
      hits.push({name: place.name, order: bestIdx});
    }
  }

  hits.sort((a, b) => a.order - b.order);
  const uniqueNames: string[] = [];
  for (const h of hits) {
    if (!uniqueNames.includes(h.name)) uniqueNames.push(h.name);
    if (uniqueNames.length >= 3) break;
  }
  return uniqueNames;
}

interface NormalizedCandidate {
  distanceMeters: number;
  durationSeconds: number;
  coordinates: [number, number][];
  steps: RouteStep[];
  roadNames: string[];
  explicitViaNames: string[];
  isBackroadProbe: boolean;
}

function convertValhallaTrip(
  trip: ValhallaTrip,
  mode: TravelMode,
  explicitViaNames: string[],
  isBackroadProbe: boolean
): NormalizedCandidate | null {
  if (!trip.legs?.length) return null;

  const allCoords: [number, number][] = [];
  const allSteps: RouteStep[] = [];
  const roadNames: string[] = [];

  trip.legs.forEach((leg, legIdx) => {
    const legCoords = decodePolyline6(leg.shape);
    const offset = allCoords.length;
    for (let i = 0; i < legCoords.length; i++) {
      if (i === 0 && offset > 0) continue;
      allCoords.push(legCoords[i]);
    }

    for (const m of leg.maneuvers ?? []) {
      if (m.type >= 4 && m.type <= 6 && legIdx < trip.legs.length - 1) continue;
      const road = m.street_names?.[0] ?? '';
      if (road && !roadNames.includes(road)) roadNames.push(road);
      const mapped = mapValhallaManeuverType(m.type);
      const pt = legCoords[Math.min(m.begin_shape_index, legCoords.length - 1)] ?? legCoords[0] ?? [0, 0];

      allSteps.push({
        instruction: m.instruction.replace(/\.$/, ''),
        roadName: road || 'Local Connecting Road',
        distanceMeters: Math.round((m.length || 0) * 1000),
        durationSeconds: Math.round(m.time || 0),
        maneuverType: mapped.type,
        maneuverModifier: mapped.modifier,
        location: pt,
      });
    }
  });

  if (allCoords.length < 2) return null;

  const distMeters = Math.round((trip.summary.length || 0) * 1000);
  // Adjust realistic two-wheeler/bike speed if needed
  const durationSeconds =
    mode === 'cycling'
      ? Math.max(60, Math.round(distMeters / 6.2))
      : Math.max(60, Math.round(trip.summary.time || distMeters / 10));

  return {
    distanceMeters: distMeters,
    durationSeconds,
    coordinates: allCoords,
    steps: allSteps,
    roadNames,
    explicitViaNames,
    isBackroadProbe,
  };
}

function withTimeoutSignal(externalSignal?: AbortSignal, timeoutMs = 4500): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onExternalAbort = () => ctrl.abort();
  if (externalSignal) {
    if (externalSignal.aborted) ctrl.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, {once: true});
  }
  return {
    signal: ctrl.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

async function queryValhalla(
  locations: {lat: number; lon: number; type?: 'break' | 'through'}[],
  costing: 'auto' | 'motorcycle' | 'bicycle' | 'pedestrian',
  costingOptions: Record<string, unknown>,
  alternates: number,
  signal?: AbortSignal
): Promise<ValhallaTrip[]> {
  const timed = withTimeoutSignal(signal, 4500);
  try {
    const res = await fetch('https://valhalla1.openstreetmap.de/route', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        locations,
        costing,
        costing_options: {[costing]: costingOptions},
        alternates,
        units: 'km',
        language: 'en-US',
      }),
      signal: timed.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as ValhallaResponse;
    const trips: ValhallaTrip[] = [];
    if (data.trip) trips.push(data.trip);
    for (const alt of data.alternates ?? []) {
      if (alt.trip) trips.push(alt.trip);
    }
    return trips;
  } catch (err) {
    if (signal?.aborted) throw err;
    return [];
  } finally {
    timed.cleanup();
  }
}

function formatOsrmManeuverInstruction(step: OsrmStep): string {
  const m = step.maneuver;
  const road = step.name || step.ref || '';
  const onto = road ? ` onto ${road}` : '';
  const mod = m.modifier ? m.modifier.replace(/_/g, ' ') : '';

  switch (m.type) {
    case 'depart':
      return road ? `Head ${mod || 'forward'} on ${road}` : `Start moving ${mod || 'forward'}`;
    case 'arrive':
      return road ? `Arrive at ${road}` : 'Arrive at stop / destination';
    case 'turn':
      return `Turn ${mod || 'ahead'}${onto}`;
    case 'new name':
      return road ? `Continue onto ${road}` : 'Continue straight';
    case 'continue':
      return road ? `Continue ${mod || 'straight'} on ${road}` : `Continue ${mod || 'straight'}`;
    case 'merge':
      return `Merge ${mod || ''}${onto}`.trim();
    case 'fork':
      return `Keep ${mod || 'right'} at the fork${onto}`;
    case 'roundabout':
    case 'rotary':
      return `Take roundabout${m.exit ? ` exit ${m.exit}` : ''}${onto}`;
    case 'end of road':
      return `At end of road, turn ${mod || 'ahead'}${onto}`;
    default:
      return road ? `Follow ${road}` : `Continue ${mod || 'ahead'}`;
  }
}

function convertOsrmToNormalized(
  raw: OsrmRoute,
  mode: TravelMode,
  usedCarFallback: boolean,
  explicitViaNames: string[],
  isBackroadProbe: boolean
): NormalizedCandidate | null {
  const coords: [number, number][] = (raw.geometry?.coordinates ?? []).map(([lng, lat]) => [
    lat,
    lng,
  ]);
  if (coords.length < 2) return null;

  const durationSeconds = usedCarFallback
    ? mode === 'cycling'
      ? Math.max(60, Math.round(raw.distance / 6.2))
      : mode === 'walking'
      ? Math.max(60, Math.round(raw.distance / 1.32))
      : raw.duration
    : raw.duration;

  const steps: RouteStep[] = [];
  const roadNames: string[] = [];
  const legs = raw.legs ?? [];

  legs.forEach((leg, legIdx) => {
    for (const s of leg.steps ?? []) {
      if (s.maneuver.type === 'arrive' && legIdx < legs.length - 1) continue;
      const road = s.name?.trim() || s.ref?.trim() || '';
      if (road && !roadNames.includes(road)) roadNames.push(road);
      steps.push({
        instruction: formatOsrmManeuverInstruction(s),
        roadName: road || 'Local Road',
        distanceMeters: s.distance,
        durationSeconds: usedCarFallback
          ? mode === 'cycling'
            ? Math.round(s.distance / 6.2)
            : Math.round(s.distance / 1.32)
          : s.duration,
        maneuverType: s.maneuver.type ?? 'continue',
        maneuverModifier: s.maneuver.modifier,
        location: s.maneuver.location
          ? [s.maneuver.location[1], s.maneuver.location[0]]
          : coords[0],
      });
    }
  });

  return {
    distanceMeters: Math.round(raw.distance),
    durationSeconds: Math.round(durationSeconds),
    coordinates: coords,
    steps,
    roadNames,
    explicitViaNames,
    isBackroadProbe,
  };
}

function finalizeCandidates(
  candidates: NormalizedCandidate[],
  origin: LatLng,
  dest: LatLng,
  mode: TravelMode,
  corridorPool: PlaceResult[],
  hasExplicitViaStops: boolean
): RouteAlternative[] {
  if (!candidates.length) return [];

  // Deduplicate routes with very similar distance + midpoint geometry
  const unique: NormalizedCandidate[] = [];
  for (const c of candidates) {
    const mid = c.coordinates[Math.floor(c.coordinates.length / 2)];
    const isDuplicate = unique.some((u) => {
      const uMid = u.coordinates[Math.floor(u.coordinates.length / 2)];
      const midDist = haversineMeters({lat: mid[0], lng: mid[1]}, {lat: uMid[0], lng: uMid[1]});
      return (
        Math.abs(u.distanceMeters - c.distanceMeters) < 400 &&
        midDist < 650
      );
    });
    if (!isDuplicate) unique.push(c);
  }

  // Filter absurd detours relative to shortest path
  const minDist = Math.min(...unique.map((u) => u.distanceMeters));
  const pool = unique.filter(
    (u) => !u.isBackroadProbe || u.distanceMeters <= minDist * 1.75
  );
  const valid = pool.length > 0 ? pool : unique;

  let fastestIdx = 0;
  let shortestIdx = 0;
  let longestDistance = valid[0].distanceMeters;

  valid.forEach((p, i) => {
    if (p.durationSeconds < valid[fastestIdx].durationSeconds) fastestIdx = i;
    if (p.distanceMeters < valid[shortestIdx].distanceMeters) shortestIdx = i;
    if (p.distanceMeters > longestDistance) longestDistance = p.distanceMeters;
  });

  const alternatives: RouteAlternative[] = valid.map((p, i) => {
    let label: RouteAlternative['label'] = 'Alternate';
    let isShortcut = false;

    if (hasExplicitViaStops) {
      label = 'Via Custom Stop';
      isShortcut = true;
    } else if (i === fastestIdx && i === shortestIdx) {
      label = 'Fastest & Shortest';
      isShortcut = true;
    } else if (i === shortestIdx) {
      label = 'Shortest Shortcut';
      isShortcut = true;
    } else if (i === fastestIdx) {
      label = 'Fastest';
    } else if (p.isBackroadProbe || p.distanceMeters < longestDistance - 400) {
      label = 'Local Road Shortcut';
      isShortcut = true;
    }

    const passingTowns =
      p.explicitViaNames.length > 0
        ? p.explicitViaNames
        : findPassingPlacesOnRoute(p.coordinates, origin, dest, corridorPool);
    const roads = p.roadNames.slice(0, 2).join(' · ');

    const viaSummary =
      passingTowns.length > 0 && roads
        ? `${passingTowns.join(' · ')} (${roads})`
        : passingTowns.length > 0
        ? passingTowns.join(' · ')
        : roads || 'Connected Road Network';

    const savedDist = longestDistance - p.distanceMeters;

    return {
      id: `route-${mode}-${i}-${p.distanceMeters}`,
      label,
      isShortcut,
      isOfflineEstimate: false,
      viaSummary,
      viaNodeName: passingTowns[0],
      distanceMeters: p.distanceMeters,
      durationSeconds: p.durationSeconds,
      coordinates: p.coordinates,
      steps: p.steps,
      savedDistanceMeters: savedDist > 150 ? savedDist : undefined,
    };
  });

  alternatives.sort((a, b) => {
    const rank = (l: RouteAlternative['label']) =>
      l === 'Fastest & Shortest'
        ? 0
        : l === 'Shortest Shortcut'
        ? 1
        : l === 'Fastest'
        ? 2
        : l === 'Local Road Shortcut'
        ? 3
        : 4;
    return rank(a.label) - rank(b.label);
  });

  return alternatives.slice(0, 5);
}

function compassBearing(a: LatLng, b: LatLng): string {
  const y = Math.sin(((b.lng - a.lng) * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180);
  const x =
    Math.cos((a.lat * Math.PI) / 180) * Math.sin((b.lat * Math.PI) / 180) -
    Math.sin((a.lat * Math.PI) / 180) *
      Math.cos((b.lat * Math.PI) / 180) *
      Math.cos(((b.lng - a.lng) * Math.PI) / 180);
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const dirs = ['North', 'North-East', 'East', 'South-East', 'South', 'South-West', 'West', 'North-West'];
  return dirs[Math.round(deg / 45) % 8];
}

export function buildOfflineDirectRoute(
  origin: LatLng,
  dest: LatLng,
  mode: TravelMode,
  viaStops: PlaceResult[] = []
): RouteAlternative[] {
  const waypoints: LatLng[] = [origin, ...viaStops, dest];
  const coords: [number, number][] = waypoints.map((p) => [p.lat, p.lng]);

  let straightMeters = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    straightMeters += haversineMeters(waypoints[i], waypoints[i + 1]);
  }
  const estRoadMeters = Math.round(straightMeters * 1.22);
  const speedMps = mode === 'driving' ? 10.5 : mode === 'cycling' ? 5.8 : 1.32;
  const durationSeconds = Math.max(60, Math.round(estRoadMeters / speedMps));
  const bearing = compassBearing(origin, dest);
  const viaNames = viaStops.map((v) => v.name).join(' · ');

  const steps: RouteStep[] = viaStops.map((stop, idx) => ({
    instruction: `Connect via ${stop.name}`,
    roadName: stop.subtitle || 'Connecting Road',
    distanceMeters: Math.round(haversineMeters(waypoints[idx], stop) * 1.22),
    durationSeconds: Math.round((haversineMeters(waypoints[idx], stop) * 1.22) / speedMps),
    maneuverType: 'continue',
    location: [stop.lat, stop.lng],
  }));

  if (steps.length === 0) {
    steps.push({
      instruction: `Head ${bearing} toward destination (offline estimate)`,
      roadName: 'Direct Bearing Corridor',
      distanceMeters: estRoadMeters,
      durationSeconds,
      maneuverType: 'depart',
      location: [origin.lat, origin.lng],
    });
  }

  steps.push({
    instruction: 'Arrive near destination',
    roadName: 'Destination Area',
    distanceMeters: 0,
    durationSeconds: 0,
    maneuverType: 'arrive',
    location: [dest.lat, dest.lng],
  });

  return [
    {
      id: `offline-direct-${mode}-${viaStops.length}`,
      label: viaStops.length > 0 ? 'Via Custom Stop' : 'Offline Direct',
      isShortcut: true,
      isOfflineEstimate: true,
      viaSummary: viaNames ? `via ${viaNames} (Offline)` : `Heading ${bearing} · Offline Estimate`,
      distanceMeters: estRoadMeters,
      durationSeconds,
      coordinates: coords,
      steps,
    },
  ];
}

function buildOfflineCorridorRoutes(
  origin: LatLng,
  dest: LatLng,
  mode: TravelMode,
  viaStops: PlaceResult[] = []
): RouteAlternative[] {
  if (viaStops.length > 0) {
    const waypoints: LatLng[] = [origin, ...viaStops.map((v) => ({lat: v.lat, lng: v.lng})), dest];
    const combinedCoords: [number, number][] = [];
    const combinedSteps: RouteStep[] = [];
    let totalMeters = 0;
    let totalSec = 0;
    const viaLabels: string[] = [];

    for (let i = 0; i < waypoints.length - 1; i++) {
      const segRoutes = buildOfflineCorridorRoutes(waypoints[i], waypoints[i + 1], mode, []);
      const seg = segRoutes[0];
      if (seg) {
        seg.coordinates.forEach((pt, idx) => {
          if (idx === 0 && combinedCoords.length > 0) return;
          combinedCoords.push(pt);
        });
        seg.steps.forEach((st, idx) => {
          if (st.maneuverType === 'arrive' && i < waypoints.length - 2) return;
          if (idx === 0 && i > 0) return;
          combinedSteps.push(st);
        });
        totalMeters += seg.distanceMeters;
        totalSec += seg.durationSeconds;
        if (seg.viaSummary) viaLabels.push(seg.viaSummary);
      }
    }

    if (combinedCoords.length >= 2) {
      return [
        {
          id: `offline-corridor-via-${totalMeters}`,
          label: 'Via Custom Stop',
          isShortcut: true,
          isOfflineEstimate: false,
          viaSummary: `${viaStops.map((v) => v.name).join(' · ')}`,
          distanceMeters: totalMeters,
          durationSeconds: totalSec,
          coordinates: combinedCoords,
          steps: combinedSteps,
        },
      ];
    }
    return buildOfflineDirectRoute(origin, dest, mode, viaStops);
  }

  const nodeMap = new Map<string, PlaceResult>();
  for (const p of OFFLINE_GAZETTEER) nodeMap.set(p.id, p);

  const adj = new Map<string, {to: string; road: string; dist: number}[]>();
  for (const [a, b, road] of OFFLINE_ROAD_LINKS) {
    const pA = nodeMap.get(a);
    const pB = nodeMap.get(b);
    if (!pA || !pB) continue;
    const dist = haversineMeters(pA, pB) * 1.18;
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push({to: b, road, dist});
    adj.get(b)!.push({to: a, road, dist});
  }

  let startNode: PlaceResult | null = null;
  let startDist = Infinity;
  let endNode: PlaceResult | null = null;
  let endDist = Infinity;

  for (const p of OFFLINE_GAZETTEER) {
    if (!adj.has(p.id)) continue;
    const dO = haversineMeters(origin, p);
    const dD = haversineMeters(dest, p);
    if (dO < startDist) {
      startDist = dO;
      startNode = p;
    }
    if (dD < endDist) {
      endDist = dD;
      endNode = p;
    }
  }

  if (!startNode || !endNode || startNode.id === endNode.id || startDist > 160_000 || endDist > 160_000) {
    return buildOfflineDirectRoute(origin, dest, mode);
  }

  const runDijkstra = (penalizedNodes: Set<string>): {path: string[]; roads: string[]; dist: number} | null => {
    const distMap = new Map<string, number>();
    const prev = new Map<string, {node: string; road: string}>();
    const visited = new Set<string>();
    distMap.set(startNode!.id, 0);

    while (true) {
      let cur: string | null = null;
      let curBest = Infinity;
      for (const [id, d] of distMap.entries()) {
        if (!visited.has(id) && d < curBest) {
          curBest = d;
          cur = id;
        }
      }
      if (!cur || cur === endNode!.id) break;
      visited.add(cur);

      for (const edge of adj.get(cur) ?? []) {
        if (visited.has(edge.to)) continue;
        const penalty = penalizedNodes.has(edge.to) ? 2.4 : 1.0;
        const nextDist = curBest + edge.dist * penalty;
        if (nextDist < (distMap.get(edge.to) ?? Infinity)) {
          distMap.set(edge.to, nextDist);
          prev.set(edge.to, {node: cur, road: edge.road});
        }
      }
    }

    if (!prev.has(endNode!.id)) return null;
    const path: string[] = [];
    const roads: string[] = [];
    let walk: string | undefined = endNode!.id;
    let realDist = 0;
    while (walk) {
      path.unshift(walk);
      const p = prev.get(walk);
      if (p) {
        roads.unshift(p.road);
        const edge = adj.get(p.node)?.find((e) => e.to === walk);
        realDist += edge?.dist ?? 0;
        walk = p.node;
      } else {
        walk = undefined;
      }
    }
    return {path, roads, dist: realDist};
  };

  const foundPaths: {path: string[]; roads: string[]; dist: number}[] = [];
  const penalized = new Set<string>();

  for (let k = 0; k < 3; k++) {
    const res = runDijkstra(penalized);
    if (!res) break;
    const key = res.path.join('->');
    if (!foundPaths.some((f) => f.path.join('->') === key)) {
      foundPaths.push(res);
    }
    for (const nid of res.path.slice(1, -1)) penalized.add(nid);
  }

  if (!foundPaths.length) return buildOfflineDirectRoute(origin, dest, mode);

  const speedMps = mode === 'driving' ? 11.2 : mode === 'cycling' ? 6.2 : 1.32;
  const minDist = Math.min(...foundPaths.map((f) => f.dist));

  return foundPaths
    .filter((f) => f.dist <= minDist * 1.85)
    .map((f, idx) => {
      const totalMeters = Math.round(startDist * 1.18 + f.dist + endDist * 1.18);
      const durationSeconds = Math.max(60, Math.round(totalMeters / speedMps));
      const middleNames = f.path
        .slice(1, -1)
        .map((id) => nodeMap.get(id)?.name)
        .filter((n): n is string => Boolean(n));

      const coords: [number, number][] = [
        [origin.lat, origin.lng],
        ...f.path.map((id) => {
          const p = nodeMap.get(id)!;
          return [p.lat, p.lng] as [number, number];
        }),
        [dest.lat, dest.lng],
      ];

      const steps: RouteStep[] = [
        {
          instruction: `Head toward ${startNode!.name}`,
          roadName: 'Connector Road',
          distanceMeters: Math.round(startDist * 1.18),
          durationSeconds: Math.round((startDist * 1.18) / speedMps),
          maneuverType: 'depart',
          location: [origin.lat, origin.lng],
        },
        ...f.path.slice(1).map((id, stepIdx) => {
          const node = nodeMap.get(id)!;
          const prevNode = nodeMap.get(f.path[stepIdx])!;
          const segDist = Math.round(haversineMeters(prevNode, node) * 1.18);
          return {
            instruction: `Connect through ${node.name} via ${f.roads[stepIdx] ?? 'Local Road'}`,
            roadName: f.roads[stepIdx] ?? 'Local Road',
            distanceMeters: segDist,
            durationSeconds: Math.round(segDist / speedMps),
            maneuverType: 'continue',
            location: [node.lat, node.lng] as [number, number],
          };
        }),
        {
          instruction: 'Arrive at destination (offline corridor)',
          roadName: 'Destination Area',
          distanceMeters: Math.round(endDist * 1.18),
          durationSeconds: Math.round((endDist * 1.18) / speedMps),
          maneuverType: 'arrive',
          location: [dest.lat, dest.lng],
        },
      ];

      return {
        id: `offline-corridor-${idx}-${f.path.join('-')}`,
        label: idx === 0 ? 'Shortest Shortcut' : 'Alternate',
        isShortcut: idx === 0,
        isOfflineEstimate: false,
        viaSummary:
          middleNames.length > 0
            ? `${middleNames.join(' · ')} (${f.roads[0] ?? 'Connected Highway'})`
            : `${f.roads.slice(0, 2).join(' · ')} (Offline)`,
        viaNodeName: middleNames[0],
        distanceMeters: totalMeters,
        durationSeconds,
        coordinates: coords,
        steps,
      };
    });
}

async function queryOsrmUrl(url: string, signal?: AbortSignal): Promise<OsrmRoute[] | null> {
  const timed = withTimeoutSignal(signal, 4500);
  try {
    const res = await fetch(url, {signal: timed.signal});
    if (!res.ok) return null;
    const data = (await res.json()) as OsrmResponse;
    if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
      return data.routes;
    }
    return null;
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  } finally {
    timed.cleanup();
  }
}

async function fetchOsrmFallback(
  waypoints: LatLng[],
  mode: TravelMode,
  signal?: AbortSignal
): Promise<{routes: OsrmRoute[] | null; usedCarFallback: boolean}> {
  const coordsParam = waypoints.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
  const query = `alternatives=3&steps=true&geometries=geojson&overview=full`;
  const routedProfile =
    mode === 'driving' ? 'routed-car' : mode === 'cycling' ? 'routed-bike' : 'routed-foot';

  const rawDe = await queryOsrmUrl(
    `https://routing.openstreetmap.de/${routedProfile}/route/v1/driving/${coordsParam}?${query}`,
    signal
  );
  if (rawDe?.length) return {routes: rawDe, usedCarFallback: false};

  const rawPub = await queryOsrmUrl(
    `https://router.project-osrm.org/route/v1/driving/${coordsParam}?${query}`,
    signal
  );
  return {routes: rawPub, usedCarFallback: mode !== 'driving'};
}

export async function calculateFreeOsmRoutes(
  origin: LatLng,
  dest: LatLng,
  mode: TravelMode,
  viaStops: PlaceResult[] = [],
  signal?: AbortSignal
): Promise<RoutingBundleResult> {
  if (navigator.onLine) {
    const corridorPromise = fetchCorridorJunctions(origin, dest, signal);
    const valhallaCosting: 'auto' | 'motorcycle' | 'bicycle' | 'pedestrian' =
      mode === 'driving' ? 'auto' : mode === 'cycling' ? 'motorcycle' : 'pedestrian';

    if (viaStops.length > 0) {
      const locations = [
        {lat: origin.lat, lon: origin.lng, type: 'break' as const},
        ...viaStops.map((v) => ({lat: v.lat, lon: v.lng, type: 'through' as const})),
        {lat: dest.lat, lon: dest.lng, type: 'break' as const},
      ];

      const [trips, corridorJunctions] = await Promise.all([
        queryValhalla(
          locations,
          valhallaCosting,
          {shortest: true, use_highways: 0.2},
          1,
          signal
        ),
        corridorPromise,
      ]);

      const viaNames = viaStops.map((v) => v.name);
      const normalized = trips
        .map((t) => convertValhallaTrip(t, mode, viaNames, false))
        .filter((x): x is NormalizedCandidate => x !== null);

      if (normalized.length > 0) {
        const finalized = finalizeCandidates(
          normalized,
          origin,
          dest,
          mode,
          corridorJunctions,
          true
        );
        void saveRouteToOfflineDb(origin, dest, mode, finalized, viaStops);
        return {routes: finalized, suggestedViaPlaces: corridorJunctions, fromCache: false};
      }

      // OSRM fallback for explicit via stops
      const osrmRes = await fetchOsrmFallback([origin, ...viaStops, dest], mode, signal);
      if (osrmRes.routes?.length) {
        const osrmNorm = osrmRes.routes
          .map((r) => convertOsrmToNormalized(r, mode, osrmRes.usedCarFallback, viaNames, false))
          .filter((x): x is NormalizedCandidate => x !== null);
        const finalized = finalizeCandidates(
          osrmNorm,
          origin,
          dest,
          mode,
          corridorJunctions,
          true
        );
        void saveRouteToOfflineDb(origin, dest, mode, finalized, viaStops);
        return {routes: finalized, suggestedViaPlaces: corridorJunctions, fromCache: false};
      }
    } else {
      const locs = [
        {lat: origin.lat, lon: origin.lng, type: 'break' as const},
        {lat: dest.lat, lon: dest.lng, type: 'break' as const},
      ];

      // Parallel Valhalla discovery:
      // 1) True shortest distance route + 3 alternates across ALL connected drivable roads
      // 2) Rural/local backroad shortcut avoiding major highway loops (use_highways: 0)
      // 3) Standard fastest route + 2 alternates
      // 4) Corridor towns/villages (Overpass + local gazetteer) for readable "via" labels & 1-tap chips
      const [shortestTrips, backroadTrips, fastestTrips, bikeShortcutTrips, corridorJunctions] =
        await Promise.all([
          queryValhalla(locs, valhallaCosting, {shortest: true}, 3, signal),
          queryValhalla(
            locs,
            valhallaCosting,
            {shortest: true, use_highways: 0.0, use_tolls: 0.0},
            2,
            signal
          ),
          queryValhalla(locs, valhallaCosting, {shortest: false}, 2, signal),
          mode === 'cycling'
            ? queryValhalla(
                locs,
                'bicycle',
                {shortest: true, use_roads: 1.0, use_tracks: 0.9},
                2,
                signal
              )
            : Promise.resolve([]),
          corridorPromise,
        ]);

      const candidates: NormalizedCandidate[] = [];
      for (const t of shortestTrips) {
        const c = convertValhallaTrip(t, mode, [], true);
        if (c) candidates.push(c);
      }
      for (const t of backroadTrips) {
        const c = convertValhallaTrip(t, mode, [], true);
        if (c) candidates.push(c);
      }
      for (const t of bikeShortcutTrips) {
        const c = convertValhallaTrip(t, mode, [], true);
        if (c) candidates.push(c);
      }
      for (const t of fastestTrips) {
        const c = convertValhallaTrip(t, mode, [], false);
        if (c) candidates.push(c);
      }

      if (candidates.length > 0) {
        const corridorPool = [...corridorJunctions, ...OFFLINE_GAZETTEER];
        const finalized = finalizeCandidates(candidates, origin, dest, mode, corridorPool, false);
        void saveRouteToOfflineDb(origin, dest, mode, finalized, []);
        return {routes: finalized, suggestedViaPlaces: corridorJunctions, fromCache: false};
      }

      // OSRM fallback if Valhalla was unavailable
      const osrmRes = await fetchOsrmFallback([origin, dest], mode, signal);
      if (osrmRes.routes?.length) {
        const osrmNorm = osrmRes.routes
          .map((r) => convertOsrmToNormalized(r, mode, osrmRes.usedCarFallback, [], false))
          .filter((x): x is NormalizedCandidate => x !== null);
        const corridorPool = [...corridorJunctions, ...OFFLINE_GAZETTEER];
        const finalized = finalizeCandidates(osrmNorm, origin, dest, mode, corridorPool, false);
        void saveRouteToOfflineDb(origin, dest, mode, finalized, []);
        return {routes: finalized, suggestedViaPlaces: corridorJunctions, fromCache: false};
      }
    }
  }

  // Offline / fallback: IndexedDB cache -> Satna Real Road Graph (including cross-border splice) -> Corridor Graph
  const [cached, offlineCorridors] = await Promise.all([
    getRouteFromOfflineDb(origin, dest, mode, viaStops),
    fetchCorridorJunctions(origin, dest, signal).catch(() => []),
  ]);

  const {
    isInsideSatnaRegion,
    routeOfflineSatnaRoadGraph,
    findSatnaCorridorViaSuggestions,
  } = await import('./satnaOfflinePack');

  const originInSatna = isInsideSatnaRegion(origin);
  const destInSatna = isInsideSatnaRegion(dest);

  let enrichedCorridors = offlineCorridors;
  if (originInSatna || destInSatna) {
    const satnaViaSuggestions = await findSatnaCorridorViaSuggestions(origin, dest, 8);
    if (satnaViaSuggestions.length > 0) {
      const seen = new Set<string>(offlineCorridors.map((p) => p.name.toLowerCase()));
      const merged = [...offlineCorridors];
      for (const s of satnaViaSuggestions) {
        if (!seen.has(s.name.toLowerCase())) {
          seen.add(s.name.toLowerCase());
          merged.push(s);
        }
      }
      enrichedCorridors = merged.slice(0, 8);
    }
  }

  if (cached && cached.length > 0) {
    return {routes: cached, suggestedViaPlaces: enrichedCorridors, fromCache: true};
  }

  // Case 1: Both endpoints inside Satna + Border Districts pack
  if (originInSatna && destInSatna) {
    const satnaRoutes = await routeOfflineSatnaRoadGraph(origin, dest, mode, viaStops);
    if (satnaRoutes && satnaRoutes.length > 0) {
      return {routes: satnaRoutes, suggestedViaPlaces: enrichedCorridors, fromCache: true};
    }
  }

  // Case 2: One endpoint outside Satna pack (e.g. default MP city/GPS) -> splice MP highway corridor + Satna Real Road Graph
  if ((originInSatna || destInSatna) && viaStops.length === 0) {
    const satnaGateways: LatLng[] = [
      {lat: 23.8343, lng: 80.3917}, // Katni Border Gateway
      {lat: 24.5362, lng: 81.3037}, // Rewa Border Gateway
      {lat: 24.7215, lng: 80.1880}, // Panna Border Gateway
      {lat: 25.1780, lng: 80.8650}, // Chitrakoot Border Gateway
    ];
    const outsidePt = originInSatna ? dest : origin;
    let bestGate = satnaGateways[0];
    let bestGateDist = Infinity;
    for (const g of satnaGateways) {
      const d = haversineMeters(outsidePt, g);
      if (d < bestGateDist) {
        bestGateDist = d;
        bestGate = g;
      }
    }

    const insideRoutes = originInSatna
      ? await routeOfflineSatnaRoadGraph(origin, bestGate, mode, [])
      : await routeOfflineSatnaRoadGraph(bestGate, dest, mode, []);

    const outsideRoutes = originInSatna
      ? buildOfflineCorridorRoutes(bestGate, dest, mode, [])
      : buildOfflineCorridorRoutes(origin, bestGate, mode, []);

    if (insideRoutes?.length && outsideRoutes.length) {
      const firstHalf = originInSatna ? insideRoutes[0] : outsideRoutes[0];
      const secondHalf = originInSatna ? outsideRoutes[0] : insideRoutes[0];
      const combinedCoords = [...firstHalf.coordinates, ...secondHalf.coordinates.slice(1)];
      const combinedSteps = [
        ...firstHalf.steps.slice(0, -1),
        ...secondHalf.steps,
      ];
      const spliced: RouteAlternative = {
        id: `satna-cross-border-${firstHalf.distanceMeters + secondHalf.distanceMeters}`,
        label: 'Shortest Shortcut',
        isShortcut: true,
        isOfflineEstimate: false,
        viaSummary: `${firstHalf.viaSummary} → ${secondHalf.viaSummary}`,
        distanceMeters: firstHalf.distanceMeters + secondHalf.distanceMeters,
        durationSeconds: firstHalf.durationSeconds + secondHalf.durationSeconds,
        coordinates: combinedCoords,
        steps: combinedSteps,
      };
      return {routes: [spliced], suggestedViaPlaces: enrichedCorridors, fromCache: true};
    }
  }

  const graphRoutes = buildOfflineCorridorRoutes(origin, dest, mode, viaStops);

  return {routes: graphRoutes, suggestedViaPlaces: enrichedCorridors, fromCache: true};
}

export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  if (meters < 10000) return `${(meters / 1000).toFixed(1)} km`;
  return `${Math.round(meters / 1000)} km`;
}

export function formatDuration(seconds: number): string {
  const mins = Math.round(seconds / 60);
  if (mins < 1) return '1 min';
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs} hr ${rem} min` : `${hrs} hr`;
}

export function measurePointAlongRoute(
  route: RouteAlternative,
  tapCoord: LatLng
): InspectedRoutePoint {
  const coords = route.coordinates;
  if (coords.length < 2) {
    return {
      routeId: route.id,
      point: tapCoord,
      coveredMeters: 0,
      remainingMeters: route.distanceMeters,
      remainingSeconds: route.durationSeconds,
    };
  }

  let totalPolylineLen = 0;
  const segLens: number[] = [];
  for (let i = 0; i < coords.length - 1; i++) {
    const d = haversineMeters(
      {lat: coords[i][0], lng: coords[i][1]},
      {lat: coords[i + 1][0], lng: coords[i + 1][1]}
    );
    segLens.push(d);
    totalPolylineLen += d;
  }

  const cosLat = Math.cos((tapCoord.lat * Math.PI) / 180) || 1;
  let bestDist = Infinity;
  let bestSnapped: LatLng = {lat: coords[0][0], lng: coords[0][1]};
  let bestCoveredOnLine = 0;
  let cumDist = 0;

  for (let i = 0; i < coords.length - 1; i++) {
    const aLat = coords[i][0];
    const aLng = coords[i][1];
    const bLat = coords[i + 1][0];
    const bLng = coords[i + 1][1];

    const vx = (bLng - aLng) * cosLat;
    const vy = bLat - aLat;
    const wx = (tapCoord.lng - aLng) * cosLat;
    const wy = tapCoord.lat - aLat;
    const len2 = vx * vx + vy * vy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, (wx * vx + wy * vy) / len2)) : 0;

    const proj: LatLng = {
      lat: aLat + t * (bLat - aLat),
      lng: aLng + t * (bLng - aLng),
    };
    const d = haversineMeters(tapCoord, proj);
    if (d < bestDist) {
      bestDist = d;
      bestSnapped = proj;
      bestCoveredOnLine = cumDist + segLens[i] * t;
    }
    cumDist += segLens[i];
  }

  const ratio =
    totalPolylineLen > 0 ? Math.max(0, Math.min(1, bestCoveredOnLine / totalPolylineLen)) : 0;
  const coveredMeters = Math.round(route.distanceMeters * ratio);
  const remainingMeters = Math.max(0, route.distanceMeters - coveredMeters);
  const remainingSeconds = Math.max(0, Math.round(route.durationSeconds * (1 - ratio)));

  return {
    routeId: route.id,
    point: bestSnapped,
    coveredMeters,
    remainingMeters,
    remainingSeconds,
  };
}

function inferModifierFromPolyline(
  coords: [number, number][],
  stepCoord: [number, number]
): string | undefined {
  if (coords.length < 3) return undefined;
  let nearestIdx = 0;
  let minD = Infinity;
  const target: LatLng = {lat: stepCoord[0], lng: stepCoord[1]};
  for (let i = 0; i < coords.length; i++) {
    const d = haversineMeters(target, {lat: coords[i][0], lng: coords[i][1]});
    if (d < minD) {
      minD = d;
      nearestIdx = i;
    }
  }
  if (nearestIdx <= 0 || nearestIdx >= coords.length - 1) return undefined;

  // Walk ~45m backward & ~45m forward along polyline to capture real intersection bend
  let prevIdx = nearestIdx - 1;
  while (
    prevIdx > 0 &&
    haversineMeters(
      {lat: coords[nearestIdx][0], lng: coords[nearestIdx][1]},
      {lat: coords[prevIdx][0], lng: coords[prevIdx][1]}
    ) < 45
  ) {
    prevIdx--;
  }
  let nextIdx = nearestIdx + 1;
  while (
    nextIdx < coords.length - 1 &&
    haversineMeters(
      {lat: coords[nearestIdx][0], lng: coords[nearestIdx][1]},
      {lat: coords[nextIdx][0], lng: coords[nextIdx][1]}
    ) < 45
  ) {
    nextIdx++;
  }

  const cosLat = Math.cos((coords[nearestIdx][0] * Math.PI) / 180) || 1;
  const v1x = (coords[nearestIdx][1] - coords[prevIdx][1]) * cosLat;
  const v1y = coords[nearestIdx][0] - coords[prevIdx][0];
  const v2x = (coords[nextIdx][1] - coords[nearestIdx][1]) * cosLat;
  const v2y = coords[nextIdx][0] - coords[nearestIdx][0];

  const len1 = Math.hypot(v1x, v1y);
  const len2 = Math.hypot(v2x, v2y);
  if (len1 < 1e-7 || len2 < 1e-7) return undefined;

  // Left turns produce positive cross product (+angle), right turns negative (-angle)
  const cross = v1x * v2y - v1y * v2x;
  const dot = v1x * v2x + v1y * v2y;
  const angleDeg = (Math.atan2(cross, dot) * 180) / Math.PI;

  if (angleDeg >= 105) return 'sharp left';
  if (angleDeg >= 36) return 'left';
  if (angleDeg >= 18) return 'slight left';
  if (angleDeg <= -105) return 'sharp right';
  if (angleDeg <= -36) return 'right';
  if (angleDeg <= -18) return 'slight right';
  return 'straight';
}

export function classifyTurnType(
  maneuverType: string,
  maneuverModifier?: string,
  instruction?: string
): {label: string; modifier?: string} {
  const t = (maneuverType || 'continue').toLowerCase();
  const m = (maneuverModifier || '').toLowerCase();
  const inst = (instruction || '').toLowerCase();

  if (t === 'arrive') {
    return {label: 'Destination', modifier: m || undefined};
  }
  if (t === 'roundabout' || t === 'rotary' || inst.includes('roundabout')) {
    return {label: 'Roundabout', modifier: m || undefined};
  }
  if (m.includes('uturn') || m.includes('u-turn') || inst.includes('u-turn')) {
    return {label: 'U-Turn', modifier: 'uturn'};
  }
  if (t === 'fork') {
    if (m.includes('left') || inst.includes('left')) return {label: 'Fork Left', modifier: 'left'};
    if (m.includes('right') || inst.includes('right')) return {label: 'Fork Right', modifier: 'right'};
    return {label: 'Keep Fork', modifier: m || undefined};
  }
  if (t === 'merge') {
    if (m.includes('left') || inst.includes('left')) return {label: 'Merge Left', modifier: 'left'};
    if (m.includes('right') || inst.includes('right')) return {label: 'Merge Right', modifier: 'right'};
    return {label: 'Merge Ahead', modifier: m || undefined};
  }

  if (m.includes('sharp left') || inst.includes('sharp left')) {
    return {label: 'Sharp Left', modifier: 'sharp left'};
  }
  if (m.includes('slight left') || m.includes('keep left') || inst.includes('slight left') || inst.includes('keep left')) {
    return {label: 'Slight Left', modifier: 'slight left'};
  }
  if (m.includes('left') || inst.includes('turn left')) {
    return {label: 'Left Turn', modifier: 'left'};
  }

  if (m.includes('sharp right') || inst.includes('sharp right')) {
    return {label: 'Sharp Right', modifier: 'sharp right'};
  }
  if (m.includes('slight right') || m.includes('keep right') || inst.includes('slight right') || inst.includes('keep right')) {
    return {label: 'Slight Right', modifier: 'slight right'};
  }
  if (m.includes('right') || inst.includes('turn right')) {
    return {label: 'Right Turn', modifier: 'right'};
  }

  if (t === 'depart') {
    return {label: 'Start Route', modifier: m || 'straight'};
  }
  return {label: 'Go Straight', modifier: m || 'straight'};
}

export function computeLiveNavigationProgress(
  route: RouteAlternative,
  userLocation: LatLng | null
): LiveNavigationProgress {
  const steps = route.steps.length
    ? route.steps
    : [
        {
          instruction: `Follow ${route.label}`,
          roadName: route.viaSummary || 'Route',
          distanceMeters: route.distanceMeters,
          durationSeconds: route.durationSeconds,
          maneuverType: 'arrive',
          location: route.coordinates[route.coordinates.length - 1] ?? [0, 0],
        },
      ];

  // Compute monotonic cumulative distance along the route for each step junction
  const stepPositions: number[] = [];
  let prevOffset = 0;
  for (let i = 0; i < steps.length; i++) {
    if (i === 0) {
      stepPositions.push(0);
      continue;
    }
    if (i === steps.length - 1 && steps[i].maneuverType === 'arrive') {
      stepPositions.push(route.distanceMeters);
      continue;
    }
    const measured = measurePointAlongRoute(route, {
      lat: steps[i].location[0],
      lng: steps[i].location[1],
    });
    const clamped = Math.max(prevOffset, measured.coveredMeters);
    stepPositions.push(clamped);
    prevOffset = clamped;
  }

  let coveredMeters = 0;
  let remainingMeters = route.distanceMeters;
  let remainingSeconds = route.durationSeconds;
  let nextStepIndex = steps.length > 1 ? 1 : 0;

  if (userLocation) {
    const progress = measurePointAlongRoute(route, userLocation);
    coveredMeters = progress.coveredMeters;
    remainingMeters = progress.remainingMeters;
    remainingSeconds = progress.remainingSeconds;

    const offRouteDist = haversineMeters(userLocation, progress.point);

    // Find next turn junction ahead (> 12m past user)
    let foundIdx = -1;
    for (let i = 1; i < steps.length; i++) {
      if (stepPositions[i] > coveredMeters + 12) {
        foundIdx = i;
        break;
      }
    }
    nextStepIndex = foundIdx !== -1 ? foundIdx : steps.length - 1;

    const chosenStep = steps[nextStepIndex];
    const alongRouteMeters = Math.max(0, Math.round(stepPositions[nextStepIndex] - coveredMeters));
    const directMeters = Math.round(
      haversineMeters(userLocation, {lat: chosenStep.location[0], lng: chosenStep.location[1]})
    );
    const distanceToTurnMeters = offRouteDist > 120 ? directMeters : alongRouteMeters;

    const inferredMod =
      chosenStep.maneuverModifier ||
      (chosenStep.maneuverType !== 'arrive' && chosenStep.maneuverType !== 'depart'
        ? inferModifierFromPolyline(route.coordinates, chosenStep.location)
        : undefined);
    const classified = classifyTurnType(chosenStep.maneuverType, inferredMod, chosenStep.instruction);

    return {
      nextStep: chosenStep,
      nextStepIndex,
      distanceToTurnMeters,
      turnTypeLabel: classified.label,
      maneuverType: chosenStep.maneuverType,
      maneuverModifier: classified.modifier,
      remainingMeters,
      remainingSeconds,
      coveredMeters,
    };
  }

  const chosenStep = steps[nextStepIndex];
  const initialDist =
    nextStepIndex > 0
      ? Math.max(
          0,
          Math.round(
            stepPositions[nextStepIndex] > 0
              ? stepPositions[nextStepIndex]
              : steps[0]?.distanceMeters ?? route.distanceMeters
          )
        )
      : route.distanceMeters;

  const inferredMod =
    chosenStep.maneuverModifier ||
    (chosenStep.maneuverType !== 'arrive' && chosenStep.maneuverType !== 'depart'
      ? inferModifierFromPolyline(route.coordinates, chosenStep.location)
      : undefined);
  const classified = classifyTurnType(chosenStep.maneuverType, inferredMod, chosenStep.instruction);

  return {
    nextStep: chosenStep,
    nextStepIndex,
    distanceToTurnMeters: initialDist,
    turnTypeLabel: classified.label,
    maneuverType: chosenStep.maneuverType,
    maneuverModifier: classified.modifier,
    remainingMeters,
    remainingSeconds,
    coveredMeters,
  };
}

