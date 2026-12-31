#!/usr/bin/env node
/**
 * bake_chunks.mjs
 * Turns data_raw/raebareli.osm.json into compact, game-ready world files:
 *   public/world/chunks/c_<cx>_<cz>.json   (250m x 250m chunks)
 *   public/world/road_graph.json           (directed graph for AI / police / A* GPS)
 *   public/world/manifest.json             (bounds, chunk index, streets, POIs)
 *
 * Projection: equirectangular tangent plane around (26.2236, 81.2403), R = 6378137.
 * North = -Z, East = +X, units are meters. Mirrored in src/world/Projection.ts.
 *
 * Data (c) OpenStreetMap contributors, ODbL.
 */
import { mkdir, readFile, writeFile, readdir, rm, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const RAW_FILE = resolve(ROOT, 'data_raw', 'raebareli.osm.json');
const OUT_DIR = resolve(ROOT, 'public', 'world');
const CHUNK_DIR = resolve(OUT_DIR, 'chunks');

// ---------------------------------------------------------------------------
// Projection constants (must match src/world/Projection.ts)
// ---------------------------------------------------------------------------
const ORIGIN_LAT = 26.2236;
const ORIGIN_LON = 81.2403;
const EARTH_R = 6378137;
const DEG = Math.PI / 180;
const M_PER_DEG_LAT = EARTH_R * DEG;
const M_PER_DEG_LON = EARTH_R * DEG * Math.cos(ORIGIN_LAT * DEG);

function project(lat, lon) {
  return [(lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT];
}
function unproject(x, z) {
  return { lat: ORIGIN_LAT - z / M_PER_DEG_LAT, lon: ORIGIN_LON + x / M_PER_DEG_LON };
}

const CS = 250; // chunk size in meters

// -------------------------------------------------------------------------
// Real elevation sampling (SRTM 1-arc-second HGT 30 m / Copernicus COP30)
// -------------------------------------------------------------------------
// The DEM module reads the tiles it already cached in `data_raw/elevation/`
// and downloads the missing ones on demand, so the baker always produces
// real relief for the Sai river bed, the Sharda canal banks, bridges and
// railway crossings.  Without any DEM the world stays flat (old behaviour).
import { openDem, makeElevSampler } from './dem.mjs';

const ELEV_DIR = resolve(ROOT, 'data_raw', 'elevation');

/** CLI flag: --dem=srtm|cop30|none */
const DEM_FLAG = (process.argv.find((a) => a.startsWith('--dem=')) || '').split('=')[1] || 'srtm';

/** Active elevation sampler: the DEM module first, a flat world as fallback. */
let elevSampler = () => 0;
let elevOrigin = 0;

async function initElevation() {
  if (DEM_FLAG === 'none') {
    console.log('Elevation: disabled (--dem=none), using a flat world');
    return;
  }
  console.log(`Elevation: fetching ${DEM_FLAG.toUpperCase()} DEM tiles for Raebareli ...`);
  const src = await openDem({
    provider: DEM_FLAG,
    bbox: { south: 26.1, west: 81.1, north: 26.35, east: 81.4 },
    dir: ELEV_DIR,
  });
  if (!src) {
    console.warn('Elevation: no DEM available, using a flat world');
    return;
  }
  const origin = src.elev(ORIGIN_LAT, ORIGIN_LON);
  elevOrigin = Number.isFinite(origin) ? origin : 0;
  elevSampler = makeElevSampler(src, elevOrigin);
  console.log(`Elevation: ${DEM_FLAG.toUpperCase()} DEM ready, origin ${elevOrigin.toFixed(1)} m`);
}

function sampleElev(x, z) {
  const ll = unproject(x, z);
  return elevSampler(ll.lat, ll.lon);
}
const RDP_EPS = 0.4; // collinear simplification tolerance in meters
const BBOX = { south: 26.185, west: 81.195, north: 26.265, east: 81.295 };
// Projected extent of the bounding box (+ margin): features with centroids outside are stray data.
const EXTENT = (() => {
  const a = project(BBOX.south - 0.004, BBOX.west - 0.004);
  const b = project(BBOX.north + 0.004, BBOX.east + 0.004);
  return { minX: Math.min(a[0], b[0]), maxX: Math.max(a[0], b[0]), minZ: Math.min(a[1], b[1]), maxZ: Math.max(a[1], b[1]) };
})();

// ---------------------------------------------------------------------------
// Road tables
// ---------------------------------------------------------------------------
const MOTOR_ROADS = new Set([
  'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential',
  'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link',
  'tertiary_link', 'road',
]);
const ALL_ROADS = new Set([
  ...MOTOR_ROADS, 'pedestrian', 'footway', 'track', 'path', 'steps', 'cycleway', 'bridleway',
]);
const ROAD_WIDTH = {
  motorway: 14, trunk: 14, motorway_link: 8, trunk_link: 9, primary: 11, primary_link: 8,
  secondary: 9, secondary_link: 7.5, tertiary: 7.5, tertiary_link: 6.5, unclassified: 6,
  residential: 6, living_street: 4.5, service: 4.5, pedestrian: 4, footway: 2.5, track: 4,
  path: 2.2, steps: 2.2, cycleway: 2.5, bridleway: 2.5, road: 6,
};
const ROAD_SPEED = {
  motorway: 80, trunk: 60, primary: 50, secondary: 45, tertiary: 40, unclassified: 30,
  residential: 30, living_street: 20, service: 20, pedestrian: 10, footway: 8, track: 20, road: 30,
};
const WW_WIDTH = { river: 34, canal: 16, stream: 6, drain: 3.5, ditch: 2.5 };
const IS_SIDEWALK_ROAD = new Set([
  'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street',
  'primary_link', 'secondary_link', 'tertiary_link', 'trunk_link',
]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function seeded(id, salt) {
  // mulberry32 seeded from OSM id + salt -> deterministic 0..1
  let a = (hashStr(String(id) + '|' + salt) + 0x6d2b79f5) >>> 0;
  a = Math.imul(a ^ (a >>> 15), a | 1);
  a ^= a + Math.imul(a ^ (a >>> 7), a | 61);
  return ((a ^ (a >>> 14)) >>> 0) / 4294967296;
}
const rnd = (v, d = 1) => {
  const m = 10 ** d;
  return Math.round(v * m) / m;
};
const chunkKey = (cx, cz) => `${cx}|${cz}`;
const chunkOf = (x, z) => [Math.floor(x / CS), Math.floor(z / CS)];

// ---------------------------------------------------------------------------
// Survey / in-game correction overrides (data_raw/overrides.json)
// ---------------------------------------------------------------------------
// Format: { "buildings": { "<building id>": { h?, floors?, k?, t?, n?, color? } } }
// Written by scripts/survey_server.mjs (facade survey tool) and by the in-game
// correction mode (exported JSON pasted back into the same file).
const OVERRIDES_FILE = resolve(ROOT, 'data_raw', 'overrides.json');
async function loadOverrides() {
  try {
    const raw = JSON.parse(await readFile(OVERRIDES_FILE, 'utf8'));
    return raw && raw.buildings ? raw.buildings : {};
  } catch {
    return {};
  }
}
const FLOOR_H_OVERRIDE = 3.15;
/** building overrides loaded at start of main() */
let overrides = {};
function applyOverride(b) {
  const o = overrides[String(b.id)];
  if (!o) return b;
  if (Number.isFinite(o.floors) && o.floors >= 1 && o.floors <= 14) b.entry.h = rnd(o.floors * FLOOR_H_OVERRIDE + 0.8, 1);
  if (Number.isFinite(o.h) && o.h >= 2.6 && o.h <= 60) b.entry.h = rnd(o.h, 1);
  if (Number.isInteger(o.k) && o.k >= 0 && o.k <= 4) b.entry.k = o.k;
  if (typeof o.t === 'string' && o.t) b.entry.t = o.t.slice(0, 12);
  if (typeof o.n === 'string' && o.n) b.entry.n = o.n.slice(0, 48);
  if (typeof o.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(o.color)) b.entry.c = o.color;
  if (typeof o.shop === 'string' && o.shop) b.entry.n = o.shop.slice(0, 48);
  return b;
}

// ---------------------------------------------------------------------------
// Polygon helpers shared by the footprint conflict tests
// ---------------------------------------------------------------------------
function pointInPoly(ring, x, z) {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i][0], zi = ring[i][1], xj = ring[j][0], zj = ring[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function ringBBox(ring) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of ring) {
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minZ) minZ = p[1]; if (p[1] > maxZ) maxZ = p[1];
  }
  return { minX, minZ, maxX, maxZ };
}
function distPointSeg(x, z, c) {
  const dx = c.x2 - c.x1, dz = c.z2 - c.z1;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 1e-9 ? ((x - c.x1) * dx + (z - c.z1) * dz) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(x - (c.x1 + dx * t), z - (c.z1 + dz * t));
}
function gridKeyOf(ix, iz) {
  return (ix + 8192) * 16384 + (iz + 8192);
}
function gridInsert(grid, cell, item) {
  const x0 = Math.floor(item.minX / cell), x1 = Math.floor(item.maxX / cell);
  const z0 = Math.floor(item.minZ / cell), z1 = Math.floor(item.maxZ / cell);
  for (let ix = x0; ix <= x1; ix++) {
    for (let iz = z0; iz <= z1; iz++) {
      const k = gridKeyOf(ix, iz);
      let a = grid.get(k);
      if (!a) { a = []; grid.set(k, a); }
      a.push(item);
    }
  }
}
function gridQuery(grid, cell, item, out) {
  out.length = 0;
  const x0 = Math.floor(item.minX / cell), x1 = Math.floor(item.maxX / cell);
  const z0 = Math.floor(item.minZ / cell), z1 = Math.floor(item.maxZ / cell);
  for (let ix = x0; ix <= x1; ix++) {
    for (let iz = z0; iz <= z1; iz++) {
      const a = grid.get(gridKeyOf(ix, iz));
      if (a) for (const it of a) if (!out.includes(it)) out.push(it);
    }
  }
  return out;
}

function chunkEntry(chunks, cx, cz) {
  const k = chunkKey(cx, cz);
  let c = chunks.get(k);
  if (!c) {
    c = { cx, cz, roads: [], buildings: [], waterAreas: [], waterways: [], rails: [], greens: [], pois: [] };
    chunks.set(k, c);
  }
  return c;
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------
function dist2D(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Ramer-Douglas-Peucker on [[x,z],...] keeping first and last point. */
function rdp(points, eps) {
  const n = points.length;
  if (n <= 2) return points.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    const ax = points[s][0], az = points[s][1];
    const bx = points[e][0], bz = points[e][1];
    const dx = bx - ax, dz = bz - az;
    const len2 = dx * dx + dz * dz;
    let maxD = -1, maxI = -1;
    for (let i = s + 1; i < e; i++) {
      const px = points[i][0] - ax, pz = points[i][1] - az;
      let d;
      if (len2 < 1e-12) d = Math.hypot(px, pz);
      else {
        const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / len2));
        d = Math.hypot(px - dx * t, pz - dz * t);
      }
      if (d > maxD) { maxD = d; maxI = i; }
    }
    if (maxD > eps && maxI > 0) {
      keep[maxI] = 1;
      stack.push([s, maxI], [maxI, e]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(points[i]);
  return out;
}

/** Simplify a closed ring: split at the point farthest from ring[0]. */
function simplifyRing(ring, eps) {
  if (ring.length <= 4) return ring.slice();
  let far = 0, farD = -1;
  for (let i = 1; i < ring.length; i++) {
    const d = dist2D(ring[0], ring[i]);
    if (d > farD) { farD = d; far = i; }
  }
  const a = rdp(ring.slice(0, far + 1), eps);
  const b = rdp(ring.slice(far), eps);
  const out = a.concat(b.slice(1));
  if (out.length > 1 && dist2D(out[0], out[out.length - 1]) < 0.05) out.pop();
  return out;
}

function ringArea(ring) {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    s += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return s / 2;
}

function polyCentroid(ring) {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f;
    cx += (ring[j][0] + ring[i][0]) * f;
    cz += (ring[j][1] + ring[i][1]) * f;
  }
  if (Math.abs(a) < 1e-6) {
    let sx = 0, sz = 0;
    for (const p of ring) { sx += p[0]; sz += p[1]; }
    return [sx / ring.length, sz / ring.length];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

/** Flatten [[x,z],...] or [{x,z,y},...] into [x,z,x,z,...] rounded to `dec` decimals. */
function flatten(pts, dec) {
  const out = new Array(pts.length * 2);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const x = Array.isArray(p) ? p[0] : p.x;
    const z = Array.isArray(p) ? p[1] : p.z;
    out[i * 2] = rnd(x, dec);
    out[i * 2 + 1] = rnd(z, dec);
  }
  return out;
}

/** Fail loudly instead of silently baking null coordinates. */
function assertFinite(flat, what) {
  for (let i = 0; i < flat.length; i++) {
    if (!Number.isFinite(flat[i])) throw new Error(`bake: non-finite coordinate in ${what}`);
  }
}

// ---------------------------------------------------------------------------
// Cutting polylines at chunk borders
// ---------------------------------------------------------------------------
/**
 * Splits a polyline [{x,z,y}] into chunk-local pieces. Pieces are cut exactly at
 * chunk borders; `overlap` extends the cut ends slightly so neighbouring pieces
 * overlap and hide seams.
 */
function cutPolyline(pts, overlap) {
  const pieces = [];
  let cx = Math.floor(pts[0].x / CS), cz = Math.floor(pts[0].z / CS);
  let cur = [{ ...pts[0], cut: false }];
  let startCut = false;
  if (pts.length < 2) return pieces;

  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const dx = b.x - a.x, dz = b.z - a.z;
    let tDone = 0;
    let guard = 0;
    while (tDone < 1 && guard++ < 64) {
      const px = a.x + dx * tDone, pz = a.z + dz * tDone;
      let tExit = 1;
      if (dx > 1e-12) tExit = Math.min(tExit, tDone + ((cx + 1) * CS - px) / dx);
      else if (dx < -1e-12) tExit = Math.min(tExit, tDone + (cx * CS - px) / dx);
      if (dz > 1e-12) tExit = Math.min(tExit, tDone + ((cz + 1) * CS - pz) / dz);
      else if (dz < -1e-12) tExit = Math.min(tExit, tDone + (cz * CS - pz) / dz);
      tExit = Math.max(tDone, Math.min(1, tExit));
      const p = { x: a.x + dx * tExit, z: a.z + dz * tExit, y: a.y + (b.y - a.y) * tExit };
      if (tExit >= 1 - 1e-9) {
        cur.push({ ...b, cut: false });
        tDone = 1;
      } else {
        cur.push({ ...p, cut: true });
        if (cur.length >= 2) pieces.push({ cx, cz, pts: cur, startCut });
        const tNext = Math.min(1, tExit + 1e-7);
        const nx = a.x + dx * tNext, nz = a.z + dz * tNext;
        cx = Math.floor(nx / CS);
        cz = Math.floor(nz / CS);
        cur = [{ ...p, cut: true }];
        startCut = true;
        tDone = tExit;
      }
    }
  }
  if (cur.length >= 2) pieces.push({ cx, cz, pts: cur, startCut });

  // apply overlap at cut ends (never at true way endpoints)
  for (const pc of pieces) {
    const p = pc.pts;
    if (overlap > 0) {
      if (pc.startCut && p.length >= 2) {
        const a = p[0], b = p[1];
        const l = Math.hypot(b.x - a.x, b.z - a.z);
        if (l > 0.05) {
          const t = Math.min(overlap, l * 0.45) / l;
          p[0] = { x: a.x + (a.x - b.x) * t, z: a.z + (a.z - b.z) * t, y: a.y, cut: true };
        }
      }
      const n = p.length;
      if (n >= 2 && p[n - 1].cut) {
        const a = p[n - 1], b = p[n - 2];
        const l = Math.hypot(b.x - a.x, b.z - a.z);
        if (l > 0.05) {
          const t = Math.min(overlap, l * 0.45) / l;
          p[n - 1] = { x: a.x + (a.x - b.x) * t, z: a.z + (a.z - b.z) * t, y: a.y, cut: true };
        }
      }
    }
  }
  return pieces;
}

// ---------------------------------------------------------------------------
// Tag-driven rules
// ---------------------------------------------------------------------------
function roadWidth(tags, hw) {
  const wRaw = tags.width ? parseFloat(String(tags.width).replace(',', '.')) : NaN;
  if (Number.isFinite(wRaw) && wRaw >= 2 && wRaw <= 30) return rnd(wRaw, 1);
  const lanes = parseInt(tags.lanes, 10);
  const base = ROAD_WIDTH[hw] ?? 6;
  if (Number.isFinite(lanes) && lanes >= 1 && lanes <= 8) {
    return rnd(Math.max(base, lanes * 3.3), 1);
  }
  return base;
}
function roadOneway(tags, hw) {
  const ow = String(tags.oneway ?? '').toLowerCase();
  if (ow === 'yes' || ow === 'true' || ow === '1') return 1;
  if (ow === '-1' || ow === 'reverse') return -1;
  if (String(tags.junction ?? '') === 'roundabout' || hw === 'motorway' || hw === 'motorway_link') return 1;
  return 0;
}
function roadSpeed(hw) {
  if (ROAD_SPEED[hw] !== undefined) return ROAD_SPEED[hw];
  if (hw.endsWith('_link')) {
    const parent = hw.replace('_link', '');
    return (ROAD_SPEED[parent] ?? 40) - 10;
  }
  return 30;
}

const KIND = { RESIDENTIAL: 0, COMMERCIAL: 1, INSTITUTIONAL: 2, INDUSTRIAL: 3, RELIGIOUS: 4 };

function buildingKind(type, tags) {
  const t = (type || 'yes').toLowerCase();
  if (['temple', 'hindu_temple', 'mosque', 'church', 'religious', 'place_of_worship', 'shrine', 'dharmshala'].includes(t)) return KIND.RELIGIOUS;
  if (['commercial', 'retail', 'office', 'supermarket', 'mall', 'hotel', 'shop', 'kiosk', 'marketplace', 'bank', 'restaurant'].includes(t)) return KIND.COMMERCIAL;
  if (['hospital', 'clinic', 'college', 'school', 'university', 'kindergarten', 'public', 'civic', 'government', 'train_station', 'transportation', 'fire_station', 'police'].includes(t)) return KIND.INSTITUTIONAL;
  if (['industrial', 'warehouse', 'factory', 'hangar', 'manufacture', 'storage_tank'].includes(t)) return KIND.INDUSTRIAL;
  if (t === 'yes' || t === '') {
    if (tags.amenity || tags.shop || tags.office) return KIND.COMMERCIAL;
    return KIND.RESIDENTIAL;
  }
  return KIND.RESIDENTIAL;
}

/** Deterministic height + kind for a building, from tags or seeded defaults. */
function buildingSpec(id, tags) {
  const type = String(tags.building ?? 'yes').toLowerCase();
  const kind = buildingKind(type, tags);
  let height = NaN;
  if (tags.height) {
    const m = String(tags.height).match(/[\d.]+/);
    if (m) height = parseFloat(m[0]);
    if (String(tags.height).includes("'")) height = height * 0.3048;
  }
  if (!Number.isFinite(height) || height <= 0) {
    const levels = parseInt(tags['building:levels'], 10);
    if (Number.isFinite(levels) && levels > 0) {
      height = Math.min(levels, 14) * 3.15 + 0.8;
    } else {
      const r = seeded(id, 'h');
      if (kind === KIND.RELIGIOUS) height = 6 + r * 3;
      else if (kind === KIND.INDUSTRIAL) height = 8 + r * 6;
      else if (kind === KIND.INSTITUTIONAL) height = (3 + Math.floor(r * 3)) * 3.6 + 1;
      else if (kind === KIND.COMMERCIAL) height = (2 + Math.floor(r * 3)) * 3.3 + 0.9;
      else if (['garage', 'garages', 'shed', 'hut', 'roof', 'canopy', 'carport'].includes(type)) height = 2.8 + r * 0.7;
      else height = (1 + Math.floor(r * 3)) * 3.1 + 0.9;
    }
  }
  height = Math.max(2.6, Math.min(60, height));

  let silhouette = 0;
  if (kind === KIND.RELIGIOUS) {
    const rel = String(tags.religion ?? '').toLowerCase();
    if (type === 'mosque' || rel === 'muslim' || tags.amenity === 'place_of_worship' && /masjid|mosque|idgah/i.test(tags.name ?? '')) silhouette = 2;
    else silhouette = 1; // shikhara for temples / default Hindu places of worship
  }
  return { height: rnd(height, 1), kind, silhouette, type };
}

// ---------------------------------------------------------------------------
// Multipolygon assembly for relations
// ---------------------------------------------------------------------------
function assembleRings(wayIds, wayNodes) {
  // stitch member ways into closed rings
  const segs = [];
  for (const wid of wayIds) {
    const wn = wayNodes.get(wid);
    if (wn && wn.length >= 2) segs.push(wn.slice());
  }
  const rings = [];
  while (segs.length) {
    let ring = segs.shift();
    let guard = 0;
    while (ring[0] !== ring[ring.length - 1] && guard++ < 500) {
      const tail = ring[ring.length - 1];
      let found = -1;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (s[0] === tail) { found = i; ring = ring.concat(s.slice(1)); break; }
        if (s[s.length - 1] === tail) { found = i; ring = ring.concat(s.slice(0, -1).reverse()); break; }
      }
      if (found < 0) break;
      segs.splice(found, 1);
    }
    if (ring.length >= 4 && ring[0] === ring[ring.length - 1]) rings.push(ring);
  }
  return rings;
}

// ---------------------------------------------------------------------------
// Main bake
// ---------------------------------------------------------------------------
async function main() {
  const t0 = Date.now();
  await initElevation();
  overrides = await loadOverrides();
  const overrideCount = Object.keys(overrides).length;
  if (overrideCount) console.log(`Overrides: ${overrideCount} building overrides from data_raw/overrides.json`);
  const raw = JSON.parse(await readFile(RAW_FILE, 'utf8'));
  const elements = raw.elements;
  console.log(`Loaded ${elements.length} raw OSM elements from ${RAW_FILE}`);

  const nodes = new Map(); // id -> [lat, lon]
  const ways = new Map(); // id -> { nodes:[...], tags }
  const relations = [];
  for (const el of elements) {
    if (el.type === 'node' && el.lat !== undefined) nodes.set(el.id, [el.lat, el.lon]);
    else if (el.type === 'way') ways.set(el.id, { nodes: el.nodes || [], tags: el.tags || {} });
    else if (el.type === 'relation') relations.push(el);
  }
  console.log(`Indexed ${nodes.size} nodes, ${ways.size} ways, ${relations.length} relations`);

  const projCache = new Map(); // node id -> [x, z] in meters
  const projNode = (nid) => {
    if (projCache.has(nid)) return projCache.get(nid);
    const ll = nodes.get(nid);
    if (!ll) { projCache.set(nid, null); return null; }
    const p = project(ll[0], ll[1]);
    projCache.set(nid, p);
    return p;
  };

  const wayNodes = new Map(); // way id -> node id list (for relations)
  for (const [wid, w] of ways) wayNodes.set(wid, w.nodes);

  const chunks = new Map();
  const stats = { roads: 0, buildings: 0, waterAreas: 0, waterways: 0, rails: 0, greens: 0, pois: 0, bridges: 0, droppedBuildings: 0 };

  // -------------------------------------------------------------------------
  // Shared node detection for roads (junctions must survive simplification)
  // -------------------------------------------------------------------------
  const roadWays = [];
  for (const [wid, w] of ways) {
    const hw = w.tags.highway;
    if (!hw || !ALL_ROADS.has(hw)) continue;
    if (w.nodes.length < 2) continue;
    roadWays.push([wid, w, w.nodes, hw]);
  }
  // count how many ways reference each OSM node (motor roads only)
  const nodeUse = new Map();
  for (const [, , wn, hw] of roadWays) {
    if (!MOTOR_ROADS.has(hw)) continue;
    for (const nid of wn) nodeUse.set(nid, (nodeUse.get(nid) || 0) + 1);
  }
  // nodes referenced by non-road ways (rail / water crossing) also matter visually but not for graph
  const isShared = (nid, idx, len) => idx === 0 || idx === len - 1 || (nodeUse.get(nid) || 0) >= 2;

  // -------------------------------------------------------------------------
  // Roads
  // -------------------------------------------------------------------------
  const streetNames = []; // { n, hi, h, count }
  const streetIndex = new Map();
  const graphNodes = []; // [x, z]
  const graphEdges = []; // [from, to, len, speed, nameIdx, hwIdx]
  const HW_LIST = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'road'];
  const HW_IDX = new Map(HW_LIST.map((h, i) => [h, i]));

  for (const [wid, w, wn, hw] of roadWays) {
    // project
    const pts = [];
    for (const nid of wn) {
      const p = projNode(nid);
      if (p) pts.push([p[0], p[1], nid]);
    }
    if (pts.length < 2) continue;
    // drop consecutive duplicates
    const dedup = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      if (dist2D(pts[i], dedup[dedup.length - 1]) > 0.01) dedup.push(pts[i]);
    }
    if (dedup.length < 2) continue;

    // simplify while keeping shared/terminal nodes
    const simplified = [];
    let runStart = 0;
    for (let i = 0; i < dedup.length; i++) {
      if (i === dedup.length - 1 || (i > runStart && isShared(dedup[i][2], i, dedup.length))) {
        const run = dedup.slice(runStart, i + 1).map((p) => [p[0], p[1]]);
        const simp = rdp(run, RDP_EPS);
        // map simplified points back to osm ids (run endpoints are always kept)
        for (let k = 0; k < simp.length; k++) {
          let nid = null;
          if (k === 0) nid = dedup[runStart][2];
          else if (k === simp.length - 1) nid = dedup[i][2];
          if (simplified.length && k === 0 && dist2D(simplified[simplified.length - 1], simp[k]) < 0.01) continue;
          simplified.push([simp[k][0], simp[k][1], nid]);
        }
        runStart = i;
      }
    }
    if (simplified.length < 2) continue;

    const tags = w.tags;
    const name = tags.name || tags['name:en'] || '';
    const nameHi = tags['name:hi'] || '';
    const width = roadWidth(tags, hw);
    const oneway = roadOneway(tags, hw);
    const bridge = tags.bridge && tags.bridge !== 'no' ? 1 : 0;
    const layer = parseInt(tags.layer, 10);
    if (bridge) stats.bridges++;

    // name index (for graph + manifest)
    const display = name || nameHi;
    const skey = `${display}|${hw}`;
    let nameIdx = streetIndex.get(display);
    if (nameIdx === undefined && display) {
      nameIdx = streetNames.length;
      streetNames.push({ n: display, hi: nameHi && nameHi !== display ? nameHi : '', h: hw, count: 0 });
      streetIndex.set(display, nameIdx);
    }
    if (nameIdx !== undefined) streetNames[nameIdx].count++;

    // elevation profile: real terrain for every road, plus bridge deck on top for bridges
    let total = 0;
    const cum = [0];
    for (let i = 1; i < simplified.length; i++) {
      total += dist2D(simplified[i - 1], simplified[i]);
      cum.push(total);
    }
    const terrainElev = simplified.map((p) => sampleElev(p[0], p[1]));
    const BRIDGE_H = 4.4, RAMP = 30;
    const elev = simplified.map((p, i) => {
      const base = terrainElev[i];
      if (!bridge) return rnd(base, 2);
      const d = cum[i];
      const up = Math.min(1, d / RAMP);
      const dn = Math.min(1, (total - d) / RAMP);
      const t = Math.max(0, Math.min(up, dn));
      const s = t * t * (3 - 2 * t);
      return rnd(base + BRIDGE_H * s, 2);
    });
    const hasElev = elev.some((e) => Math.abs(e) > 0.005);

    // cut into chunk pieces (2m overlap at cut borders)
    const pts3 = simplified.map((p, i) => ({ x: p[0], z: p[1], y: elev[i] }));
    const pieces = cutPolyline(pts3, 2);
    for (const pc of pieces) {
      const flat = [];
      for (const p of pc.pts) flat.push(rnd(p.x, 2), rnd(p.z, 2));
      const entry = {
        id: wid, h: hw, n: name, w: width, ow: oneway, b: bridge,
        p: flat,
      };
      if (nameHi) entry.nh = nameHi;
      if (layer) entry.l = layer;
      if (hasElev) entry.e = pc.pts.map((p) => rnd(p.y, 2));
      chunkEntry(chunks, pc.cx, pc.cz).roads.push(entry);
    }
    stats.roads++;

  }

  // Road graph: motor roads only, every simplified vertex is a node. Vertices that
  // come from an OSM node shared by 2+ motor ways are merged by identity, so ways
  // connect at real intersections.
  const nodeByIdentity = new Map();
  const identityNode = (key, x, z) => {
    let gi = nodeByIdentity.get(key);
    if (gi === undefined) {
      gi = graphNodes.length;
      graphNodes.push([rnd(x, 2), rnd(z, 2)]);
      nodeByIdentity.set(key, gi);
    }
    return gi;
  };
  for (const [wid, w, wn, hw] of roadWays) {
    if (!MOTOR_ROADS.has(hw)) continue;
    const pts = [];
    for (const nid of wn) {
      const p = projNode(nid);
      if (p) pts.push([p[0], p[1], nid]);
    }
    const dedup = pts.length ? [pts[0]] : [];
    for (let i = 1; i < pts.length; i++) {
      if (dist2D(pts[i], dedup[dedup.length - 1]) > 0.01) dedup.push(pts[i]);
    }
    if (dedup.length < 2) continue;
    const tags = w.tags;
    const display = tags.name || tags['name:en'] || tags['name:hi'] || '';
    const nameIdx = display ? streetIndex.get(display) : undefined;
    const ni = nameIdx === undefined ? -1 : nameIdx;
    const speed = roadSpeed(hw);
    const hwIdx = HW_IDX.get(hw) ?? 0;
    const oneway = roadOneway(tags, hw);
    const idxs = dedup.map((p, i) => {
      const nid = p[2];
      const shared = (nodeUse.get(nid) || 0) >= 2;
      const key = shared ? `n${nid}` : i === 0 ? `a${wid}` : i === dedup.length - 1 ? `b${wid}` : `v${wid}_${i}`;
      return identityNode(key, p[0], p[1]);
    });
    for (let i = 1; i < dedup.length; i++) {
      const a = idxs[i - 1], b = idxs[i];
      if (a === b) continue;
      const len = rnd(dist2D(graphNodes[a], graphNodes[b]), 2);
      if (len < 0.05) continue;
      if (oneway >= 0) graphEdges.push([a, b, len, speed, ni, hwIdx]);
      if (oneway <= 0) graphEdges.push([b, a, len, speed, ni, hwIdx]);
    }
  }
  console.log(`Road graph: ${graphNodes.length} nodes, ${graphEdges.length} directed edges from ${stats.roads} road ways`);

  // -------------------------------------------------------------------------
  // Buildings (ways + multipolygon relations)
  // -------------------------------------------------------------------------
  // Every accepted footprint (OSM first, then Overture) is registered here so
  // later sources can be tested for overlap and conflicts.
  const footprints = []; // { src, id, ring, minX, minZ, maxX, maxZ, cxw, czw, area }
  const addBuilding = (id, ringLL, tags, source = 'osm') => {
    const ring = ringLL.map((p) => [p[0], p[1]]);
    if (ring.length < 4) return;
    // remove closing duplicate
    if (dist2D(ring[0], ring[ring.length - 1]) < 0.05) ring.pop();
    if (ring.length < 3) return;
    const simp = simplifyRing(ring, RDP_EPS);
    if (simp.length < 3) return;
    const area = Math.abs(ringArea(simp));
    if (area < 7) { stats.droppedBuildings++; return; }
    const [cxw, czw] = polyCentroid(simp);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of simp) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minZ = Math.min(minZ, p[1]); maxZ = Math.max(maxZ, p[1]); }
    const rx = Math.max(minX, Math.min(maxX, cxw)), rz = Math.max(minZ, Math.min(maxZ, czw));
    const [cx, cz] = chunkOf(rx, rz);
    const spec = buildingSpec(id, tags);
    const baseElev = sampleElev(cxw, czw);
    const entry = {
      id, t: spec.type.slice(0, 12), k: spec.kind, h: spec.height, s: spec.silhouette,
      e: rnd(baseElev, 2),
      p: flatten(simp, 1),
    };
    if (tags.name) entry.n = String(tags.name).slice(0, 48);
    entry.p = flatten(applyOverride({ id, oid: tags.__oid, cxw, czw, entry }).p ?? simp, 1);
    chunkEntry(chunks, cx, cz).buildings.push(entry);
    stats.buildings++;
    footprints.push({ src: source, id, ring: simp, minX, minZ, maxX, maxZ, cxw, czw, area });
  };

  for (const [wid, w] of ways) {
    if (!w.tags.building) continue;
    if (w.nodes.length < 4) continue;
    const ring = [];
    let ok = true;
    for (const nid of w.nodes) {
      const p = projNode(nid);
      if (!p) { ok = false; break; }
      ring.push(p);
    }
    if (!ok) continue;
    addBuilding(wid, ring, w.tags);
  }
  for (const rel of relations) {
    const tags = rel.tags || {};
    const isBuilding = tags.building && tags.type === 'multipolygon';
    const isWater = tags.natural === 'water' && tags.type === 'multipolygon';
    if (!isBuilding && !isWater) continue;
    const outers = (rel.members || []).filter((m) => m.type === 'way' && (m.role === 'outer' || m.role === '')).map((m) => m.ref);
    const rings = assembleRings(outers, wayNodes);
    for (const ringIds of rings) {
      const ring = [];
      let ok = true;
      for (const nid of ringIds) {
        const p = projNode(nid);
        if (!p) { ok = false; break; }
        ring.push(p);
      }
      if (!ok) continue;
      if (isBuilding) addBuilding(`r${rel.id}`, ring, tags);
      else addWaterArea(`r${rel.id}`, ring, tags);
    }
  }

  // -------------------------------------------------------------------------
  // Overture Maps buildings (includes Google Open Buildings footprints)
  // -------------------------------------------------------------------------
  // OSM wins wherever the two overlap. Footprints that sit on roads, rail or
  // water are dropped. Overture has no heights/floors in this bbox, so the
  // height is estimated by zone (bazaar strip / city core / outer / village).
  // Overture entries carry o: 1 so the runtime can draw them with the cheap
  // facade grammar (LOD).
  {
    const ovStats = { features: 0, added: 0, skippedOsmOverlap: 0, skippedOvertureOverlap: 0, skippedCorridor: 0, skippedWater: 0, skippedSmall: 0, skippedOutside: 0 };
    const OV_FILE = resolve(ROOT, 'data_raw', 'overture_buildings.geojson');
    const skipOverture = process.argv.includes('--no-overture');
    let ovRaw = null;
    if (!skipOverture) {
      try {
        ovRaw = JSON.parse(await readFile(OV_FILE, 'utf8'));
      } catch {
        console.warn('Overture buildings: data_raw/overture_buildings.geojson not found, skipping');
      }
    }
    if (ovRaw && Array.isArray(ovRaw.features)) {
      // ---- corridor grid: roads + waterways + rail with their half widths ----
      const CORR_CELL = 25, FP_CELL = 40;
      const corridorGrid = new Map();
      const waterGrid = new Map();
      const waterPolys = [];
      const addCorridor = (x1, z1, x2, z2, hw, major) => {
        const item = {
          x1, z1, x2, z2, hw, major,
          minX: Math.min(x1, x2) - hw, maxX: Math.max(x1, x2) + hw,
          minZ: Math.min(z1, z2) - hw, maxZ: Math.max(z1, z2) + hw,
        };
        gridInsert(corridorGrid, CORR_CELL, item);
      };
      for (const [, w, wn, hw] of roadWays) {
        const half = roadWidth(w.tags, hw) / 2;
        const major = ['trunk', 'primary', 'secondary'].includes(hw);
        const isPath = !MOTOR_ROADS.has(hw);
        const margin = isPath ? 0.4 : 0.8;
        for (let i = 1; i < wn.length; i++) {
          const a = projNode(wn[i - 1]), b = projNode(wn[i]);
          if (a && b) addCorridor(a[0], a[1], b[0], b[1], half * (isPath ? 0.6 : 1) + margin, major);
        }
      }
      for (const [, w] of ways) {
        if (w.tags.railway !== 'rail' || w.nodes.length < 2) continue;
        for (let i = 1; i < w.nodes.length; i++) {
          const a = projNode(w.nodes[i - 1]), b = projNode(w.nodes[i]);
          if (a && b) addCorridor(a[0], a[1], b[0], b[1], 3.2, false);
        }
      }
      for (const [, w] of ways) {
        const ww = w.tags.waterway;
        if (!ww || !['river', 'canal', 'stream', 'drain', 'ditch'].includes(ww) || w.nodes.length < 2) continue;
        const ws = w.tags.width ? parseFloat(String(w.tags.width)) : NaN;
        const width = Number.isFinite(ws) && ws >= 1 && ws <= 200 ? ws : WW_WIDTH[ww];
        for (let i = 1; i < w.nodes.length; i++) {
          const a = projNode(w.nodes[i - 1]), b = projNode(w.nodes[i]);
          if (a && b) addCorridor(a[0], a[1], b[0], b[1], width / 2 + 0.8, false);
        }
      }
      for (const [, w] of ways) {
        const t = w.tags;
        if (t.natural !== 'water' || w.nodes.length < 4) continue;
        const ring = [];
        let ok = true;
        for (const nid of w.nodes) { const p = projNode(nid); if (!p) { ok = false; break; } ring.push(p); }
        if (!ok || ring.length < 3) continue;
        const item = { ring, ...ringBBox(ring) };
        waterPolys.push(item);
        gridInsert(waterGrid, FP_CELL, item);
      }
      // multipolygon water areas are already triangulated per chunk; reuse their bboxes
      for (const c of chunks.values()) {
        for (const wa of c.waterAreas) {
          const ring = [];
          for (let i = 0; i < wa.p.length; i += 2) ring.push([wa.p[i], wa.p[i + 1]]);
          const item = { ring, ...ringBBox(ring) };
          waterPolys.push(item);
          gridInsert(waterGrid, FP_CELL, item);
        }
      }

      // ---- OSM footprint index (OSM wins on overlap) ----
      const fpGrid = new Map();
      for (const fp of footprints) gridInsert(fpGrid, FP_CELL, fp);
      const q1 = [], q2 = [];
      const overlaps = (fp, grid) => {
        gridQuery(grid, FP_CELL, fp, q1);
        for (const q of q1) {
          if (q.minX > fp.maxX || q.maxX < fp.minX || q.minZ > fp.maxZ || q.maxZ < fp.minZ) continue;
          if (pointInPoly(fp.ring, q.cxw, q.czw) || pointInPoly(q.ring, fp.cxw, fp.czw)) return true;
          const ix0 = Math.max(q.minX, fp.minX), ix1 = Math.min(q.maxX, fp.maxX);
          const iz0 = Math.max(q.minZ, fp.minZ), iz1 = Math.min(q.maxZ, fp.maxZ);
          if (ix1 > ix0 && iz1 > iz0) {
            const inter = (ix1 - ix0) * (iz1 - iz0);
            const qa = (q.maxX - q.minX) * (q.maxZ - q.minZ);
            const fa = (fp.maxX - fp.minX) * (fp.maxZ - fp.minZ);
            const union = qa + fa - inter;
            if (union > 0 && inter / union > 0.3) return true;
          }
        }
        return false;
      };
      const corridorConflict = (ring, cxw, czw, bbox) => {
        gridQuery(corridorGrid, CORR_CELL, bbox, q2);
        for (const c of q2) {
          if (distPointSeg(cxw, czw, c) < c.hw) return true;
          let hit = 0, total = 0;
          for (let i = 0; i < ring.length; i++) {
            const a = ring[i], b = ring[(i + 1) % ring.length];
            if (distPointSeg(a[0], a[1], c) < c.hw) hit++;
            if (distPointSeg(b[0], b[1], c) < c.hw) hit++;
            if (distPointSeg((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, c) < c.hw) hit++;
            total += 3;
          }
          if (total > 0 && hit / total >= 0.34) return true;
        }
        return false;
      };
      const waterConflict = (ring, cxw, czw, bbox) => {
        gridQuery(waterGrid, FP_CELL, bbox, q2);
        for (const w of q2) {
          if (w.minX > bbox.maxX || w.maxX < bbox.minX || w.minZ > bbox.maxZ || w.maxZ < bbox.minZ) continue;
          if (pointInPoly(w.ring, cxw, czw)) return true;
          let hit = 0;
          for (const p of ring) if (pointInPoly(w.ring, p[0], p[1])) hit++;
          if (hit / ring.length >= 0.5) return true;
        }
        return false;
      };
      const nearMajorRoad = (x, z) => {
        gridQuery(corridorGrid, CORR_CELL, { minX: x - 45, maxX: x + 45, minZ: z - 45, maxZ: z + 45 }, q2);
        let best = Infinity;
        for (const c of q2) {
          if (!c.major) continue;
          const d = distPointSeg(x, z, c);
          if (d < best) best = d;
        }
        return best;
      };
      /** Zone-based height / kind estimate (no height or floors in this Overture extract). */
      const overtureTags = (id, props, x, z, majorD) => {
        const subtype = String(props.subtype || '').toLowerCase();
        const cls = String(props.class || '').toLowerCase();
        const tags = { building: subtype || 'yes' };
        if (cls === 'religious' || cls === 'cemetery' || /temple|mosque|shrine|church|dargah|idgah|mandir|masjid/.test(subtype)) tags.building = 'temple';
        else if (['medical', 'hospital', 'school', 'college', 'university', 'civic', 'government', 'public'].includes(cls) || ['hospital', 'school', 'college', 'university'].includes(subtype)) tags.building = 'hospital';
        else if (cls === 'industrial' || cls === 'warehouse') tags.building = 'industrial';
        const r = seeded(id, 'zone');
        const dc = Math.hypot(x, z); // metres from the Civil Lines city centre
        let floors;
        if (majorD < 32) {
          // bazaar strip along a trunk / primary / secondary road
          floors = 2 + Math.floor(r * 2); // 2-3 floors
          if (r > 0.45 && tags.building === 'yes') tags.building = 'commercial';
        } else if (dc < 550) {
          floors = 1 + Math.floor(r * 2.5); // 1-3 floors, old city core
        } else if (dc < 1300) {
          floors = 1 + Math.floor(r * 1.8); // 1-2 floors
        } else {
          floors = r > 0.88 ? 2 : 1; // village edge: mostly single storey
        }
        tags['building:levels'] = floors;
        return tags;
      };

      const feats = ovRaw.features;
      for (const f of feats) {
        ovStats.features++;
        const g = f.geometry;
        if (!g || g.type !== 'Polygon' || !Array.isArray(g.coordinates) || !g.coordinates[0]) continue;
        const outer = g.coordinates[0];
        if (!Array.isArray(outer) || outer.length < 4) continue;
        const ring = [];
        for (const ll of outer) {
          if (!Array.isArray(ll) || ll.length < 2 || !Number.isFinite(ll[0]) || !Number.isFinite(ll[1])) continue;
          ring.push(project(ll[1], ll[0]));
        }
        if (ring.length < 4) continue;
        if (dist2D(ring[0], ring[ring.length - 1]) < 0.05) ring.pop();
        if (ring.length < 3) continue;
        const props = f.properties || {};
        const oid = String(f.id || '');
        const bid = hashStr(oid) & 0x7fffffff;
        // real height / floors where Overture has them
        const tags = overtureTags(bid, props, 0, 0, 9999); // placeholder, refined below with position
        let simp = simplifyRing(ring, 0.45);
        if (simp.length < 3) continue;
        const area = Math.abs(ringArea(simp));
        if (area < 12) { ovStats.skippedSmall++; continue; }
        if (area > 60000) { ovStats.skippedSmall++; continue; }
        const [cxw, czw] = polyCentroid(simp);
        if (cxw < EXTENT.minX || cxw > EXTENT.maxX || czw < EXTENT.minZ || czw > EXTENT.maxZ) { ovStats.skippedOutside++; continue; }
        const bbox = ringBBox(simp);
        const fp = { src: 'overture', id: bid, ring: simp, ...bbox, cxw, czw, area };
        if (overlaps(fp, fpGrid)) { ovStats.skippedOsmOverlap++; continue; }
        if (corridorConflict(simp, cxw, czw, bbox)) { ovStats.skippedCorridor++; continue; }
        if (waterConflict(simp, cxw, czw, bbox)) { ovStats.skippedWater++; continue; }
        // re-run the zone estimate with the real position and the major-road distance
        const zt = overtureTags(bid, props, cxw, czw, nearMajorRoad(cxw, czw));
        const numFloors = Number.isFinite(Number(props.num_floors)) && Number(props.num_floors) > 0 ? Number(props.num_floors) : NaN;
        const heightM = Number.isFinite(Number(props.height)) && Number(props.height) > 0 ? Number(props.height) : NaN;
        if (Number.isFinite(numFloors)) zt['building:levels'] = numFloors;
        if (Number.isFinite(heightM)) zt.height = String(heightM);
        zt.__oid = oid;
        const spec = buildingSpec(bid, zt);
        const baseElev = sampleElev(cxw, czw);
        const entry = {
          id: bid, t: spec.type.slice(0, 12), k: spec.kind, h: spec.height, s: spec.silhouette,
          e: rnd(baseElev, 2), o: 1,
          p: flatten(simp, 1),
        };
        const nm = Array.isArray(props.names) ? props.names[0] : null;
        const nmText = nm && typeof nm === 'object' ? (nm.value ?? nm.property ?? '') : '';
        if (nmText) entry.n = String(nmText).slice(0, 48);
        applyOverride({ id: bid, oid, cxw, czw, entry });
        const [cx, cz] = chunkOf(Math.max(bbox.minX, Math.min(bbox.maxX, cxw)), Math.max(bbox.minZ, Math.min(bbox.maxZ, czw)));
        chunkEntry(chunks, cx, cz).buildings.push(entry);
        ovStats.added++;
        stats.buildings++;
        stats.overtureBuildings = (stats.overtureBuildings || 0) + 1;
        footprints.push(fp);
        gridInsert(fpGrid, FP_CELL, fp);
      }
      console.log('Overture buildings:', JSON.stringify(ovStats));
      stats.overture = ovStats;
    }
  }

  // -------------------------------------------------------------------------
  // Water areas & waterways
  // -------------------------------------------------------------------------
  function addWaterArea(id, ringIn, tags) {
    const ring = ringIn.map((p) => [p[0], p[1]]);
    if (ring.length >= 4 && dist2D(ring[0], ring[ring.length - 1]) < 0.05) ring.pop();
    if (ring.length < 3) return;
    const simp = simplifyRing(ring, RDP_EPS);
    if (simp.length < 3) return;
    const area = Math.abs(ringArea(simp));
    if (area < 20) return;
    const [cxw, czw] = polyCentroid(simp);
    if (cxw < EXTENT.minX || cxw > EXTENT.maxX || czw < EXTENT.minZ || czw > EXTENT.maxZ) return;
    const [cx, cz] = chunkOf(cxw, czw);
    const kind = String(tags.water || 'pond').slice(0, 12);
    const entry = { id, t: kind, p: flatten(simp, 1) };
    if (tags.name) entry.n = String(tags.name).slice(0, 48);
    chunkEntry(chunks, cx, cz).waterAreas.push(entry);
    stats.waterAreas++;
  }
  for (const [wid, w] of ways) {
    if (w.tags.natural !== 'water') continue;
    if (w.nodes.length < 4) continue;
    const ring = [];
    let ok = true;
    for (const nid of w.nodes) { const p = projNode(nid); if (!p) { ok = false; break; } ring.push(p); }
    if (ok) addWaterArea(wid, ring, w.tags);
  }

  // Water channels also drive the terrain carve (river bed, canal and drain
  // channels, banks) and carry a smoothed DEM water-surface profile `e`.
  const waterChannels = [];
  for (const [wid, w] of ways) {
    const ww = w.tags.waterway;
    if (!ww || !['river', 'canal', 'stream', 'drain', 'ditch'].includes(ww)) continue;
    if (w.nodes.length < 2) continue;
    const line = [];
    for (const nid of w.nodes) { const p = projNode(nid); if (p) line.push([p[0], p[1]]); }
    if (line.length < 2) continue;
    const simp = rdp(line, RDP_EPS);
    const ws = w.tags.width ? parseFloat(String(w.tags.width)) : NaN;
    const width = Number.isFinite(ws) && ws >= 1 && ws <= 200 ? ws : WW_WIDTH[ww];
    // water surface follows the real DEM, smoothed along the line so it flows downhill without stair-steps
    const elevs = simp.map((p) => sampleElev(p[0], p[1]));
    for (let pass = 0; pass < 2; pass++) {
      const s = elevs.slice();
      for (let i = 1; i < s.length - 1; i++) elevs[i] = (s[i - 1] + 2 * s[i] + s[i + 1]) / 4;
    }
    const pts3 = simp.map((p, i) => ({ x: p[0], z: p[1], y: elevs[i] }));
    const pieces = cutPolyline(pts3, 3);
    waterChannels.push({
      pts: pts3,
      hw: width / 2,
      depth: ww === 'river' ? 2.6 : ww === 'canal' ? 1.8 : Math.min(1.4, 0.35 + width * 0.08),
      bank: ww === 'river' ? 9 : ww === 'canal' ? 6 : 3,
    });
    for (const pc of pieces) {
      const flat = flatten(pc.pts, 2);
      assertFinite(flat, `waterway ${wid}`);
      const entry = { id: wid, k: ww, w: width, p: flat };
      if (pc.pts.some((p) => Math.abs(p.y) > 0.01)) entry.e = pc.pts.map((p) => rnd(p.y, 2));
      if (w.tags.name) entry.n = String(w.tags.name);
      chunkEntry(chunks, pc.cx, pc.cz).waterways.push(entry);
      stats.waterways++;
    }
  }

  // -------------------------------------------------------------------------
  // Railways
  // -------------------------------------------------------------------------
  for (const [wid, w] of ways) {
    if (w.tags.railway !== 'rail') continue;
    if (w.nodes.length < 2) continue;
    const line = [];
    for (const nid of w.nodes) { const p = projNode(nid); if (p) line.push([p[0], p[1]]); }
    if (line.length < 2) continue;
    const simp = rdp(line, RDP_EPS);
    const pieces = cutPolyline(simp.map((p) => ({ x: p[0], z: p[1], y: 0 })), 3);
    for (const pc of pieces) {
      const flat = flatten(pc.pts, 2);
      assertFinite(flat, `rail ${wid}`);
      const entry = { id: wid, p: flat };
      if (w.tags.name) entry.n = String(w.tags.name);
      chunkEntry(chunks, pc.cx, pc.cz).rails.push(entry);
      stats.rails++;
    }
  }

  // -------------------------------------------------------------------------
  // Green areas
  // -------------------------------------------------------------------------
  for (const [wid, w] of ways) {
    const t = w.tags;
    let kind = '';
    if (t.leisure === 'park' || t.leisure === 'garden') kind = t.leisure;
    else if (t.landuse === 'grass' || t.landuse === 'forest') kind = t.landuse;
    else if (t.natural === 'wood') kind = 'wood';
    if (!kind) continue;
    if (w.nodes.length < 4) continue;
    const ring = [];
    let ok = true;
    for (const nid of w.nodes) { const p = projNode(nid); if (!p) { ok = false; break; } ring.push(p); }
    if (!ok) continue;
    if (dist2D(ring[0], ring[ring.length - 1]) < 0.05) ring.pop();
    if (ring.length < 3) continue;
    const simp = simplifyRing(ring, RDP_EPS);
    if (simp.length < 3 || Math.abs(ringArea(simp)) < 30) continue;
    const [cxw, czw] = polyCentroid(simp);
    const [cx, cz] = chunkOf(cxw, czw);
    const entry = { id: wid, t: kind, p: flatten(simp, 1) };
    if (t.name) entry.n = String(t.name).slice(0, 60);
    chunkEntry(chunks, cx, cz).greens.push(entry);
    stats.greens++;
  }

  // -------------------------------------------------------------------------
  // POIs (named nodes)
  // -------------------------------------------------------------------------
  const pois = [];
  const POI_CATS = ['amenity', 'shop', 'railway', 'tourism', 'historic', 'healthcare', 'place'];
  for (const el of elements) {
    if (el.type !== 'node' || el.lat === undefined) continue;
    const t = el.tags || {};
    if (!t.name) continue;
    let cat = '', kind = '';
    for (const c of POI_CATS) if (t[c]) { cat = c; kind = t[c]; break; }
    if (!cat && t.highway === 'bus_stop') { cat = 'highway'; kind = 'bus_stop'; }
    if (!cat) continue;
    const [x, z] = project(el.lat, el.lon);
    const poi = { id: el.id, n: String(t.name), c: cat, k: String(kind), x: rnd(x, 1), z: rnd(z, 1) };
    pois.push(poi);
    const [cx, cz] = chunkOf(x, z);
    chunkEntry(chunks, cx, cz).pois.push({ id: el.id, n: poi.n.slice(0, 48), c: cat, k: kind.slice(0, 24), x: rnd(x, 1), z: rnd(z, 1) });
    stats.pois++;
  }
  // de-duplicate POIs by name+position (multiple nodes with same name)
  const uniqPois = [];
  const seenPoi = new Set();
  for (const p of pois) {
    const k = `${p.n}|${Math.round(p.x / 15)}|${Math.round(p.z / 15)}`;
    if (seenPoi.has(k)) continue;
    seenPoi.add(k);
    uniqPois.push(p);
  }
  pois.length = 0;
  pois.push(...uniqPois);

  // -------------------------------------------------------------------------
  // Landmarks: station, chaurahas, stunt spots, spawn point, zones
  // -------------------------------------------------------------------------
  const findPoi = (re, cat) => pois.find((p) => re.test(p.n) && (!cat || p.c === cat));

  const stationPoi = findPoi(/raebareli\s*(junction|jn|jnc|railway)|railway station/i) || pois.find((p) => p.c === 'railway' && p.k === 'station') || null;

  // junction nodes: OSM nodes shared by >= 3 motor road ways
  const junctionUse = new Map();
  for (const [, , wn, hw] of roadWays) {
    if (!MOTOR_ROADS.has(hw)) continue;
    for (const nid of wn) junctionUse.set(nid, (junctionUse.get(nid) || 0) + 1);
  }
  const junctionNames = new Map();
  for (const el of elements) {
    if (el.type === 'node' && el.tags && el.tags.name && junctionUse.has(el.id)) junctionNames.set(el.id, el.tags.name);
  }
  const chaurahas = [];
  for (const [nid, cnt] of junctionUse) {
    if (cnt < 3) continue;
    const p = projNode(nid);
    if (!p) continue;
    chaurahas.push({ id: nid, x: rnd(p[0], 1), z: rnd(p[1], 1), deg: cnt, n: junctionNames.get(nid) || '' });
  }
  // keep named junctions + the busiest ones, spread out
  chaurahas.sort((a, b) => (b.n ? 10 : 0) + b.deg - ((a.n ? 10 : 0) + a.deg));
  const pickedChaurahas = [];
  for (const c of chaurahas) {
    if (pickedChaurahas.length >= 22) break;
    if (pickedChaurahas.some((q) => Math.hypot(q.x - c.x, q.z - c.z) < 220)) continue;
    pickedChaurahas.push(c);
  }

  // Spawn: Degree College Chauraha / Civil Lines, else origin
  let spawn = { x: 0, z: 0, yaw: 0, label: 'Civil Lines / City Centre' };
  const degreePoi = findPoi(/degree college/i);
  const degreeStreet = streetNames.find((s) => /degree college/i.test(s.n));
  const degreeNode = chaurahas.find((c) => /degree college/i.test(c.n));
  let spawnAnchor = null;
  if (degreeNode) { spawnAnchor = [degreeNode.x, degreeNode.z]; spawn.label = degreeNode.n; }
  else if (degreePoi) { spawnAnchor = [degreePoi.x, degreePoi.z]; spawn.label = degreePoi.n; }
  else if (degreeStreet) {
    // midpoint of first road with that name
    for (const [wid, w] of ways) {
      if ((w.tags.name || '') === degreeStreet.n || /degree college/i.test(w.tags.name || '')) {
        const mid = w.nodes[Math.floor(w.nodes.length / 2)];
        const p = projNode(mid);
        if (p) { spawnAnchor = p; spawn.label = degreeStreet.n; break; }
      }
    }
    void wid;
  }
  if (!spawnAnchor) {
    const civil = findPoi(/civil lines/i);
    if (civil) { spawnAnchor = [civil.x, civil.z]; spawn.label = civil.n; }
  }
  if (!spawnAnchor) spawnAnchor = [0, 0];

  // snap spawn to the nearest motor-road graph node and compute a heading along it
  let bestNode = 0, bestD = Infinity;
  for (let i = 0; i < graphNodes.length; i++) {
    const d = Math.hypot(graphNodes[i][0] - spawnAnchor[0], graphNodes[i][1] - spawnAnchor[1]);
    if (d < bestD) { bestD = d; bestNode = i; }
  }
  if (graphNodes.length) {
    const n0 = graphNodes[bestNode];
    const e = graphEdges.find((ed) => ed[0] === bestNode) || graphEdges.find((ed) => ed[1] === bestNode);
    let yaw = 0;
    if (e) {
      const other = graphNodes[e[0] === bestNode ? e[1] : e[0]];
      yaw = Math.atan2(other[0] - n0[0], other[1] - n0[1]);
    }
    spawn = { x: n0[0], z: n0[1], yaw: rnd(yaw, 3), label: spawn.label };
  }

  // Start location: Prabhanshu Shukla's house. A custom courtyard home on the
  // Civil Lines service lane, built by src/world/Landmarks.ts from these coords.
  // The player starts just inside the gate, facing the house and its name board,
  // with the SUV parked under the porch right in front of them.
  const home = {
    n: "Prabhanshu Shukla's House",
    hi: 'प्रभांशु शुक्ला निवास',
    x: 62,
    z: -14.55,
    y: rnd(sampleElev(62, -14.55), 2),
    yaw: Math.PI,
    gateZ: -13.6,
  };
  spawn = { x: home.x, z: home.z, yaw: home.yaw, label: home.n };

  // World bounds in meters (minZ is north, maxZ is south because North = -Z)
  const BOUNDS = {
    minX: rnd(Math.min(project(0, BBOX.west)[0], project(0, BBOX.east)[0]), 1),
    maxX: rnd(Math.max(project(0, BBOX.west)[0], project(0, BBOX.east)[0]), 1),
    minZ: rnd(project(BBOX.north, ORIGIN_LON)[1], 1),
    maxZ: rnd(project(BBOX.south, ORIGIN_LON)[1], 1),
    south: BBOX.south, west: BBOX.west, north: BBOX.north, east: BBOX.east,
  };

  // Stunt ramp spots: on wide roads (primary/trunk/secondary), spaced apart
  const stunts = [];
  const stuntCandidates = graphEdges
    .filter((e) => (e[5] === 1 || e[5] === 2 || e[5] === 3) && e[2] > 60)
    .sort((a, b) => b[2] - a[2]);
  for (const e of stuntCandidates) {
    if (stunts.length >= 5) break;
    const a = graphNodes[e[0]], b = graphNodes[e[1]];
    const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
    // keep ramps inside the playable bounding box
    if (mx < BOUNDS.minX + 80 || mx > BOUNDS.maxX - 80 || mz < BOUNDS.minZ + 80 || mz > BOUNDS.maxZ - 80) continue;
    if (stunts.some((s) => Math.hypot(s.x - mx, s.z - mz) < 700)) continue;
    stunts.push({ x: rnd(mx, 1), z: rnd(mz, 1), yaw: rnd(Math.atan2(b[0] - a[0], b[1] - a[1]), 3), name: streetNames[e[4]]?.n || 'Main Road' });
  }

  // Zones from place nodes
  const zones = pois.filter((p) => p.c === 'place').map((p) => ({ n: p.n, k: p.k, x: p.x, z: p.z }));

  // -------------------------------------------------------------------------
  // Write chunks
  // -------------------------------------------------------------------------
  await rm(CHUNK_DIR, { recursive: true, force: true });
  await mkdir(CHUNK_DIR, { recursive: true });
  const chunkIndex = [];
  let totalBytes = 0, maxBytes = 0, maxChunk = '';
  // Bake a real-terrain height grid into every chunk (11 x 11 grid, 25 m steps).
  const TERRAIN_STEP = 25;
  const TERRAIN_N = Math.floor(CS / TERRAIN_STEP) + 1; // 11
  // Carve water channels (river bed, canal banks, drains) into the terrain grid so
  // the water surface baked on every waterway is visible instead of buried in the DEM.
  const CARVE_CELL = 25;
  const carveGrid = new Map();
  for (const ch of waterChannels) {
    const r = ch.hw + ch.bank;
    for (let i = 1; i < ch.pts.length; i++) {
      const a = ch.pts[i - 1], b = ch.pts[i];
      const item = {
        x1: a.x, z1: a.z, x2: b.x, z2: b.z, a, b, hw: ch.hw, depth: ch.depth, bank: ch.bank, r,
        minX: Math.min(a.x, b.x) - r, maxX: Math.max(a.x, b.x) + r,
        minZ: Math.min(a.z, b.z) - r, maxZ: Math.max(a.z, b.z) + r,
      };
      gridInsert(carveGrid, CARVE_CELL, item);
    }
  }
  const qCarve = [];
  const carvePoint = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
  const carveTerrain = (x, z, natural) => {
    carvePoint.minX = carvePoint.maxX = x;
    carvePoint.minZ = carvePoint.maxZ = z;
    gridQuery(carveGrid, CARVE_CELL, carvePoint, qCarve);
    let h = natural;
    for (const c of qCarve) {
      const dx = c.x2 - c.x1, dz = c.z2 - c.z1;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 1e-9 ? ((x - c.x1) * dx + (z - c.z1) * dz) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = c.x1 + dx * t, pz = c.z1 + dz * t;
      const d = Math.hypot(x - px, z - pz);
      if (d >= c.r) continue;
      const surf = c.a.y + (c.b.y - c.a.y) * t;
      let target;
      if (d <= c.hw) target = surf - c.depth * (1 - (d / c.hw) * (d / c.hw));
      else {
        const tt = (d - c.hw) / c.bank;
        const sm = tt * tt * (3 - 2 * tt);
        target = surf + (h - surf) * sm;
      }
      if (target < h) h = target;
    }
    return h;
  };
  for (const c of chunks.values()) {
    const arr = [];
    for (let iz = 0; iz < TERRAIN_N; iz++) {
      for (let ix = 0; ix < TERRAIN_N; ix++) {
        const x = c.cx * CS + ix * TERRAIN_STEP;
        const z = c.cz * CS + iz * TERRAIN_STEP;
        arr.push(rnd(carveTerrain(x, z, sampleElev(x, z)), 2));
      }
    }
    c.terrain = arr;
    c.terrainN = TERRAIN_N;
    c.terrainStep = TERRAIN_STEP;
  }

  const sortedKeys = [...chunks.keys()].sort();
  for (const key of sortedKeys) {
    const c = chunks.get(key);
    const counts = { r: c.roads.length, b: c.buildings.length, w: c.waterAreas.length + c.waterways.length, g: c.greens.length, p: c.pois.length, rail: c.rails.length };
    const json = JSON.stringify({ cx: c.cx, cz: c.cz, ...counts, roads: c.roads, buildings: c.buildings, waterAreas: c.waterAreas, waterways: c.waterways, rails: c.rails, greens: c.greens, pois: c.pois, terrain: c.terrain, terrainN: c.terrainN, terrainStep: c.terrainStep });
    const name = `c_${c.cx}_${c.cz}.json`;
    await writeFile(resolve(CHUNK_DIR, name), json);
    const bytes = Buffer.byteLength(json);
    totalBytes += bytes;
    if (bytes > maxBytes) { maxBytes = bytes; maxChunk = name; }
    chunkIndex.push([c.cx, c.cz, bytes]);
  }

  // -------------------------------------------------------------------------
  // road_graph.json
  // -------------------------------------------------------------------------
  const graph = {
    v: 1,
    hw: HW_LIST,
    streets: streetNames.map((s) => s.n),
    n: graphNodes,
    e: graphEdges,
  };
  const graphJson = JSON.stringify(graph);
  await writeFile(resolve(OUT_DIR, 'road_graph.json'), graphJson);

  // -------------------------------------------------------------------------
  // manifest.json
  // -------------------------------------------------------------------------
  const bounds = BOUNDS;
  const manifest = {
    name: 'UP-33: Raebareli 1:1',
    version: 1,
    attribution: '© OpenStreetMap contributors (ODbL) · Overture Maps Foundation (CDLA-Permissive-2.0)',
    source: (raw.source || 'OpenStreetMap via Overpass API') + (stats.overtureBuildings ? ' + Overture Maps buildings' : ''),
    fetchedAt: raw.fetchedAt || new Date().toISOString(),
    bakedAt: new Date().toISOString(),
    origin: { lat: ORIGIN_LAT, lon: ORIGIN_LON, R: EARTH_R },
    bounds,
    chunkSize: CS,
    chunks: chunkIndex,
    streets: streetNames
      .filter((s) => s.n)
      .sort((a, b) => b.count - a.count)
      .map((s) => ({ n: s.n, hi: s.hi, h: s.h, c: s.count })),
    pois: pois.map((p) => ({ n: p.n, c: p.c, k: p.k, x: p.x, z: p.z })),
    zones,
    landmarks: {
      station: stationPoi ? { n: stationPoi.n, x: stationPoi.x, z: stationPoi.z } : null,
      chaurahas: pickedChaurahas,
      stunts,
      home,
      spawn,
    },
    spawn,
    stats: { ...stats, chunks: chunkIndex.length, graphNodes: graphNodes.length, graphEdges: graphEdges.length, streets: streetNames.length, uniquePois: pois.length },
  };
  await writeFile(resolve(OUT_DIR, 'manifest.json'), JSON.stringify(manifest));

  const manifestBytes = (await stat(resolve(OUT_DIR, 'manifest.json'))).size;
  console.log('--- Bake complete in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's ---');
  console.log(`chunks: ${chunkIndex.length}  total: ${(totalBytes / 1048576).toFixed(2)} MB  largest: ${maxChunk} ${(maxBytes / 1024).toFixed(1)} KB`);
  console.log(`road_graph.json: ${(Buffer.byteLength(graphJson) / 1024).toFixed(1)} KB (${graphNodes.length} nodes, ${graphEdges.length} edges)`);
  console.log(`manifest.json: ${(manifestBytes / 1024).toFixed(1)} KB, streets: ${manifest.streets.length}, POIs: ${pois.length}, zones: ${zones.length}`);
  console.log('stats:', JSON.stringify(manifest.stats));
  console.log('spawn:', JSON.stringify(spawn));
  console.log('station:', JSON.stringify(manifest.landmarks.station));
  console.log('chaurahas:', pickedChaurahas.length, 'stunts:', stunts.length);
  const bigChunks = chunkIndex.filter((c) => c[2] > 150 * 1024);
  if (bigChunks.length) console.log(`note: ${bigChunks.length} chunks exceed 150 KB (largest ${(maxBytes / 1024).toFixed(0)} KB)`);
  if (totalBytes > 15 * 1024 * 1024) console.warn('WARNING: total chunk size exceeds 15 MB');
}

main().catch((err) => {
  console.error('bake_chunks failed:', err);
  process.exit(1);
});
