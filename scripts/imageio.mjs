/**
 * imageio.mjs
 * Minimal dependency-free image helpers for the world baker.
 *
 * Supports:
 *   - writing 8-bit RGB PNG files (zlib deflate, filter type 0)
 *   - reading 8-bit RGB / RGBA / grayscale PNG files (non-interlaced)
 *   - reading binary PPM / PGM files
 *
 * The baker uses these to mosaic orthorectified ground imagery into per-chunk
 * ground atlases without pulling in a native image dependency.
 */
import { deflateSync, inflateSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** Encode raw RGB pixels (width*height*3) as a PNG file. */
export function writePNG(path, width, height, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0; // filter: none
    rgb.copy ? rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3)
      : Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(raw, y * (width * 3 + 1) + 1);
  }

  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  writeFileSync(path, png);
  return png.length;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Write an indexed-colour (PNG colour type 3) file.
 * Photographic ortho imagery compresses far better as 8-bit indexed PNG than
 * as truecolour, which keeps the ground atlas inside the loading budget.
 */
export function writePNGIndexed(path, width, height, indices, palette) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // indexed colour
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const plte = Buffer.alloc(palette.length * 3);
  for (let i = 0; i < palette.length; i++) {
    plte[i * 3] = palette[i][0];
    plte[i * 3 + 1] = palette[i][1];
    plte[i * 3 + 2] = palette[i][2];
  }

  // The last palette entry is reserved as the "no imagery" marker and is
  // written as fully transparent, so uncovered parts of the atlas simply
  // show the procedural ground underneath.
  const trns = Buffer.alloc(palette.length, 255);
  trns[palette.length - 1] = 0;

  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0;
    indices.copy(raw, y * (width + 1) + 1, y * width, (y + 1) * width);
  }

  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('PLTE', plte),
    chunk('tRNS', trns),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  writeFileSync(path, png);
  return png.length;
}

/** 6x6x6 web-safe palette used for the ortho atlas. */
export function webSafePalette() {
  const pal = [];
  const levels = [0, 51, 102, 153, 204, 255];
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) pal.push([levels[r], levels[g], levels[b]]);
    }
  }
  return pal;
}

/** Nearest-palette index for an RGB triple. */
export function nearestPaletteIndex(pal, r, g, b) {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < pal.length; i++) {
    const p = pal[i];
    const dr = r - p[0], dg = g - p[1], db = b - p[2];
    const d = dr * dr + dg * dg + db * db;
    if (d < bestD) { bestD = d; best = i; }
    if (d === 0) break;
  }
  return best;
}

/** Decode a PNG file into { width, height, rgb: Buffer }. */
export function readPNG(path) {
  const buf = readFileSync(path);
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error(`not a PNG: ${path}`);
  let off = 8;
  let width = 0, height = 0, depth = 0, color = 0, interlace = 0;
  const idat = [];
  let palette = null;
  let trns = null;

  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      color = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') palette = Buffer.from(data);
    else if (type === 'tRNS') trns = Buffer.from(data);
    else if (type === 'IDAT') idat.push(Buffer.from(data));
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (depth !== 8) throw new Error(`unsupported PNG bit depth ${depth} in ${path}`);
  if (interlace !== 0) throw new Error(`interlaced PNG not supported: ${path}`);

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
  const inflated = inflateSync(Buffer.concat(idat));
  const bpp = channels;
  const stride = width * bpp;
  const pixels = Buffer.alloc(stride * height);

  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[pos++];
    const line = inflated.subarray(pos, pos + stride);
    pos += stride;
    const cur = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      switch (filter) {
        case 0: break;
        case 1: v = v + a; break;
        case 2: v = v + b; break;
        case 3: v = v + ((a + b) >> 1); break;
        case 4: v = v + paeth(a, b, c); break;
        default: throw new Error(`unknown PNG filter ${filter}`);
      }
      cur[x] = v & 0xff;
    }
  }

  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    let r, g, b;
    if (color === 0) { r = g = b = pixels[i]; }
    else if (color === 4) { r = g = b = pixels[i * 2]; }
    else if (color === 2) { r = pixels[i * 3]; g = pixels[i * 3 + 1]; b = pixels[i * 3 + 2]; }
    else if (color === 6) { r = pixels[i * 4]; g = pixels[i * 4 + 1]; b = pixels[i * 4 + 2]; }
    else if (color === 3) {
      const idx = pixels[i] * 3;
      r = palette[idx]; g = palette[idx + 1]; b = palette[idx + 2];
    } else throw new Error(`unsupported PNG colour type ${color}`);
    rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
  }
  return { width, height, rgb };
}

/** Read a binary PPM (P6) or PGM (P5) file. */
export function readPPM(path) {
  const buf = readFileSync(path);
  let off = 0;
  const tokens = [];
  while (tokens.length < 4) {
    while (off < buf.length && /\s/.test(String.fromCharCode(buf[off]))) off++;
    if (buf[off] === 35) { while (off < buf.length && buf[off] !== 10) off++; continue; }
    let t = '';
    while (off < buf.length && !/\s/.test(String.fromCharCode(buf[off]))) t += String.fromCharCode(buf[off++]);
    tokens.push(t);
  }
  off++; // single whitespace after the header
  const width = parseInt(tokens[1], 10);
  const height = parseInt(tokens[2], 10);
  const isGray = tokens[0] === 'P5';
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    if (isGray) {
      const v = buf[off + i];
      rgb[i * 3] = v; rgb[i * 3 + 1] = v; rgb[i * 3 + 2] = v;
    } else {
      rgb[i * 3] = buf[off + i * 3];
      rgb[i * 3 + 1] = buf[off + i * 3 + 1];
      rgb[i * 3 + 2] = buf[off + i * 3 + 2];
    }
  }
  return { width, height, rgb };
}
