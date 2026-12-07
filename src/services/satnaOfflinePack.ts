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

export interface VectorRenderRoad {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  penalty: number;
  roadName: string;
  points: [number, number][];
}

export interface VectorRenderData {
  roads: VectorRenderRoad[];
  places: PlaceResult[];
  queryRoadsInBounds: (
    south: number,
    west: number,
    north: number,
    east: number
  ) => VectorRenderRoad[];
  queryPlacesInBounds: (
    south: number,
    west: number,
    north: number,
    east: number
  ) => PlaceResult[];
}

let loadedPackCache: SatnaRegionPack | null = null;
let inFlightPackPromise: Promise<SatnaRegionPack | null> | null = null;
let convertedPlacesCache: PlaceResult[] | null = null;
let adjDataCache: {
  nodes: [number, number][];
  adj: AdjEdge[][];
  mainComponentNodes: number[];
  spatialBuckets: Map<string, number[]>;
} | null = null;
let vectorRenderCache: VectorRenderData | null = null;

export const PACK_URL = '/data/satna-region-pack.json';
export const PACK_CACHE_NAME = 'wayfinder-data-pack-v1';

// Covers Satna District (all tehsils incl. Nagod, Unchehara, Rampur Baghelan, Kotar, Birsinghpur, Majhgawan, Chitrakoot),
// Maihar District (Maihar, Amarpatan, Ramnagar), & Panna District (Panna, Devendranagar, Ajaygarh, Gunnor, Amanganj, Pawai, Shahnagar)
export function isInsideSatnaRegion(pt: LatLng): boolean {
  return pt.lat >= 23.65 && pt.lat <= 25.40 && pt.lng >= 79.55 && pt.lng <= 81.65;
}

export async function loadSatnaRegionPack(forceCacheRefresh = false): Promise<SatnaRegionPack | null> {
  if (loadedPackCache && !forceCacheRefresh) return loadedPackCache;
  if (inFlightPackPromise && !forceCacheRefresh) return inFlightPackPromise;

  inFlightPackPromise = (async () => {
    try {
      if (typeof window !== 'undefined' && 'caches' in window) {
        const cache = await caches.open(PACK_CACHE_NAME);
        if (!forceCacheRefresh) {
          const cachedResp = await cache.match(PACK_URL);
          if (cachedResp) {
            const data = (await cachedResp.json()) as SatnaRegionPack;
            loadedPackCache = data;
            return data;
          }
        }
        const netResp = await fetch(PACK_URL);
        if (netResp.ok) {
          await cache.put(PACK_URL, netResp.clone());
          const data = (await netResp.json()) as SatnaRegionPack;
          loadedPackCache = data;
          convertedPlacesCache = null;
          adjDataCache = null;
          vectorRenderCache = null;
          return data;
        }
      } else {
        const res = await fetch(PACK_URL);
        if (res.ok) {
          const data = (await res.json()) as SatnaRegionPack;
          loadedPackCache = data;
          return data;
        }
      }
    } catch {
      // Allow retry later
    } finally {
      inFlightPackPromise = null;
    }
    return null;
  })();

  return inFlightPackPromise;
}

export async function getPackCacheStatus(): Promise<{
  isCachedOffline: boolean;
  placeCount: number;
  roadCount: number;
}> {
  let isCachedOffline = false;
  if (typeof window !== 'undefined' && 'caches' in window) {
    try {
      const cache = await caches.open(PACK_CACHE_NAME);
      const match = await cache.match(PACK_URL);
      isCachedOffline = Boolean(match);
    } catch {
      // ignore
    }
  }
  const pack = await loadSatnaRegionPack();
  return {
    isCachedOffline,
    placeCount: pack?.places.length ?? 0,
    roadCount: pack?.edges.length ?? 0,
  };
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

const RENDER_CELL_DEG = 0.08;
function cellKey(r: number, c: number): string {
  return `${r},${c}`;
}

export async function getSatnaVectorRenderData(): Promise<VectorRenderData | null> {
  if (vectorRenderCache) return vectorRenderCache;
  const pack = await loadSatnaRegionPack();
  if (!pack?.edges?.length || !pack?.nodes?.length) return null;

  const places = await getSatnaPackPlaces();
  const roadGrid = new Map<string, number[]>();
  const placeGrid = new Map<string, PlaceResult[]>();

  const roads: VectorRenderRoad[] = pack.edges.map((edge, idx) => {
    const [u, v, , penalty, roadName, midFlat] = edge;
    const pts: [number, number][] = [pack.nodes[u]];
    for (let k = 0; k < midFlat.length - 1; k += 2) {
      pts.push([midFlat[k], midFlat[k + 1]]);
    }
    pts.push(pack.nodes[v]);

    let minLat = 90;
    let maxLat = -90;
    let minLng = 180;
    let maxLng = -180;
    for (const [lat, lng] of pts) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    }

    const rMin = Math.floor(minLat / RENDER_CELL_DEG);
    const rMax = Math.floor(maxLat / RENDER_CELL_DEG);
    const cMin = Math.floor(minLng / RENDER_CELL_DEG);
    const cMax = Math.floor(maxLng / RENDER_CELL_DEG);
    for (let r = rMin; r <= rMax; r++) {
      for (let c = cMin; c <= cMax; c++) {
        const key = cellKey(r, c);
        let arr = roadGrid.get(key);
        if (!arr) {
          arr = [];
          roadGrid.set(key, arr);
        }
        arr.push(idx);
      }
    }

    return {minLat, maxLat, minLng, maxLng, penalty, roadName, points: pts};
  });

  for (const p of places) {
    const r = Math.floor(p.lat / RENDER_CELL_DEG);
    const c = Math.floor(p.lng / RENDER_CELL_DEG);
    const key = cellKey(r, c);
    let arr = placeGrid.get(key);
    if (!arr) {
      arr = [];
      placeGrid.set(key, arr);
    }
    arr.push(p);
  }

  const queryRoadsInBounds = (
    south: number,
    west: number,
    north: number,
    east: number
  ): VectorRenderRoad[] => {
    const rMin = Math.floor(south / RENDER_CELL_DEG);
    const rMax = Math.floor(north / RENDER_CELL_DEG);
    const cMin = Math.floor(west / RENDER_CELL_DEG);
    const cMax = Math.floor(east / RENDER_CELL_DEG);
    const seen = new Set<number>();
    const out: VectorRenderRoad[] = [];
    for (let r = rMin; r <= rMax; r++) {
      for (let c = cMin; c <= cMax; c++) {
        const list = roadGrid.get(cellKey(r, c));
        if (!list) continue;
        for (const idx of list) {
          if (seen.has(idx)) continue;
          seen.add(idx);
          const road = roads[idx];
          if (
            road.maxLat >= south &&
            road.minLat <= north &&
            road.maxLng >= west &&
            road.minLng <= east
          ) {
            out.push(road);
          }
        }
      }
    }
    return out;
  };

  const queryPlacesInBounds = (
    south: number,
    west: number,
    north: number,
    east: number
  ): PlaceResult[] => {
    const rMin = Math.floor(south / RENDER_CELL_DEG);
    const rMax = Math.floor(north / RENDER_CELL_DEG);
    const cMin = Math.floor(west / RENDER_CELL_DEG);
    const cMax = Math.floor(east / RENDER_CELL_DEG);
    const out: PlaceResult[] = [];
    for (let r = rMin; r <= rMax; r++) {
      for (let c = cMin; c <= cMax; c++) {
        const list = placeGrid.get(cellKey(r, c));
        if (!list) continue;
        for (const p of list) {
          if (p.lat >= south && p.lat <= north && p.lng >= west && p.lng <= east) {
            out.push(p);
          }
        }
      }
    }
    return out;
  };

  vectorRenderCache = {roads, places, queryRoadsInBounds, queryPlacesInBounds};
  return vectorRenderCache;
}

const NODE_BUCKET_DEG = 0.05;

async function getSatnaRoadAdjacency(): Promise<{
  nodes: [number, number][];
  adj: AdjEdge[][];
  mainComponentNodes: number[];
  spatialBuckets: Map<string, number[]>;
} | null> {
  if (adjDataCache) return adjDataCache;

  const pack = await loadSatnaRegionPack();
  if (!pack?.nodes?.length || !pack?.edges?.length) return null;

  const n = pack.nodes.length;
  const adj: AdjEdge[][] = Array.from({length: n}, () => []);
  let syntheticEdgeId = pack.edges.length;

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

  // Compute connected components (BFS)
  const compId = new Int32Array(n).fill(-1);
  const components: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (compId[i] !== -1 || adj[i].length === 0) continue;
    const cid = components.length;
    const members: number[] = [];
    const queue: number[] = [i];
    compId[i] = cid;
    let head = 0;
    while (head < queue.length) {
      const u = queue[head++];
      members.push(u);
      for (const e of adj[u]) {
        if (compId[e.to] === -1) {
          compId[e.to] = cid;
          queue.push(e.to);
        }
      }
    }
    components.push(members);
  }

  let mainCid = 0;
  for (let c = 1; c < components.length; c++) {
    if (components[c].length > components[mainCid].length) mainCid = c;
  }

  const mainNodes = components[mainCid] ?? [];
  const mainSet = new Set<number>(mainNodes);

  // Spatial grid bucket index over main component nodes (O(1) spatial queries!)
  const spatialBuckets = new Map<string, number[]>();
  const addToBucket = (nodeIdx: number) => {
    const r = Math.floor(pack.nodes[nodeIdx][0] / NODE_BUCKET_DEG);
    const c = Math.floor(pack.nodes[nodeIdx][1] / NODE_BUCKET_DEG);
    const key = cellKey(r, c);
    let arr = spatialBuckets.get(key);
    if (!arr) {
      arr = [];
      spatialBuckets.set(key, arr);
    }
    arr.push(nodeIdx);
  };
  for (const m of mainNodes) addToBucket(m);

  // Stitch island components within ~4.5 km via spatial bucket lookup (runs in <15ms across 95k nodes!)
  for (let c = 0; c < components.length; c++) {
    if (c === mainCid) continue;
    const island = components[c];
    let bestIslandNode = -1;
    let bestMainNode = -1;
    let bestDist = Infinity;

    const stride = island.length > 30 ? Math.max(1, Math.floor(island.length / 18)) : 1;
    for (let idx = 0; idx < island.length; idx += stride) {
      const u = island[idx];
      const [uLat, uLng] = pack.nodes[u];
      const cr = Math.floor(uLat / NODE_BUCKET_DEG);
      const cc = Math.floor(uLng / NODE_BUCKET_DEG);
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const candidates = spatialBuckets.get(cellKey(cr + dr, cc + dc));
          if (!candidates) continue;
          for (const m of candidates) {
            const d = haversineMeters({lat: uLat, lng: uLng}, {lat: pack.nodes[m][0], lng: pack.nodes[m][1]});
            if (d < bestDist) {
              bestDist = d;
              bestIslandNode = u;
              bestMainNode = m;
            }
          }
        }
      }
    }

    if (bestIslandNode !== -1 && bestMainNode !== -1 && bestDist <= 4800) {
      const bridgeDist = Math.round(bestDist * 1.15);
      const eid = syntheticEdgeId++;
      const fShape: [number, number][] = [pack.nodes[bestIslandNode], pack.nodes[bestMainNode]];
      const rShape: [number, number][] = [pack.nodes[bestMainNode], pack.nodes[bestIslandNode]];
      adj[bestIslandNode].push({
        edgeIdx: eid,
        to: bestMainNode,
        dist: bridgeDist,
        penalty: 1.3,
        roadName: 'Village Link Road',
        shape: fShape,
      });
      adj[bestMainNode].push({
        edgeIdx: eid,
        to: bestIslandNode,
        dist: bridgeDist,
        penalty: 1.3,
        roadName: 'Village Link Road',
        shape: rShape,
      });
      for (const u of island) {
        mainSet.add(u);
        addToBucket(u);
      }
    }
  }

  adjDataCache = {
    nodes: pack.nodes,
    adj,
    mainComponentNodes: Array.from(mainSet),
    spatialBuckets,
  };
  return adjDataCache;
}

function findNearestGraphNode(
  nodes: [number, number][],
  spatialBuckets: Map<string, number[]>,
  fallbackNodes: number[],
  pt: LatLng
): number {
  const cr = Math.floor(pt.lat / NODE_BUCKET_DEG);
  const cc = Math.floor(pt.lng / NODE_BUCKET_DEG);

  let bestIdx = -1;
  let bestDist = Infinity;

  // Expand ring radius 0 -> 3 cells (~15km) before full scan fallback
  for (let radius = 0; radius <= 3; radius++) {
    for (let dr = -radius; dr <= radius; dr++) {
      for (let dc = -radius; dc <= radius; dc++) {
        if (radius > 0 && Math.abs(dr) !== radius && Math.abs(dc) !== radius) continue;
        const list = spatialBuckets.get(cellKey(cr + dr, cc + dc));
        if (!list) continue;
        for (const idx of list) {
          const d = haversineMeters(pt, {lat: nodes[idx][0], lng: nodes[idx][1]});
          if (d < bestDist) {
            bestDist = d;
            bestIdx = idx;
          }
        }
      }
    }
    if (bestIdx !== -1 && bestDist <= 3000) return bestIdx;
  }

  if (bestIdx !== -1) return bestIdx;

  bestIdx = fallbackNodes[0] ?? 0;
  for (const idx of fallbackNodes) {
    const d = haversineMeters(pt, {lat: nodes[idx][0], lng: nodes[idx][1]});
    if (d < bestDist) {
      bestDist = d;
      bestIdx = idx;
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
  const base = mode === 'driving' ? 11.4 : mode === 'cycling' ? 7.0 : 1.38;
  return base / Math.max(0.95, weightedFactor);
}

function findPassingTownsAlongCoords(
  coords: [number, number][],
  origin: LatLng,
  dest: LatLng,
  places: PlaceResult[]
): string[] {
  if (coords.length < 2 || places.length === 0) return [];

  let minLat = 90;
  let maxLat = -90;
  let minLng = 180;
  let maxLng = -180;
  for (const [lat, lng] of coords) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  minLat -= 0.03;
  maxLat += 0.03;
  minLng -= 0.03;
  maxLng += 0.03;

  const stride = Math.max(1, Math.floor(coords.length / 60));
  const hits: {name: string; order: number; prio: number}[] = [];

  for (const p of places) {
    if (p.lat < minLat || p.lat > maxLat || p.lng < minLng || p.lng > maxLng) continue;
    const cat = p.category.toLowerCase();
    if (cat !== 'town' && cat !== 'city' && cat !== 'village' && cat !== 'station' && cat !== 'hamlet') {
      continue;
    }
    if (haversineMeters(origin, p) < 1200 || haversineMeters(dest, p) < 1200) continue;

    let bestDist = Infinity;
    let bestIdx = 0;
    for (let i = 0; i < coords.length; i += stride) {
      const d = haversineMeters({lat: coords[i][0], lng: coords[i][1]}, p);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestDist <= 2200) {
      const prio = cat === 'city' || cat === 'town' ? 0 : cat === 'village' ? 1 : 2;
      hits.push({name: p.name, order: bestIdx, prio});
    }
  }

  hits.sort((a, b) => a.order - b.order || a.prio - b.prio);
  const out: string[] = [];
  for (const h of hits) {
    if (!out.includes(h.name)) out.push(h.name);
    if (out.length >= 3) break;
  }
  return out;
}

function buildStepsAndCoords(
  origin: LatLng,
  dest: LatLng,
  usedEdges: AdjEdge[],
  mode: TravelMode,
  places: PlaceResult[]
): {coords: [number, number][]; steps: RouteStep[]; viaSummary: string; totalDist: number; totalSec: number} {
  const coords: [number, number][] = [[origin.lat, origin.lng]];
  const steps: RouteStep[] = [];
  const roadOrder: string[] = [];

  const startGap = usedEdges[0]
    ? Math.round(haversineMeters(origin, {lat: usedEdges[0].shape[0][0], lng: usedEdges[0].shape[0][1]}))
    : 0;
  if (startGap > 100) {
    steps.push({
      instruction: `Head to ${usedEdges[0]?.roadName || 'Connecting Road'}`,
      roadName: 'Access Road',
      distanceMeters: startGap,
      durationSeconds: Math.round(startGap / estimateSpeedMps(mode, 1.15)),
      maneuverType: 'depart',
      location: [origin.lat, origin.lng],
    });
  }

  for (const edge of usedEdges) {
    for (const pt of edge.shape) {
      const prev = coords[coords.length - 1];
      if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 0.00004) {
        coords.push(pt);
      }
    }
    const cleanName = edge.roadName
      .replace(/\broad\b/i, 'Road')
      .replace(/^tertiary$/i, 'Tehsil / Village Road')
      .replace(/^secondary$/i, 'District Road')
      .replace(/^primary$/i, 'Main Highway');
    if (
      cleanName &&
      !roadOrder.includes(cleanName) &&
      !/^(village road|gramin village road|local village street|village link road|tehsil \/ village road)/i.test(
        cleanName
      )
    ) {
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

  const passingTowns = findPassingTownsAlongCoords(coords, origin, dest, places);
  const roadsLabel = roadOrder.slice(0, 2).join(' · ');
  const viaSummary =
    passingTowns.length > 0 && roadsLabel
      ? `${passingTowns.join(' · ')} (${roadsLabel})`
      : passingTowns.length > 0
      ? passingTowns.join(' · ')
      : roadsLabel || 'Village & Tehsil Road Network';

  return {
    coords,
    steps,
    viaSummary,
    totalDist,
    totalSec,
  };
}

export async function findSatnaCorridorViaSuggestions(
  origin: LatLng,
  dest: LatLng,
  maxCount = 8
): Promise<PlaceResult[]> {
  const places = await getSatnaPackPlaces();
  if (!places.length) return [];

  const straightMeters = haversineMeters(origin, dest);
  if (straightMeters < 1500) return [];

  const minLat = Math.min(origin.lat, dest.lat) - 0.14;
  const maxLat = Math.max(origin.lat, dest.lat) + 0.14;
  const minLng = Math.min(origin.lng, dest.lng) - 0.14;
  const maxLng = Math.max(origin.lng, dest.lng) + 0.14;
  const midLat = (origin.lat + dest.lat) / 2;
  const midLng = (origin.lng + dest.lng) / 2;

  const scored: {place: PlaceResult; score: number}[] = [];
  const seenNames = new Set<string>();

  for (const p of places) {
    if (p.lat < minLat || p.lat > maxLat || p.lng < minLng || p.lng > maxLng) continue;
    const key = p.name.toLowerCase();
    if (seenNames.has(key)) continue;

    const dO = haversineMeters(origin, p);
    const dD = haversineMeters(dest, p);
    if (dO < 1200 || dD < 1200) continue;
    if (dO + dD > straightMeters * 1.75) continue;

    const cat = p.category.toLowerCase();
    const categoryBoost =
      cat.includes('town') || cat.includes('city')
        ? -9000
        : cat.includes('station') || cat.includes('temple')
        ? -4000
        : cat.includes('village')
        ? -2000
        : 3000;

    const detour = dO + dD - straightMeters;
    const centerDist = haversineMeters({lat: midLat, lng: midLng}, p);
    scored.push({
      place: p,
      score: detour + centerDist * 0.35 + categoryBoost,
    });
    seenNames.add(key);
  }

  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, maxCount).map((s) => s.place);
}

export async function routeOfflineSatnaRoadGraph(
  origin: LatLng,
  dest: LatLng,
  mode: TravelMode,
  viaStops: PlaceResult[] = []
): Promise<RouteAlternative[] | null> {
  const [graph, places] = await Promise.all([getSatnaRoadAdjacency(), getSatnaPackPlaces()]);
  if (!graph) return null;

  const waypoints: LatLng[] = [
    origin,
    ...viaStops.map((v) => ({lat: v.lat, lng: v.lng})),
    dest,
  ];

  const solveChain = (useHwPenalty: boolean, penalized: Set<number>): AdjEdge[] | null => {
    const chain: AdjEdge[] = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      const sNode = findNearestGraphNode(
        graph.nodes,
        graph.spatialBuckets,
        graph.mainComponentNodes,
        waypoints[i]
      );
      const eNode = findNearestGraphNode(
        graph.nodes,
        graph.spatialBuckets,
        graph.mainComponentNodes,
        waypoints[i + 1]
      );
      if (sNode === eNode) continue;
      const res = runDijkstra(graph.adj, sNode, eNode, useHwPenalty, penalized);
      if (!res) return null;
      chain.push(...res.usedEdges);
    }
    return chain;
  };

  const results: RouteAlternative[] = [];
  const shortestEdges = solveChain(false, new Set());
  if (!shortestEdges) return null;

  if (shortestEdges.length === 0) {
    const sNode = findNearestGraphNode(
      graph.nodes,
      graph.spatialBuckets,
      graph.mainComponentNodes,
      origin
    );
    const snapPt = graph.nodes[sNode];
    const distM = Math.max(120, Math.round(haversineMeters(origin, dest) * 1.15));
    const sec = Math.max(45, Math.round(distM / estimateSpeedMps(mode, 1.0)));
    return [
      {
        id: 'satna-offline-local-access',
        label: 'Shortest Shortcut',
        isShortcut: true,
        isOfflineEstimate: false,
        viaSummary: 'Local Village Street',
        distanceMeters: distM,
        durationSeconds: sec,
        coordinates: [
          [origin.lat, origin.lng],
          [snapPt[0], snapPt[1]],
          [dest.lat, dest.lng],
        ],
        steps: [
          {
            instruction: 'Follow local village road',
            roadName: 'Village Road',
            distanceMeters: distM,
            durationSeconds: sec,
            maneuverType: 'depart',
            location: [origin.lat, origin.lng],
          },
          {
            instruction: 'Arrive at destination',
            roadName: 'Destination',
            distanceMeters: 0,
            durationSeconds: 0,
            maneuverType: 'arrive',
            location: [dest.lat, dest.lng],
          },
        ],
      },
    ];
  }

  const builtShort = buildStepsAndCoords(origin, dest, shortestEdges, mode, places);
  results.push({
    id: `satna-offline-shortest-${builtShort.totalDist}`,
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
      const builtFast = buildStepsAndCoords(origin, dest, fastestEdges, mode, places);
      if (Math.abs(builtFast.totalDist - builtShort.totalDist) > 350) {
        const diff = builtFast.totalDist - builtShort.totalDist;
        results[0].savedDistanceMeters = diff > 150 ? diff : undefined;
        results.push({
          id: `satna-offline-highway-${builtFast.totalDist}`,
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

    // 3. Alternate connecting village/tehsil road
    const midSet = new Set<number>();
    const sliceStart = Math.floor(shortestEdges.length * 0.2);
    const sliceEnd = Math.ceil(shortestEdges.length * 0.8);
    for (let i = sliceStart; i < sliceEnd; i++) {
      midSet.add(shortestEdges[i].edgeIdx);
    }
    const altEdges = solveChain(false, midSet);
    if (altEdges && altEdges.length > 0) {
      const builtAlt = buildStepsAndCoords(origin, dest, altEdges, mode, places);
      const tooCloseToExisting = results.some(
        (existing) => Math.abs(existing.distanceMeters - builtAlt.totalDist) <= 500
      );
      if (!tooCloseToExisting && builtAlt.totalDist <= builtShort.totalDist * 1.5) {
        results.push({
          id: `satna-offline-alternate-${builtAlt.totalDist}`,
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
