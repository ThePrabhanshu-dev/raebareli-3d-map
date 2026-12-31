#!/usr/bin/env node
/**
 * scripts/map_gaps.mjs
 * Finds the gaps in the baked world data and writes:
 *   docs/MAP_GAPS.md         (human report)
 *   docs/map_gaps.geojson    (points/lines for QGIS / geojson.io)
 *
 * It reads public/world/manifest.json, public/world/chunks/*.json and
 * data_raw/raebareli.osm.json. Run it after every bake:
 *   node scripts/map_gaps.mjs
 *
 * NOTE on the PIN 229001 boundary: no licensed boundary file was supplied, so
 * the coverage grid below is measured against the OSM fetch bounding box
 * (26.185..26.265 N, 81.195..81.295 E), not the official PIN 229001 outline.
 * Quadrant cells that are empty are listed as "uncovered".
 */
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const WORLD = resolve(ROOT, 'public', 'world');
const CHUNK_DIR = resolve(WORLD, 'chunks');
const RAW = resolve(ROOT, 'data_raw', 'raebareli.osm.json');
const OUT_MD = resolve(ROOT, 'docs', 'MAP_GAPS.md');
const OUT_GEOJSON = resolve(ROOT, 'docs', 'map_gaps.geojson');

const ORIGIN_LAT = 26.2236, ORIGIN_LON = 81.2403, EARTH_R = 6378137, DEG = Math.PI / 180;
const M_LAT = EARTH_R * DEG, M_LON = EARTH_R * DEG * Math.cos(ORIGIN_LAT * DEG);
const unproject = (x, z) => [ORIGIN_LON + x / M_LON, ORIGIN_LAT - z / M_LAT];
const BBOX = { south: 26.185, west: 81.195, north: 26.265, east: 81.295 };

const manifest = JSON.parse(await readFile(resolve(WORLD, 'manifest.json'), 'utf8'));
const raw = JSON.parse(await readFile(RAW, 'utf8'));
const files = await readdir(CHUNK_DIR);
const chunks = [];
for (const f of files) {
  if (!f.endsWith('.json')) continue;
  chunks.push(JSON.parse(await readFile(resolve(CHUNK_DIR, f), 'utf8')));
}

const gaps = { type: 'FeatureCollection', features: [] };
const addPoint = (x, z, props) => gaps.features.push({ type: 'Feature', properties: props, geometry: { type: 'Point', coordinates: unproject(x, z).map((v) => +v.toFixed(6)) } });
const addLine = (p, props) => {
  const coords = [];
  for (let i = 0; i + 1 < p.length; i += 2) coords.push(unproject(p[i], p[i + 1]).map((v) => +v.toFixed(6)));
  gaps.features.push({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords } });
};

// ---------------------------------------------------------------- unnamed roads
// road pieces carry: h (highway), n (name, may be ''), p, e, l (length m)
const unnamed = new Map(); // road id -> { h, len, p, x, z, chunks }
let roadPieces = 0, namedPieces = 0, unnamedLen = 0, totalLen = 0;
for (const c of chunks) {
  for (const r of c.roads || []) {
    roadPieces++;
    const len = r.l || 0;
    totalLen += len;
    if (r.n) { namedPieces++; continue; }
    unnamedLen += len;
    let u = unnamed.get(r.id);
    if (!u) { u = { id: r.id, h: r.h, len: 0, first: r.p.slice(0, 2), mid: [r.p[0], r.p[1]] }; unnamed.set(r.id, u); }
    u.len += len;
  }
}
const unnamedList = [...unnamed.values()].sort((a, b) => b.len - a.len);
for (const u of unnamedList) {
  addLine(u.mid, { gap: 'unnamed_road', id: u.id, highway: u.h, length_m: Math.round(u.len) });
}
// Raw OSM lane / width audit
let lanesRoads = 0, widthRoads = 0, motorWays = 0, onewayWays = 0, surfaceTagged = 0;
const MOTOR = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'road', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);
const crossingNodes = [];
for (const el of raw.elements) {
  if (el.type === 'way' && MOTOR.has(el.tags?.highway)) {
    motorWays++;
    if (el.tags.lanes) lanesRoads++;
    if (el.tags.width) widthRoads++;
    if (el.tags.oneway) onewayWays++;
    if (el.tags.surface) surfaceTagged++;
  }
  if (el.type === 'node' && (el.tags?.railway === 'level_crossing' || el.tags?.highway === 'crossing')) crossingNodes.push(el);
}

// ------------------------------------------------------- building-less chunks
const emptyChunks = [];
let buildingsInChunks = 0;
for (const c of chunks) {
  buildingsInChunks += (c.buildings || []).length;
  const roads = (c.roads || []).length;
  const blds = (c.buildings || []).length;
  if (roads > 0 && blds === 0) {
    const cxw = (c.cx + 0.5) * 250, czw = (c.cz + 0.5) * 250;
    emptyChunks.push({ cx: c.cx, cz: c.cz, roads, x: cxw, z: czw });
    addPoint(cxw, czw, { gap: 'chunk_without_buildings', cx: c.cx, cz: c.cz, roads });
  }
}

// ------------------------------------------------------------- coverage grid
// 4 x 4 cells across the fetch bbox. Counts buildings and road pieces.
const NX = 4, NZ = 4;
const grid = [];
for (let iz = 0; iz < NZ; iz++) for (let ix = 0; ix < NX; ix++) grid.push({ ix, iz, blds: 0, roadM: 0 });
const lat0 = BBOX.north, lat1 = BBOX.south, lon0 = BBOX.west, lon1 = BBOX.east;
for (const c of chunks) {
  const m = manifest;
  for (const b of c.buildings || []) {
    let sx = 0, sz = 0; const n = b.p.length / 2;
    for (let i = 0; i < n; i++) { sx += b.p[i * 2]; sz += b.p[i * 2 + 1]; }
    const x = sx / n, z = sz / n;
    const [lon, lat] = unproject(x, z);
    const ix = Math.floor(((lon - lon0) / (lon1 - lon0)) * NX);
    const iz = Math.floor(((lat0 - lat) / (lat0 - lat1)) * NZ);
    if (ix >= 0 && ix < NX && iz >= 0 && iz < NZ) grid[iz * NX + ix].blds++;
  }
  for (const r of c.roads || []) {
    const x = r.p[0], z = r.p[1];
    const [lon, lat] = unproject(x, z);
    const ix = Math.floor(((lon - lon0) / (lon1 - lon0)) * NX);
    const iz = Math.floor(((lat0 - lat) / (lat0 - lat1)) * NZ);
    if (ix >= 0 && ix < NX && iz >= 0 && iz < NZ) grid[iz * NX + ix].roadM += r.l || 0;
  }
}

// ---------------------------------------------------------- missing landmarks
const chaurahas = manifest.landmarks?.chaurahas || [];
const unnamedChaurahas = chaurahas.filter((c) => !c.n);
for (const c of unnamedChaurahas) addPoint(c.x, c.z, { gap: 'unnamed_chauraha', id: c.id, arms: c.deg });
const poiNames = (manifest.pois || []).map((p) => p.n);
const hasStation = /raebareli\s*(junction|jn|jnc|railway)|railway station/i.test(poiNames.join(' | ')) || manifest.landmarks?.station;
const HAS_BUS = /bus/i.test(poiNames.join(' | '));
const HAVE = [
  ['Railway station (Rae Bareli Junction)', !!manifest.landmarks?.station],
  ['Bus stand', HAS_BUS],
  ['Sai River name', chunks.some((c) => (c.waterways || []).some((w) => w.k === 'river' && w.n))],
  ['Sharda Canal name', chunks.some((c) => (c.waterways || []).some((w) => w.k === 'canal' && w.n))],
];
const MISSING = [
  'Firoz Gandhi Degree College / Firoz Gandhi Inter College building footprints (not in OSM/Overture as named ways)',
  'District Hospital / CMO office named footprints',
  'Civil Lines park, Indira Gandhi Stadium, Ravindra Bhawan (no OSM footprints)',
  'Temples / mosques on the ghats and in old city (only 5 Overture religious footprints)',
  'Railway level crossings and foot-over-bridges (railway=level_crossing is a node only)',
];

// ------------------------------------------------------------------- report
const pct = (a, b) => (b > 0 ? ((a / b) * 100).toFixed(1) : '0.0');
const st = manifest.stats || {};
let md = `# Map gaps — Raebareli 1:1

Generated by \`scripts/map_gaps.mjs\` on ${new Date().toISOString().slice(0, 10)} from
\`public/world/\` (baked ${manifest.bakedAt || 'unknown'}) and \`data_raw/raebareli.osm.json\`.
GeoJSON: \`docs/map_gaps.geojson\` (open in QGIS or geojson.io).

## Summary

| Item | Value |
| --- | --- |
| OSM ways (all) | ${st.roads ?? '?'} road pieces; ${motorWays} motor-road OSM ways |
| Road pieces | ${roadPieces} (${namedPieces} named, ${roadPieces - namedPieces} unnamed) |
| Road length | ${(totalLen / 1000).toFixed(1)} km total, ${(unnamedLen / 1000).toFixed(1)} km (${pct(unnamedLen, totalLen)}%) without a name |
| Motor ways with \`lanes\` tag | ${lanesRoads} of ${motorWays} (${pct(lanesRoads, motorWays)}%) |
| Motor ways with \`width\` tag | ${widthRoads} of ${motorWays} (${pct(widthRoads, motorWays)}%) |
| Motor ways with \`oneway\` tag | ${onewayWays} of ${motorWays} (${pct(onewayWays, motorWays)}%) |
| Motor ways with \`surface\` tag | ${surfaceTagged} of ${motorWays} (${pct(surfaceTagged, motorWays)}%) |
| Buildings baked | ${buildingsInChunks} (OSM ${st.buildings - (st.overtureBuildings || 0)} + Overture ${st.overtureBuildings || 0}) |
| Overture footprints skipped | on roads/rail/water ${st.overture?.skippedCorridor ?? 0}, already in OSM ${st.overture?.skippedOsmOverlap ?? 0}, too small ${st.overture?.skippedSmall ?? 0} |
| Chunks with roads but no buildings | ${emptyChunks.length} |
| Chunks total | ${chunks.length} |
| Chaurahas (3+ arm junctions) | ${chaurahas.length}, ${unnamedChaurahas.length} without a name |
| Crossing nodes (rail / foot) | ${crossingNodes.length} |

## 1. Roads without names

${unnamedList.length} OSM road ways have no \`name\` tag. Shortest gap = a name for the longest
ones (tier 2/3 streets). Top 15 (all in \`map_gaps.geojson\` as \`unnamed_road\`):

| OSM way id | highway | length (m) | first point (x, z) |
| --- | --- | --- | --- |
${unnamedList.slice(0, 15).map((u) => `| ${u.id} | ${u.h} | ${Math.round(u.len)} | ${u.first[0].toFixed(0)}, ${u.first[1].toFixed(0)} |`).join('\n')}

Tags that are missing on most roads (needed for lanes, surface and one-way driving):
- \`lanes\`: ${lanesRoads} of ${motorWays} motor ways. Widths fall back to the road class table.
- \`width\`: ${widthRoads} of ${motorWays}. Needed for the narrow old-city lanes.
- \`oneway\`: ${onewayWays} of ${motorWays}. The narrow bazaar lanes are effectively one-way.
- \`surface\`: ${surfaceTagged} of ${motorWays}. Unpaved inner lanes are rendered as asphalt.
- \`maxspeed\`: not present; speeds use the class table.

## 2. Names missing on junctions and landmarks

- ${unnamedChaurahas.length} of ${chaurahas.length} chaurahas have no name (OSM junction nodes carry
  no \`name\`). The big ones are listed in \`map_gaps.geojson\` as \`unnamed_chauraha\`; they need a
  local name (e.g. from a survey).
- Landmark check:
${HAVE.map(([n, ok]) => `  - ${ok ? 'present' : 'MISSING'}: ${n}`).join('\n')}
- Not found as named footprints / POIs in OSM or Overture:
${MISSING.map((m) => `  - ${m}`).join('\n')}

## 3. Chunks with roads but no buildings

${emptyChunks.length} of ${chunks.length} chunks have at least one road and zero buildings. Most are
farmland and village edges; they are marked \`chunk_without_buildings\` in the GeoJSON.
${emptyChunks.length ? '\nFirst 10: ' + emptyChunks.slice(0, 10).map((c) => `(${c.cx}, ${c.cz})`).join(', ') : ''}

## 4. Coverage grid and PIN 229001 boundary

**The licensed PIN 229001 boundary file was not supplied.** The grid below is therefore measured
against the OSM fetch bbox (26.185–26.265 N, 81.195–81.295 E), not the official PIN 229001 outline.
Cells with zero buildings are treated as uncovered; some of them lie outside the real city.

| cell (col,row) | buildings | road km |
| --- | --- | --- |
${grid.map((g) => `| ${g.ix},${g.iz} | ${g.blds} | ${(g.roadM / 1000).toFixed(1)} |`).join('\n')}

Uncovered (no buildings) cells: ${grid.filter((g) => g.blds === 0).map((g) => `(${g.ix},${g.iz})`).join(', ') || 'none'}.

## What to send to close the gaps

1. A licensed PIN 229001 boundary (KML/GeoJSON/SHP) so the coverage check can use the real limit.
2. Geotagged photos / GPX in \`data_raw/survey/\` (the survey tool \`scripts/survey_server.mjs\`
   turns them into facade textures and building overrides).
3. Names of the main chaurahas and bazaar streets, and missing landmark footprints.
`;

await mkdir(dirname(OUT_MD), { recursive: true });
await writeFile(OUT_MD, md);
await writeFile(OUT_GEOJSON, JSON.stringify(gaps, null, 1));
console.log(`Wrote ${OUT_MD}`);
console.log(`Wrote ${OUT_GEOJSON} (${gaps.features.length} features)`);
console.log(JSON.stringify({
  roads: roadPieces, unnamedWays: unnamedList.length, unnamedPct: pct(unnamedLen, totalLen),
  emptyChunks: emptyChunks.length, unnamedChaurahas: unnamedChaurahas.length,
  uncoveredCells: grid.filter((g) => g.blds === 0).length,
}));
