import {
  LatLng,
  PlaceResult,
  RouteAlternative,
  RouteStep,
  TravelMode,
} from '../types/maps';
import {haversineMeters} from './offlineDb';

interface CompactPlace {
  i: string;
  n: string;
  s: string;
  c: string;
  a: number;
  o: number;
  k?: string[];
}

// [u, v, distMeters, hwPenalty, roadName, midCoordsFlat]
type CompactEdge = [number, number, number, number, string, number[]];

interface SatnaRegionPack {
  region: string;
  generatedAt: string;
  places: CompactPlace[];
  nodes: [number, number][];
  edges: CompactEdge[];
}

interface AdjEdge {
  edgeIdx: number;
  to: number;
  dist: number;
  penalty: number;
  roadName: string;
  shape: [number, number][];
}

let loadedPackPromise: Promise<SatnaRegionPack | null> | null = null;
let convertedPlacesCache: PlaceResult[] | null = null;
let adjListCache: AdjEdge[][] | null = null;

const PACK_URL = '/data/satna-region-pack.json';
const PACK_CACHE_NAME = 'wayfinder-data-pack-v1';

export function isInsideSatnaRegion(pt: LatLng): boolean {
  return pt.lat >= 23.70 && pt.lat <= 25.40 && pt.lng >= 79.90 && pt.lng <= 81.70;
}

export async function loadSatnaRegionPack(): Promise<SatnaRegionPack | null> {
  if (loadedPackPromise) return loadedPackPromise;

  loadedPackPromise = (async () => {
    try {
      // 1. Check CacheStorage first so offline reloads are instant
      if (typeof window !== 'undefined' && 'caches' in window) {
        const cache = await caches.open(PACK_CACHE_NAME);
        const cachedResp = await cache.match(PACK_URL);
        if (cachedResp) {
          return (await cachedResp.json()) as SatnaRegionPack;
        }
        const netResp = await fetch(PACK_URL);
        if (netResp.ok) {
          await cache.put(PACK_URL, netResp.clone());
          return (await netResp.json()) as SatnaRegionPack;
        }
      } else {
        const res = await fetch(PACK_URL);
        if (res.ok) return (await res.json()) as SatnaRegionPack;
      }
    } catch {
      // Pack fetch unavailable
    }
    return null;
  })();

  return loadedPackPromise;
}

export async function getSatnaPackPlaces(): Promise<PlaceResult[]> {
  if (convertedPlacesCache) return convertedPlacesCache;
  const pack = await loadSatnaRegionPack();
  if (!pack?.places) return [];

  convertedPlacesCache = pack.places.map((p) => ({
    id: p.i,
    name: p.n,
    subtitle: p.s,
    category: p.c,
    lat: p.a,
    lng: p.o,
    source: 'offline-gazetteer',
    aliases: p.k,
  }));

  return convertedPlacesCache;
}

async function getSatnaRoadAdjacency(): Promise<{
  nodes: [number, number][];
  adj: AdjEdge[][];
} | null> {
  const pack = await loadSatnaRegionPack();
  if (!pack?.nodes?.length || !pack?.edges?.length) return null;

  if (adjListCache) {
    return {nodes: pack.nodes, adj: adjListCache};
  }

  const adj: AdjEdge[][] = Array.from({length: pack.nodes.length}, () => []);
  pack.edges.forEach((edge, edgeIdx) => {
    const [u, v, dist, penalty, roadName, midFlat] = edge;
    const midPairs: [number, number][] = [];
    for (let k = 0; k < midFlat.length - 1; k += 2) {
      midPairs.push([midFlat[k], midFlat[k + 1]]);
    }

    const forwardShape: [number, number][] = [pack.nodes[u], ...midPairs, pack.nodes[v]];
    const reverseShape: [number, number][] = [...forwardShape].reverse();

    adj[u].push({edgeIdx, to: v, dist, penalty, roadName, shape: forwardShape});
    adj[v].push({edgeIdx, to: u, dist, penalty, roadName, shape: reverseShape});
  });

  adjListCache = adj;
  return {nodes: pack.nodes, adj};
}

function findNearestGraphNode(nodes: [number, number][], pt: LatLng): number {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < nodes.length; i++) {
    const d = haversineMeters(pt, {lat: nodes[i][0], lng: nodes[i][1]});
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function runDijkstra(
  adj: AdjEdge[][],
  startIdx: number,
  endIdx: number,
  useHwPenalty: boolean,
  penalizedEdgeIds: Set<number>
): {usedEdges: AdjEdge[]; distMeters: number; scoreCost: number} | null {
  const n = adj.length;
  const distArr = new Float64Array(n).fill(Infinity);
  const scoreArr = new Float64Array(n).fill(Infinity);
  const prevNode = new Int32Array(n).fill(-1);
  const prevEdge: (AdjEdge | null)[] = new Array(n).fill(null);
  const visited = new Uint8Array(n);

  distArr[startIdx] = 0;
  scoreArr[startIdx] = 0;

  // Binary min-heap for sub-5ms queries across 4,000+ nodes
  const heapNode: number[] = [startIdx];
  const heapCost: number[] = [0];

  const push = (node: number, cost: number) => {
    heapNode.push(node);
    heapCost.push(cost);
    let idx = heapNode.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (heapCost[parent] <= heapCost[idx]) break;
      [heapNode[parent], heapNode[idx]] = [heapNode[idx], heapNode[parent]];
      [heapCost[parent], heapCost[idx]] = [heapCost[idx], heapCost[parent]];
      idx = parent;
    }
  };

  const pop = (): [number, number] | null => {
    if (heapNode.length === 0) return null;
    const topN = heapNode[0];
    const topC = heapCost[0];
    const lastN = heapNode.pop()!;
    const lastC = heapCost.pop()!;
    if (heapNode.length > 0) {
      heapNode[0] = lastN;
      heapCost[0] = lastC;
      let i = 0;
      while (true) {
        const l = 2 * i + 1;
        const r = 2 * i + 2;
        let smallest = i;
        if (l < heapNode.length && heapCost[l] < heapCost[smallest]) smallest = l;
        if (r < heapNode.length && heapCost[r] < heapCost[smallest]) smallest = r;
        if (smallest === i) break;
        [heapNode[i], heapNode[smallest]] = [heapNode[smallest], heapNode[i]];
        [heapCost[i], heapCost[smallest]] = [heapCost[smallest], heapCost[i]];
        i = smallest;
      }
    }
    return [topN, topC];
  };

  while (heapNode.length > 0) {
    const popped = pop();
    if (!popped) break;
    const [u] = popped;
    if (visited[u]) continue;
    visited[u] = 1;
    if (u === endIdx) break;

    for (const edge of adj[u]) {
      if (visited[edge.to]) continue;
      const avoidMult = penalizedEdgeIds.has(edge.edgeIdx) ? 2.25 : 1.0;
      const stepCost = edge.dist * (useHwPenalty ? edge.penalty : 1.0) * avoidMult;
      const nextScore = scoreArr[u] + stepCost;
      if (nextScore < scoreArr[edge.to]) {
        scoreArr[edge.to] = nextScore;
        distArr[edge.to] = distArr[u] + edge.dist;
        prevNode[edge.to] = u;
        prevEdge[edge.to] = edge;
        push(edge.to, nextScore);
      }
    }
  }

  if (prevNode[endIdx] === -1 && startIdx !== endIdx) return null;

  const reversed: AdjEdge[] = [];
  let cur = endIdx;
  while (cur !== startIdx && prevEdge[cur]) {
    const e = prevEdge[cur]!;
    reversed.push(e);
    cur = prevNode[cur];
  }
  reversed.reverse();

  return {
    usedEdges: reversed,
    distMeters: distArr[endIdx],
    scoreCost: scoreArr[endIdx],
  };
}

function estimateSpeedMps(mode: TravelMode, weightedFactor = 1.0): number {
  const base = mode === 'driving' ? 11.8 : mode === 'cycling' ? 7.2 : 1.38;
  return base / Math.max(0.95, weightedFactor);
}

function buildStepsAndCoords(
  origin: LatLng,
  dest: LatLng,
  usedEdges: AdjEdge[],
  mode: TravelMode
): {coords: [number, number][]; steps: RouteStep[]; viaSummary: string; totalDist: number; totalSec: number} {
  const coords: [number, number][] = [[origin.lat, origin.lng]];
  const steps: RouteStep[] = [];
  const roadOrder: string[] = [];

  for (const edge of usedEdges) {
    for (const pt of edge.shape) {
      const prev = coords[coords.length - 1];
      if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 0.00005) {
        coords.push(pt);
      }
    }
    const cleanName = edge.roadName.replace(/\broad\b/i, 'Road');
    if (cleanName && !roadOrder.includes(cleanName) && !cleanName.toLowerCase().includes('tertiary')) {
      roadOrder.push(cleanName);
    }

    const lastStep = steps[steps.length - 1];
    const sec = Math.round(edge.dist / estimateSpeedMps(mode, edge.penalty));
    if (lastStep && lastStep.roadName === cleanName && steps.length > 0) {
      lastStep.distanceMeters += edge.dist;
      lastStep.durationSeconds += sec;
    } else {
      steps.push({
        instruction:
          steps.length === 0 ? `Head along ${cleanName}` : `Continue onto ${cleanName}`,
        roadName: cleanName,
        distanceMeters: edge.dist,
        durationSeconds: sec,
        maneuverType: steps.length === 0 ? 'depart' : 'turn',
        location: edge.shape[0],
      });
    }
  }

  coords.push([dest.lat, dest.lng]);

  // Add realistic connector distance from endpoints to nearest road nodes
  const startGap = usedEdges[0]
    ? Math.round(haversineMeters(origin, {lat: usedEdges[0].shape[0][0], lng: usedEdges[0].shape[0][1]}))
    : 0;
  const lastEdge = usedEdges[usedEdges.length - 1];
  const endGap = lastEdge
    ? Math.round(
        haversineMeters(dest, {
          lat: lastEdge.shape[lastEdge.shape.length - 1][0],
          lng: lastEdge.shape[lastEdge.shape.length - 1][1],
        })
      )
    : 0;

  let totalDist = startGap + endGap;
  let totalSec = Math.round((startGap + endGap) / estimateSpeedMps(mode, 1.15));
  for (const e of usedEdges) {
    totalDist += e.dist;
    totalSec += Math.round(e.dist / estimateSpeedMps(mode, e.penalty));
  }

  steps.push({
    instruction: 'Arrive at destination',
    roadName: 'Destination',
    distanceMeters: endGap,
    durationSeconds: Math.round(endGap / estimateSpeedMps(mode, 1.15)),
    maneuverType: 'arrive',
    location: [dest.lat, dest.lng],
  });

  return {
    coords,
    steps,
    viaSummary: roadOrder.slice(0, 3).join(' → ') || 'Satna Offline Road Network',
    totalDist,
    totalSec,
  };
}

export async function routeOfflineSatnaRoadGraph(
  origin: LatLng,
  dest: LatLng,
  mode: TravelMode,
  viaStops: PlaceResult[] = []
): Promise<RouteAlternative[] | null> {
  const graph = await getSatnaRoadAdjacency();
  if (!graph) return null;

  const waypoints: LatLng[] = [
    origin,
    ...viaStops.map((v) => ({lat: v.lat, lng: v.lng})),
    dest,
  ];

  // Helper to solve multi-waypoint sequence
  const solveChain = (useHwPenalty: boolean, penalized: Set<number>): AdjEdge[] | null => {
    const chain: AdjEdge[] = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      const sNode = findNearestGraphNode(graph.nodes, waypoints[i]);
      const eNode = findNearestGraphNode(graph.nodes, waypoints[i + 1]);
      const res = runDijkstra(graph.adj, sNode, eNode, useHwPenalty, penalized);
      if (!res) return null;
      chain.push(...res.usedEdges);
    }
    return chain;
  };

  const results: RouteAlternative[] = [];
  const shortestEdges = solveChain(false, new Set());
  if (!shortestEdges || shortestEdges.length === 0) return null;

  const builtShort = buildStepsAndCoords(origin, dest, shortestEdges, mode);
  results.push({
    id: 'satna-offline-shortest',
    label: viaStops.length > 0 ? 'Via Custom Stop' : 'Shortest Shortcut',
    isShortcut: true,
    isOfflineEstimate: false,
    viaSummary:
      viaStops.length > 0
        ? `${viaStops.map((v) => v.name).join(' → ')} (${builtShort.viaSummary})`
        : builtShort.viaSummary,
    distanceMeters: builtShort.totalDist,
    durationSeconds: builtShort.totalSec,
    coordinates: builtShort.coords,
    steps: builtShort.steps,
  });

  if (viaStops.length === 0) {
    // 2. Main highway weighted variant
    const fastestEdges = solveChain(true, new Set());
    if (fastestEdges && fastestEdges.length > 0) {
      const builtFast = buildStepsAndCoords(origin, dest, fastestEdges, mode);
      if (Math.abs(builtFast.totalDist - builtShort.totalDist) > 400) {
        results.push({
          id: 'satna-offline-highway',
          label: 'Fastest',
          isShortcut: false,
          isOfflineEstimate: false,
          viaSummary: builtFast.viaSummary,
          distanceMeters: builtFast.totalDist,
          durationSeconds: builtFast.totalSec,
          coordinates: builtFast.coords,
          steps: builtFast.steps,
        });
      }
    }

    // 3. Alternate connecting village/district road
    const midSet = new Set<number>();
    const sliceStart = Math.floor(shortestEdges.length * 0.2);
    const sliceEnd = Math.ceil(shortestEdges.length * 0.8);
    for (let i = sliceStart; i < sliceEnd; i++) {
      midSet.add(shortestEdges[i].edgeIdx);
    }
    const altEdges = solveChain(false, midSet);
    if (altEdges && altEdges.length > 0) {
      const builtAlt = buildStepsAndCoords(origin, dest, altEdges, mode);
      if (
        Math.abs(builtAlt.totalDist - builtShort.totalDist) > 650 &&
        builtAlt.totalDist <= builtShort.totalDist * 1.45
      ) {
        results.push({
          id: 'satna-offline-alternate',
          label: 'Local Road Shortcut',
          isShortcut: true,
          isOfflineEstimate: false,
          viaSummary: builtAlt.viaSummary,
          distanceMeters: builtAlt.totalDist,
          durationSeconds: builtAlt.totalSec,
          coordinates: builtAlt.coords,
          steps: builtAlt.steps,
        });
      }
    }
  }

  return results;
}
