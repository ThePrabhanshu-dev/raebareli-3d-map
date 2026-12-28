/**
 * GeomUtil.ts
 * Lightweight geometry accumulator: merges many quads/triangles with explicit
 * normals, UVs and vertex colours into one BufferGeometry -> one draw call.
 */
import * as THREE from 'three';

export class GeoBuilder {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  idx: number[] = [];

  get vertexCount(): number {
    return this.pos.length / 3;
  }
  get isEmpty(): boolean {
    return this.idx.length === 0;
  }

  /**
   * Add a quad (a,b,c,d in counter-clockwise order seen from the front) with
   * per-vertex UVs and one colour.
   */
  addQuad(
    a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[],
    uva: readonly number[], uvb: readonly number[], uvc: readonly number[], uvd: readonly number[],
    r: number, g: number, bl: number,
    nx?: number, ny?: number, nz?: number,
  ): void {
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const adx = d[0] - a[0], ady = d[1] - a[1], adz = d[2] - a[2];
    let mx = aby * adz - abz * ady;
    let my = abz * adx - abx * adz;
    let mz = abx * ady - aby * adx;
    let len = Math.hypot(mx, my, mz);
    if (len < 1e-9) {
      if (nx === undefined) return;
      mx = nx; my = ny as number; mz = nz as number; len = 1;
    }
    mx /= len; my /= len; mz /= len;
    const base = this.pos.length / 3;
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
    for (let i = 0; i < 4; i++) this.nor.push(mx, my, mz);
    this.uv.push(uva[0], uva[1], uvb[0], uvb[1], uvc[0], uvc[1], uvd[0], uvd[1]);
    for (let i = 0; i < 4; i++) this.col.push(r, g, bl);
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  addTri(
    a: readonly number[], b: readonly number[], c: readonly number[],
    uva: readonly number[], uvb: readonly number[], uvc: readonly number[],
    r: number, g: number, bl: number,
    nx?: number, ny?: number, nz?: number,
  ): void {
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
    let mx = aby * acz - abz * acy;
    let my = abz * acx - abx * acz;
    let mz = abx * acy - aby * acx;
    let len = Math.hypot(mx, my, mz);
    if (len < 1e-9) {
      if (nx === undefined) return;
      mx = nx; my = ny as number; mz = nz as number; len = 1;
    }
    mx /= len; my /= len; mz /= len;
    const base = this.pos.length / 3;
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (let i = 0; i < 3; i++) this.nor.push(mx, my, mz);
    this.uv.push(uva[0], uva[1], uvb[0], uvb[1], uvc[0], uvc[1]);
    for (let i = 0; i < 3; i++) this.col.push(r, g, bl);
    this.idx.push(base, base + 1, base + 2);
  }

  /** Axis-aligned box centred at (cx, cz), from y0 to y1, with half sizes hx, hz. Optional yaw rotation. */
  addBox(
    cx: number, cz: number, y0: number, y1: number, hx: number, hz: number,
    r: number, g: number, b: number, yaw = 0, uvScale = 0.45,
  ): void {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    // rotate local (lx,lz) -> (cx + lx*c + lz*s, cz - lx*s + lz*c)
    const P = (lx: number, lz: number, y: number): number[] => [cx + lx * c + lz * s, y, cz - lx * s + lz * c];
    const p000 = P(-hx, -hz, y0), p100 = P(hx, -hz, y0), p110 = P(hx, hz, y0), p010 = P(-hx, hz, y0);
    const p001 = P(-hx, -hz, y1), p101 = P(hx, -hz, y1), p111 = P(hx, hz, y1), p011 = P(-hx, hz, y1);
    const w = 2 * hx * uvScale, d = 2 * hz * uvScale, h = (y1 - y0) * uvScale;
    // top (+y)
    this.addQuad(p001, p011, p111, p101, [0, 0], [0, d], [w, d], [w, 0], r, g, b);
    // sides
    this.addQuad(p000, p001, p101, p100, [0, 0], [0, h], [w, h], [w, 0], r, g, b);
    this.addQuad(p100, p101, p111, p110, [0, 0], [0, h], [d, h], [d, 0], r, g, b);
    this.addQuad(p110, p111, p011, p010, [0, 0], [0, h], [w, h], [w, 0], r, g, b);
    this.addQuad(p010, p011, p001, p000, [0, 0], [0, h], [d, h], [d, 0], r, g, b);
  }

  /** Tapered vertical cylinder / cone frustum (r0 at y0, r1 at y1). */
  addCylinder(cx: number, cz: number, y0: number, y1: number, r0: number, r1: number, segs: number, r: number, g: number, b: number, capTop = true): void {
    const yaw = Math.PI + Math.PI / segs;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2 + yaw, a1 = ((i + 1) / segs) * Math.PI * 2 + yaw;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      const p0b = [cx + c0 * r0, y0, cz + s0 * r0], p1b = [cx + c1 * r0, y0, cz + s1 * r0];
      const p0t = [cx + c0 * r1, y1, cz + s0 * r1], p1t = [cx + c1 * r1, y1, cz + s1 * r1];
      const u0 = (i / segs) * 2, u1 = ((i + 1) / segs) * 2;
      this.addQuad(p0b, p0t, p1t, p1b, [u0, 0], [u0, 1], [u1, 1], [u1, 0], r, g, b);
      if (capTop && r1 > 0.01) {
        this.addTri([cx, y1, cz], p1t, p0t, [0.5, 0.5], [u1, 0.5], [u0, 0.5], r, g, b, 0, 1, 0);
      }
    }
  }

  /** Dome (upper half ellipsoid) sitting at y0. */
  addDome(cx: number, cz: number, y0: number, radius: number, height: number, segs: number, rings: number, r: number, g: number, b: number): void {
    const yaw = Math.PI + Math.PI / segs;
    for (let j = 0; j < rings; j++) {
      const t0 = (j / rings) * Math.PI * 0.5, t1 = ((j + 1) / rings) * Math.PI * 0.5;
      const rr0 = Math.cos(t0) * radius, yy0 = y0 + Math.sin(t0) * height;
      const rr1 = Math.cos(t1) * radius, yy1 = y0 + Math.sin(t1) * height;
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2 + yaw, a1 = ((i + 1) / segs) * Math.PI * 2 + yaw;
        const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
        const p0b = [cx + c0 * rr0, yy0, cz + s0 * rr0], p1b = [cx + c1 * rr0, yy0, cz + s1 * rr0];
        const p0t = [cx + c0 * rr1, yy1, cz + s0 * rr1], p1t = [cx + c1 * rr1, yy1, cz + s1 * rr1];
        const u0 = (i / segs), u1 = ((i + 1) / segs);
        if (j === rings - 1) this.addTri(p0b, p0t, p1b, [u0, 1 - j / rings], [u0, 0], [u1, 1 - j / rings], r, g, b);
        else this.addQuad(p0b, p0t, p1t, p1b, [u0, 1 - j / rings], [u0, 1 - (j + 1) / rings], [u1, 1 - (j + 1) / rings], [u1, 1 - j / rings], r, g, b);
      }
    }
  }

  build(): THREE.BufferGeometry | null {
    if (this.idx.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.setIndex(this.idx);
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    return geo;
  }

  /** Free the JS arrays after build() */
  clear(): void {
    this.pos.length = 0;
    this.nor.length = 0;
    this.uv.length = 0;
    this.col.length = 0;
    this.idx.length = 0;
  }
}

/** Small deterministic hash RNG used to vary textures/props per OSM id. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Convert flat [x,z,...] (+ optional elevation) to Vec3 list. */
export function flatToVec(p: number[], e?: number[]): Vec3[] {
  const out: Vec3[] = [];
  const n = p.length / 2;
  for (let i = 0; i < n; i++) out.push({ x: p[i * 2], y: e ? e[i] : 0, z: p[i * 2 + 1] });
  return out;
}
