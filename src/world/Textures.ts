/**
 * Textures.ts
 * 100% procedural HTML5-canvas PBR textures (diffuse + roughness + bump) and
 * the shared material set used by every world builder. No image files are
 * loaded at runtime.
 */
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Tiny helpers
// ---------------------------------------------------------------------------
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  if (!g) throw new Error('2D canvas not available');
  return [c, g];
}

function tex(canvas: HTMLCanvasElement, srgb: boolean, repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeatX, repeatY);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** Grayscale copy of a canvas (used for roughness / bump maps). */
function grayCanvas(src: HTMLCanvasElement, lo: number, hi: number, contrastSeed = 3): HTMLCanvasElement {
  const [c, g] = makeCanvas(src.width, src.height);
  g.drawImage(src, 0, 0);
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  const r = prng(contrastSeed);
  for (let i = 0; i < d.length; i += 4) {
    const lum = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) / 255;
    // normalise around mid-grey and squeeze into [lo, hi]
    const v = Math.max(0, Math.min(1, 0.5 + (lum - 0.45) * 1.15 + (r() - 0.5) * 0.08));
    const out = Math.round(255 * (lo + (hi - lo) * v));
    d[i] = d[i + 1] = d[i + 2] = out;
  }
  g.putImageData(img, 0, 0);
  return c;
}

const FONT_DEVA = "'Noto Sans Devanagari','Nirmala UI','Mangal','Kohinoor Devanagari','Arial Unicode MS',sans-serif";
const FONT_UI = "Impact,'Arial Black','Noto Sans',Arial,sans-serif";

// ---------------------------------------------------------------------------
// Individual texture painters
// ---------------------------------------------------------------------------
function asphaltCanvas(): HTMLCanvasElement {
  const [c, g] = makeCanvas(256, 512);
  const r = prng(11);
  g.fillStyle = '#303236';
  g.fillRect(0, 0, 256, 512);
  // aggregate speckle
  for (let i = 0; i < 11000; i++) {
    const v = (44 + r() * 52) | 0;
    g.fillStyle = `rgba(${v},${v + 2},${v + 6},${0.22 + r() * 0.35})`;
    g.fillRect(r() * 256, r() * 512, 1 + r() * 1.8, 1 + r() * 1.8);
  }
  // darker wheel tracks
  for (const cx of [68, 188]) {
    const grad = g.createLinearGradient(cx - 26, 0, cx + 26, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.5, 'rgba(0,0,0,0.20)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(cx - 26, 0, 52, 512);
  }
  // tar patches
  for (let i = 0; i < 7; i++) {
    g.fillStyle = `rgba(18,18,20,${0.18 + r() * 0.2})`;
    g.beginPath();
    g.ellipse(r() * 256, r() * 512, 10 + r() * 30, 6 + r() * 16, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  // cracks
  g.strokeStyle = 'rgba(12,12,14,0.55)';
  for (let i = 0; i < 5; i++) {
    g.lineWidth = 1 + r();
    g.beginPath();
    let x = r() * 256, y = r() * 512;
    g.moveTo(x, y);
    for (let k = 0; k < 6; k++) {
      x += (r() - 0.5) * 30;
      y += 10 + r() * 30;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  // worn road paint helper
  const paint = (x: number, y: number, w: number, h: number, color: string) => {
    g.fillStyle = color;
    const chunks = Math.max(1, Math.floor(h / 22));
    for (let k = 0; k < chunks; k++) {
      if (r() < 0.13) continue; // worn gap
      g.globalAlpha = 0.62 + r() * 0.3;
      g.fillRect(x, y + (h / chunks) * k, w, h / chunks - 1);
    }
    g.globalAlpha = 1;
  };
  // edge lines (solid, slightly worn)
  paint(9, 0, 7, 512, '#d9d7cc');
  paint(240, 0, 7, 512, '#d9d7cc');
  // centre dashed line (one 3m dash per 8m tile)
  paint(121, 36, 13, 208, '#e8e4d2');
  return c;
}

function concreteCanvas(): HTMLCanvasElement {
  const [c, g] = makeCanvas(256, 256);
  const r = prng(23);
  g.fillStyle = '#b7b3a8';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 6500; i++) {
    const v = (150 + r() * 70) | 0;
    g.fillStyle = `rgba(${v},${v - 3},${v - 10},${0.25 + r() * 0.3})`;
    g.fillRect(r() * 256, r() * 256, 1 + r() * 2, 1 + r() * 2);
  }
  // stains
  for (let i = 0; i < 10; i++) {
    g.fillStyle = `rgba(70,64,55,${0.05 + r() * 0.09})`;
    g.beginPath();
    g.ellipse(r() * 256, r() * 256, 14 + r() * 34, 8 + r() * 22, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  // slab joints
  g.strokeStyle = 'rgba(70,66,60,0.75)';
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(0, 1.5); g.lineTo(256, 1.5);
  g.moveTo(1.5, 0); g.lineTo(1.5, 256);
  g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.18)';
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(0, 4); g.lineTo(256, 4);
  g.moveTo(4, 0); g.lineTo(4, 256);
  g.stroke();
  return c;
}

/** Weathered UP terracotta-brick + lime stucco (neutral light so vertex colours tint it). */
function stuccoCanvas(): HTMLCanvasElement {
  const [c, g] = makeCanvas(256, 256);
  const r = prng(37);
  g.fillStyle = '#ece7dc';
  g.fillRect(0, 0, 256, 256);
  // plaster mottling
  for (let i = 0; i < 2600; i++) {
    const v = (205 + r() * 50) | 0;
    g.fillStyle = `rgba(${v},${v - 4},${v - 12},${0.16 + r() * 0.2})`;
    g.beginPath();
    g.ellipse(r() * 256, r() * 256, 4 + r() * 20, 3 + r() * 12, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  // rain streaks
  for (let i = 0; i < 26; i++) {
    const x = r() * 256, y = r() * 140, len = 30 + r() * 110;
    const grad = g.createLinearGradient(0, y, 0, y + len);
    grad.addColorStop(0, 'rgba(88,74,58,0.20)');
    grad.addColorStop(1, 'rgba(88,74,58,0)');
    g.fillStyle = grad;
    g.fillRect(x, y, 2 + r() * 7, len);
  }
  // exposed terracotta brick patches (where plaster fell off) — subtle, irregular shapes
  const brick = (px: number, py: number, bw: number, bh: number) => {
    g.fillStyle = '#b06a52';
    g.fillRect(px, py, bw, bh);
    g.fillStyle = 'rgba(255,215,185,0.14)';
    g.fillRect(px, py, bw, 2);
    g.fillStyle = 'rgba(70,35,22,0.18)';
    g.fillRect(px, py + bh - 2, bw, 2);
  };
  const patches: [number, number, number, number][] = [
    [26, 186, 64, 44], [176, 40, 52, 32],
  ];
  for (const [px, py, pw, ph] of patches) {
    g.save();
    g.globalAlpha = 0.62;
    g.beginPath();
    g.ellipse(px + pw / 2, py + ph / 2, pw / 2, ph / 2, 0.25, 0, Math.PI * 2);
    g.ellipse(px + pw * 0.72, py + ph * 0.66, pw * 0.3, ph * 0.34, -0.3, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = '#d8bfae';
    g.fillRect(px - 10, py - 10, pw + 40, ph + 40);
    const bh = 9, bw = 22;
    for (let row = 0; row * bh < ph + bh; row++) {
      for (let col = -1; col * bw < pw + bw; col++) {
        const off = row % 2 ? bw / 2 : 0;
        brick(px + col * bw + off + 1, py + row * bh + 1, bw - 2, bh - 2);
      }
    }
    g.restore();
  }
  // hairline cracks
  g.strokeStyle = 'rgba(95,80,64,0.34)';
  g.lineWidth = 1.2;
  for (let i = 0; i < 6; i++) {
    let x = r() * 256, y = r() * 256;
    g.beginPath();
    g.moveTo(x, y);
    for (let k = 0; k < 5; k++) { x += (r() - 0.5) * 26; y += 8 + r() * 22; g.lineTo(x, y); }
    g.stroke();
  }
  // plinth band at the bottom of the tile (darker, damp)
  const grad = g.createLinearGradient(0, 214, 0, 256);
  grad.addColorStop(0, 'rgba(60,50,40,0)');
  grad.addColorStop(1, 'rgba(60,50,40,0.38)');
  g.fillStyle = grad;
  g.fillRect(0, 214, 256, 42);
  return c;
}

function roofCanvas(): HTMLCanvasElement {
  const [c, g] = makeCanvas(256, 256);
  const r = prng(51);
  g.fillStyle = '#8d867c';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 5000; i++) {
    const v = (110 + r() * 70) | 0;
    g.fillStyle = `rgba(${v},${v - 4},${v - 10},${0.25 + r() * 0.3})`;
    g.fillRect(r() * 256, r() * 256, 1 + r() * 2.4, 1 + r() * 2.4);
  }
  for (let i = 0; i < 12; i++) {
    g.strokeStyle = `rgba(40,36,32,${0.2 + r() * 0.3})`;
    g.lineWidth = 1 + r() * 2;
    let x = r() * 256, y = r() * 256;
    g.beginPath();
    g.moveTo(x, y);
    for (let k = 0; k < 5; k++) { x += (r() - 0.5) * 60; y += (r() - 0.5) * 50; g.lineTo(x, y); }
    g.stroke();
  }
  for (let i = 0; i < 8; i++) {
    g.fillStyle = `rgba(60,95,55,${0.10 + r() * 0.16})`;
    g.beginPath();
    g.ellipse(r() * 256, r() * 256, 8 + r() * 22, 6 + r() * 14, r(), 0, Math.PI * 2);
    g.fill();
  }
  return c;
}

function grassCanvas(): HTMLCanvasElement {
  const [c, g] = makeCanvas(256, 256);
  const r = prng(67);
  g.fillStyle = '#557a38';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 7000; i++) {
    const t = r();
    const col = t < 0.5 ? `rgba(${60 + r() * 30 | 0},${105 + r() * 40 | 0},${40 + r() * 20 | 0},0.5)` : `rgba(${110 + r() * 50 | 0},${125 + r() * 35 | 0},${55 + r() * 25 | 0},0.4)`;
    g.strokeStyle = col;
    g.lineWidth = 1 + r();
    const x = r() * 256, y = r() * 256;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + (r() - 0.5) * 4, y - 3 - r() * 7);
    g.stroke();
  }
  // dry earth patches
  for (let i = 0; i < 9; i++) {
    g.fillStyle = `rgba(128,104,70,${0.12 + r() * 0.16})`;
    g.beginPath();
    g.ellipse(r() * 256, r() * 256, 10 + r() * 26, 8 + r() * 16, r() * 3, 0, Math.PI * 2);
    g.fill();
  }
  return c;
}

function groundCanvas(): HTMLCanvasElement {
  const [c, g] = makeCanvas(256, 256);
  const r = prng(83);
  g.fillStyle = '#5d6a4b';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 6000; i++) {
    const t = r();
    const rr = (70 + t * 60) | 0, gg = (78 + t * 54) | 0, bb = (58 + t * 34) | 0;
    g.fillStyle = `rgba(${rr},${gg},${bb},${0.35 + r() * 0.35})`;
    g.fillRect(r() * 256, r() * 256, 2 + r() * 6, 2 + r() * 6);
  }
  return c;
}

/** Railway ballast with sleepers + two steel rails (u across, v along track). */
function railCanvas(): HTMLCanvasElement {
  const [c, g] = makeCanvas(128, 256);
  const r = prng(97);
  g.fillStyle = '#5a544d';
  g.fillRect(0, 0, 128, 256);
  for (let i = 0; i < 5000; i++) {
    const v = (70 + r() * 70) | 0;
    g.fillStyle = `rgba(${v},${v - 5},${v - 12},${0.3 + r() * 0.4})`;
    g.beginPath();
    g.arc(r() * 128, r() * 256, 1 + r() * 2.4, 0, Math.PI * 2);
    g.fill();
  }
  // sleepers (concrete, horizontal)
  for (let y = 6; y < 256; y += 32) {
    g.fillStyle = '#7d7468';
    g.fillRect(14, y, 100, 12);
    g.fillStyle = 'rgba(255,255,255,0.14)';
    g.fillRect(14, y, 100, 2);
    g.fillStyle = 'rgba(0,0,0,0.3)';
    g.fillRect(14, y + 10, 100, 2);
  }
  // rails
  for (const x of [30, 90]) {
    g.fillStyle = '#2a2a2c';
    g.fillRect(x, 0, 9, 256);
    g.fillStyle = '#aeb3ba';
    g.fillRect(x + 2, 0, 4, 256);
    g.fillStyle = 'rgba(255,255,255,0.55)';
    g.fillRect(x + 3, 0, 1.5, 256);
  }
  return c;
}

// ---------------------------------------------------------------------------
// Facade atlas: 4x4 cells of 128px
//   0..3 windows | 4..9 shop signs | 10..11 corrugated awnings | 12 door | 13 shutter | 14 dark window | 15 stone cladding
// ---------------------------------------------------------------------------
export const ATLAS = {
  WINDOW0: 0,
  WINDOWS: [0, 1, 2, 3] as number[],
  SIGN0: 4,
  SIGNS: [4, 5, 6, 7, 8, 9] as number[],
  AWNING0: 10,
  AWNING1: 11,
  DOOR: 12,
  SHUTTER: 13,
  DARK_WINDOW: 14,
  STONE: 15,
} as const;

export function atlasUV(cell: number): [number, number, number, number] {
  const col = cell % 4;
  const row = Math.floor(cell / 4);
  const u0 = col * 0.25, u1 = u0 + 0.25;
  const v1 = 1 - row * 0.25, v0 = v1 - 0.25;
  return [u0, v0, u1, v1];
}

function fitText(g: CanvasRenderingContext2D, text: string, cx: number, cy: number, maxW: number, size: number, font: string, color: string, stroke?: string): void {
  g.save();
  g.font = `900 ${size}px ${font}`;
  const w = g.measureText(text).width;
  const s = Math.min(1, maxW / Math.max(1, w));
  g.translate(cx, cy);
  g.scale(s, 1);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  if (stroke) {
    g.lineWidth = 5;
    g.strokeStyle = stroke;
    g.strokeText(text, 0, 0);
  }
  g.fillStyle = color;
  g.fillText(text, 0, 0);
  g.restore();
}

function paintWindowCell(g: CanvasRenderingContext2D, x: number, y: number, variant: number): void {
  // outer frame + sill
  g.fillStyle = variant === 1 ? '#8a5a3a' : variant === 2 ? '#9aa0a4' : '#d6d0c4';
  g.fillRect(x + 12, y + 14, 104, 96);
  g.fillStyle = 'rgba(0,0,0,0.25)';
  g.fillRect(x + 8, y + 108, 112, 8);
  g.fillStyle = variant === 1 ? '#6a4228' : '#b8b2a6';
  g.fillRect(x + 8, y + 110, 112, 5);
  // glass
  const gx = x + 22, gy = y + 24, gw = 84, gh = 78;
  const grad = g.createLinearGradient(gx, gy, gx + gw, gy + gh);
  grad.addColorStop(0, '#3a5568');
  grad.addColorStop(0.45, '#17242e');
  grad.addColorStop(1, '#0c141a');
  g.fillStyle = grad;
  g.fillRect(gx, gy, gw, gh);
  // sky reflection
  g.fillStyle = 'rgba(170,205,230,0.22)';
  g.beginPath();
  g.moveTo(gx, gy + 18); g.lineTo(gx + 40, gy); g.lineTo(gx + 62, gy); g.lineTo(gx, gy + 44);
  g.closePath();
  g.fill();
  if (variant === 0) {
    // window grille
    g.fillStyle = 'rgba(30,30,32,0.85)';
    for (let i = 1; i < 4; i++) g.fillRect(gx + (gw / 4) * i - 1.5, gy, 3, gh);
    g.fillRect(gx, gy + gh / 2 - 1.5, gw, 3);
  } else if (variant === 1) {
    // wooden mullion, two panes
    g.fillStyle = '#7a4c2c';
    g.fillRect(gx + gw / 2 - 4, gy, 8, gh);
    g.fillRect(gx, gy + gh * 0.42 - 3, gw, 6);
  } else if (variant === 2) {
    // curtains
    g.fillStyle = 'rgba(214,190,150,0.55)';
    g.fillRect(gx, gy, 22, gh);
    g.fillRect(gx + gw - 22, gy, 22, gh);
    g.fillStyle = 'rgba(0,0,0,0.25)';
    for (let i = 0; i < 4; i++) g.fillRect(gx + 3 + i * 5, gy, 1.5, gh);
  } else {
    // AC unit below the window
    g.fillStyle = '#d9d9d4';
    g.fillRect(x + 38, y + 100, 50, 22);
    g.fillStyle = '#7f8488';
    for (let i = 0; i < 5; i++) g.fillRect(x + 42, y + 104 + i * 4, 42, 2);
  }
}

function paintSignCell(g: CanvasRenderingContext2D, x: number, y: number, cell: number): void {
  type SignDef = { bg: string; border: string; lines: { t: string; c: string; s: number; y: number; deva: boolean }[] };
  const defs: Record<number, SignDef> = {
    4: { bg: '#123a7a', border: '#ffd23f', lines: [{ t: 'UP-33', c: '#ffd23f', s: 40, y: 44, deva: false }, { t: 'रायबरेली', c: '#ffffff', s: 30, y: 90, deva: true }] },
    5: { bg: '#1e6b3c', border: '#ffe28a', lines: [{ t: 'चाय', c: '#fff3c4', s: 52, y: 48, deva: true }, { t: 'CHAI · SNACKS', c: '#ffffff', s: 18, y: 98, deva: false }] },
    6: { bg: '#f2c21a', border: '#b3261e', lines: [{ t: 'पान भंडार', c: '#b3261e', s: 36, y: 46, deva: true }, { t: 'PAN BHANDAR', c: '#3b2408', s: 19, y: 96, deva: false }] },
    7: { bg: '#b3261e', border: '#ffe28a', lines: [{ t: 'जनरल स्टोर', c: '#ffffff', s: 32, y: 46, deva: true }, { t: 'GENERAL STORE', c: '#ffe28a', s: 19, y: 96, deva: false }] },
    8: { bg: '#f4f1e8', border: '#1c5fa8', lines: [{ t: 'होटल', c: '#1c5fa8', s: 46, y: 44, deva: true }, { t: 'HOTEL · LODGE', c: '#b3261e', s: 18, y: 96, deva: false }] },
    9: { bg: '#e8741c', border: '#3b2408', lines: [{ t: 'मेडिकल', c: '#ffffff', s: 44, y: 44, deva: true }, { t: 'MEDICAL STORE', c: '#3b2408', s: 18, y: 96, deva: false }] },
  };
  const d = defs[cell];
  g.fillStyle = d.bg;
  g.fillRect(x, y, 128, 128);
  g.strokeStyle = d.border;
  g.lineWidth = 6;
  g.strokeRect(x + 4, y + 4, 120, 120);
  for (const l of d.lines) {
    fitText(g, l.t, x + 64, y + l.y, 108, l.s, l.deva ? FONT_DEVA : FONT_UI, l.c, 'rgba(0,0,0,0.35)');
  }
}

function facadeCanvases(): { map: HTMLCanvasElement; emissive: HTMLCanvasElement } {
  const [c, g] = makeCanvas(512, 512);
  const [e, eg] = makeCanvas(512, 512);
  eg.fillStyle = '#000';
  eg.fillRect(0, 0, 512, 512);
  const cellXY = (cell: number): [number, number] => [(cell % 4) * 128, Math.floor(cell / 4) * 128];

  // windows 0..3
  for (let i = 0; i < 4; i++) {
    const [x, y] = cellXY(i);
    paintWindowCell(g, x, y, i);
    // warm night glow inside the glass
    const grad = eg.createLinearGradient(x + 22, y + 24, x + 106, y + 102);
    grad.addColorStop(0, 'rgba(255,205,120,0.95)');
    grad.addColorStop(1, 'rgba(255,150,60,0.75)');
    eg.fillStyle = grad;
    eg.fillRect(x + 22, y + 24, 84, 78);
    eg.fillStyle = 'rgba(0,0,0,0.85)';
    if (i === 0) {
      for (let k = 1; k < 4; k++) eg.fillRect(x + 22 + (84 / 4) * k - 1.5, y + 24, 3, 78);
      eg.fillRect(x + 22, y + 24 + 39 - 1.5, 84, 3);
    } else if (i === 1) {
      eg.fillRect(x + 64 - 4, y + 24, 8, 78);
    } else if (i === 2) {
      eg.fillStyle = 'rgba(0,0,0,0.55)';
      eg.fillRect(x + 22, y + 24, 22, 78);
      eg.fillRect(x + 84, y + 24, 22, 78);
    } else {
      eg.fillStyle = 'rgba(0,0,0,0.9)';
      eg.fillRect(x + 38, y + 100, 50, 24);
    }
  }
  // signs 4..9
  for (let cell = 4; cell <= 9; cell++) {
    const [x, y] = cellXY(cell);
    paintSignCell(g, x, y, cell);
    eg.drawImage(c, x, y, 128, 128, x, y, 128, 128);
    eg.fillStyle = 'rgba(0,0,0,0.25)';
    eg.fillRect(x, y, 128, 128);
  }
  // awnings 10, 11: corrugated stripes
  const awn = (cell: number, c1: string, c2: string) => {
    const [x, y] = cellXY(cell);
    for (let i = 0; i < 16; i++) {
      g.fillStyle = i % 2 ? c1 : c2;
      g.fillRect(x + i * 8, y, 8, 128);
    }
    // corrugation shading
    for (let i = 0; i < 32; i++) {
      const grad = g.createLinearGradient(x + i * 4, 0, x + i * 4 + 4, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0.22)');
      grad.addColorStop(0.5, 'rgba(255,255,255,0.22)');
      grad.addColorStop(1, 'rgba(0,0,0,0.22)');
      g.fillStyle = grad;
      g.fillRect(x + i * 4, y, 4, 128);
    }
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.fillRect(x, y + 116, 128, 12);
  };
  awn(ATLAS.AWNING0, '#f3efe2', '#1f8a4c');
  awn(ATLAS.AWNING1, '#f2c21a', '#c0392b');

  // 12 door
  {
    const [x, y] = cellXY(ATLAS.DOOR);
    g.fillStyle = '#6d4526';
    g.fillRect(x, y, 128, 128);
    g.fillStyle = '#4e2f18';
    g.fillRect(x + 12, y + 10, 104, 118);
    g.fillStyle = '#7a5230';
    g.fillRect(x + 20, y + 18, 40, 100);
    g.fillRect(x + 68, y + 18, 40, 100);
    g.fillStyle = '#d9b45a';
    g.beginPath(); g.arc(x + 62, y + 72, 4, 0, Math.PI * 2); g.fill();
  }
  // 13 shutter
  {
    const [x, y] = cellXY(ATLAS.SHUTTER);
    for (let i = 0; i < 16; i++) {
      const v = 130 + (i % 2) * 22;
      g.fillStyle = `rgb(${v},${v},${v + 4})`;
      g.fillRect(x, y + i * 8, 128, 8);
      g.fillStyle = 'rgba(0,0,0,0.28)';
      g.fillRect(x, y + i * 8 + 6, 128, 2);
    }
  }
  // 14 dark window (no glow)
  {
    const [x, y] = cellXY(ATLAS.DARK_WINDOW);
    paintWindowCell(g, x, y, 0);
    g.fillStyle = 'rgba(8,12,16,0.55)';
    g.fillRect(x + 12, y + 14, 104, 96);
  }
  // 15 stone cladding
  {
    const [x, y] = cellXY(ATLAS.STONE);
    const r = prng(131);
    g.fillStyle = '#9b9084';
    g.fillRect(x, y, 128, 128);
    for (let row = 0; row < 8; row++) {
      for (let col = -1; col < 5; col++) {
        const off = row % 2 ? 16 : 0;
        const v = 130 + r() * 50;
        g.fillStyle = `rgb(${v | 0},${(v - 8) | 0},${(v - 20) | 0})`;
        g.fillRect(x + col * 32 + off + 1, y + row * 16 + 1, 30, 14);
      }
    }
  }
  return { map: c, emissive: e };
}

// ---------------------------------------------------------------------------
// Water shader material
// ---------------------------------------------------------------------------
function createWaterMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDeep: { value: new THREE.Color(0x1d4a5a) },
      uShallow: { value: new THREE.Color(0x4c8f8a) },
      uSky: { value: new THREE.Color(0x7fb2d9) },
      uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.3).normalize() },
      uSunColor: { value: new THREE.Color(0xffe0b0) },
      uFogColor: { value: new THREE.Color(0xdfe8ef) },
      uFogDensity: { value: 0.00085 },
      uNight: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      varying float vDepthView;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vec4 mv = viewMatrix * wp;
        vDepthView = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uTime;
      uniform vec3 uDeep, uShallow, uSky, uSunDir, uSunColor, uFogColor;
      uniform float uFogDensity, uNight;
      varying vec3 vWorld;
      varying float vDepthView;

      vec3 waveNormal(vec2 p, float t) {
        float e = 0.35;
        float h0 = sin(p.x * 0.16 + t * 1.1) * 0.5 + sin(p.y * 0.21 - t * 0.9) * 0.4 + sin((p.x + p.y) * 0.35 + t * 1.7) * 0.2;
        float hx = sin((p.x + e) * 0.16 + t * 1.1) * 0.5 + sin(p.y * 0.21 - t * 0.9) * 0.4 + sin((p.x + e + p.y) * 0.35 + t * 1.7) * 0.2;
        float hz = sin(p.x * 0.16 + t * 1.1) * 0.5 + sin((p.y + e) * 0.21 - t * 0.9) * 0.4 + sin((p.x + p.y + e) * 0.35 + t * 1.7) * 0.2;
        return normalize(vec3(-(hx - h0) / e * 0.55, 1.0, -(hz - h0) / e * 0.55));
      }

      void main() {
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 N = waveNormal(vWorld.xz, uTime);
        float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        float diffuse = max(dot(N, normalize(uSunDir)), 0.0);
        vec3 base = mix(uDeep, uShallow, 0.45 + 0.35 * diffuse);
        vec3 col = mix(base, uSky, clamp(fres * 0.85 + 0.08, 0.0, 1.0));
        vec3 H = normalize(normalize(uSunDir) + V);
        float spec = pow(max(dot(N, H), 0.0), 180.0) * (1.0 - uNight * 0.7);
        col += uSunColor * spec * 1.4;
        // night: deep teal water with subtle sky glint
        col = mix(col, col * vec3(0.22, 0.3, 0.42) + uSky * fres * 0.25, uNight);
        // fog matching the scene's FogExp2
        float fogF = 1.0 - exp(-uFogDensity * uFogDensity * vDepthView * vDepthView);
        col = mix(col, uFogColor, clamp(fogF, 0.0, 1.0));
        gl_FragColor = vec4(col, 0.94);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
  });
}

// ---------------------------------------------------------------------------
// Public material set
// ---------------------------------------------------------------------------
export interface Materials {
  road: THREE.MeshStandardMaterial;
  concrete: THREE.MeshStandardMaterial;
  wall: THREE.MeshStandardMaterial;
  detail: THREE.MeshStandardMaterial;
  roof: THREE.MeshStandardMaterial;
  grass: THREE.MeshStandardMaterial;
  ground: THREE.MeshStandardMaterial;
  rail: THREE.MeshStandardMaterial;
  water: THREE.ShaderMaterial;
  canopy: THREE.MeshStandardMaterial;
  trunk: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
}

export function createMaterials(): Materials {
  // --- road ---
  const asphalt = asphaltCanvas();
  const road = new THREE.MeshStandardMaterial({
    map: tex(asphalt, true),
    bumpMap: tex(grayCanvas(asphalt, 0.2, 0.8, 5), false),
    roughnessMap: tex(grayCanvas(asphalt, 0.7, 1.0, 9), false),
    roughness: 0.92,
    metalness: 0.02,
    bumpScale: 0.025,
  });
  // --- concrete ---
  const conc = concreteCanvas();
  const concrete = new THREE.MeshStandardMaterial({
    map: tex(conc, true),
    bumpMap: tex(grayCanvas(conc, 0.2, 0.8, 13), false),
    roughnessMap: tex(grayCanvas(conc, 0.75, 1.0, 17), false),
    roughness: 0.95,
    metalness: 0.0,
    bumpScale: 0.02,
    vertexColors: true,
  });
  // --- wall (stucco + brick patches); ExtrudeGeometry gives raw meter UVs -> repeat scale ---
  const stucco = stuccoCanvas();
  const wall = new THREE.MeshStandardMaterial({
    map: tex(stucco, true, 1 / 3.4, 1 / 3.4),
    bumpMap: tex(grayCanvas(stucco, 0.2, 0.8, 19), false, 1 / 3.4, 1 / 3.4),
    roughnessMap: tex(grayCanvas(stucco, 0.7, 1.0, 21), false, 1 / 3.4, 1 / 3.4),
    roughness: 0.94,
    metalness: 0.0,
    bumpScale: 0.03,
    vertexColors: true,
  });
  // --- facade detail atlas (windows, signs, awnings, doors, shutters) ---
  const facade = facadeCanvases();
  const detail = new THREE.MeshStandardMaterial({
    map: tex(facade.map, true),
    emissiveMap: tex(facade.emissive, true),
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.0,
    roughness: 0.72,
    metalness: 0.05,
    vertexColors: true,
  });
  // --- roof / parapets / water tanks ---
  const rc = roofCanvas();
  const roof = new THREE.MeshStandardMaterial({
    map: tex(rc, true),
    bumpMap: tex(grayCanvas(rc, 0.2, 0.8, 23), false),
    roughness: 0.95,
    metalness: 0.0,
    bumpScale: 0.02,
  });
  // --- grass / parks ---
  const gc = grassCanvas();
  const grass = new THREE.MeshStandardMaterial({
    map: tex(gc, true, 0.22, 0.22),
    roughness: 1.0,
    vertexColors: true,
  });
  // --- base ground under everything ---
  const gdc = groundCanvas();
  const ground = new THREE.MeshStandardMaterial({
    map: tex(gdc, true, 900, 900),
    roughness: 1.0,
    metalness: 0.0,
  });
  // --- railway ---
  const rlc = railCanvas();
  const rail = new THREE.MeshStandardMaterial({
    map: tex(rlc, true),
    bumpMap: tex(grayCanvas(rlc, 0.2, 0.8, 29), false),
    roughness: 0.9,
    metalness: 0.25,
    bumpScale: 0.05,
  });
  // --- water ---
  const water = createWaterMaterial();
  // --- vegetation ---
  const canopy = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, metalness: 0.0, flatShading: false });
  const trunk = new THREE.MeshStandardMaterial({ color: 0x6a4a30, roughness: 0.95 });
  // --- street furniture metal ---
  const metal = new THREE.MeshStandardMaterial({ color: 0x8d949b, roughness: 0.55, metalness: 0.6 });
  return { road, concrete, wall, detail, roof, grass, ground, rail, water, canopy, trunk, metal };
}

/** Sun-facing sky helpers shared by the sky dome and the water shader. */
export function setTextureAnisotropy(mats: Materials, max: number): void {
  const a = Math.min(16, max);
  const list: THREE.Texture[] = [];
  const push = (m: THREE.Material) => {
    const mm = m as THREE.MeshStandardMaterial;
    if (mm.map) list.push(mm.map);
    if (mm.bumpMap) list.push(mm.bumpMap);
    if (mm.roughnessMap) list.push(mm.roughnessMap);
    if (mm.emissiveMap) list.push(mm.emissiveMap);
  };
  push(mats.road); push(mats.concrete); push(mats.wall); push(mats.detail); push(mats.roof);
  push(mats.grass); push(mats.ground); push(mats.rail);
  for (const t of list) t.anisotropy = a;
}
