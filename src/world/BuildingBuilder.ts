/**
 * BuildingBuilder.ts
 * Extrudes every real OSM building footprint of a chunk into:
 *   - merged wall + roof geometry (one material, vertex-colour tinted stucco/brick)
 *   - merged facade detail quads (atlas: windows, shop signs, awnings, doors, shutters, stone)
 *   - instanced roof props (parapet slabs, water tanks, AC units)
 *   - respectful stylised shikhara / dome silhouettes on tagged temples and mosques
 */
import * as THREE from 'three';
import type { BuildingItem, ChunkData } from './types';
import { GeoBuilder, seededRandom } from './GeomUtil';
import { ATLAS, atlasUV } from './Textures';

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

// sRGB hex palettes per building kind (tinted, weathered UP look)
const PALETTE: string[][] = [
  // 0 residential
  ['#d18b63', '#e6d3ae', '#e3c67c', '#d9a79c', '#b9cdb6', '#b7c8d6', '#ece6da', '#e0a35e', '#c76e4e', '#d7b98f', '#c9a6c8', '#a9b8a0', '#f0e4c8'],
  // 1 commercial
  ['#ece8e0', '#d9dde3', '#e8dcc0', '#bfd3d6', '#f0d9a8', '#d8c3b0', '#c9d6c0', '#e9e2d2'],
  // 2 institutional
  ['#efe6d2', '#f0dcc0', '#e6d3c0', '#dfe6ea', '#f2e2b8', '#e8d9c8'],
  // 3 industrial
  ['#b8bcbf', '#9fb0bd', '#c2b8a8', '#a8a29a', '#8fa3ad'],
  // 4 religious
  ['#f2b04a', '#f5e6c8', '#e9d9b8', '#f0c27a', '#d9583b', '#f7f2e8'],
];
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

/** Facade panel on a wall edge (a -> b, unit direction dir, outward normal n, areaPositive). */
function addPanel(
  detail: GeoBuilder, ax: number, az: number, dirX: number, dirZ: number, nX: number, nZ: number, areaPos: boolean,
  tCenter: number, width: number, y0: number, y1: number, cell: number, r: number, g: number, b: number, lift = 0.04,
): void {
  const [u0, v0, u1, v1] = atlasUV(cell);
  const t0 = tCenter - width / 2, t1 = tCenter + width / 2;
  const blx = ax + dirX * t0 + nX * lift, blz = az + dirZ * t0 + nZ * lift;
  const brx = ax + dirX * t1 + nX * lift, brz = az + dirZ * t1 + nZ * lift;
  const bl: number[] = [blx, y0 + BUILDING_BASE_Y, blz], br: number[] = [brx, y0 + BUILDING_BASE_Y, brz];
  const tl: number[] = [blx, y1 + BUILDING_BASE_Y, blz], tr: number[] = [brx, y1 + BUILDING_BASE_Y, brz];
  if (areaPos) {
    // outward normal = (dirZ, -dirX): order (bl, tl, tr, br)
    detail.addQuad(bl, tl, tr, br, [u0, v0], [u0, v1], [u1, v1], [u1, v0], r, g, b, nX, 0, nZ);
  } else {
    detail.addQuad(bl, br, tr, tl, [u0, v0], [u1, v0], [u1, v1], [u0, v1], r, g, b, nX, 0, nZ);
  }
}

/** Sloped shop awning protruding from the wall, visible from the street (faces down/out). */
function addAwning(
  detail: GeoBuilder, ax: number, az: number, dirX: number, dirZ: number, nX: number, nZ: number, areaPos: boolean,
  tCenter: number, width: number, cell: number, r: number, g: number, b: number,
): void {
  const [u0, v0, u1, v1] = atlasUV(cell);
  const t0 = tCenter - width / 2, t1 = tCenter + width / 2;
  const yIn = 2.62 + BUILDING_BASE_Y, yOut = 2.16 + BUILDING_BASE_Y, out = 1.3;
  const il: number[] = [ax + dirX * t0 + nX * 0.06, yIn, az + dirZ * t0 + nZ * 0.06];
  const ir: number[] = [ax + dirX * t1 + nX * 0.06, yIn, az + dirZ * t1 + nZ * 0.06];
  const ol: number[] = [ax + dirX * t0 + nX * out, yOut, az + dirZ * t0 + nZ * out];
  const or: number[] = [ax + dirX * t1 + nX * out, yOut, az + dirZ * t1 + nZ * out];
  // inner edge uses v1 (top of atlas cell), outer edge v0
  if (areaPos) {
    detail.addQuad(il, ol, or, ir, [u0, v1], [u0, v0], [u1, v0], [u1, v1], r, g, b, nX * 0.4, -0.85, nZ * 0.4);
  } else {
    detail.addQuad(il, ir, or, ol, [u0, v1], [u1, v1], [u1, v0], [u0, v0], r, g, b, nX * 0.4, -0.85, nZ * 0.4);
  }
}

let BUILDING_BASE_Y = 0;

export function buildBuildingGeometry(chunk: ChunkData, wall: GeoBuilder, detail: GeoBuilder): BuildingBuildResult {
  const boxes: RoofProp[] = [];
  const tanks: RoofProp[] = [];

  for (const bld of chunk.buildings) {
    addBuilding(bld, wall, detail, boxes, tanks);
  }
  return { boxes, tanks };
}

function addBuilding(bld: BuildingItem, wall: GeoBuilder, detail: GeoBuilder, boxes: RoofProp[], tanks: RoofProp[]): void {
  const p = bld.p;
  const n = p.length / 2;
  if (n < 3) return;
  const rnd = seededRandom(bld.id ^ 0x9e3779b9);
  const kind = Math.max(0, Math.min(4, bld.k));
  const pal = PALETTE[kind];
  const baseHex = pal[Math.floor(rnd() * pal.length)];
  const tint = hexToLinear(baseHex);
  const shade = 0.86 + rnd() * 0.2;
  const wr = tint[0] * shade, wg = tint[1] * shade, wb = tint[2] * shade;
  const h = Math.max(2.6, bld.h);
  BUILDING_BASE_Y = bld.e ?? 0;
  const baseY = BUILDING_BASE_Y;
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

  // ---- walls + roof --------------------------------------------------------
  let perim = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = p[i * 2], az = p[i * 2 + 1];
    const bx = p[j * 2], bz = p[j * 2 + 1];
    const dx = bx - ax, dz = bz - az;
    const L = Math.hypot(dx, dz);
    if (L < 0.05) continue;
    const dirX = dx / L, dirZ = dz / L;
    // outward normal: (dz,-dx) when ring is CCW-positive in (x,z)
    const nX = areaPos ? dirZ : -dirZ;
    const nZ = areaPos ? -dirX : dirX;
    const aBot: number[] = [ax, baseY, az], bBot: number[] = [bx, baseY, bz];
    const aTop: number[] = [ax, baseY + h, az], bTop: number[] = [bx, baseY + h, bz];
    const u0 = perim / 3.4, u1 = (perim + L) / 3.4;
    const v0 = 0, v1 = h / 3.4;
    if (areaPos) {
      // outward quad order (aBot, aTop, bTop, bBot)
      wall.addQuad(aBot, aTop, bTop, bBot, [u0, v0], [u0, v1], [u1, v1], [u1, v0], wr, wg, wb, nX, 0, nZ);
    } else {
      wall.addQuad(aBot, bBot, bTop, aTop, [u0, v0], [u1, v0], [u1, v1], [u0, v1], wr, wg, wb, nX, 0, nZ);
    }
    perim += L;

    // ---- facade details for this edge ----
    if (L < 2.6) continue;
    addFacadeEdge(bld, kind, rnd, detail, ax, az, dirX, dirZ, nX, nZ, areaPos, L, h);
  }

  // roof cap (triangulated), slightly darker concrete-grey tint
  const tri = THREE.ShapeUtils.triangulateShape(ringToVector2(p), []);
  const rr = 0.5 * shade, rg = 0.49 * shade, rb = 0.46 * shade;
  for (const t of tri) {
    const a = t[0], b = t[1], c = t[2];
    const A: number[] = [p[a * 2], baseY + h, p[a * 2 + 1]];
    const B: number[] = [p[b * 2], baseY + h, p[b * 2 + 1]];
    const C: number[] = [p[c * 2], baseY + h, p[c * 2 + 1]];
    // choose the winding whose geometric normal points up (+y), whatever the ring orientation was
    const uA = [A[0] / 3.4, A[2] / 3.4], uB = [B[0] / 3.4, B[2] / 3.4], uC = [C[0] / 3.4, C[2] / 3.4];
    const ny = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]);
    if (ny >= 0) wall.addTri(A, B, C, uA, uB, uC, rr, rg, rb, 0, 1, 0);
    else wall.addTri(A, C, B, uA, uC, uB, rr, rg, rb, 0, 1, 0);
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

  // ---- roof props -------------------------------------------------------------
  if (h >= 3.0) {
    const bboxArea = w * d;
    // A parapet slab is a full bounding-box box, so only give it to small, near-rectangular
    // footprints. Large / L-shaped buildings keep their triangulated roof cap instead.
    if (bboxArea > 0 && bboxArea <= Math.abs(area) * 1.7 && bboxArea <= 520 && w <= 28 && d <= 28) {
      // parapet slab cap (slight overhang)
      const g = 0.58 + rnd() * 0.12;
      boxes.push({ x: (minX + maxX) / 2, y: baseY + h + 0.14, z: (minZ + maxZ) / 2, sx: w + 0.32, sy: 0.4, sz: d + 0.32, yaw: 0, r: g, g: g * 0.97, b: g * 0.92 });
    }
    if (kind !== 4) {
      // Sintex-style black water tanks
      if (h >= 5.2 && (kind === 0 || kind === 1) && rnd() < 0.7) {
        const count = w * d > 90 ? 2 : 1;
        for (let k = 0; k < count; k++) {
          const tx = minX + w * (0.25 + rnd() * 0.5), tz = minZ + d * (0.25 + rnd() * 0.5);
          const s = 0.9 + rnd() * 0.35;
          tanks.push({ x: tx, y: baseY + h + 0.36 + 0.55 * s, z: tz, sx: 1.05 * s, sy: 1.1 * s, sz: 1.05 * s, yaw: 0, r: 0.06, g: 0.06, b: 0.07 });
        }
      }
      // AC outdoor units
      if (h >= 6.6 && (kind === 1 || kind === 2) && rnd() < 0.6) {
        const count = 1 + Math.floor(rnd() * 2.4);
        for (let k = 0; k < count; k++) {
          const ax = minX + 0.6 + rnd() * Math.max(0.1, w - 1.2);
          const az = minZ + 0.6 + rnd() * Math.max(0.1, d - 1.2);
          boxes.push({ x: ax, y: baseY + h + 0.36 + 0.27, z: az, sx: 0.86, sy: 0.54, sz: 0.36, yaw: rnd() < 0.5 ? 0 : Math.PI / 2, r: 0.86, g: 0.86, b: 0.84 });
        }
      }
    }
  }
}

function addFacadeEdge(
  bld: BuildingItem, kind: number, rnd: () => number, detail: GeoBuilder,
  ax: number, az: number, dirX: number, dirZ: number, nX: number, nZ: number, areaPos: boolean, L: number, h: number,
): void {
  const floorH = 3.2;
  const floors = Math.max(1, Math.round((h - 0.5) / floorH));
  const white = 0.92 + rnd() * 0.08;

  if (kind === 4) {
    // religious: stone cladding band at the base + tall arched-look dark windows (stone + dark window cells)
    addPanel(detail, ax, az, dirX, dirZ, nX, nZ, areaPos, L / 2, L - 0.1, 0.02, 1.25, ATLAS.STONE, 0.95, 0.92, 0.86, 0.03);
    if (L >= 4.5 && h >= 4.5) {
      const cw = Math.min(1.25, L * 0.22);
      addPanel(detail, ax, az, dirX, dirZ, nX, nZ, areaPos, L / 2, cw, 1.7, Math.min(h - 0.6, 3.9), ATLAS.DARK_WINDOW, white, white, white);
    }
    return;
  }

  // stone / plinth band for institutional buildings
  if (kind === 2) {
    addPanel(detail, ax, az, dirX, dirZ, nX, nZ, areaPos, L / 2, L - 0.08, 0.03, 1.15, ATLAS.STONE, 0.92, 0.9, 0.86, 0.03);
  }

  // ---- ground floor ----
  if (kind === 1) {
    // commercial: signboard + awning + shutters
    const sw = Math.min(L * 0.8, 7.5);
    const signCell = ATLAS.SIGNS[Math.floor(rnd() * ATLAS.SIGNS.length)];
    if (L >= 3.4) {
      addPanel(detail, ax, az, dirX, dirZ, nX, nZ, areaPos, L / 2, sw, 2.62, 3.82, signCell, 1, 1, 1, 0.06);
    }
    const aw = Math.min(L * 0.9, 6.5);
    addAwning(detail, ax, az, dirX, dirZ, nX, nZ, areaPos, L / 2, aw, rnd() < 0.5 ? ATLAS.AWNING0 : ATLAS.AWNING1, 0.95, 0.95, 0.95);
    if (L >= 5.5) {
      for (const tc of [L * 0.27, L * 0.73]) {
        addPanel(detail, ax, az, dirX, dirZ, nX, nZ, areaPos, tc, Math.min(2.1, L * 0.32), 0.12, 2.42, rnd() < 0.6 ? ATLAS.SHUTTER : ATLAS.DOOR, 0.9, 0.9, 0.9);
      }
    } else if (L >= 3.2) {
      addPanel(detail, ax, az, dirX, dirZ, nX, nZ, areaPos, L / 2, Math.min(2.0, L * 0.5), 0.12, 2.42, rnd() < 0.5 ? ATLAS.SHUTTER : ATLAS.DOOR, 0.9, 0.9, 0.9);
    }
  } else if (kind === 0) {
    // residential: door + maybe a ground floor window
    if (rnd() < 0.72) {
      const td = L * (0.2 + rnd() * 0.6);
      addPanel(detail, ax, az, dirX, dirZ, nX, nZ, areaPos, td, 1.05, 0.12, 2.22, ATLAS.DOOR, white, white * 0.97, white * 0.92);
      if (L >= 6.5 && rnd() < 0.7) {
        const tw = td > L / 2 ? L * 0.24 : L * 0.76;
        addPanel(detail, ax, az, dirX, dirZ, nX, nZ, areaPos, tw, 1.15, 1.0, 2.42, ATLAS.WINDOWS[Math.floor(rnd() * 4)], white, white, white);
      }
    }
  } else if (kind === 2) {
    // institutional: entrance door, glazing on the ground floor
    if (L >= 4.0) {
      addPanel(detail, ax, az, dirX, dirZ, nX, nZ, areaPos, L / 2, 1.4, 0.12, 2.5, ATLAS.DOOR, white, white, white);
      if (L >= 8) {
        for (const tc of [L * 0.2, L * 0.8]) {
          addPanel(detail, ax, az, dirX, dirZ, nX, nZ, areaPos, tc, Math.min(1.6, L * 0.14), 1.75, 3.15, ATLAS.WINDOWS[Math.floor(rnd() * 4)], white, white, white);
        }
      }
    }
  }

  // ---- upper floors ----
  for (let f = 1; f < floors; f++) {
    const y0 = f * floorH + 0.95;
    const frameH = kind === 1 ? 2.0 : 1.45;
    if (y0 + frameH > h - 0.25) break;
    const count = Math.floor(L / (kind === 1 ? 3.4 : 2.9));
    if (count < 1) continue;
    const step = L / count;
    for (let k = 0; k < count; k++) {
      if (rnd() < 0.08) continue; // blank wall variation
      const tc = step * (k + 0.5);
      const ww = Math.min(kind === 1 ? 2.1 : 1.2, step * 0.6);
      const cell = kind === 1 && rnd() < 0.45 ? ATLAS.DARK_WINDOW : ATLAS.WINDOWS[Math.floor(rnd() * 4)];
      addPanel(detail, ax, az, dirX, dirZ, nX, nZ, areaPos, tc, ww, y0, y0 + frameH, cell, white, white, white);
    }
  }
  void bld;
}

export function ringToVector2(p: number[]): THREE.Vector2[] {
  const out: THREE.Vector2[] = [];
  for (let i = 0; i < p.length; i += 2) out.push(new THREE.Vector2(p[i], p[i + 1]));
  return out;
}
