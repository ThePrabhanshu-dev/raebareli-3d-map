#!/usr/bin/env node
/**
 * bake_ground_atlas.mjs
 * Bakes orthorectified ground / satellite texture atlases, one per chunk,
 * that sit UNDERNEATH the OSM roads and plots at runtime.
 *
 * Input (optional, the script degrades gracefully when it is missing):
 *   data_raw/imagery/ortho.png + data_raw/imagery/ortho.json
 *       ortho.json: { "south": .., "west": .., "north": .., "east": .. }
 *       (the image covers that geographic box, north-up)
 *   OR data_raw/imagery/tiles/<name>.png with data_raw/imagery/tiles/index.json
 *       index.json: [{ "file": "...", "south": .., "west": .., "north": .., "east": .. }]
 *
 * Output:
 *   public/world/ground/c_<cx>_<cz>.png   (512 x 512 indexed PNG per chunk)
 *   and each public/world/chunks/c_<cx>_<cz>.json gains
 *       "ground": "ground/c_<cx>_<cz>.png"
 *   so the runtime can drape the ortho layer under the roads / plots.
 *
 * The atlas resolution defaults to 512 px for a 250 m chunk (0.49 m/px).
 * Use --size=1024 for a sharper layer on high quality machines.
 *
 * Usage: npm run bake:ground
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPNG, readPPM, writePNGIndexed, webSafePalette, nearestPaletteIndex } from './imageio.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const IMAGERY_DIR = resolve(ROOT, 'data_raw', 'imagery');
const WORLD_DIR = resolve(ROOT, 'public', 'world');
const CHUNK_DIR = resolve(WORLD_DIR, 'chunks');
const GROUND_DIR = resolve(WORLD_DIR, 'ground');

const CS = 250; // chunk size in meters (must match src/world/ChunkManager.ts)
const ORIGIN_LAT = 26.2236;
const ORIGIN_LON = 81.2403;
const EARTH_R = 6378137;
const DEG = Math.PI / 180;
const M_PER_DEG_LAT = EARTH_R * DEG;
const M_PER_DEG_LON = EARTH_R * DEG * Math.cos(ORIGIN_LAT * DEG);

const sizeArg = process.argv.find((a) => a.startsWith('--size='));
const ATLAS_SIZE = sizeArg ? parseInt(sizeArg.split('=')[1], 10) : 512;

function project(lat, lon) {
  return [(lon - ORIGIN_LON) * M_PER_DEG_LON, -(lat - ORIGIN_LAT) * M_PER_DEG_LAT];
}
function unproject(x, z) {
  return { lat: ORIGIN_LAT - z / M_PER_DEG_LAT, lon: ORIGIN_LON + x / M_PER_DEG_LON };
}

/** Load every available ortho source into a flat list of geo-tagged images. */
async function loadSources() {
  const sources = [];
  if (!existsSync(IMAGERY_DIR)) return sources;

  const orthoMeta = resolve(IMAGERY_DIR, 'ortho.json');
  const orthoImg = resolve(IMAGERY_DIR, 'ortho.png');
  if (existsSync(orthoImg) && existsSync(orthoMeta)) {
    const meta = JSON.parse(await readFile(orthoMeta, 'utf8'));
    const img = orthoImg.endsWith('.ppm') ? readPPM(orthoImg) : readPNG(orthoImg);
    sources.push({ ...meta, ...img });
  }

  const tilesDir = resolve(IMAGERY_DIR, 'tiles');
  if (existsSync(tilesDir)) {
    const indexPath = resolve(tilesDir, 'index.json');
    if (existsSync(indexPath)) {
      const index = JSON.parse(await readFile(indexPath, 'utf8'));
      for (const entry of index) {
        const file = resolve(tilesDir, entry.file);
        if (!existsSync(file)) continue;
        const img = file.endsWith('.ppm') ? readPPM(file) : readPNG(file);
        sources.push({ ...entry, ...img });
      }
    } else {
      for (const f of await readdir(tilesDir)) {
        if (!/\.(png|ppm)$/i.test(f)) continue;
        const file = resolve(tilesDir, f);
        const img = f.endsWith('.ppm') ? readPPM(file) : readPNG(file);
        // default: assume the tile covers 250 m, anchored on a 0.1 degree grid
        const m = /c_(-?\d+)_(-?\d+)/.exec(f);
        if (!m) continue;
        const cx = parseInt(m[1], 10), cz = parseInt(m[2], 10);
        const a = unproject(cx * CS, cz * CS);
        const b = unproject(cx * CS + CS, cz * CS + CS);
        sources.push({ south: a.lat, west: a.lon, north: b.lat, east: b.lon, ...img });
      }
    }
  }
  return sources;
}

/** Sample the ortho sources at a geographic position; returns [r,g,b] or null. */
function makeSampler(sources) {
  return (lat, lon) => {
    for (const s of sources) {
      if (lat < s.south || lat > s.north || lon < s.west || lon > s.east) continue;
      const fx = (lon - s.west) / Math.max(1e-9, s.east - s.west);
      const fy = (s.north - lat) / Math.max(1e-9, s.north - s.south);
      const x = Math.min(s.width - 1, Math.max(0, Math.floor(fx * s.width)));
      const y = Math.min(s.height - 1, Math.max(0, Math.floor(fy * s.height)));
      const o = (y * s.width + x) * 3;
      return [s.rgb[o], s.rgb[o + 1], s.rgb[o + 2]];
    }
    return null;
  };
}

async function main() {
  const sources = await loadSources();
  if (!sources.length) {
    console.log('No ortho imagery found in data_raw/imagery - skipping ground atlas bake.');
    console.log('Place an ortho.png + ortho.json there to enable the satellite ground layer.');
    return;
  }
  console.log(`Loaded ${sources.length} ortho source(s)`);
  await mkdir(GROUND_DIR, { recursive: true });

  const sample = makeSampler(sources);
  const fullPalette = webSafePalette();
  // the last palette entry is the transparent "no imagery" marker
  const EMPTY = fullPalette.length - 1;
  const palette = fullPalette;
  const colorPalette = fullPalette.slice(0, EMPTY);
  const chunks = await readdir(CHUNK_DIR);
  let written = 0;

  for (const file of chunks) {
    const m = /^c_(-?\d+)_(-?\d+)\.json$/.exec(file);
    if (!m) continue;
    const cx = parseInt(m[1], 10);
    const cz = parseInt(m[2], 10);
    const chunkPath = resolve(CHUNK_DIR, file);

    // geographic corners of the chunk
    const a = unproject(cx * CS, cz * CS);
    const b = unproject(cx * CS + CS, cz * CS + CS);
    const south = Math.min(a.lat, b.lat), north = Math.max(a.lat, b.lat);
    const west = Math.min(a.lon, b.lon), east = Math.max(a.lon, b.lon);

    const idx = Buffer.alloc(ATLAS_SIZE * ATLAS_SIZE);
    let hits = 0;
    for (let y = 0; y < ATLAS_SIZE; y++) {
      const lat = north - ((y + 0.5) / ATLAS_SIZE) * (north - south);
      for (let x = 0; x < ATLAS_SIZE; x++) {
        const lon = west + ((x + 0.5) / ATLAS_SIZE) * (east - west);
        const c = sample(lat, lon);
        if (!c) { idx[y * ATLAS_SIZE + x] = EMPTY; continue; }
        hits++;
        idx[y * ATLAS_SIZE + x] = nearestPaletteIndex(colorPalette, c[0], c[1], c[2]);
      }
    }
    if (hits === 0) continue;

    const outName = `c_${cx}_${cz}.png`;
    const bytes = writePNGIndexed(resolve(GROUND_DIR, outName), ATLAS_SIZE, ATLAS_SIZE, idx, palette);
    console.log(`  ${outName}  ${(bytes / 1024).toFixed(0)} kB  (${((hits / (ATLAS_SIZE * ATLAS_SIZE)) * 100).toFixed(0)}% covered)`);
    written++;

    // link the atlas from the chunk json
    const json = JSON.parse(await readFile(chunkPath, 'utf8'));
    json.ground = `ground/${outName}`;
    json.groundSize = ATLAS_SIZE;
    await writeFile(chunkPath, JSON.stringify(json));
  }

  console.log(`Ground atlas bake complete: ${written} chunk atlas(es) in public/world/ground`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

void join;
