/**
 * dem.mjs
 * Digital elevation model (DEM / DTM) sources for the world baker.
 *
 * Two real-world sources are supported:
 *
 *   1. `srtm`  - NASA SRTM 1-arc-second HGT tiles (30 m posting).
 *                 Tiles are downloaded on demand from the public AWS Terrain
 *                 Tiles mirror and cached in `data_raw/elevation/`.
 *
 *   2. `cop30` - Copernicus GLO-30 / COP30 DEM (30 m, 1 arc-second).
 *                 Distributed as cloud-optimised GeoTIFFs; downloaded on demand
 *                 and decoded in pure Node (no native GDAL required).
 *
 * Both sources expose the same tiny interface:
 *
 *   const dem = await openDem({ provider, bbox });
 *   dem.elev(lat, lon)  -> metres above sea level (or NaN on void)
 *
 * The module degrades gracefully: if no DEM can be obtained the caller can
 * fall back to a flat world instead of failing the bake.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { inflateSync, gunzipSync } from 'node:zlib';

const DEG = Math.PI / 180;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function tileName(lat, lon) {
  const n = lat >= 0 ? `N${String(Math.floor(lat)).padStart(2, '0')}` : `S${String(Math.abs(Math.floor(lat))).padStart(2, '0')}`;
  const e = lon >= 0 ? `E${String(Math.floor(lon)).padStart(3, '0')}` : `W${String(Math.abs(Math.floor(lon))).padStart(3, '0')}`;
  return `${n}${e}`;
}

/** Tiles covering the bbox (with a 1 tile margin). */
export function demTilesFor(bbox) {
  const tiles = [];
  for (let lat = Math.floor(bbox.south) - 1; lat <= Math.floor(bbox.north) + 1; lat++) {
    for (let lon = Math.floor(bbox.west) - 1; lon <= Math.floor(bbox.east) + 1; lon++) {
      tiles.push({ lat, lon, name: tileName(lat, lon) });
    }
  }
  return tiles;
}

async function download(url, dest, label) {
  if (existsSync(dest) && statSync(dest).size > 1024) return dest;
  mkdirSync(dirname(dest), { recursive: true });
  process.stdout.write(`  downloading ${label} ... `);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    process.stdout.write('failed\n');
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(dest, buf);
  process.stdout.write(`${(buf.length / 1048576).toFixed(1)} MB\n`);
  return dest;
}

// ---------------------------------------------------------------------------
// SRTM HGT (30 m)
// ---------------------------------------------------------------------------

const SRTM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/skadi';

class SrtmHgtSource {
  constructor(dir) {
    this.dir = dir;
    this.cache = new Map(); // tile name -> { buf, n }
  }

  static async prepare(bbox, dir) {
    const src = new SrtmHgtSource(dir);
    for (const t of demTilesFor(bbox)) {
      const plain = resolve(dir, `${t.name}.hgt`);
      const gz = resolve(dir, `${t.name}.hgt.gz`);
      const latDir = `${t.lat >= 0 ? 'N' : 'S'}${String(Math.abs(t.lat)).padStart(2, '0')}`;
      const url = `${SRTM_URL}/${latDir}/${t.name}.hgt.gz`;
      try {
        let buf = null;
        if (existsSync(plain) && statSync(plain).size > 1024) {
          // a manually placed, uncompressed HGT tile
          buf = readFileSync(plain);
        } else {
          // the AWS terrain tiles are shipped gzip compressed - the plain .hgt
          // variant does not exist on the bucket any more
          await download(url, gz, `SRTM ${t.name}`);
          const raw = readFileSync(gz);
          buf = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
        }
        src.cache.set(t.name, { buf, n: 3601 });
      } catch (err) {
        process.stdout.write(`  SRTM ${t.name} unavailable (${err.message})\n`);
      }
    }
    return src;
  }

  /** Bilinear sample of a 1-arc-second HGT tile (rows north -> south). */
  elev(lat, lon) {
    const name = tileName(Math.floor(lat), Math.floor(lon));
    const tile = this.cache.get(name);
    if (!tile) return NaN;
    const { buf, n } = tile;
    const row = (Math.floor(lat) + 1 - lat) * (n - 1);
    const col = (lon - Math.floor(lon)) * (n - 1);
    const r0 = Math.max(0, Math.min(n - 2, Math.floor(row)));
    const c0 = Math.max(0, Math.min(n - 2, Math.floor(col)));
    const fr = row - r0;
    const fc = col - c0;
    const at = (r, c) => {
      const v = buf.readInt16BE((r * n + c) * 2);
      return v === -32768 ? NaN : v;
    };
    const a = at(r0, c0), b = at(r0, c0 + 1), cc = at(r0 + 1, c0), d = at(r0 + 1, c0 + 1);
    const vals = [a, b, cc, d].filter((v) => Number.isFinite(v));
    if (!vals.length) return NaN;
    const A = Number.isFinite(a) ? a : (b + cc) / 2;
    const B = Number.isFinite(b) ? b : (a + d) / 2;
    const C = Number.isFinite(cc) ? cc : (a + d) / 2;
    const D = Number.isFinite(d) ? d : (b + cc) / 2;
    return A * (1 - fr) * (1 - fc) + B * (1 - fr) * fc + C * fr * (1 - fc) + D * fr * fc;
  }
}

// ---------------------------------------------------------------------------
// Minimal GeoTIFF reader (tiled / striped, Deflate or uncompressed)
// ---------------------------------------------------------------------------

const TIFF_TYPES = {
  1: { size: 1, get: (b, o) => b.readUInt8(o) },
  2: { size: 1, get: (b, o) => b.readUInt8(o) },
  3: { size: 2, get: (b, o) => b.readUInt16LE(o) },
  4: { size: 4, get: (b, o) => b.readUInt32LE(o) },
  5: { size: 8, get: (b, o) => b.readUInt32LE(o) + b.readUInt32LE(o + 4) * 2 ** 32 },
  6: { size: 1, get: (b, o) => b.readInt8(o) },
  7: { size: 1, get: (b, o) => b.readUInt8(o) },
  8: { size: 2, get: (b, o) => b.readInt16LE(o) },
  9: { size: 4, get: (b, o) => b.readInt32LE(o) },
  10: { size: 8, get: (b, o) => Number(b.readBigInt64LE(o)) },
  11: { size: 4, get: (b, o) => b.readFloatLE(o) },
  12: { size: 8, get: (b, o) => b.readDoubleLE(o) },
};

function parseTiff(buf) {
  const bom = buf.readUInt16LE(0);
  const little = bom === 0x4949;
  if (!little && bom !== 0x4d4d) throw new Error('not a TIFF file');
  const u16 = (o) => (little ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o) => (little ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const magic = u16(2);
  if (magic !== 42) throw new Error('unsupported TIFF version');

  const ifdOffset = u32(4);
  const entries = new Map();
  const count = u16(ifdOffset);
  for (let i = 0; i < count; i++) {
    const eo = ifdOffset + 2 + i * 12;
    const tag = u16(eo);
    const type = u16(eo + 2);
    const num = u32(eo + 4);
    const t = TIFF_TYPES[type];
    if (!t) continue;
    const total = t.size * num;
    let dataOffset = eo + 8;
    if (total > 4) {
      dataOffset = u32(eo + 8);
    }
    const values = [];
    for (let k = 0; k < num; k++) values.push(t.get(buf, dataOffset + k * t.size));
    entries.set(tag, values);
  }

  const first = (tag, fallback = undefined) => (entries.has(tag) ? entries.get(tag)[0] : fallback);
  const all = (tag) => entries.get(tag) || [];

  const width = first(256);
  const height = first(257);
  const bitsPerSample = first(258, 16);
  const compression = first(259, 1);
  const samplesPerPixel = first(277, 1);
  const tileWidth = first(322);
  const tileLength = first(323);
  const stripOffsets = all(273);
  const stripByteCounts = all(279);
  const rowsPerStrip = first(278, height);
  const tileOffsets = all(324);
  const tileByteCounts = all(325);
  const predictor = first(317, 1);
  const sampleFormat = first(339, 1);
  const planar = first(284, 1);

  const geoScale = all(33550);
  const geoTie = all(33922);
  const geoMatrix = all(34264);

  return {
    width, height, bitsPerSample, compression, samplesPerPixel, tileWidth, tileLength,
    stripOffsets, stripByteCounts, rowsPerStrip, tileOffsets, tileByteCounts,
    predictor, sampleFormat, planar, geoScale, geoTie, geoMatrix,
  };
}

/** Decode a parsed TIFF into a Float32Array of elevations (row 0 = north). */
function decodeTiffElevation(buf) {
  const t = parseTiff(buf);
  const { width, height } = t;
  const out = new Float32Array(width * height);
  const bytesPerSample = t.bitsPerSample / 8;
  const planar = t.planar === 2 ? t.samplesPerPixel : 1;

  const sampleValue = (off) => {
    switch (t.bitsPerSample) {
      case 16:
        return t.sampleFormat === 2 ? buf.readInt16LE(off) : buf.readUInt16LE(off);
      case 32:
        return t.sampleFormat === 3 ? buf.readFloatLE(off) : t.sampleFormat === 2 ? buf.readInt32LE(off) : buf.readUInt32LE(off);
      case 8:
        return buf.readUInt8(off);
      default:
        throw new Error(`unsupported BitsPerSample ${t.bitsPerSample}`);
    }
  };

  const blocks = t.tileOffsets.length
    ? { offs: t.tileOffsets, counts: t.tileByteCounts, bw: t.tileWidth, bh: t.tileLength, tiled: true }
    : { offs: t.stripOffsets, counts: t.stripByteCounts, bw: width, bh: t.rowsPerStrip, tiled: false };

  for (let b = 0; b < blocks.offs.length; b++) {
    const raw = buf.subarray(blocks.offs[b], blocks.offs[b] + (blocks.counts[b] || 0));
    let data = raw;
    if (t.compression === 8 || t.compression === 32946) data = inflateSync(raw);
    else if (t.compression !== 1) throw new Error(`unsupported TIFF compression ${t.compression}`);

    const bw = blocks.bw;
    const bh = blocks.bh;
    const bx = blocks.tiled ? (b % Math.ceil(width / bw)) * bw : 0;
    const by = blocks.tiled ? Math.floor(b / Math.ceil(width / bw)) * bh : b * bh;

    const stride = bw * planar * bytesPerSample;
    for (let y = 0; y < bh; y++) {
      const rowOff = y * stride;
      if (rowOff + stride > data.length) break;
      // horizontal differencing predictor (2) for integer samples
      if (t.predictor === 2) {
        if (t.bitsPerSample === 16) {
          for (let x = 1; x < bw; x++) {
            const p = rowOff + x * planar * 2;
            data.writeUInt16LE((data.readUInt16LE(p) + data.readUInt16LE(p - planar * 2)) & 0xffff, p);
          }
        } else if (t.bitsPerSample === 8) {
          for (let x = 1; x < bw; x++) {
            const p = rowOff + x * planar;
            data[p] = (data[p] + data[p - planar]) & 0xff;
          }
        }
      }
      for (let x = 0; x < bw; x++) {
        const gx = bx + x;
        const gy = by + y;
        if (gx >= width || gy >= height) continue;
        const plane = planar === 2 ? 0 : 0;
        const off = rowOff + (x * planar + plane) * bytesPerSample;
        if (off + bytesPerSample > data.length) continue;
        out[gy * width + gx] = sampleValue(off);
      }
    }
  }
  return { data: out, width, height, t };
}

// ---------------------------------------------------------------------------
// Copernicus COP30
// ---------------------------------------------------------------------------

const COP30_BASE = process.env.COPERNICUS_DEM_BASE
  || 'https://copernicus-dem-30m.s3.amazonaws.com';

class Cop30Source {
  constructor(dir) {
    this.dir = dir;
    this.cache = new Map();
  }

  static async prepare(bbox, dir) {
    const src = new Cop30Source(dir);
    for (const tile of demTilesFor(bbox)) {
      const latName = tile.lat >= 0 ? `N${String(tile.lat).padStart(2, '0')}` : `S${String(Math.abs(tile.lat)).padStart(2, '0')}`;
      const lonName = tile.lon >= 0 ? `E${String(tile.lon).padStart(3, '0')}` : `W${String(Math.abs(tile.lon)).padStart(3, '0')}`;
      const stem = `Copernicus_DSM_COG_10_${latName}_00_${lonName}_00_DEM`;
      const dest = resolve(dir, `${stem}.tif`);
      const url = `${COP30_BASE}/${stem}/${stem}.tif`;
      try {
        await download(url, dest, `COP30 ${stem}`);
        const decoded = decodeTiffElevation(readFileSync(dest));
        src.cache.set(tile.name, decoded);
      } catch (err) {
        process.stdout.write(`  COP30 ${stem} unavailable (${err.message})\n`);
      }
    }
    return src;
  }

  elev(lat, lon) {
    const name = tileName(Math.floor(lat), Math.floor(lon));
    const dec = this.cache.get(name);
    if (!dec) return NaN;
    const { data, width, height, t } = dec;
    // geotransform from the tiepoint + pixel scale (GeoTIFF convention)
    let geoX, geoY, pxX, pxY;
    if (t.geoMatrix.length >= 16) {
      geoX = t.geoMatrix[3]; geoY = t.geoMatrix[4];
      pxX = t.geoMatrix[0]; pxY = t.geoMatrix[5];
    } else if (t.geoTie.length >= 6) {
      geoX = t.geoTie[3]; geoY = t.geoTie[4];
      pxX = t.geoScale[0] || 1; pxY = t.geoScale[1] || 1;
    } else {
      return NaN;
    }
    const fx = (lon - geoX) / pxX;
    const fy = (geoY - lat) / pxY; // row 0 is the north edge
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const fr = fx - x0, fc = fy - y0;
    const at = (x, y) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return NaN;
      const v = data[y * width + x];
      return Number.isFinite(v) && v > -1000 ? v : NaN;
    };
    const a = at(x0, y0), b = at(x0 + 1, y0), cc = at(x0, y0 + 1), d = at(x0 + 1, y0 + 1);
    const vals = [a, b, cc, d].filter((v) => Number.isFinite(v));
    if (!vals.length) return NaN;
    const A = Number.isFinite(a) ? a : (b + cc) / 2;
    const B = Number.isFinite(b) ? b : (a + d) / 2;
    const C = Number.isFinite(cc) ? cc : (a + d) / 2;
    const D = Number.isFinite(d) ? d : (b + cc) / 2;
    return A * (1 - fr) * (1 - fc) + B * (1 - fr) * fc + C * fr * (1 - fc) + D * fr * fc;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Open a DEM source for the given bbox.
 * Returns null when no DEM could be obtained (caller should fall back to flat).
 */
export async function openDem({ provider = 'srtm', bbox, dir }) {
  if (provider === 'cop30') {
    const src = await Cop30Source.prepare(bbox, dir);
    if (src.cache.size) return src;
    process.stdout.write('  no COP30 tiles available, falling back to SRTM\n');
  }
  const src = await SrtmHgtSource.prepare(bbox, dir);
  if (src.cache.size) return src;
  return null;
}

/**
 * Build a bilinear DEM sampler over a bbox from any source, with void filling.
 * Used by the baker to snap DEM samples onto the chunk vertex grid.
 */
export function makeElevSampler(source, originElev) {
  const fallback = originElev ?? 0;
  return function sample(lat, lon) {
    if (!source) return 0;
    const v = source.elev(lat, lon);
    if (!Number.isFinite(v)) return 0;
    return v - fallback;
  };
}

export { DEG };
