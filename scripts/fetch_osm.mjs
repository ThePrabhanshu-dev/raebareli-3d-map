#!/usr/bin/env node
/**
 * fetch_osm.mjs
 * Downloads real OpenStreetMap data for Raebareli, Uttar Pradesh (UP-33) from the
 * Overpass API over the full bounding box, using 2x2 tiled queries. If a tile
 * times out or fails it is retried on fallback mirrors and then split into 4
 * sub-tiles. All elements are de-duplicated by OSM type + id and written to
 * data_raw/raebareli.osm.json (gitignored).
 *
 * Data (c) OpenStreetMap contributors, licensed under ODbL.
 */
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OUT_FILE = resolve(ROOT, 'data_raw', 'raebareli.osm.json');

// Full Raebareli bounding box requested for the 1:1 world.
const BBOX = { south: 26.185, west: 81.195, north: 26.265, east: 81.295 };

// Primary endpoint first, then mirrors (kumi.systems, mail.ru). overpass-api.de
// can answer 406 to some networks; the script falls through to the next one.
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const USER_AGENT = 'UP33-Raebareli3D/1.0 (open-world browser game; OSM data bake)';

/** Build the Overpass QL query for one tile (S,W,N,E). */
function buildQuery(s, w, n, e) {
  const bb = `(${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)})`;
  const named = (key, val) => `node["name"]["${key}"${val ? `="${val}"` : ''}]${bb};`;
  return `[out:json][timeout:90];
(
  way["highway"]${bb};
  way["building"]${bb};
  relation["building"]${bb};
  way["waterway"]${bb};
  way["natural"="water"]${bb};
  relation["natural"="water"]${bb};
  way["railway"="rail"]${bb};
  way["leisure"~"^(park|garden)$"]${bb};
  way["landuse"~"^(grass|forest)$"]${bb};
  way["natural"="wood"]${bb};
  ${named('amenity')}
  ${named('shop')}
  ${named('railway')}
  ${named('tourism')}
  ${named('historic')}
  ${named('healthcare')}
  ${named('place')}
  node["name"]["highway"="bus_stop"]${bb};
);
out body;
>;
out skel qt;`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function queryOverpass(query, label) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    for (let i = 0; i < ENDPOINTS.length; i++) {
      const url = ENDPOINTS[i];
      const host = new URL(url).host;
      const t0 = Date.now();
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 120_000);
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            Accept: 'application/json',
            'User-Agent': USER_AGENT,
          },
          body: 'data=' + encodeURIComponent(query),
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        const text = await res.text();
        if (!res.ok) {
          lastErr = new Error(`HTTP ${res.status} from ${host}`);
          console.warn(`  [${label}] ${host} -> HTTP ${res.status}, trying next endpoint`);
          continue;
        }
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          lastErr = new Error(`Invalid JSON from ${host}`);
          continue;
        }
        if (json.remark && /runtime error|timed out/i.test(json.remark)) {
          lastErr = new Error(`Overpass remark: ${json.remark}`);
          console.warn(`  [${label}] ${host} -> ${json.remark}`);
          continue;
        }
        const els = json.elements || [];
        console.log(`  [${label}] OK ${host} ${els.length} elements in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
        return els;
      } catch (err) {
        lastErr = err;
        console.warn(`  [${label}] ${host} failed: ${err.message}`);
      }
    }
    await sleep(2500);
  }
  throw lastErr || new Error('Overpass query failed');
}

/** Fetch one tile, splitting into 4 sub-tiles when it keeps failing. */
async function fetchTile(s, w, n, e, label, depth = 0) {
  try {
    return await queryOverpass(buildQuery(s, w, n, e), label);
  } catch (err) {
    if (depth >= 2) throw err;
    console.warn(`  [${label}] tile failed (${err.message}); splitting into 4 sub-tiles`);
    const midLat = (s + n) / 2;
    const midLon = (w + e) / 2;
    const parts = [
      [s, w, midLat, midLon, 'SW'],
      [s, midLon, midLat, e, 'SE'],
      [midLat, w, n, midLon, 'NW'],
      [midLat, midLon, n, e, 'NE'],
    ];
    const out = [];
    for (const [ps, pw, pn, pe, tag] of parts) {
      out.push(...(await fetchTile(ps, pw, pn, pe, `${label}.${tag}`, depth + 1)));
    }
    return out;
  }
}

async function main() {
  const midLat = +((BBOX.south + BBOX.north) / 2).toFixed(6);
  const midLon = +((BBOX.west + BBOX.east) / 2).toFixed(6);
  const tiles = [
    ['SW', BBOX.south, BBOX.west, midLat, midLon],
    ['SE', BBOX.south, midLon, midLat, BBOX.east],
    ['NW', midLat, BBOX.west, BBOX.north, midLon],
    ['NE', midLat, midLon, BBOX.north, BBOX.east],
  ];

  console.log('Fetching Raebareli OSM data (2x2 tiles) ...');
  const elements = new Map(); // "type/id" -> element
  const timestamps = new Set();

  for (const [label, s, w, n, e] of tiles) {
    const els = await fetchTile(s, w, n, e, label);
    for (const el of els) {
      if (el.type === 'node' && el.lat === undefined) continue; // skeleton node without coords
      elements.set(`${el.type}/${el.id}`, el);
    }
    // gentle pause between tiles to respect the public Overpass rate limits
    await sleep(1200);
  }

  const all = [...elements.values()];
  const counts = {};
  for (const el of all) counts[el.type] = (counts[el.type] || 0) + 1;
  const tagged = all.filter((el) => el.tags && Object.keys(el.tags).length > 0).length;

  const out = {
    generator: 'UP-33 Raebareli 1:1 fetch_osm.mjs',
    source: 'OpenStreetMap via Overpass API',
    license: 'ODbL - (c) OpenStreetMap contributors',
    fetchedAt: new Date().toISOString(),
    bbox: BBOX,
    counts: { ...counts, tagged, total: all.length },
    elements: all,
  };
  await mkdir(dirname(OUT_FILE), { recursive: true });
  await writeFile(OUT_FILE, JSON.stringify(out));
  const size = (await stat(OUT_FILE)).size;
  console.log(`Saved ${all.length} unique elements (${tagged} tagged) -> ${OUT_FILE}`);
  console.log(`  nodes: ${counts.node || 0}, ways: ${counts.way || 0}, relations: ${counts.relation || 0}`);
  console.log(`  raw size: ${(size / 1048576).toFixed(2)} MB`);
  if (all.length < 500) {
    console.error('Too few OSM elements returned - aborting.');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('fetch_osm failed:', err);
  process.exit(1);
});
