/**
 * BuildingBuilder.ts
 * Turns every real OSM building footprint of a chunk into merged geometry:
 *   - merged wall + roof geometry (one material, vertex-colour tinted stucco)
 *   - merged facade detail quads (facade atlas: windows, grilles, AC units,
 *     shop shutters, awnings, signboards, cornices, skirting, downpipes,
 *     recessed balconies, parapet bands)
 *   - instanced roof props (parapet slabs, water tanks, AC condensers)
 *   - respectful stylised shikhara / dome silhouettes on tagged temples
 *
 * Everything is a *rule based grammar* driven by the OSM building kind:
 *   kind 0 residential  -> skirting, door + grilled windows, recessed loggia
 *                           balconies on some upper-floor bays, cornice bands,
 *                           roof tanks, downpipes, parapet with painted band
 *   kind 1 commercial   -> shop fronts (Hindi rolling shutters), striped
 *                           awnings, Hindi/English signboards, fascia band,
 *                           wall mounted AC units with drip stains, parapet
 *   kind 2 institutional-> stone plinth, entrance porch, regular window grid,
 *                           cornice bands between floors, parapet
 *   kind 3 industrial   -> corrugated tin/asbestos pitched roof, wide roller
 *                           shutters, high strip windows, downpipes
 *   kind 4 religious    -> stone base, dark arched windows, parapet + shikhara
 *                           or dome silhouette
 *
 * The grammar is deterministic: every random decision comes from
 * seededRandom(bld.id ^ constant) so the same OSM id always yields the same
 * building.
 */
import * as THREE from 'three';
import type { BuildingItem, ChunkData } from './types';
import { GeoBuilder, seededRandom } from './GeomUtil';
import { ATLAS, atlasUV } from './Textures';
import type { QualityScaler } from '../core/QualityScaler';
import { collectMajorSegments, zonePalette, zoneOfBuilding, type MajorSeg, type ZoneId } from './Zones';

export interface RoofProp {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  yaw: number;
  r: number;
  g: number;
  b: number;
}

export interface BuildingBuildResult {
  boxes: RoofProp[]; // parapet slabs + AC units (unit box geometry)
  tanks: RoofProp[]; // rooftop water tanks (unit cylinder geometry)
}

// Wall palettes live in Zones.ts (per neighbourhood look and building kind).
const COLOR_CACHE = new Map<string, [number, number, number]>();
function hexToLinear(hex: string): [number, number, number] {
  const c = COLOR_CACHE.get(hex);
  if (c) return c;
  const col = new THREE.Color(hex);
  const out: [number, number, number] = [col.r, col.g, col.b];
  COLOR_CACHE.set(hex, out);
  return out;
}

function ringSignedArea(pts: number[]): number {
  const n = pts.length / 2;
  let s = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) s += pts[j * 2] * pts[i * 2 + 1] - pts[i * 2] * pts[j * 2 + 1];
  return s / 2;
}

/** Floor height used by every facade grammar (metres). */
const FLOOR_H = 3.2;
/** Wall UV divisor (matches the stucco material repeat of 1/3.4). */
const UV_TILE = 3.4;

// ---------------------------------------------------------------------------
// Quality gate
// ---------------------------------------------------------------------------

let qualityScaler: QualityScaler | null = null;

/**
 * Wire the game's QualityScaler in so expensive facade detail is skipped on
 * the Low tier. Main.ts / ChunkManager can call this once at startup:
 *   setFacadeQuality(this.quality);
 */
export function setFacadeQuality(scaler: QualityScaler | null): void {
  qualityScaler = scaler;
}

/** True when the high detail facade grammar may be generated. */
function richDetail(): boolean {
  if (qualityScaler) return qualityScaler.settings.pbrHigh;
  const g = globalThis as unknown as { __copilotQuality?: QualityScaler };
  if (g.__copilotQuality) return g.__copilotQuality.settings.pbrHigh;
  // Fallback when nothing is wired up: weak handheld devices get the cheap path.
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 8 : 8;
  return !(coarse && cores <= 4);
}

// ---------------------------------------------------------------------------
// Small geometry helpers
// ---------------------------------------------------------------------------

/** One edge of the building ring, with its outward normal and perimeter offset. */
interface Edge {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  dirX: number;
  dirZ: number;
  nX: number;
  nZ: number;
  L: number;
  perim: number;
}

/** A horizontal slice of the facade (one storey). */
interface Band {
  y0: number;
  y1: number;
}

/** A balcony opening cut into a wall band. */
interface Opening {
  band: number;
  t0: number;
  t1: number;
  /** top of the open loggia (the wall continues above it as a lintel) */
  openTop: number;
}

/**
 * Add a quad, flipping the winding when it does not face the wanted normal.
 * All facade panels are emitted through this so the ring orientation of the
 * OSM footprint never matters.
 */
function addQuadOriented(
  gb: GeoBuilder,
  a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[],
  uva: readonly number[], uvb: readonly number[], uvc: readonly number[], uvd: readonly number[],
  r: number, g: number, bl: number, nx: number, ny: number, nz: number,
): void {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const adx = d[0] - a[0], ady = d[1] - a[1], adz = d[2] - a[2];
  const mx = aby * adz - abz * ady;
  const my = abz * adx - abx * adz;
  const mz = abx * ady - aby * adx;
  if (mx * nx + my * ny + mz * nz < 0) gb.addQuad(a, d, c, b, uva, uvd, uvc, uvb, r, g, bl, nx, ny, nz);
  else gb.addQuad(a, b, c, d, uva, uvb, uvc, uvd, r, g, bl, nx, ny, nz);
}

/** Quad using a whole facade atlas cell (u across, v up). */
function cellQuad(
  gb: GeoBuilder, cell: number,
  p0: readonly number[], p1: readonly number[], p2: readonly number[], p3: readonly number[],
  r: number, g: number, b: number, nx: number, ny: number, nz: number,
): void {
  const [u0, v0, u1, v1] = atlasUV(cell);
  addQuadOriented(gb, p0, p1, p2, p3, [u0, v0], [u1, v0], [u1, v1], [u0, v1], r, g, b, nx, ny, nz);
}

/** Point on an edge at distance t along it, height y (relative to the base) and outward offset. */
function edgePoint(e: Edge, baseY: number, t: number, y: number, lift: number): number[] {
  return [e.ax + e.dirX * t + e.nX * lift, baseY + y, e.az + e.dirZ * t + e.nZ * lift];
}

/** Flat wall quad on an edge (stucco material, meter UVs). */
function edgeQuad(
  wall: GeoBuilder, e: Edge, baseY: number,
  t0: number, t1: number, y0: number, y1: number, lift: number,
  r: number, g: number, b: number,
): void {
  const bl = edgePoint(e, baseY, t0, y0, lift);
  const br = edgePoint(e, baseY, t1, y0, lift);
  const tr = edgePoint(e, baseY, t1, y1, lift);
  const tl = edgePoint(e, baseY, t0, y1, lift);
  const u0 = (e.perim + t0) / UV_TILE, u1 = (e.perim + t1) / UV_TILE;
  const v0 = y0 / UV_TILE, v1 = y1 / UV_TILE;
  addQuadOriented(wall, bl, br, tr, tl, [u0, v0], [u1, v0], [u1, v1], [u0, v1], r, g, b, e.nX, 0, e.nZ);
}

/** Atlas panel glued on an edge (windows, signs, shutters, ...). */
function edgePanel(
  detail: GeoBuilder, e: Edge, baseY: number,
  tCenter: number, width: number, y0: number, y1: number, cell: number,
  r: number, g: number, b: number, lift = 0.045,
): void {
  const t0 = tCenter - width / 2, t1 = tCenter + width / 2;
  const bl = edgePoint(e, baseY, t0, y0, lift);
  const br = edgePoint(e, baseY, t1, y0, lift);
  const tr = edgePoint(e, baseY, t1, y1, lift);
  const tl = edgePoint(e, baseY, t0, y1, lift);
  cellQuad(detail, cell, bl, br, tr, tl, r, g, b, e.nX, 0, e.nZ);
}

/** Sloped shop awning protruding from the wall (visible from the street). */
function addAwning(
  detail: GeoBuilder, e: Edge, baseY: number,
  tCenter: number, width: number, cell: number, r: number, g: number, b: number,
): void {
  const [u0, v0, u1, v1] = atlasUV(cell);
  const t0 = tCenter - width / 2, t1 = tCenter + width / 2;
  const yIn = 2.72 + baseY, yOut = 2.24 + baseY, out = 1.25;
  const il = edgePoint(e, baseY, t0, yIn - baseY, 0.05);
  const ir = edgePoint(e, baseY, t1, yIn - baseY, 0.05);
  const ol = edgePoint(e, baseY, t0, yOut - baseY, out);
  const or = edgePoint(e, baseY, t1, yOut - baseY, out);
  // inner edge uses v1 (top of the atlas cell), outer edge v0
  const nx = e.nX * 0.4, nz = e.nZ * 0.4;
  addQuadOriented(detail, il, ol, or, ir, [u0, v1], [u0, v0], [u1, v0], [u1, v1], r, g, b, nx, -0.85, nz);
}

// ---------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------

export function buildBuildingGeometry(chunk: ChunkData, wall: GeoBuilder, detail: GeoBuilder, boundary?: GeoBuilder): BuildingBuildResult {
  const boxes: RoofProp[] = [];
  const tanks: RoofProp[] = [];
  // major roads of this chunk once: used for the bazaar (shop frontage) zone
  const majors = collectMajorSegments(chunk);

  for (const bld of chunk.buildings) {
    addBuilding(bld, wall, detail, boundary, boxes, tanks, majors);
  }
  return { boxes, tanks };
}

/** State shared by all helpers of one building. */
interface Ctx {
  wall: GeoBuilder;
  detail: GeoBuilder;
  baseY: number;
  h: number;
  kind: number;
  wr: number;
  wg: number;
  wb: number;
  bands: Band[];
  rich: boolean;
  /** Overture Maps footprint: lighter facade grammar (LOD) */
  simple: boolean;
  /** neighbourhood look: bazaar, Civil Lines, mohalla, village edge */
  zone: ZoneId;
  /** low boundary walls, gates and gate pillars (separate LOD mesh) */
  boundary: GeoBuilder | null;
  /** instanced boxes: roof props + shop goods crates */
  boxes: RoofProp[];
}

function addBuilding(
  bld: BuildingItem, wall: GeoBuilder, detail: GeoBuilder, boundary: GeoBuilder | undefined,
  boxes: RoofProp[], tanks: RoofProp[], majors: MajorSeg[],
): void {
  const p = bld.p;
  const n = p.length / 2;
  if (n < 3) return;
  const rnd = seededRandom(bld.id ^ 0x9e3779b9);
  const kind = Math.max(0, Math.min(4, bld.k));
  // Overture Maps footprints (baked with o: 1) get the cheap grammar: walls,
  // roof, parapet and a reduced window/door/shop panel set. No balconies, AC
  // units, awnings, downpipes, cornices or roof props.
  const simple = bld.o === 1;
  // zone palette (bazaar / Civil Lines / mohalla / village edge)
  const zone = zoneOfBuilding(bld, majors);
  const pal = zonePalette(zone, kind);
  const baseHex = typeof bld.c === 'string' && /^#[0-9a-fA-F]{6}$/.test(bld.c) ? bld.c : pal[Math.floor(rnd() * pal.length)];
  const tint = hexToLinear(baseHex);
  const shade = 0.86 + rnd() * 0.2;
  const wr = tint[0] * shade, wg = tint[1] * shade, wb = tint[2] * shade;
  const h = Math.max(2.6, bld.h);
  const baseY = bld.e ?? 0;
  const area = ringSignedArea(p);
  const areaPos = area > 0;

  // bbox + centroid
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, sumX = 0, sumZ = 0;
  for (let i = 0; i < n; i++) {
    const x = p[i * 2], z = p[i * 2 + 1];
    sumX += x; sumZ += z;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const cx = sumX / n, cz = sumZ / n;
  const w = maxX - minX, d = maxZ - minZ;
  const floors = Math.max(1, Math.round((h - 0.5) / FLOOR_H));

  // ring edges with the perimeter offset used for wall UVs
  const edges: Edge[] = [];
  let perim = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = p[i * 2], az = p[i * 2 + 1];
    const bx = p[j * 2], bz = p[j * 2 + 1];
    const dx = bx - ax, dz = bz - az;
    const L = Math.hypot(dx, dz);
    if (L < 0.05) continue;
    const dirX = dx / L, dirZ = dz / L;
    edges.push({
      ax, az, bx, bz, dirX, dirZ,
      nX: areaPos ? dirZ : -dirZ,
      nZ: areaPos ? -dirX : dirX,
      L, perim,
    });
    perim += L;
  }
  if (!edges.length) return;

  // storey bands
  const bands: Band[] = [];
  const nb = Math.max(1, Math.ceil(h / FLOOR_H));
  for (let i = 0; i < nb; i++) bands.push({ y0: i * FLOOR_H, y1: Math.min(h, (i + 1) * FLOOR_H) });

  const rich = richDetail() && !simple;

  // ---- roof style ----------------------------------------------------------
  const bboxArea = w * d;
  const nearRect = bboxArea > 0 && bboxArea <= Math.abs(area) * 1.55;
  // Low buildings and industrial sheds get a pitched corrugated tin/asbestos roof.
  // Tin is more common on the village edge and in Civil Lines bungalows, less in the bazaar.
  const tinChance = zone === 'village' ? 0.62 : zone === 'civil' ? 0.52 : zone === 'mohalla' ? 0.34 : 0.2;
  const wantTin = kind === 3 || ((kind === 0 || kind === 1) && floors <= 2 && rnd() < (simple ? tinChance * 0.85 : tinChance + 0.15));
  const tinRoof = wantTin && nearRect && w >= 3 && d >= 3 && h <= 9;

  const ctx: Ctx = { wall, detail, baseY, h, kind, wr, wg, wb, bands, rich, simple, zone, boundary: boundary ?? null, boxes };

  // ---- balcony openings (residential only) ---------------------------------
  const openings: Opening[][] = edges.map(() => []);
  // balconies: rich grammar always; mohalla Overture houses also get them when they are
  // tall enough and the detail tier allows it (cheap, so only on some buildings)
  if (kind === 0 && floors >= 2 && (rich || (simple && zone === 'mohalla' && rnd() < 0.28))) {
    for (let ei = 0; ei < edges.length; ei++) {
      const e = edges[ei];
      if (e.L < 4.6) continue;
      const maxBal = e.L > 9 ? 2 : 1;
      const count = Math.min(maxBal, 1 + (rnd() < 0.45 ? 1 : 0));
      for (let k = 0; k < count; k++) {
        // only full storeys can host a loggia
        const bi = 1 + Math.floor(rnd() * Math.max(1, bands.length - 1));
        const band = bands[bi];
        if (!band || band.y1 - band.y0 < 2.9) continue;
        const width = Math.min(2.2, e.L * 0.32);
        const t0 = 0.5 + rnd() * Math.max(0.1, e.L - width - 1.0);
        const t1 = t0 + width;
        // keep openings apart
        if (openings[ei].some((o) => o.t1 + 0.9 > t0 && o.t0 - 0.9 < t1)) continue;
        const openTop = Math.min(band.y1 - 0.25, band.y0 + 2.5);
        if (openTop - band.y0 < 2.0) continue;
        openings[ei].push({ band: bi, t0, t1, openTop });
      }
    }
  }

  // ---- walls ---------------------------------------------------------------
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const ops = openings[ei];
    // No balcony openings on this edge: one wall quad for the whole height.
    // (The stucco texture repeats in world metres, so the bands are invisible.)
    if (ops.length === 0) {
      edgeQuad(wall, e, baseY, 0, e.L, 0, h, 0, wr, wg, wb);
      continue;
    }
    for (let bi = 0; bi < bands.length; bi++) {
      const band = bands[bi];
      const bandOps = ops.filter((o) => o.band === bi).sort((a, b) => a.t0 - b.t0);
      if (!bandOps.length) {
        edgeQuad(wall, e, baseY, 0, e.L, band.y0, band.y1, 0, wr, wg, wb);
        continue;
      }
      let cursor = 0;
      for (const o of bandOps) {
        if (o.t0 > cursor) edgeQuad(wall, e, baseY, cursor, o.t0, band.y0, band.y1, 0, wr, wg, wb);
        cursor = o.t1;
      }
      if (cursor < e.L) edgeQuad(wall, e, baseY, cursor, e.L, band.y0, band.y1, 0, wr, wg, wb);
      // lintel above each loggia
      for (const o of bandOps) {
        if (band.y1 > o.openTop) edgeQuad(wall, e, baseY, o.t0, o.t1, o.openTop, band.y1, 0, wr, wg, wb);
      }
    }
  }

  // ---- facade grammar ------------------------------------------------------
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    if (e.L < 2.2) continue;
    addFacadeEdge(ctx, e, openings[ei], rnd);
    addStains(ctx, e, rnd);
  }

  // ---- boundary wall + gate (civil / mohalla / village houses) --------------
  // The longest footprint edge is taken as the street face; a low wall with a
  // gate opening and two gate pillars stands 1.5 m in front of it.
  if (boundary && kind === 0 && (zone === 'civil' || zone === 'mohalla' || zone === 'village') && floors <= 3 && h <= 11) {
    const bboxAreaRaw = w * d;
    if (bboxAreaRaw >= 20 && bboxAreaRaw <= 430 && rnd() < 0.82) {
      let front = edges[0];
      for (const e of edges) if (e.L > front.L) front = e;
      if (front.L >= 5 && front.L <= 24) addBoundaryWall(ctx, front, rnd);
    }
  }

  // ---- roof ----------------------------------------------------------------
  if (tinRoof) {
    addTinRoof(ctx, minX, maxX, minZ, maxZ);
  } else {
    // flat concrete roof cap (triangulated), slightly darker concrete grey
    const tri = THREE.ShapeUtils.triangulateShape(ringToVector2(p), []);
    const rr = 0.5 * shade, rg = 0.49 * shade, rb = 0.46 * shade;
    for (const t of tri) {
      const a = t[0], b = t[1], c = t[2];
      const A: number[] = [p[a * 2], baseY + h, p[a * 2 + 1]];
      const B: number[] = [p[b * 2], baseY + h, p[b * 2 + 1]];
      const C: number[] = [p[c * 2], baseY + h, p[c * 2 + 1]];
      const uA = [A[0] / UV_TILE, A[2] / UV_TILE], uB = [B[0] / UV_TILE, B[2] / UV_TILE], uC = [C[0] / UV_TILE, C[2] / UV_TILE];
      const ny = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]);
      if (ny >= 0) wall.addTri(A, B, C, uA, uB, uC, rr, rg, rb, 0, 1, 0);
      else wall.addTri(A, C, B, uA, uC, uB, rr, rg, rb, 0, 1, 0);
    }
  }

  // ---- parapet -------------------------------------------------------------
  // Flat roofs get a real parapet ring that follows the footprint. Near
  // rectangular footprints additionally keep the instanced slab (roof cap).
  const hasSlab = !tinRoof && nearRect && bboxArea <= 520 && w <= 28 && d <= 28;
  if (!tinRoof && h >= 3.0) {
    if (hasSlab) {
      const g = 0.58 + rnd() * 0.12;
      boxes.push({ x: (minX + maxX) / 2, y: baseY + h + 0.14, z: (minZ + maxZ) / 2, sx: w + 0.32, sy: 0.4, sz: d + 0.32, yaw: 0, r: g, g: g * 0.97, b: g * 0.92 });
    }
    addParapetRing(ctx, edges, hasSlab ? h + 0.34 : h);
  }

  // ---- religious silhouettes ------------------------------------------------
  if (bld.s === 1 && kind === 4) {
    // stylised nagara shikhara: curved tapering tower with amalaka + kalash
    const sx = cx, sz = cz;
    const baseR = Math.max(1.1, Math.min(w, d) * 0.2);
    const towerH = Math.max(4.5, Math.min(h * 0.95, 13));
    const tiers = 6;
    let y = baseY + h;
    for (let k = 0; k < tiers; k++) {
      const t0 = k / tiers, t1 = (k + 1) / tiers;
      const r0 = baseR * (1 - 0.62 * Math.pow(t0, 1.25));
      const r1 = baseR * (1 - 0.62 * Math.pow(t1, 1.25));
      const th = towerH / tiers;
      wall.addCylinder(sx, sz, y, y + th, r0, r1, 8, wr * 0.97, wg * 0.92, wb * 0.86, true);
      y += th;
    }
    // amalaka (flattened ring) + kalash finial
    wall.addCylinder(sx, sz, y, y + 0.35, baseR * 0.62, baseR * 0.46, 10, wr * 0.82, wg * 0.8, wb * 0.76, false);
    wall.addDome(sx, sz, y + 0.35, baseR * 0.44, 0.55, 8, 2, wr * 0.95, wg * 0.92, wb * 0.86);
    wall.addCylinder(sx, sz, y + 0.9, y + 1.8, 0.1, 0.02, 6, 0.95, 0.72, 0.2, false);
    // small saffron flag box
    wall.addBox(sx + 0.25, sz, y + 1.35, y + 1.85, 0.3, 0.02, 0.95, 0.45, 0.1, 0);
  } else if (bld.s === 2 && kind === 4) {
    // stylised dome: drum + onion-ish dome + finial
    const sx = cx, sz = cz;
    const baseR = Math.max(1.1, Math.min(w, d) * 0.26);
    const drumH = 1.6 + baseR * 0.3;
    wall.addCylinder(sx, sz, baseY + h, baseY + h + drumH, baseR, baseR, 12, 0.92, 0.92, 0.9, false);
    wall.addDome(sx, sz, baseY + h + drumH, baseR * 1.06, baseR * 1.25, 12, 4, 0.95, 0.94, 0.92);
    wall.addCylinder(sx, sz, baseY + h + drumH + baseR * 1.22, baseY + h + drumH + baseR * 1.22 + 1.4, 0.09, 0.02, 6, 0.9, 0.75, 0.3, false);
    // two slender minaret-like side towers
    const mh = Math.max(3.5, Math.min(h * 0.7, 8));
    for (const sgn of [-1, 1]) {
      const mx = sx + sgn * (w * 0.36), mz = sz;
      if (mx < minX - 0.5 || mx > maxX + 0.5) continue;
      wall.addCylinder(mx, mz, baseY + h, baseY + h + mh, 0.42, 0.3, 8, 0.93, 0.9, 0.86, false);
      wall.addDome(mx, mz, baseY + h + mh, 0.42, 0.55, 8, 2, 0.92, 0.88, 0.82);
    }
  }

  // ---- roof props ------------------------------------------------------------
  if (!simple && h >= 3.0 && kind !== 4) {
    // Sintex-style black water tanks on a small support slab with an overflow pipe
    if (!tinRoof && h >= 5.2 && (kind === 0 || kind === 1) && rnd() < 0.7) {
      const count = w * d > 90 ? 2 : 1;
      for (let k = 0; k < count; k++) {
        const tx = minX + w * (0.25 + rnd() * 0.5), tz = minZ + d * (0.25 + rnd() * 0.5);
        const s = 0.9 + rnd() * 0.35;
        // support slab
        boxes.push({ x: tx, y: baseY + h + 0.07, z: tz, sx: 1.5 * s, sy: 0.14, sz: 1.5 * s, yaw: 0, r: 0.55, g: 0.54, b: 0.51 });
        // tank body
        tanks.push({ x: tx, y: baseY + h + 0.14 + 0.55 * s, z: tz, sx: 1.05 * s, sy: 1.1 * s, sz: 1.05 * s, yaw: 0, r: 0.06, g: 0.06, b: 0.07 });
        // overflow pipe next to the tank
        if (rich) {
          const px = tx + 0.62 * s, pz = tz;
          const pw = 0.2;
          const bl: number[] = [px - pw / 2, baseY + h + 0.14, pz];
          const br: number[] = [px + pw / 2, baseY + h + 0.14, pz];
          const tr: number[] = [px + pw / 2, baseY + h + 1.05, pz];
          const tl: number[] = [px - pw / 2, baseY + h + 1.05, pz];
          cellQuad(detail, ATLAS.PIPE, bl, br, tr, tl, 0.9, 0.89, 0.86, 0, 0, 1);
          const bl2: number[] = [px - pw / 2, baseY + h + 0.14, pz];
          const br2: number[] = [px + pw / 2, baseY + h + 0.14, pz];
          const tr2: number[] = [px + pw / 2, baseY + h + 1.05, pz];
          const tl2: number[] = [px - pw / 2, baseY + h + 1.05, pz];
          cellQuad(detail, ATLAS.PIPE, bl2, tl2, tr2, br2, 0.9, 0.89, 0.86, 0, 0, -1);
        }
      }
    }
    // AC outdoor units on the roof
    if (!tinRoof && h >= 6.6 && (kind === 1 || kind === 2) && rnd() < 0.6) {
      const count = 1 + Math.floor(rnd() * 2.4);
      for (let k = 0; k < count; k++) {
        const ax = minX + 0.6 + rnd() * Math.max(0.1, w - 1.2);
        const az = minZ + 0.6 + rnd() * Math.max(0.1, d - 1.2);
        boxes.push({ x: ax, y: baseY + h + 0.36 + 0.27, z: az, sx: 0.86, sy: 0.54, sz: 0.36, yaw: rnd() < 0.5 ? 0 : Math.PI / 2, r: 0.86, g: 0.86, b: 0.84 });
      }
    }
  }
}

/**
 * Weathering on one wall edge (drawn in the detail mesh so it disappears with
 * the far LOD): damp patches at the base, peeling plaster higher up and paan /
 * spittle stains at spit height. More likely in the old mohalla and the village.
 */
function addStains(ctx: Ctx, e: Edge, rnd: () => number): void {
  const { detail, baseY, h, zone, simple } = ctx;
  const chance = zone === 'mohalla' ? 0.85 : zone === 'village' ? 0.7 : zone === 'bazaar' ? 0.45 : 0.3;
  if (rnd() > chance) return;
  const L = e.L;
  if (L < 3) return;
  // damp patch rising from the plinth (dark green-grey)
  if (rnd() < 0.8) {
    const w = 0.7 + rnd() * 1.3;
    const t = w / 2 + 0.15 + rnd() * Math.max(0.1, L - w - 0.3);
    edgePanel(detail, e, baseY, t, w, 0.0, 0.75 + rnd() * 0.85, ATLAS.SKIRTING, 0.42, 0.45, 0.38, 0.018 + rnd() * 0.01);
  }
  // peeling plaster patch (pale plaster showing through the paint)
  if (rnd() < (zone === 'village' ? 0.5 : 0.65)) {
    const w = 0.5 + rnd() * 0.9;
    const y0 = Math.min(h - 1.0, 1.4 + rnd() * Math.max(0.5, h - 3.2));
    if (y0 > 0.8 && y0 + 0.7 < h - 0.2) {
      const t = w / 2 + 0.15 + rnd() * Math.max(0.1, L - w - 0.3);
      const v = 0.72 + rnd() * 0.16;
      cellQuad(
        detail, ATLAS.STONE,
        edgePoint(e, baseY, t - w / 2, y0, 0.02), edgePoint(e, baseY, t + w / 2, y0, 0.02),
        edgePoint(e, baseY, t + w / 2, y0 + 0.55 + rnd() * 0.65, 0.02), edgePoint(e, baseY, t - w / 2, y0 + 0.55 + rnd() * 0.65, 0.02),
        v, v * 0.96, v * 0.86, e.nX, 0, e.nZ,
      );
    }
  }
  // paan / gutkha stains at spit height near the street corner
  if (!simple && rnd() < (zone === 'mohalla' || zone === 'bazaar' ? 0.7 : 0.35)) {
    const t = rnd() < 0.5 ? 0.35 + rnd() * 0.6 : L - 0.35 - rnd() * 0.6;
    const w = 0.3 + rnd() * 0.45;
    const y0 = 0.45 + rnd() * 0.75;
    edgePanel(detail, e, baseY, t, w, y0, y0 + 0.25 + rnd() * 0.5, ATLAS.BAND, 0.58, 0.22, 0.16, 0.024);
  }
}

/**
 * Low boundary wall with a gate opening and two gate pillars, built along the
 * street-facing edge (offset 1.5 m outwards). Lives in its own LOD mesh.
 */
function addBoundaryWall(ctx: Ctx, e: Edge, rnd: () => number): void {
  const b = ctx.boundary;
  if (!b) return;
  const { baseY, zone } = ctx;
  const H = zone === 'mohalla' ? 1.15 : zone === 'village' ? 0.95 : 0.9;
  const T = 0.16;
  const out = 1.55;
  const yaw = Math.atan2(-e.dirZ, e.dirX);
  const lower = zone === 'mohalla' ? [0.66, 0.54, 0.44] : zone === 'village' ? [0.62, 0.52, 0.38] : [0.85, 0.82, 0.75];
  const shade = 0.92 + rnd() * 0.14;
  const r = lower[0] * shade, g = lower[1] * shade, bl = lower[2] * shade;
  const L = e.L;
  const gw = 1.5;
  const g0 = Math.max(0.4, (0.3 + rnd() * 0.35) * L - gw / 2);
  const g1 = Math.min(L - 0.4, g0 + gw);
  const mid = (t: number, lift: number): [number, number] => [e.ax + e.dirX * t + e.nX * lift, e.az + e.dirZ * t + e.nZ * lift];
  // two wall runs either side of the gate
  for (const [t0, t1] of [[0.1, g0], [g1, L - 0.1]] as [number, number][]) {
    const len = t1 - t0;
    if (len < 0.5) continue;
    const [x, z] = mid((t0 + t1) / 2, out + T / 2);
    b.addBox(x, z, baseY, baseY + H, len / 2, T / 2, r, g, bl, yaw, 0.5);
    // coping cap (slightly lighter, a few centimetres proud)
    b.addBox(x, z, baseY + H, baseY + H + 0.07, len / 2 + 0.03, T / 2 + 0.04, r * 1.18, g * 1.16, bl * 1.12, yaw, 0.5);
  }
  // gate pillars either side of the opening
  for (const t of [g0, g1]) {
    const [x, z] = mid(t, out + T / 2);
    b.addBox(x, z, baseY, baseY + H + 0.7, 0.19, 0.19, r * 1.06, g * 1.04, bl * 1.0, yaw, 0.5);
    b.addBox(x, z, baseY + H + 0.7, baseY + H + 0.82, 0.24, 0.24, 0.9, 0.87, 0.8, yaw, 0.5);
  }
}

/**
 * Facade grammar for one edge of the building. Every rule is deterministic
 * through the shared `rnd` stream (seeded from the OSM building id).
 */
function addFacadeEdge(ctx: Ctx, e: Edge, ops: Opening[], rnd: () => number): void {
  const { detail, wall, baseY, h, kind, bands, rich, simple, zone } = ctx;
  const L = e.L;
  const white = 0.92 + rnd() * 0.08;

  // helper: is a t-range free of balcony openings on this band?
  const blocked = (band: number, t0: number, t1: number): boolean =>
    ops.some((o) => o.band === band && o.t1 > t0 + 0.05 && o.t0 < t1 - 0.05);

  // ---- religious -----------------------------------------------------------
  if (kind === 4) {
    edgePanel(detail, e, baseY, L / 2, L - 0.1, 0.02, 1.25, ATLAS.STONE, 0.95, 0.92, 0.86, 0.03);
    if (L >= 4.5 && h >= 4.5) {
      const cw = Math.min(1.25, L * 0.22);
      edgePanel(detail, e, baseY, L / 2, cw, 1.7, Math.min(h - 0.6, 3.9), ATLAS.DARK_WINDOW, white, white, white);
    }
    return;
  }

  // ---- institutional plinth ------------------------------------------------
  if (kind === 2) {
    edgePanel(detail, e, baseY, L / 2, L - 0.08, 0.03, 1.15, ATLAS.STONE, 0.92, 0.9, 0.86, 0.03);
  }

  // ---- ground floor --------------------------------------------------------
  if (kind === 1) {
    // commercial: shop bays with rolling shutters, awnings and signboards.
    // Bazaar fronts are narrow and busy; Civil Lines and village shops are wider.
    const bays = Math.max(1, Math.floor(L / (simple ? (zone === 'bazaar' ? 3.8 : zone === 'civil' ? 5.4 : 4.6) : 3.2)));
    const step = L / bays;
    for (let k = 0; k < bays; k++) {
      const tc = step * (k + 0.5);
      const bw = Math.min(3.0, step * 0.86);
      const shutterCell = rnd() < 0.45 ? ATLAS.SHOP_FRONT : ATLAS.SHUTTER;
      edgePanel(detail, e, baseY, tc, bw, 0.12, 2.36, shutterCell, 0.92, 0.92, 0.92, 0.05);
      // fascia band above the shutters
      if (!simple) edgePanel(detail, e, baseY, tc, bw + 0.1, 2.36, 2.56, ATLAS.BAND, 0.95, 0.94, 0.9, 0.06);
      // striped awning: rich grammar everywhere, bazaar Overture shops too
      if (rich || (simple && zone === 'bazaar' && rnd() < 0.55)) addAwning(detail, e, baseY, tc, Math.min(bw + 0.4, step * 0.95), rnd() < 0.5 ? ATLAS.AWNING0 : ATLAS.AWNING1, 0.95, 0.95, 0.95);
      // signboard with Hindi + English text
      if (rnd() < (simple ? (zone === 'bazaar' ? 0.6 : 0.3) : 0.72)) {
        const signCell = ATLAS.SIGNS[Math.floor(rnd() * ATLAS.SIGNS.length)];
        edgePanel(detail, e, baseY, tc, Math.min(bw + 0.5, step * 0.98), 2.72, 3.62, signCell, 1, 1, 1, 0.07);
      }
      // goods stacked outside the shop: crates / biscuit cartons on the plinth
      if ((zone === 'bazaar' || zone === 'mohalla') && rnd() < (simple ? 0.5 : 0.75)) {
        const crates = 1 + Math.floor(rnd() * 2);
        for (let c = 0; c < crates; c++) {
          const s = 0.26 + rnd() * 0.24;
          const tt = Math.max(0.25, Math.min(L - 0.25, tc + (rnd() - 0.5) * Math.min(1.4, step * 0.7)));
          const lift = 0.34 + (c === 1 ? s * 2 : 0);
          const pp = edgePoint(e, baseY, tt, lift + s, 0.28 + rnd() * 0.2);
          const tone = [
            [0.72, 0.36, 0.18], [0.82, 0.62, 0.18], [0.24, 0.46, 0.3], [0.74, 0.7, 0.62], [0.68, 0.2, 0.18],
          ][Math.floor(rnd() * 5)];
          ctx.boxes.push({ x: pp[0], y: pp[1], z: pp[2], sx: s * 1.5, sy: s, sz: s, yaw: Math.atan2(-e.dirZ, e.dirX), r: tone[0], g: tone[1], b: tone[2] });
        }
      }
    }
  } else if (kind === 0) {
    // residential: entrance door + optional grilled ground floor window
    if (rnd() < 0.78) {
      const td = L * (0.18 + rnd() * 0.64);
      edgePanel(detail, e, baseY, td, 1.05, 0.12, 2.22, ATLAS.DOOR, white, white * 0.97, white * 0.92);
      if (!simple && L >= 6.5 && rnd() < 0.7) {
        const tw = td > L / 2 ? L * 0.24 : L * 0.76;
        const cell = rnd() < 0.45 ? ATLAS.WINDOW_GRILL : ATLAS.WINDOWS[Math.floor(rnd() * ATLAS.WINDOWS.length)];
        edgePanel(detail, e, baseY, tw, 1.15, 1.0, 2.42, cell, white, white, white);
      }
    }
  } else if (kind === 2) {
    // institutional: entrance porch + glazing
    if (L >= 4.0) {
      edgePanel(detail, e, baseY, L / 2, 1.4, 0.12, 2.5, ATLAS.DOOR, white, white, white);
      if (L >= 8) {
        for (const tc of [L * 0.2, L * 0.8]) {
          edgePanel(detail, e, baseY, tc, Math.min(1.6, L * 0.14), 1.75, 3.15, ATLAS.WINDOWS[Math.floor(rnd() * ATLAS.WINDOWS.length)], white, white, white);
        }
      }
    }
  } else if (kind === 3) {
    // industrial: wide roller shutter doors
    if (L >= 4.0) {
      const dw = Math.min(4.2, L * 0.5);
      edgePanel(detail, e, baseY, L / 2, dw, 0.1, 3.1, ATLAS.SHUTTER, 0.9, 0.9, 0.9, 0.05);
    }
  }

  // ---- upper floors --------------------------------------------------------
  for (let bi = 1; bi < bands.length; bi++) {
    const band = bands[bi];
    if (band.y1 - band.y0 < 2.2) continue;
    const frameH = kind === 1 ? 2.0 : 1.45;
    const y0 = band.y0 + 0.95;
    if (y0 + frameH > band.y1 - 0.2) continue;
    if (kind === 3) {
      // industrial: a single high strip window per band
      if (L >= 4.5 && band.y1 - band.y0 > 2.6) {
        edgePanel(detail, e, baseY, L / 2, Math.min(L - 0.8, 4.0), band.y0 + 1.5, band.y0 + 2.4, ATLAS.DARK_WINDOW, white, white, white);
      }
      continue;
    }
    const gap = zone === 'village' ? 5.4 : zone === 'civil' ? 5.0 : zone === 'bazaar' ? 4.2 : 4.4;
    const count = Math.floor(L / (simple ? (kind === 1 ? gap + 0.4 : gap) : (kind === 1 ? 3.4 : 2.9)));
    if (count < 1) continue;
    const step = L / count;
    for (let k = 0; k < count; k++) {
      if (rnd() < 0.08) continue; // blank wall variation
      const tc = step * (k + 0.5);
      const ww = Math.min(kind === 1 ? 2.1 : 1.2, step * 0.6);
      if (blocked(bi, tc - ww / 2, tc + ww / 2)) continue; // balcony takes this bay
      // wall mounted AC condenser (with a drip stain below it) replaces the window
      if (rich && (kind === 1 || kind === 0) && rnd() < (kind === 1 ? 0.22 : 0.12)) {
        edgePanel(detail, e, baseY, tc, ww, y0, y0 + frameH, ATLAS.WINDOW_AC, white, white, white);
        // drip stain on the plaster under the unit
        const s0 = tc - ww * 0.22, s1 = tc + ww * 0.22;
        const st = edgePoint(e, baseY, s0, y0 - 0.02, 0.012);
        const sr = edgePoint(e, baseY, s1, y0 - 0.02, 0.012);
        const sb = edgePoint(e, baseY, s1, y0 - 0.62, 0.012);
        const sl = edgePoint(e, baseY, s0, y0 - 0.62, 0.012);
        addQuadOriented(wall, st, sr, sb, sl,
          [(e.perim + s0) / UV_TILE, (y0 - 0.02) / UV_TILE], [(e.perim + s1) / UV_TILE, (y0 - 0.02) / UV_TILE],
          [(e.perim + s1) / UV_TILE, (y0 - 0.62) / UV_TILE], [(e.perim + s0) / UV_TILE, (y0 - 0.62) / UV_TILE],
          0.42, 0.39, 0.35, e.nX, 0, e.nZ);
        continue;
      }
      const cell = kind === 1 && rnd() < 0.45
        ? ATLAS.DARK_WINDOW
        : (kind === 0 && rnd() < 0.25 ? ATLAS.WINDOW_GRILL : ATLAS.WINDOWS[Math.floor(rnd() * ATLAS.WINDOWS.length)]);
      edgePanel(detail, e, baseY, tc, ww, y0, y0 + frameH, cell, white, white, white);
    }
  }

  // ---- cornice bands between floors ---------------------------------------
  if (!simple && (kind === 0 || kind === 1 || kind === 2)) {
    for (let bi = 1; bi < bands.length; bi++) {
      const band = bands[bi];
      if (band.y1 - band.y0 < 2.6) continue;
      const cy = band.y1 - 0.16;
      // skip the part of the band that is cut by a loggia
      let cursor = 0;
      const bandOps = ops.filter((o) => o.band === bi).sort((a, b) => a.t0 - b.t0);
      for (const o of bandOps) {
        if (o.t0 > cursor) edgePanel(detail, e, baseY, (cursor + o.t0) / 2, o.t0 - cursor, cy, cy + 0.16, ATLAS.BAND, 0.95, 0.94, 0.9, 0.05);
        cursor = Math.max(cursor, o.t1);
      }
      if (cursor < L) edgePanel(detail, e, baseY, (cursor + L) / 2, L - cursor, cy, cy + 0.16, ATLAS.BAND, 0.95, 0.94, 0.9, 0.05);
    }
  }

  // ---- plinth / skirting band ----------------------------------------------
  if (!simple && (kind === 0 || kind === 1 || kind === 3)) {
    edgePanel(detail, e, baseY, L / 2, L - 0.05, 0.0, 0.42, ATLAS.SKIRTING, 0.94, 0.93, 0.9, 0.03);
  }

  // ---- balcony assemblies ---------------------------------------------------
  for (const o of ops) addBalcony(ctx, e, o);

  // ---- downpipe at the corner of this edge ---------------------------------
  if (rich && kind !== 2 && rnd() < 0.55) {
    const t = rnd() < 0.5 ? 0.18 : L - 0.18;
    const pw = 0.26;
    const segH = 2.0;
    let y = 0.0;
    while (y < h - 0.2) {
      const y1 = Math.min(h, y + segH);
      const bl = edgePoint(e, baseY, t - pw / 2, y, 0.05);
      const br = edgePoint(e, baseY, t + pw / 2, y, 0.05);
      const tr = edgePoint(e, baseY, t + pw / 2, y1, 0.05);
      const tl = edgePoint(e, baseY, t - pw / 2, y1, 0.05);
      cellQuad(detail, ATLAS.PIPE, bl, br, tr, tl, 0.88, 0.87, 0.84, e.nX, 0, e.nZ);
      y = y1;
    }
  }
}

/**
 * Recessed loggia balcony: a dark recessed panel set inside the wall plane,
 * side reveals, a projecting concrete slab and a railing above it.
 */
function addBalcony(ctx: Ctx, e: Edge, o: Opening): void {
  const { wall, detail, baseY } = ctx;
  const depth = 0.3;   // how far the recess is pushed into the building
  const slabOut = 0.85; // how far the balcony slab projects over the street
  const railH = 0.85;
  const y0 = o.openTop - 2.3 < 0 ? 0 : o.openTop - 2.3;
  const yTop = o.openTop;
  const cr = 0.55, cg = 0.53, cb = 0.5; // shadowed recess colour
  const conc = 0.76, concG = 0.74, concB = 0.7;

  // recessed back panel (inside the wall plane -> negative lift)
  const back = -depth;
  const bl = edgePoint(e, baseY, o.t0, y0, back);
  const br = edgePoint(e, baseY, o.t1, y0, back);
  const tr = edgePoint(e, baseY, o.t1, yTop, back);
  const tl = edgePoint(e, baseY, o.t0, yTop, back);
  cellQuad(detail, ATLAS.BALCONY, bl, br, tr, tl, cr, cg, cb, e.nX, 0, e.nZ);

  // side reveals (the depth of the recess)
  const l0 = edgePoint(e, baseY, o.t0, y0, 0);
  const l1 = edgePoint(e, baseY, o.t0, yTop, 0);
  const l2 = edgePoint(e, baseY, o.t0, yTop, back);
  const l3 = edgePoint(e, baseY, o.t0, y0, back);
  addQuadOriented(wall, l0, l1, l2, l3,
    [(e.perim + o.t0) / UV_TILE, y0 / UV_TILE], [(e.perim + o.t0) / UV_TILE, yTop / UV_TILE],
    [(e.perim + o.t0) / UV_TILE, yTop / UV_TILE], [(e.perim + o.t0) / UV_TILE, y0 / UV_TILE],
    cr * 0.92, cg * 0.92, cb * 0.92, e.dirX, 0, e.dirZ);
  const r0 = edgePoint(e, baseY, o.t1, y0, 0);
  const r1 = edgePoint(e, baseY, o.t1, yTop, 0);
  const r2 = edgePoint(e, baseY, o.t1, yTop, back);
  const r3 = edgePoint(e, baseY, o.t1, y0, back);
  addQuadOriented(wall, r0, r1, r2, r3,
    [(e.perim + o.t1) / UV_TILE, y0 / UV_TILE], [(e.perim + o.t1) / UV_TILE, yTop / UV_TILE],
    [(e.perim + o.t1) / UV_TILE, yTop / UV_TILE], [(e.perim + o.t1) / UV_TILE, y0 / UV_TILE],
    cr * 0.86, cg * 0.86, cb * 0.86, -e.dirX, 0, -e.dirZ);

  // soffit above the opening
  const s0 = edgePoint(e, baseY, o.t0, yTop, 0);
  const s1 = edgePoint(e, baseY, o.t1, yTop, 0);
  const s2 = edgePoint(e, baseY, o.t1, yTop, back);
  const s3 = edgePoint(e, baseY, o.t0, yTop, back);
  addQuadOriented(wall, s0, s1, s2, s3,
    [(e.perim + o.t0) / UV_TILE, yTop / UV_TILE], [(e.perim + o.t1) / UV_TILE, yTop / UV_TILE],
    [(e.perim + o.t1) / UV_TILE, yTop / UV_TILE], [(e.perim + o.t0) / UV_TILE, yTop / UV_TILE],
    cr * 0.8, cg * 0.8, cb * 0.8, 0, -1, 0);

  // projecting slab (top, front edge, soffit)
  const a0 = edgePoint(e, baseY, o.t0, y0, 0);
  const a1 = edgePoint(e, baseY, o.t1, y0, 0);
  const a2 = edgePoint(e, baseY, o.t1, y0, slabOut);
  const a3 = edgePoint(e, baseY, o.t0, y0, slabOut);
  addQuadOriented(wall, a0, a1, a2, a3,
    [(e.perim + o.t0) / UV_TILE, y0 / UV_TILE], [(e.perim + o.t1) / UV_TILE, y0 / UV_TILE],
    [(e.perim + o.t1) / UV_TILE, y0 / UV_TILE], [(e.perim + o.t0) / UV_TILE, y0 / UV_TILE],
    conc, concG, concB, 0, 1, 0);
  const f0 = edgePoint(e, baseY, o.t0, y0 - 0.13, slabOut);
  const f1 = edgePoint(e, baseY, o.t1, y0 - 0.13, slabOut);
  const f2 = edgePoint(e, baseY, o.t1, y0, slabOut);
  const f3 = edgePoint(e, baseY, o.t0, y0, slabOut);
  addQuadOriented(wall, f0, f1, f2, f3,
    [(e.perim + o.t0) / UV_TILE, (y0 - 0.13) / UV_TILE], [(e.perim + o.t1) / UV_TILE, (y0 - 0.13) / UV_TILE],
    [(e.perim + o.t1) / UV_TILE, y0 / UV_TILE], [(e.perim + o.t0) / UV_TILE, y0 / UV_TILE],
    conc * 0.95, concG * 0.95, concB * 0.95, e.nX, 0, e.nZ);
  const u0 = edgePoint(e, baseY, o.t0, y0 - 0.13, 0);
  const u1 = edgePoint(e, baseY, o.t1, y0 - 0.13, 0);
  const u2 = edgePoint(e, baseY, o.t1, y0 - 0.13, slabOut);
  const u3 = edgePoint(e, baseY, o.t0, y0 - 0.13, slabOut);
  addQuadOriented(wall, u0, u1, u2, u3,
    [(e.perim + o.t0) / UV_TILE, (y0 - 0.13) / UV_TILE], [(e.perim + o.t1) / UV_TILE, (y0 - 0.13) / UV_TILE],
    [(e.perim + o.t1) / UV_TILE, (y0 - 0.13) / UV_TILE], [(e.perim + o.t0) / UV_TILE, (y0 - 0.13) / UV_TILE],
    conc * 0.8, concG * 0.8, concB * 0.8, 0, -1, 0);

  // railing above the slab (front face, top cap, side returns)
  const rf0 = edgePoint(e, baseY, o.t0, y0, slabOut - 0.06);
  const rf1 = edgePoint(e, baseY, o.t1, y0, slabOut - 0.06);
  const rf2 = edgePoint(e, baseY, o.t1, y0 + railH, slabOut - 0.06);
  const rf3 = edgePoint(e, baseY, o.t0, y0 + railH, slabOut - 0.06);
  addQuadOriented(wall, rf0, rf1, rf2, rf3,
    [(e.perim + o.t0) / UV_TILE, y0 / UV_TILE], [(e.perim + o.t1) / UV_TILE, y0 / UV_TILE],
    [(e.perim + o.t1) / UV_TILE, (y0 + railH) / UV_TILE], [(e.perim + o.t0) / UV_TILE, (y0 + railH) / UV_TILE],
    0.86, 0.84, 0.8, e.nX, 0, e.nZ);
  const rc0 = edgePoint(e, baseY, o.t0, y0 + railH, slabOut - 0.1);
  const rc1 = edgePoint(e, baseY, o.t1, y0 + railH, slabOut - 0.1);
  const rc2 = edgePoint(e, baseY, o.t1, y0 + railH, slabOut);
  const rc3 = edgePoint(e, baseY, o.t0, y0 + railH, slabOut);
  addQuadOriented(wall, rc0, rc1, rc2, rc3,
    [(e.perim + o.t0) / UV_TILE, (y0 + railH) / UV_TILE], [(e.perim + o.t1) / UV_TILE, (y0 + railH) / UV_TILE],
    [(e.perim + o.t1) / UV_TILE, (y0 + railH) / UV_TILE], [(e.perim + o.t0) / UV_TILE, (y0 + railH) / UV_TILE],
    0.9, 0.88, 0.84, 0, 1, 0);
  const rr0 = edgePoint(e, baseY, o.t0, y0, 0);
  const rr1 = edgePoint(e, baseY, o.t0, y0 + railH, 0);
  const rr2 = edgePoint(e, baseY, o.t0, y0 + railH, slabOut);
  const rr3 = edgePoint(e, baseY, o.t0, y0, slabOut);
  addQuadOriented(wall, rr0, rr1, rr2, rr3,
    [(e.perim + o.t0) / UV_TILE, y0 / UV_TILE], [(e.perim + o.t0) / UV_TILE, (y0 + railH) / UV_TILE],
    [(e.perim + o.t0) / UV_TILE, (y0 + railH) / UV_TILE], [(e.perim + o.t0) / UV_TILE, y0 / UV_TILE],
    0.82, 0.8, 0.76, e.dirX, 0, e.dirZ);
}

/**
 * Parapet ring that follows the footprint: outer face, painted band, top cap
 * and inner face. `baseY` is the height the parapet starts at.
 */
function addParapetRing(ctx: Ctx, edges: Edge[], baseY: number): void {
  const { wall, detail } = ctx;
  const H = 0.52;
  const T = 0.14; // parapet thickness
  for (const e of edges) {
    const outer = 0.0, inner = -T;
    const pc = 0.82, pcg = 0.8, pcb = 0.76;
    // outer face
    const o0 = edgePoint(e, ctx.baseY, 0, baseY, outer);
    const o1 = edgePoint(e, ctx.baseY, e.L, baseY, outer);
    const o2 = edgePoint(e, ctx.baseY, e.L, baseY + H, outer);
    const o3 = edgePoint(e, ctx.baseY, 0, baseY + H, outer);
    addQuadOriented(wall, o0, o1, o2, o3,
      [(e.perim) / UV_TILE, baseY / UV_TILE], [(e.perim + e.L) / UV_TILE, baseY / UV_TILE],
      [(e.perim + e.L) / UV_TILE, (baseY + H) / UV_TILE], [(e.perim) / UV_TILE, (baseY + H) / UV_TILE],
      pc, pcg, pcb, e.nX, 0, e.nZ);
    // painted band (detailed buildings only)
    if (!ctx.simple) edgePanel(detail, e, ctx.baseY, e.L / 2, e.L - 0.04, baseY + 0.14, baseY + 0.4, ATLAS.BAND, 0.92, 0.9, 0.86, 0.03);
    // top cap
    const c0 = edgePoint(e, ctx.baseY, 0, baseY + H, outer);
    const c1 = edgePoint(e, ctx.baseY, e.L, baseY + H, outer);
    const c2 = edgePoint(e, ctx.baseY, e.L, baseY + H, inner);
    const c3 = edgePoint(e, ctx.baseY, 0, baseY + H, inner);
    addQuadOriented(wall, c0, c1, c2, c3,
      [(e.perim) / UV_TILE, (baseY + H) / UV_TILE], [(e.perim + e.L) / UV_TILE, (baseY + H) / UV_TILE],
      [(e.perim + e.L) / UV_TILE, (baseY + H) / UV_TILE], [(e.perim) / UV_TILE, (baseY + H) / UV_TILE],
      0.88, 0.86, 0.82, 0, 1, 0);
    // inner face (detailed buildings only: it is rarely seen on Overture footprints)
    if (!ctx.simple) {
      const i0 = edgePoint(e, ctx.baseY, 0, baseY, inner);
      const i1 = edgePoint(e, ctx.baseY, e.L, baseY, inner);
      const i2 = edgePoint(e, ctx.baseY, e.L, baseY + H, inner);
      const i3 = edgePoint(e, ctx.baseY, 0, baseY + H, inner);
      addQuadOriented(wall, i0, i1, i2, i3,
        [(e.perim) / UV_TILE, baseY / UV_TILE], [(e.perim + e.L) / UV_TILE, baseY / UV_TILE],
        [(e.perim + e.L) / UV_TILE, (baseY + H) / UV_TILE], [(e.perim) / UV_TILE, (baseY + H) / UV_TILE],
        pc * 0.86, pcg * 0.86, pcb * 0.86, -e.nX, 0, -e.nZ);
    }
  }
}

/**
 * Pitched corrugated tin / asbestos roof for low houses and industrial sheds:
 * two sloped planes with a visible ridge plus gable end triangles.
 */
function addTinRoof(ctx: Ctx, minX: number, maxX: number, minZ: number, maxZ: number): void {
  const { wall, detail, baseY, h } = ctx;
  const spanX = maxX - minX, spanZ = maxZ - minZ;
  const alongX = spanX >= spanZ;
  const ov = 0.3;          // eave overhang
  const rise = Math.max(0.55, Math.min(1.9, (alongX ? spanZ : spanX) * 0.17));
  const ridgeY = h + rise;
  const seg = ctx.simple ? 4.8 : 2.4; // corrugation panel length (cheap for Overture footprints)

  const tintR = 0.92, tintG = 0.88, tintB = 0.82;
  const cell = ATLAS.TIN_ROOF;

  if (alongX) {
    const cz = (minZ + maxZ) / 2;
    const x0 = minX - ov, x1 = maxX + ov;
    // north slope: eave at minZ-ov up to the ridge at cz
    for (let x = x0; x < x1 - 0.01; x += seg) {
      const xa = x, xb = Math.min(x1, x + seg);
      const a: number[] = [xa, baseY + h, minZ - ov];
      const d: number[] = [xa, baseY + ridgeY, cz];
      const c: number[] = [xb, baseY + ridgeY, cz];
      const b: number[] = [xb, baseY + h, minZ - ov];
      cellQuad(detail, cell, a, d, c, b, tintR, tintG, tintB, 0, 1, 0);
    }
    // south slope: ridge down to the eave at maxZ+ov
    for (let x = x0; x < x1 - 0.01; x += seg) {
      const xa = x, xb = Math.min(x1, x + seg);
      const a: number[] = [xa, baseY + ridgeY, cz];
      const d: number[] = [xa, baseY + h, maxZ + ov];
      const c: number[] = [xb, baseY + h, maxZ + ov];
      const b: number[] = [xb, baseY + ridgeY, cz];
      cellQuad(detail, cell, a, d, c, b, tintR, tintG, tintB, 0, 1, 0);
    }
    // ridge cap
    const r0: number[] = [x0, baseY + ridgeY, cz - 0.12];
    const r1: number[] = [x1, baseY + ridgeY, cz - 0.12];
    const r2: number[] = [x1, baseY + ridgeY + 0.08, cz - 0.12];
    const r3: number[] = [x0, baseY + ridgeY + 0.08, cz - 0.12];
    addQuadOriented(wall, r0, r1, r2, r3, [0, 0], [1, 0], [1, 0.1], [0, 0.1], 0.7, 0.68, 0.65, 0, 0, 1);
    // gable ends
    const gA: number[] = [minX, baseY + h, minZ];
    const gB: number[] = [minX, baseY + h, maxZ];
    const gC: number[] = [minX, baseY + ridgeY, cz];
    wall.addTri(gA, gC, gB, [0, 0], [0.5, 1], [1, 0], 0.72, 0.7, 0.66, -1, 0, 0);
    const hA: number[] = [maxX, baseY + h, minZ];
    const hB: number[] = [maxX, baseY + h, maxZ];
    const hC: number[] = [maxX, baseY + ridgeY, cz];
    wall.addTri(hA, hB, hC, [0, 0], [1, 0], [0.5, 1], 0.72, 0.7, 0.66, 1, 0, 0);
  } else {
    const cxm = (minX + maxX) / 2;
    const z0 = minZ - ov, z1 = maxZ + ov;
    for (let z = z0; z < z1 - 0.01; z += seg) {
      const za = z, zb = Math.min(z1, z + seg);
      const a: number[] = [minX - ov, baseY + h, za];
      const d: number[] = [cxm, baseY + ridgeY, za];
      const c: number[] = [cxm, baseY + ridgeY, zb];
      const b: number[] = [minX - ov, baseY + h, zb];
      cellQuad(detail, cell, a, d, c, b, tintR, tintG, tintB, 0, 1, 0);
    }
    for (let z = z0; z < z1 - 0.01; z += seg) {
      const za = z, zb = Math.min(z1, z + seg);
      const a: number[] = [cxm, baseY + ridgeY, za];
      const d: number[] = [maxX + ov, baseY + h, za];
      const c: number[] = [maxX + ov, baseY + h, zb];
      const b: number[] = [cxm, baseY + ridgeY, zb];
      cellQuad(detail, cell, a, d, c, b, tintR, tintG, tintB, 0, 1, 0);
    }
    const r0: number[] = [cxm - 0.12, baseY + ridgeY, z0];
    const r1: number[] = [cxm - 0.12, baseY + ridgeY, z1];
    const r2: number[] = [cxm - 0.12, baseY + ridgeY + 0.08, z1];
    const r3: number[] = [cxm - 0.12, baseY + ridgeY + 0.08, z0];
    addQuadOriented(wall, r0, r1, r2, r3, [0, 0], [1, 0], [1, 0.1], [0, 0.1], 0.7, 0.68, 0.65, -1, 0, 0);
    const gA: number[] = [minX, baseY + h, minZ];
    const gB: number[] = [maxX, baseY + h, minZ];
    const gC: number[] = [cxm, baseY + ridgeY, minZ];
    wall.addTri(gA, gC, gB, [0, 0], [0.5, 1], [1, 0], 0.72, 0.7, 0.66, 0, 0, -1);
    const hA: number[] = [minX, baseY + h, maxZ];
    const hB: number[] = [maxX, baseY + h, maxZ];
    const hC: number[] = [cxm, baseY + ridgeY, maxZ];
    wall.addTri(hA, hB, hC, [0, 0], [1, 0], [0.5, 1], 0.72, 0.7, 0.66, 0, 0, 1);
  }
}

export function ringToVector2(p: number[]): THREE.Vector2[] {
  const out: THREE.Vector2[] = [];
  for (let i = 0; i < p.length; i += 2) out.push(new THREE.Vector2(p[i], p[i + 1]));
  return out;
}
