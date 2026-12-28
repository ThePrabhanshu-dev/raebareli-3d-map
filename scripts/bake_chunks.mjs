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
// Real elevation (SRTM 1-arc-second HGT, 30 m posting) sampling
// -------------------------------------------------------------------------
import { readFileSync as _readFileSync } from 'node:fs';
const HGT_PATH = resolve(ROOT, 'data_raw', 'elevation', 'N26E081.hgt');
const HGT_N = 3601; // samples per side (1 deg at 1 arc-sec)
const HGT_TILE_LAT = 26; // south edge latitude of the tile
const HGT_TILE_LON = 81; // west edge longitude of the tile
const HGT_BUF = _readFileSync(HGT_PATH);
function hgtElev(lat, lon) {
  // HGT rows run from the north edge down; cols from the west edge east.
  const row = (HGT_TILE_LAT + 1 - lat) * (HGT_N - 1);
  const col = (lon - HGT_TILE_LON) * (HGT_N - 1);
  const r0 = Math.max(0, Math.min(HGT_N - 2, Math.floor(row)));
  const c0 = Math.max(0, Math.min(HGT_N - 2, Math.floor(col)));
  const fr = row - r0, fc = col - c0;
  const idx = (r, c) => (r * HGT_N + c) * 2;
  const a = HGT_BUF.readInt16BE(idx(r0, c0));
  const b = HGT_BUF.readInt16BE(idx(r0, c0 + 1));
  const cc = HGT_BUF.readInt16BE(idx(r0 + 1, c0));
  const d = HGT_BUF.readInt16BE(idx(r0 + 1, c0 + 1));
  // voids are encoded as -32768; clamp to neighbours by treating as the average
  const fix = (v) => (v === -32768 ? NaN : v);
  const va = fix(a), vb = fix(b), vc = fix(cc), vd = fix(d);
  const vals = [va, vb, vc, vd].filter((v) => Number.isFinite(v));
  if (vals.length === 0) return 0;
  const interp = (va, vb, vc, vd) => {
    const A = Number.isFinite(va) ? va : (vb + vc) / 2;
    const B = Number.isFinite(vb) ? vb : (va + vd) / 2;
    const C = Number.isFinite(vc) ? vc : (va + vd) / 2;
    const D = Number.isFinite(vd) ? vd : (vb + vc) / 2;
    return A * (1 - fr) * (1 - fc) + B * (1 - fr) * fc + C * fr * (1 - fc) + D * fr * fc;
  };
  return interp(va, vb, vc, vd);
}
const ORIGIN_ELEV = hgtElev(ORIGIN_LAT, ORIGIN_LON);
function sampleElev(x, z) {
  const ll = unproject(x, z);
  return hgtElev(ll.lat, ll.lon) - ORIGIN_ELEV;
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
  const addBuilding = (id, ringLL, tags) => {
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
    chunkEntry(chunks, cx, cz).buildings.push(entry);
    stats.buildings++;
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

  const WW_WIDTH = { river: 34, canal: 16, stream: 6, drain: 3.5, ditch: 2.5 };
  for (const [wid, w] of ways) {
    const ww = w.tags.waterway;
    if (!ww || !['river', 'canal', 'stream', 'drain', 'ditch'].includes(ww)) continue;
    if (w.nodes.length < 2) continue;
    const line = [];
    for (const nid of w.nodes) { const p = projNode(nid); if (p) line.push([p[0], p[1]]); }
    if (line.length < 2) continue;
    const simp = rdp(line, RDP_EPS);
    const pieces = cutPolyline(simp.map((p) => ({ x: p[0], z: p[1], y: 0 })), 3);
    const ws = w.tags.width ? parseFloat(String(w.tags.width)) : NaN;
    const width = Number.isFinite(ws) && ws >= 1 && ws <= 200 ? ws : WW_WIDTH[ww];
    for (const pc of pieces) {
      const flat = flatten(pc.pts, 2);
      assertFinite(flat, `waterway ${wid}`);
      const entry = { id: wid, k: ww, w: width, p: flat };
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
  // Bake a real-terrain height grid into every chunk (10 x 10 m steps -> 26 x 26 vertices).
  const TERRAIN_STEP = 25;
  const TERRAIN_N = Math.floor(CS / TERRAIN_STEP) + 1; // 11
  for (const c of chunks.values()) {
    const arr = [];
    for (let iz = 0; iz < TERRAIN_N; iz++) {
      for (let ix = 0; ix < TERRAIN_N; ix++) {
        const x = c.cx * CS + ix * TERRAIN_STEP;
        const z = c.cz * CS + iz * TERRAIN_STEP;
        arr.push(rnd(sampleElev(x, z), 2));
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
    attribution: '© OpenStreetMap contributors (ODbL)',
    source: raw.source || 'OpenStreetMap via Overpass API',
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
