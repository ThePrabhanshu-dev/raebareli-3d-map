/**
 * Zones.ts
 * Neighbourhood character for houses and streets.
 *
 * OSM has only two place nodes in this bbox (city "Raebareli" + county), so the
 * four Phase 3 looks are chosen from real anchors we do have:
 *   civil   — around Prabhanshu Shukla's house (Civil Lines), bungalow plots
 *   bazaar  — commercial buildings and houses fronting trunk/primary/secondary roads
 *   mohalla — dense old-city residential lanes inside the city radius
 *   village — farmland / village edge outside the city radius
 *
 * Colours are drawn from typical UP wall palettes (brick, lime plaster, distemper
 * paint). No place name is invented here.
 */
import type { BuildingItem, ChunkData } from './types';

export type ZoneId = 'bazaar' | 'civil' | 'mohalla' | 'village';

export interface ZoneContext {
  cityX: number;
  cityZ: number;
  cityRadius: number;
  homeX: number;
  homeZ: number;
  homeRadius: number;
}

const DEFAULT_CTX: ZoneContext = {
  cityX: 621, cityZ: 315, cityRadius: 2200,
  homeX: 62, homeZ: -14.55, homeRadius: 380,
};
let ctx: ZoneContext = { ...DEFAULT_CTX };

export function setZoneContext(c: Partial<ZoneContext>): void {
  ctx = { ...ctx, ...c };
}

// ---------------------------------------------------------------------------
// Palettes per zone and OSM building kind (0 residential, 1 commercial,
// 2 institutional, 3 industrial, 4 religious). sRGB hex strings.
// ---------------------------------------------------------------------------
const ZONE_PALETTE: Record<ZoneId, string[][]> = {
  bazaar: [
    // houses above / next to shops: strong distemper colours, often repainted
    ['#e8a23c', '#d96f4e', '#e3c05a', '#c96f8e', '#6fa8c9', '#8fc48a', '#f0e0b8', '#e0785a', '#d8b04a', '#b56fae', '#f2c4a0', '#7fb7a8'],
    // shops: cream / whitewash / pale blue / pink / yellow fronts
    ['#f0e9d8', '#dce8ee', '#f2d98e', '#f5c6b8', '#c8e6c0', '#e9dcc4', '#f4efdf', '#d8d2e8'],
    // institutional: pale government cream / blue
    ['#efe6d2', '#f0dcc0', '#e6e9ec', '#dfe6ea', '#f2e2b8'],
    // industrial: tin grey
    ['#b8bcbf', '#9fb0bd', '#c2b8a8'],
    // religious: saffron / white
    ['#f2b04a', '#f5e6c8', '#f0c27a', '#f7f2e8'],
  ],
  civil: [
    // Civil Lines bungalows: cream, white, pale yellow, mint, pale pink, grey
    ['#f2ead8', '#f5efe0', '#f0e2b0', '#dfead8', '#f3dcd2', '#e4e2dc', '#f6f0c8', '#d8e4dc', '#efe3c8', '#e9dfd2'],
    ['#f3efe4', '#e6e8e2', '#f2e3c2', '#e2e8ec', '#f0d9c8'],
    ['#efe6d2', '#f0dcc0', '#e6e3da', '#dfe6ea'],
    ['#c8c8c2', '#b8bcbf', '#c2b8a8'],
    ['#f5e6c8', '#f7f2e8', '#f0c27a'],
  ],
  mohalla: [
    // old-city houses: exposed brick, weathered lime plaster, ochre, faded blue/green,
    // with dark damp stains baked in separately
    ['#b9714e', '#a8613f', '#c98a62', '#d8c3a0', '#c4ad84', '#b7a98c', '#9fae9a', '#a9b6bf', '#d9b28a', '#c79a74', '#8f6a52', '#e0d2b4', '#bf8c6a', '#9c8f7c'],
    // shops in the mohalla: faded cream, pale yellow, pale blue
    ['#e0d8c2', '#d8cfb0', '#cfd8d2', '#e2cfa8', '#d6c8b8', '#c9d2c4'],
    ['#e2d8c0', '#d6ccb2', '#d2d8d6'],
    ['#b0aca2', '#9fa6aa', '#b8ab98'],
    ['#eda94a', '#e8d9b8', '#d9c8a8', '#f0be78', '#d9583b', '#f3eee0'],
  ],
  village: [
    // village edge: mud plaster, whitewash, brick, grey cement, dull ochre
    ['#c2a57c', '#b28f66', '#d8c8a8', '#b97a58', '#a8825e', '#cfbfa0', '#e3dccb', '#b8b2a2', '#9c8a6c', '#c9b28a'],
    ['#d8d0bc', '#c9c0a8', '#cfc6b0'],
    ['#ddd2bc', '#cfc8b8'],
    ['#a8a49c', '#9a9b98', '#b0a592'],
    ['#e8b25c', '#eadcc0', '#e6d2a8', '#f0c488', '#d97a52', '#f0ece0'],
  ],
};

export function zonePalette(zone: ZoneId, kind: number): string[] {
  const z = ZONE_PALETTE[zone];
  const k = Math.max(0, Math.min(4, kind));
  return z[k] ?? z[0];
}

// ---------------------------------------------------------------------------
// Major-road proximity (bazaar frontage)
// ---------------------------------------------------------------------------
export interface MajorSeg { x1: number; z1: number; x2: number; z2: number; minX: number; maxX: number; minZ: number; maxZ: number; }

const MAJOR = new Set(['trunk', 'primary', 'secondary', 'tertiary', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);

/** Collect the major-road segments of one chunk once (used for all its buildings). */
export function collectMajorSegments(data: ChunkData): MajorSeg[] {
  const out: MajorSeg[] = [];
  for (const r of data.roads) {
    if (r.b || !MAJOR.has(r.h)) continue;
    const p = r.p;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const x1 = p[i], z1 = p[i + 1], x2 = p[i + 2], z2 = p[i + 3];
      out.push({ x1, z1, x2, z2, minX: Math.min(x1, x2), maxX: Math.max(x1, x2), minZ: Math.min(z1, z2), maxZ: Math.max(z1, z2) });
    }
  }
  return out;
}

/** Distance from (x,z) to the nearest major road segment, capped at `limit`. */
export function distToMajor(x: number, z: number, majors: MajorSeg[], limit = 40): number {
  let best = limit;
  for (const s of majors) {
    if (x < s.minX - limit || x > s.maxX + limit || z < s.minZ - limit || z > s.maxZ + limit) continue;
    const dx = s.x2 - s.x1, dz = s.z2 - s.z1;
    const len2 = dx * dx + dz * dz;
    let t = len2 > 1e-6 ? ((x - s.x1) * dx + (z - s.z1) * dz) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = Math.hypot(x - (s.x1 + dx * t), z - (s.z1 + dz * t));
    if (d < best) best = d;
  }
  return best;
}

/** Choose the zone look of one building from real anchors and its position. */
export function classifyZone(x: number, z: number, kind: number, majorDist: number): ZoneId {
  if (Math.hypot(x - ctx.homeX, z - ctx.homeZ) <= ctx.homeRadius) return 'civil';
  const dc = Math.hypot(x - ctx.cityX, z - ctx.cityZ);
  if (dc > ctx.cityRadius) return 'village';
  if (kind === 1 || (kind === 0 && majorDist <= 26)) return 'bazaar';
  return 'mohalla';
}

/** Convenience: zone of a building inside a chunk with pre-collected major roads. */
export function zoneOfBuilding(b: BuildingItem, majors: MajorSeg[]): ZoneId {
  const p = b.p;
  const n = p.length / 2;
  let sx = 0, sz = 0;
  for (let i = 0; i < n; i++) { sx += p[i * 2]; sz += p[i * 2 + 1]; }
  const x = sx / n, z = sz / n;
  return classifyZone(x, z, b.k, distToMajor(x, z, majors));
}

/** Building zone based on a point + road (used for street props). */
export function zoneAt(x: number, z: number, majorDist: number): ZoneId {
  return classifyZone(x, z, 0, majorDist);
}
