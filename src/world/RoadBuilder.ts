/**
 * RoadBuilder.ts
 * Turns real OSM road pieces of one chunk into merged ribbon geometry:
 *   - asphalt ribbon (markings come from the canvas texture)
 *   - raised sidewalks + curbs on both sides of city streets
 *   - elevated bridge decks with piers and railings (roads are already baked with elevation)
 *   - circular junction pads at 3+ way intersections
 *   - footpaths / pedestrian streets as concrete ribbons
 *   - potholes: ragged dark decals merged into the concrete mesh (deterministic
 *     per road piece, no extra draw call) and returned as {x,z,r} for gameplay
 *   - projected road decals (also merged into the concrete mesh, no extra draw call):
 *     repaired asphalt patches, oil stains, tyre skids, kerb dirt, zebra crossings
 *     and raised rumble strips (speed breakers) with real height
 * Also returns RoadSegments (for TrafficAI / PedestrianAI / street names) and
 * street-light spots for the global instanced light field.
 */
import type { ChunkData, RoadPiece } from './types';
import { GeoBuilder, flatToVec, seededRandom, type Vec3 } from './GeomUtil';

export const SIDEWALK_ROADS = new Set([
  'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street',
  'primary_link', 'secondary_link', 'tertiary_link', 'trunk_link',
]);
export const FOOT_ROADS = new Set(['footway', 'pedestrian', 'path', 'steps', 'cycleway', 'bridleway']);
const MOTOR = new Set([
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential',
  'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link',
  'tertiary_link', 'road', 'track',
]);

export interface LightSpot {
  x: number;
  z: number;
  y: number;
  yaw: number;
}

export interface RoadSegment {
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  w: number;
  h: string;
  n: string;
  nh: string;
  b: number;
}

export interface Pothole {
  x: number;
  z: number;
  /** gameplay radius in meters */
  r: number;
}

export interface RoadBuildResult {
  segments: RoadSegment[];
  lights: LightSpot[];
  potholes: Pothole[];
}

const POTHOLE_RING = 6;
/** [scale, y offset above the road, r, g, b] layers from the ragged lip to the dark core */
const POTHOLE_LAYERS: [number, number, number, number, number][] = [
  [1, 0.002, 0.2, 0.19, 0.18],
  [0.66, 0.005, 0.075, 0.075, 0.08],
  [0.34, 0.008, 0.018, 0.018, 0.022],
];

/**
 * Height (above the road ribbon) of every decal layer. Small gaps between the
 * layers keep them from z-fighting with each other or with the potholes.
 */
const DECAL_Y = {
  patch: 0.01,
  oil: 0.014,
  skid: 0.02,
  dirt: 0.026,
  zebra: 0.03,
};

/** Up-facing triangle fan from a centre point to a closed ring of [x,z] points. */
function potholeFan(gb: GeoBuilder, cx: number, cz: number, y: number, ring: number[][], r: number, g: number, b: number): void {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i], c = ring[(i + 1) % n];
    // normal y of (centre, a, c) = (a.z-cz)*(c.x-cx) - (a.x-cx)*(c.z-cz)
    const ny = (a[1] - cz) * (c[0] - cx) - (a[0] - cx) * (c[1] - cz);
    const B = ny >= 0 ? a : c;
    const C = ny >= 0 ? c : a;
    gb.addTri(
      [cx, y, cz], [B[0], y, B[1]], [C[0], y, C[1]],
      [cx * 0.45, cz * 0.45], [B[0] * 0.45, B[1] * 0.45], [C[0] * 0.45, C[1] * 0.45],
      r, g, b,
    );
  }
}

/**
 * Scatter potholes along one motor road piece (wheel-track positions, ragged
 * shape, three nested dark layers) and record their gameplay footprints.
 */
function addPotholes(concrete: GeoBuilder, pts: Vec3[], nrm: Float32Array, cum: number[], hw: number, pieceId: number, out: Pothole[]): void {
  const total = cum[cum.length - 1];
  if (total < 16) return;
  const rnd = seededRandom((Math.imul(pieceId | 0, 7919) + 17) >>> 0);
  const count = Math.floor(total / 28 + rnd() * 0.8);
  for (let k = 0; k < count; k++) {
    const s = 6 + rnd() * (total - 12);
    let i = 0;
    while (i < pts.length - 2 && cum[i + 1] < s) i++;
    const len = Math.max(1e-4, cum[i + 1] - cum[i]);
    const t = Math.min(1, Math.max(0, (s - cum[i]) / len));
    const a = pts[i], b = pts[i + 1];
    const px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t, pz = a.z + (b.z - a.z) * t;
    let nx = nrm[i * 2], nz = nrm[i * 2 + 1];
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl; nz /= nl;
    const tx = -nz, tz = nx; // road tangent
    const side = rnd() < 0.5 ? -1 : 1;
    const lat = side * hw * (0.2 + rnd() * 0.34);
    const rad = 0.32 + rnd() * 0.55;
    const x = px + nx * lat, z = pz + nz * lat;
    const y = py + 0.066;
    const shape: number[][] = [];
    for (let j = 0; j < POTHOLE_RING; j++) {
      const ang = (j / POTHOLE_RING) * Math.PI * 2 + rnd() * 0.22;
      const rr = 0.8 + rnd() * 0.38;
      shape.push([Math.cos(ang) * rr * 1.28, Math.sin(ang) * rr * 0.84]);
    }
    for (const L of POTHOLE_LAYERS) {
      const ring: number[][] = [];
      for (let j = 0; j < POTHOLE_RING; j++) {
        const lx = shape[j][0] * rad * L[0], lz = shape[j][1] * rad * L[0];
        ring.push([x + tx * lx + nx * lz, z + tz * lx + nz * lz]);
      }
      potholeFan(concrete, x, z, y + L[1], ring, L[2], L[3], L[4]);
    }
    out.push({ x, z, r: rad * 0.82 });
  }
}

/** Lateral normal (right-hand side of travel direction) per vertex. */
function computeNormals(pts: Vec3[]): Float32Array {
  const n = pts.length;
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const a = pts[i > 0 ? i - 1 : 0];
    const b = pts[i < n - 1 ? i + 1 : n - 1];
    let tx = b.x - a.x, tz = b.z - a.z;
    const l = Math.hypot(tx, tz) || 1;
    tx /= l; tz /= l;
    out[i * 2] = -tz; // nx
    out[i * 2 + 1] = tx; // nz
  }
  return out;
}

function cumulative(pts: Vec3[]): number[] {
  const d = [0];
  for (let i = 1; i < pts.length; i++) {
    d.push(d[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  }
  return d;
}

type UvMode = 'road' | 'metric' | 'rail';

/**
 * Add an up-facing ribbon covering lateral offsets [lat0, lat1] (relative to the
 * centre line, + = right of travel) at y + yOff.
 */
function addRibbon(
  gb: GeoBuilder, pts: Vec3[], nrm: Float32Array, cum: number[],
  lat0: number, lat1: number, yOff: number, color: readonly [number, number, number], uvMode: UvMode, tile = 0.45,
): void {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const na = nrm[i * 2], naz = nrm[i * 2 + 1];
    const nb = nrm[i * 2 + 2], nbz = nrm[(i + 1) * 2 + 1];
    const aL: number[] = [a.x + na * lat0, a.y + yOff, a.z + naz * lat0];
    const aR: number[] = [a.x + na * lat1, a.y + yOff, a.z + naz * lat1];
    const bL: number[] = [b.x + nb * lat0, b.y + yOff, b.z + nbz * lat0];
    const bR: number[] = [b.x + nb * lat1, b.y + yOff, b.z + nbz * lat1];
    let uvaL: number[], uvaR: number[], uvbL: number[], uvbR: number[];
    if (uvMode === 'road') {
      uvaL = [0, cum[i] / 8]; uvaR = [1, cum[i] / 8];
      uvbL = [0, cum[i + 1] / 8]; uvbR = [1, cum[i + 1] / 8];
    } else if (uvMode === 'rail') {
      uvaL = [0, cum[i] / 6]; uvaR = [1, cum[i] / 6];
      uvbL = [0, cum[i + 1] / 6]; uvbR = [1, cum[i + 1] / 6];
    } else {
      uvaL = [lat0 * tile, cum[i] * tile]; uvaR = [lat1 * tile, cum[i] * tile];
      uvbL = [lat0 * tile, cum[i + 1] * tile]; uvbR = [lat1 * tile, cum[i + 1] * tile];
    }
    // up-facing winding: (aL, aR, bR, bL)
    gb.addQuad(aL, aR, bR, bL, uvaL, uvaR, uvbR, uvbL, color[0], color[1], color[2]);
  }
}

/** Vertical / sloped strip between two lateral offsets with different y offsets (curbs, railings glue). */
function addVerticalStrip(
  gb: GeoBuilder, pts: Vec3[], nrm: Float32Array, cum: number[],
  latA: number, latB: number, yA: number, yB: number, color: readonly [number, number, number], tile = 0.45, flip = false,
): void {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const na = nrm[i * 2], naz = nrm[i * 2 + 1];
    const nb = nrm[i * 2 + 2], nbz = nrm[(i + 1) * 2 + 1];
    const aA: number[] = [a.x + na * latA, a.y + yA, a.z + naz * latA];
    const aB: number[] = [a.x + na * latB, a.y + yB, a.z + naz * latB];
    const bA: number[] = [b.x + nb * latA, b.y + yA, b.z + nbz * latA];
    const bB: number[] = [b.x + nb * latB, b.y + yB, b.z + nbz * latB];
    const uA = [latA * tile, cum[i] * tile], uB = [latB * tile, cum[i] * tile];
    const vA = [latA * tile, cum[i + 1] * tile], vB = [latB * tile, cum[i + 1] * tile];
    if (flip) gb.addQuad(aA, bA, bB, aB, uA, vA, vB, uB, color[0], color[1], color[2]);
    else gb.addQuad(aA, aB, bB, bA, uA, uB, vB, vA, color[0], color[1], color[2]);
  }
}

const DISC_SEGS = 12;
/** Circular asphalt pad for junctions; UVs stay in the unpainted band of the road texture. */
function addJunctionPad(road: GeoBuilder, x: number, z: number, y: number, radius: number): void {
  const c: [number, number] = [0.28, 0.5]; // centre of the paint-free band (u 0.07..0.49)
  for (let i = 0; i < DISC_SEGS; i++) {
    const a0 = (i / DISC_SEGS) * Math.PI * 2;
    const a1 = ((i + 1) / DISC_SEGS) * Math.PI * 2;
    const x0 = x + Math.cos(a0) * radius, z0 = z + Math.sin(a0) * radius;
    const x1 = x + Math.cos(a1) * radius, z1 = z + Math.sin(a1) * radius;
    const uv = (px: number, pz: number): [number, number] => [c[0] + ((px - x) / radius) * 0.2, c[1] + ((pz - z) / radius) * 0.42];
    // up-facing triangle (centre, rim1, rim0) – verify winding: (rim1-centre)x(rim0-centre) should be +y
    road.addTri([x, y, z], [x0, y, z0], [x1, y, z1], uv(x, z), uv(x0, z0), uv(x1, z1), 1, 1, 1);
  }
}

function boxYaw(dx: number, dz: number): number {
  return Math.atan2(-dz, dx);
}

/* ------------------------------------------------------------------ *
 *  Road decals
 * ------------------------------------------------------------------ */

/** Per-piece state kept for the decal pass. */
interface PieceCtx {
  piece: RoadPiece;
  pts: Vec3[];
  nrm: Float32Array;
  cum: number[];
  total: number;
  hw: number;
  isMotor: boolean;
  /** junction keys of the first / last vertex (used to place crossings) */
  key0: string;
  key1: string;
}

/** Metric UV for a world position (matches the concrete texture density). */
function muv(p: readonly number[]): [number, number] {
  return [p[0] * 0.4, p[2] * 0.4];
}

/**
 * Add an up-facing quad, flipping the winding when needed so the normal
 * points up (+y). Keeps every decal independent of the source winding.
 */
function upQuad(
  gb: GeoBuilder,
  a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[],
  r: number, g: number, bl: number,
): void {
  const ux = b[0] - a[0], uz = b[2] - a[2];
  const vx = d[0] - a[0], vz = d[2] - a[2];
  const ny = uz * vx - ux * vz; // cross(b-a, d-a).y
  if (ny >= 0) gb.addQuad(a, b, c, d, muv(a), muv(b), muv(c), muv(d), r, g, bl);
  else gb.addQuad(a, d, c, b, muv(a), muv(d), muv(c), muv(b), r, g, bl);
}

/**
 * Add a quad whose winding is flipped when needed so that the face normal
 * points along the wanted direction.
 */
function faceQuad(
  gb: GeoBuilder,
  a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[],
  nx: number, ny: number, nz: number,
  r: number, g: number, bl: number,
): void {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
  const mx = uy * vz - uz * vy;
  const my = uz * vx - ux * vz;
  const mz = ux * vy - uy * vx;
  if (mx * nx + my * ny + mz * nz >= 0) gb.addQuad(a, b, c, d, muv(a), muv(b), muv(c), muv(d), r, g, bl);
  else gb.addQuad(a, d, c, b, muv(a), muv(d), muv(c), muv(b), r, g, bl);
}

/** Sample position / tangent / normal at an arc-length along a road piece. */
interface Sample {
  x: number; y: number; z: number;
  tx: number; tz: number;
  nx: number; nz: number;
}

function sampleAt(pts: Vec3[], nrm: Float32Array, cum: number[], s: number): Sample {
  const total = cum[cum.length - 1];
  const sc = Math.max(0, Math.min(total, s));
  let i = 0;
  while (i < pts.length - 2 && cum[i + 1] < sc) i++;
  const len = Math.max(1e-4, cum[i + 1] - cum[i]);
  const t = Math.min(1, Math.max(0, (sc - cum[i]) / len));
  const a = pts[i], b = pts[i + 1];
  let nx = nrm[i * 2] + (nrm[(i + 1) * 2] - nrm[i * 2]) * t;
  let nz = nrm[i * 2 + 1] + (nrm[(i + 1) * 2 + 1] - nrm[i * 2 + 1]) * t;
  const nl = Math.hypot(nx, nz) || 1;
  nx /= nl; nz /= nl;
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    // tangent of travel (the lateral normal is (-t.z, t.x), so t = (n.z, -n.x))
    tx: nz, tz: -nx,
    nx, nz,
  };
}

/** Repaired asphalt patches: ragged flat polygons of slightly fresher tar. */
function addAsphaltPatches(gb: GeoBuilder, pc: PieceCtx): void {
  if (pc.total < 45) return;
  const rnd = seededRandom((Math.imul(pc.piece.id | 0, 2654435761) ^ 0x9e37) >>> 0);
  const count = Math.min(2, Math.floor(pc.total / 90) + (rnd() < 0.5 ? 1 : 0));
  for (let k = 0; k < count; k++) {
    const s = 10 + rnd() * (pc.total - 20);
    const p = sampleAt(pc.pts, pc.nrm, pc.cum, s);
    const lat = (rnd() - 0.5) * pc.hw * 1.1;
    const rad = 1.6 + rnd() * 2.4;
    const x = p.x + p.nx * lat, z = p.z + p.nz * lat;
    const ring: number[][] = [];
    for (let j = 0; j < POTHOLE_RING; j++) {
      const ang = (j / POTHOLE_RING) * Math.PI * 2 + rnd() * 0.3;
      const rr = 0.7 + rnd() * 0.5;
      ring.push([x + Math.cos(ang) * rr * rad * 1.3, z + Math.sin(ang) * rr * rad]);
    }
    const tone = 0.22 + rnd() * 0.05;
    potholeFan(gb, x, z, p.y + 0.05 + DECAL_Y.patch, ring, tone, tone, tone * 1.06);
  }
}

/** Oil drips near the middle of the carriageway. */
function addOilStains(gb: GeoBuilder, pc: PieceCtx): void {
  if (pc.total < 30) return;
  const rnd = seededRandom((Math.imul(pc.piece.id | 0, 40503) ^ 0x1234) >>> 0);
  const count = Math.min(3, Math.floor(pc.total / 60) + 1);
  for (let k = 0; k < count; k++) {
    const s = 8 + rnd() * (pc.total - 16);
    const p = sampleAt(pc.pts, pc.nrm, pc.cum, s);
    const lat = (rnd() - 0.5) * pc.hw * 0.8;
    const rad = 0.45 + rnd() * 0.6;
    const x = p.x + p.nx * lat, z = p.z + p.nz * lat;
    const ring: number[][] = [];
    for (let j = 0; j < POTHOLE_RING; j++) {
      const ang = (j / POTHOLE_RING) * Math.PI * 2 + rnd() * 0.25;
      const rr = 0.75 + rnd() * 0.4;
      ring.push([x + Math.cos(ang) * rr * rad, z + Math.sin(ang) * rr * rad * 0.85]);
    }
    potholeFan(gb, x, z, p.y + 0.05 + DECAL_Y.oil, ring, 0.055, 0.052, 0.05);
  }
}

/** Dark tyre skids: curved streaks along the wheel paths. */
function addTyreSkids(gb: GeoBuilder, pc: PieceCtx): void {
  if (pc.total < 26) return;
  const rnd = seededRandom((Math.imul(pc.piece.id | 0, 22695477) ^ 0xabcd) >>> 0);
  if (rnd() > 0.55) return;
  const streaks = rnd() < 0.35 ? 2 : 1;
  for (let k = 0; k < streaks; k++) {
    const len = 7 + rnd() * 14;
    const s0 = 4 + rnd() * Math.max(1, pc.total - len - 8);
    const latBase = (rnd() < 0.5 ? -1 : 1) * pc.hw * (0.32 + rnd() * 0.16);
    const amp = 0.35 + rnd() * 0.7;
    const w = 0.2 + rnd() * 0.16;
    const steps = 5;
    for (let i = 0; i < steps; i++) {
      const t0 = i / steps, t1 = (i + 1) / steps;
      const A = sampleAt(pc.pts, pc.nrm, pc.cum, s0 + len * t0);
      const B = sampleAt(pc.pts, pc.nrm, pc.cum, s0 + len * t1);
      const la = latBase + Math.sin(t0 * Math.PI * 1.7 + k * 1.3) * amp;
      const lb = latBase + Math.sin(t1 * Math.PI * 1.7 + k * 1.3) * amp;
      const ya = A.y + 0.05 + DECAL_Y.skid, yb = B.y + 0.05 + DECAL_Y.skid;
      const p0 = [A.x + A.nx * (la - w / 2), ya, A.z + A.nz * (la - w / 2)];
      const p1 = [B.x + B.nx * (lb - w / 2), yb, B.z + B.nz * (lb - w / 2)];
      const p2 = [B.x + B.nx * (lb + w / 2), yb, B.z + B.nz * (lb + w / 2)];
      const p3 = [A.x + A.nx * (la + w / 2), ya, A.z + A.nz * (la + w / 2)];
      upQuad(gb, p0, p1, p2, p3, 0.2, 0.2, 0.21);
    }
  }
}

/** Dirt and grit washed up along the kerb line. */
function addKerbDirt(gb: GeoBuilder, pc: PieceCtx): void {
  if (pc.total < 18 || pc.hw < 1.6) return;
  const rnd = seededRandom((Math.imul(pc.piece.id | 0, 1103515245) ^ 0x77) >>> 0);
  for (const side of [-1, 1]) {
    let s = 2 + rnd() * 8;
    while (s < pc.total - 3) {
      const seg = 2.5 + rnd() * 7;
      const s1 = Math.min(pc.total - 1.5, s + seg);
      const w = 0.22 + rnd() * 0.3;
      const A = sampleAt(pc.pts, pc.nrm, pc.cum, s);
      const B = sampleAt(pc.pts, pc.nrm, pc.cum, s1);
      const la = side * (pc.hw - w), lb = side * (pc.hw - w);
      const ya = A.y + 0.05 + DECAL_Y.dirt, yb = B.y + 0.05 + DECAL_Y.dirt;
      const p0 = [A.x + A.nx * (la - w / 2), ya, A.z + A.nz * (la - w / 2)];
      const p1 = [B.x + B.nx * (lb - w / 2), yb, B.z + B.nz * (lb - w / 2)];
      const p2 = [B.x + B.nx * (lb + w / 2), yb, B.z + B.nz * (lb + w / 2)];
      const p3 = [A.x + A.nx * (la + w / 2), ya, A.z + A.nz * (la + w / 2)];
      const tone = 0.36 + rnd() * 0.1;
      upQuad(gb, p0, p1, p2, p3, tone * 1.05, tone * 0.92, tone * 0.72);
      s = s1 + 1 + rnd() * 6; // gaps where the kerb was cleaned / rebuilt
    }
  }
}

/**
 * Zebra crossing: white bars laid across the carriageway, repeated along the
 * travel direction (the classic ladder pattern). Placed on the approach to a
 * junction / chauraha.
 */
function addZebraCrossing(gb: GeoBuilder, pc: PieceCtx, sCenter: number): void {
  const BAR = 0.45, GAP = 0.5, DEPTH = 3.0;
  const hw = pc.hw;
  const start = Math.max(0.5, Math.min(pc.total - DEPTH - 0.5, sCenter - DEPTH / 2));
  for (let s = start; s + BAR < start + DEPTH; s += BAR + GAP) {
    const A = sampleAt(pc.pts, pc.nrm, pc.cum, s);
    const B = sampleAt(pc.pts, pc.nrm, pc.cum, s + BAR);
    const ya = A.y + 0.05 + DECAL_Y.zebra, yb = B.y + 0.05 + DECAL_Y.zebra;
    const p0 = [A.x + A.nx * -hw, ya, A.z + A.nz * -hw];
    const p1 = [B.x + B.nx * -hw, yb, B.z + B.nz * -hw];
    const p2 = [B.x + B.nx * hw, yb, B.z + B.nz * hw];
    const p3 = [A.x + A.nx * hw, ya, A.z + A.nz * hw];
    upQuad(gb, p0, p1, p2, p3, 0.92, 0.92, 0.88);
  }
}

/**
 * Speed breaker: a real raised rumble strip across the carriageway, painted in
 * alternating black / yellow bands. Built from a lofted profile so it has
 * genuine height (cars really bump over it).
 */
function addSpeedBreaker(gb: GeoBuilder, pc: PieceCtx, sCenter: number): void {
  const profile: [number, number][] = [
    [-1.0, 0], [-0.62, 0.09], [-0.3, 0.15], [0.3, 0.15], [0.62, 0.09], [1.0, 0],
  ];
  const hw = pc.hw;
  const c = sampleAt(pc.pts, pc.nrm, pc.cum, sCenter);
  const cell = 1.4;
  const cells = Math.max(2, Math.round((2 * hw) / cell));
  const at = (lat: number, off: number, h: number): number[] => [
    c.x + c.nx * lat + c.tx * off,
    c.y + 0.05 + h,
    c.z + c.nz * lat + c.tz * off,
  ];
  for (let i = 0; i < profile.length - 1; i++) {
    const [o0, h0] = profile[i], [o1, h1] = profile[i + 1];
    for (let k = 0; k < cells; k++) {
      const l0 = -hw + (2 * hw) * (k / cells);
      const l1 = -hw + (2 * hw) * ((k + 1) / cells);
      const p0 = at(l0, o0, h0), p1 = at(l1, o0, h0);
      const p2 = at(l1, o1, h1), p3 = at(l0, o1, h1);
      if (k % 2 === 0) upQuad(gb, p0, p1, p2, p3, 0.1, 0.1, 0.11);
      else upQuad(gb, p0, p1, p2, p3, 0.78, 0.6, 0.13);
    }
    // vertical skirt at the very edges of the carriageway
    if (i === 0 || i === profile.length - 2) {
      for (const side of [-1, 1]) {
        const lat = side * hw;
        const p0 = at(lat, o0, h0), p1 = at(lat, o1, h1);
        const q0 = at(lat, o0, 0), q1 = at(lat, o1, 0);
        faceQuad(gb, p0, q0, q1, p1, side * c.nx, 0, side * c.nz, 0.28, 0.27, 0.25);
      }
    }
  }
}

export function buildRoadGeometry(chunk: ChunkData, road: GeoBuilder, concrete: GeoBuilder): RoadBuildResult {
  const segments: RoadSegment[] = [];
  const lights: LightSpot[] = [];
  const potholes: Pothole[] = [];
  const vertexInfo = new Map<string, { ends: number; passes: number; w: number; y: number }>();
  const pieces: PieceCtx[] = [];

  for (const piece of chunk.roads) {
    const isMotor = MOTOR.has(piece.h);
    const isFoot = FOOT_ROADS.has(piece.h);
    if (!isMotor && !isFoot) continue;
    const pts = flatToVec(piece.p, piece.e);
    if (pts.length < 2) continue;
    const nrm = computeNormals(pts);
    const cum = cumulative(pts);
    const total = cum[cum.length - 1];
    const hw = piece.w / 2;
    const key0 = `${Math.round(pts[0].x * 4)}|${Math.round(pts[0].z * 4)}`;
    const key1 = `${Math.round(pts[pts.length - 1].x * 4)}|${Math.round(pts[pts.length - 1].z * 4)}`;

    if (isMotor) {
      addRibbon(road, pts, nrm, cum, -hw, hw, 0.05, [1, 1, 1], 'road');
      // sidewalks + curbs (built main roads only: residential lanes stay plain,
      // as most lanes in Raebareli have no raised kerb)
      const hasSidewalk = SIDEWALK_ROADS.has(piece.h) && piece.w >= 4.5 && piece.h !== 'residential' && piece.h !== 'unclassified';
      if (hasSidewalk) {
        const sw = 1.9;
        const cTop: [number, number, number] = [0.88, 0.86, 0.82];
        const cCurb: [number, number, number] = [0.62, 0.6, 0.56];
        addRibbon(concrete, pts, nrm, cum, hw - 0.01, hw + sw, 0.16, cTop, 'metric', 0.4);
        addRibbon(concrete, pts, nrm, cum, -hw - sw, -hw + 0.01, 0.16, cTop, 'metric', 0.4);
        // curb faces (facing the road)
        addVerticalStrip(concrete, pts, nrm, cum, hw, hw, 0.05, 0.16, cCurb, 0.4, false);
        addVerticalStrip(concrete, pts, nrm, cum, -hw, -hw, 0.05, 0.16, cCurb, 0.4, true);
      }
      // open roadside drain on one side of residential / unclassified lanes
      // (no raised sidewalk there): dark channel + a low kerb lip
      if (!hasSidewalk && !piece.b && (piece.h === 'residential' || piece.h === 'unclassified') && piece.w >= 4.5) {
        addRibbon(concrete, pts, nrm, cum, hw + 0.03, hw + 0.62, 0.03, [0.2, 0.2, 0.19], 'metric', 0.4);
        addRibbon(concrete, pts, nrm, cum, hw + 0.62, hw + 0.82, 0.1, [0.62, 0.6, 0.55], 'metric', 0.4);
      }
      // potholes on surfaced motor roads (skip bridges, tracks and narrow lanes)
      if (!piece.b && piece.w >= 4.5 && piece.h !== 'track') {
        addPotholes(concrete, pts, nrm, cum, hw, piece.id, potholes);
      }
      // projected decals (all merged into the concrete mesh → no extra draw call)
      if (!piece.b && piece.h !== 'track' && piece.w >= 4.5) {
        const pc: PieceCtx = { piece, pts, nrm, cum, total, hw, isMotor, key0, key1 };
        addAsphaltPatches(concrete, pc);
        addOilStains(concrete, pc);
        addTyreSkids(concrete, pc);
        if (hasSidewalk) addKerbDirt(concrete, pc);
      }
    } else {
      // footpaths / pedestrian lanes / tracks in concrete / dirt colours
      const col: [number, number, number] = piece.h === 'track' ? [0.62, 0.54, 0.42] : [0.86, 0.84, 0.8];
      addRibbon(concrete, pts, nrm, cum, -hw, hw, 0.1, col, 'metric', 0.4);
    }

    if (isMotor) pieces.push({ piece, pts, nrm, cum, total, hw, isMotor, key0, key1 });

    // segments for AI / street naming
    const segStep = Math.max(1, Math.floor((pts.length - 1) / 3));
    for (let i = 0; i < pts.length - 1; i += segStep) {
      const j = Math.min(pts.length - 1, i + segStep);
      if (cum[j] - cum[i] < 0.5) continue;
      segments.push({
        x1: pts[i].x, z1: pts[i].z, x2: pts[j].x, z2: pts[j].z,
        w: piece.w, h: piece.h, n: piece.n, nh: piece.nh ?? '', b: piece.b,
      });
    }

    // junction vertices
    if (isMotor && !piece.b) {
      for (let i = 0; i < pts.length; i++) {
        const isEnd = i === 0 || i === pts.length - 1;
        if (!isEnd && pts[i].y > 0.05) continue;
        const k = `${Math.round(pts[i].x * 4)}|${Math.round(pts[i].z * 4)}`;
        let info = vertexInfo.get(k);
        if (!info) {
          info = { ends: 0, passes: 0, w: piece.w, y: pts[i].y };
          vertexInfo.set(k, info);
        }
        if (info.y === undefined) info.y = pts[i].y;
        if (isEnd) info.ends++;
        else info.passes++;
        if (piece.w > info.w) info.w = piece.w;
      }
    }

    // bridges: piers + railings
    if (piece.b) {
      // piers every ~22 m where the deck is high enough
      let nextPier = 12;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (p.y >= 1.4 && cum[i] >= nextPier) {
          nextPier = cum[i] + 22;
          const nx = nrm[i * 2], nz = nrm[i * 2 + 1];
          const col: [number, number, number] = [0.7, 0.68, 0.64];
          for (const side of [-0.28, 0.28]) {
            const px = p.x + nx * hw * 2 * side, pz = p.z + nz * hw * 2 * side;
            concrete.addBox(px, pz, 0, p.y - 0.55, 0.55, 0.55, col[0], col[1], col[2]);
          }
          // pier cap beam
          const yaw = boxYaw(-nz, nx); // along normal
          concrete.addBox(p.x, p.z, p.y - 0.75, p.y - 0.3, 0.6, hw * 0.85, col[0] * 0.92, col[1] * 0.92, col[2] * 0.92, yaw);
        }
      }
      // railings / parapets
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const ym = (a.y + b.y) / 2;
        if (ym < 0.6) continue;
        const dx = b.x - a.x, dz = b.z - a.z;
        const L = Math.hypot(dx, dz);
        if (L < 0.2) continue;
        const yaw = boxYaw(dx, dz);
        const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
        const nx = nrm[i * 2], nz = nrm[i * 2 + 1];
        for (const side of [-1, 1]) {
          const lat = side * (hw + 0.22);
          const col: [number, number, number] = side > 0 ? [0.82, 0.8, 0.76] : [0.78, 0.76, 0.72];
          concrete.addBox(mx + nx * lat, mz + nz * lat, ym + 0.05, ym + 1.0, L / 2 + 0.05, 0.16, col[0], col[1], col[2], yaw);
        }
      }
    }

    // street lights along lit roads
    const lit = isMotor && SIDEWALK_ROADS.has(piece.h) && piece.w >= 5;
    if (lit && total > 8) {
      const spacing = 44;
      let next = 14;
      let side = 1;
      for (let i = 0; i < pts.length - 1; i++) {
        while (next < cum[i + 1] && total - next > 6) {
          const t = (next - cum[i]) / Math.max(0.001, cum[i + 1] - cum[i]);
          const px = pts[i].x + (pts[i + 1].x - pts[i].x) * t;
          const pz = pts[i].z + (pts[i + 1].z - pts[i].z) * t;
          const py = pts[i].y + (pts[i + 1].y - pts[i].y) * t;
          const nx = nrm[i * 2], nz = nrm[i * 2 + 1];
          const lat = side * (hw + 0.75);
          // arm points back toward the road centre
          const yaw = boxYaw(-nx * side, -nz * side);
          lights.push({ x: px + nx * lat, z: pz + nz * lat, y: py, yaw });
          side = -side;
          next += spacing;
        }
      }
    }
  }

  // junction pads
  const junctionKeys = new Set<string>();
  for (const [k, info] of vertexInfo) {
    const isJunction = info.ends >= 3 || (info.ends >= 1 && info.passes >= 1);
    if (!isJunction) continue;
    junctionKeys.add(k);
    const [kx, kz] = k.split('|');
    const x = parseInt(kx, 10) / 4, z = parseInt(kz, 10) / 4;
    const radius = Math.min(14, Math.max(3.4, info.w * 0.78));
    addJunctionPad(road, x, z, (info.y ?? 0) + 0.062, radius);
  }

  // zebra crossings on the approaches to junctions, plus raised speed breakers
  for (const pc of pieces) {
    if (pc.piece.b || pc.hw < 2.2) continue;
    // crossing sits ~9 m before the junction it belongs to
    if (junctionKeys.has(pc.key0)) {
      addZebraCrossing(concrete, pc, Math.min(11, pc.total * 0.4));
    }
    if (junctionKeys.has(pc.key1)) {
      addZebraCrossing(concrete, pc, Math.max(pc.total - 11, pc.total * 0.6));
    }
    // one rumble strip per long piece, deterministic
    if (pc.total > 70 && pc.hw >= 2.2) {
      const rnd = seededRandom((Math.imul(pc.piece.id | 0, 69069) ^ 0x2f) >>> 0);
      if (rnd() < 0.55) {
        const s = pc.total * (0.35 + rnd() * 0.3);
        addSpeedBreaker(concrete, pc, s);
      }
    }
  }

  return { segments, lights, potholes };
}

/**
 * Recursive road-strip splitter kept small: returns a boundary-aware polyline
 * clipped to a rectangle. (Not used by the chunk pipeline today; chunk baking
 * already cuts every way at chunk borders.)
 */
export function roadPieceY(piece: RoadPiece, index: number): number {
  return piece.e ? piece.e[index] : 0;
}

/** Standalone ribbon helper (rails, water ribbons) sharing the same UV rules. */
export function addStrip(
  gb: GeoBuilder, pts: Vec3[], lat0: number, lat1: number, yOff: number,
  color: readonly [number, number, number], uvMode: UvMode, tile = 0.45,
): void {
  const nrm = computeNormals(pts);
  const cum = cumulative(pts);
  addRibbon(gb, pts, nrm, cum, lat0, lat1, yOff, color, uvMode, tile);
}

/** Deterministic roadside trees for a chunk (seeded from the chunk coordinates). */
export function roadsideTreeSpots(segments: RoadSegment[], cx: number, cz: number): { x: number; z: number; h: number; kind: number }[] {
  const rnd = seededRandom(cx * 73856093 ^ cz * 19349663);
  const out: { x: number; z: number; h: number; kind: number }[] = [];
  for (const s of segments) {
    if (s.b) continue;
    const dx = s.x2 - s.x1, dz = s.z2 - s.z1;
    const L = Math.hypot(dx, dz);
    if (L < 14) continue;
    const major = s.h === 'trunk' || s.h === 'primary' || s.h === 'secondary' || s.h === 'tertiary';
    const residential = s.h === 'residential' || s.h === 'unclassified';
    if (!major && !residential) continue;
    if (!major && rnd() > 0.3) continue;
    if (s.w > 16) continue;
    const nx = -dz / L, nz = dx / L;
    const rooms = Math.floor(L / 34);
    for (let k = 0; k < rooms; k++) {
      if (rnd() > (major ? 0.55 : 0.35)) continue;
      const t = (k + 0.25 + rnd() * 0.5) / rooms;
      const side = rnd() < 0.5 ? -1 : 1;
      const lat = side * (s.w / 2 + (major ? 3.4 : 2.6) + rnd() * 0.8);
      out.push({
        x: s.x1 + dx * t + nx * lat,
        z: s.z1 + dz * t + nz * lat,
        h: 4.6 + rnd() * 3.4,
        kind: major && rnd() < 0.45 ? (rnd() < 0.55 ? 3 : 4) : Math.floor(rnd() * 3), // peepal / banyan on main roads
      });
    }
  }
  return out.slice(0, 26);
}
