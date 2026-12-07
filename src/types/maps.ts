export interface LatLng {
  lat: number;
  lng: number;
}

export type TravelMode = 'driving' | 'cycling' | 'walking';

export type MapThemeStyle = 'vibrant' | 'osm' | 'terrain' | 'satellite';

export interface PlaceResult {
  id: string;
  name: string;
  subtitle: string;
  category: string;
  lat: number;
  lng: number;
  source: 'osm' | 'cached' | 'offline-gazetteer' | 'map-tap';
  saved?: boolean;
  timestamp?: number;
  aliases?: string[];
}

export interface RouteStep {
  instruction: string;
  roadName: string;
  distanceMeters: number;
  durationSeconds: number;
  maneuverType: string;
  maneuverModifier?: string;
  location: [number, number]; // [lat, lng]
}

export interface RouteAlternative {
  id: string;
  label:
    | 'Fastest'
    | 'Shortest Shortcut'
    | 'Fastest & Shortest'
    | 'Local Road Shortcut'
    | 'Via Custom Stop'
    | 'Alternate'
    | 'Offline Corridor'
    | 'Offline Direct';
  isShortcut: boolean;
  isOfflineEstimate: boolean;
  viaSummary: string;
  viaNodeName?: string;
  distanceMeters: number;
  durationSeconds: number;
  coordinates: [number, number][]; // [lat, lng][]
  steps: RouteStep[];
  savedDistanceMeters?: number;
}

export interface OfflineRegion {
  id: string;
  name: string;
  center: LatLng;
  zoomMin: number;
  zoomMax: number;
  tileCount: number;
  savedAt: number;
}

export interface InspectedRoutePoint {
  routeId: string;
  point: LatLng;
  coveredMeters: number;
  remainingMeters: number;
  remainingSeconds: number;
}

export interface LiveNavigationProgress {
  nextStep: RouteStep;
  nextStepIndex: number;
  distanceToTurnMeters: number;
  turnTypeLabel: string;
  maneuverType: string;
  maneuverModifier?: string;
  remainingMeters: number;
  remainingSeconds: number;
  coveredMeters: number;
}

