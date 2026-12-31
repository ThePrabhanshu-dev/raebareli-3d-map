/** Shared data shapes for the baked world files (public/world/*.json). */

export interface RoadPiece {
  id: number;
  /** highway class, e.g. "residential" */
  h: string;
  n: string;
  nh?: string;
  /** width in meters */
  w: number;
  /** oneway: 0 two-way, 1 forward, -1 reverse */
  ow: number;
  /** bridge flag */
  b: number;
  l?: number;
  /** flat [x,z,x,z,...] meters */
  p: number[];
  /** optional elevation per vertex (bridges) */
  e?: number[];
}

export interface BuildingItem {
  id: number;
  t: string;
  /** kind: 0 residential, 1 commercial, 2 institutional, 3 industrial, 4 religious */
  k: number;
  h: number;
  /** silhouette: 0 none, 1 shikhara, 2 dome */
  s: number;
  /** base elevation in meters (relative to the map origin), sampled from real DEM */
  e?: number;
  n?: string;
  /** 1 = Overture Maps footprint (reduced facade grammar / LOD) */
  o?: number;
  /** optional facade colour override from data_raw/overrides.json ("#rrggbb") */
  c?: string;
  p: number[];
}

export interface WaterArea {
  id: number;
  t: string;
  n?: string;
  p: number[];
}

export interface Waterway {
  id: number;
  k: string;
  w: number;
  n?: string;
  /** flat [x,z,x,z,...] meters */
  p: number[];
  /** real DEM water-surface elevation per vertex (m, relative to origin) */
  e?: number[];
}

export interface RailPiece {
  id: number;
  n?: string;
  p: number[];
}

export interface GreenArea {
  id: number;
  t: string;
  n?: string;
  p: number[];
}

export interface PoiItem {
  id: number;
  n: string;
  c: string;
  k: string;
  x: number;
  z: number;
}

export interface ChunkData {
  cx: number;
  cz: number;
  roads: RoadPiece[];
  buildings: BuildingItem[];
  waterAreas: WaterArea[];
  waterways: Waterway[];
  rails: RailPiece[];
  greens: GreenArea[];
  pois: PoiItem[];
  /** real-terrain height grid (terrainN x terrainN) sampled from the DEM, meters relative to origin */
  terrain?: number[];
  terrainN?: number;
  terrainStep?: number;
  /** optional orthorectified ground/satellite atlas for this chunk (relative to the world base) */
  ground?: string;
  /** resolution of the ground atlas in pixels */
  groundSize?: number;
}

export interface StreetInfo {
  n: string;
  hi: string;
  h: string;
  c: number;
}

export interface ManifestPoi {
  n: string;
  c: string;
  k: string;
  x: number;
  z: number;
}

export interface Chauraha {
  id: number;
  x: number;
  z: number;
  deg: number;
  n: string;
}

export interface StuntSpot {
  x: number;
  z: number;
  yaw: number;
  name: string;
}

export interface HomeSpot {
  /** display name: "Prabhanshu Shukla's House" */
  n: string;
  /** Hindi name board text */
  hi: string;
  /** player start position (inside the gate, facing the lane) */
  x: number;
  z: number;
  yaw: number;
  /** z of the front boundary wall and gate */
  gateZ: number;
  /** base elevation in meters (relative to the map origin), sampled from the real DEM */
  y?: number;
}

export interface Manifest {
  name: string;
  version: number;
  attribution: string;
  source: string;
  fetchedAt: string;
  origin: { lat: number; lon: number; R: number };
  bounds: { south: number; west: number; north: number; east: number; minX: number; maxX: number; minZ: number; maxZ: number };
  chunkSize: number;
  chunks: [number, number, number][];
  streets: StreetInfo[];
  pois: ManifestPoi[];
  zones: { n: string; k: string; x: number; z: number }[];
  landmarks: {
    station: { n: string; x: number; z: number } | null;
    chaurahas: Chauraha[];
    stunts: StuntSpot[];
    home?: HomeSpot | null;
    spawn: { x: number; z: number; yaw: number; label: string };
  };
  spawn: { x: number; z: number; yaw: number; label: string };
  stats: Record<string, number>;
}

/** Directed road graph: nodes [x,z], edges [from,to,lengthM,speedKmh,streetIdx(-1 none),highwayIdx]. */
export interface RoadGraphData {
  v: number;
  hw: string[];
  streets: string[];
  n: [number, number][];
  e: [number, number, number, number, number, number][];
}

/** Human readable name for an unnamed OSM road class. */
export function highwayLabel(h: string): string {
  switch (h) {
    case 'trunk': case 'trunk_link': return 'Trunk Road';
    case 'primary': case 'primary_link': return 'Main Road';
    case 'secondary': case 'secondary_link': return 'City Road';
    case 'tertiary': case 'tertiary_link': return 'Link Road';
    case 'residential': return 'Residential Lane';
    case 'unclassified': return 'City Lane';
    case 'service': return 'Service Lane';
    case 'living_street': return 'Living Street';
    case 'pedestrian': return 'Pedestrian Street';
    case 'footway': return 'Footpath';
    case 'track': return 'Track';
    case 'motorway': return 'Expressway';
    default: return 'Road';
  }
}

/** Road display name: OSM name, Hindi name, or a class label. */
export function roadName(r: { n: string; nh?: string; h: string }): string {
  return r.n || r.nh || highwayLabel(r.h);
}
