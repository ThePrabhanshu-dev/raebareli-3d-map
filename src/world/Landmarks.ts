/**
 * Landmarks.ts
 * Hand-placed gameplay landmarks built from the real map layout:
 *   - Rae Bareli Junction: platform, canopy, pillars, station sign board and a
 *     parked Indian train on the real nearby railway track
 *   - major chaurahas: small plaza disc with a tricolour flag post
 *   - stunt ramps on the widest real roads (with simple height queries for physics)
 * All merged into a handful of static meshes.
 */
import * as THREE from 'three';
import type { Manifest, StuntSpot } from './types';
import type { Materials } from './Textures';
import type { ChunkManager } from './ChunkManager';
import { GeoBuilder } from './GeomUtil';

export interface RampDef {
  x: number;
  z: number;
  yaw: number;
  length: number;
  width: number;
  height: number;
}

interface RailHit {
  x: number;
  z: number;
  dx: number;
  dz: number;
  dist: number;
}

export class Landmarks {
  readonly ramps: RampDef[] = [];
  readonly stunts: StuntSpot[];
  private concrete = new GeoBuilder();
  private station = new GeoBuilder();
  private train = new GeoBuilder();
  private scene: THREE.Scene;
  private mats: Materials;
  private group = new THREE.Group();
  private trainBuiltDone = false;

  constructor(scene: THREE.Scene, manifest: Manifest, mats: Materials) {
    this.scene = scene;
    this.mats = mats;
    this.stunts = manifest.landmarks.stunts.slice();
    this.group.name = 'landmarks';
    this.buildChaurahas(manifest);
    this.buildStuntRamps(manifest);
    this.buildStationShell(manifest);
    this.flush();
    scene.add(this.group);
  }

  // -------------------------------------------------------------------------
  private buildChaurahas(manifest: Manifest): void {
    const g = this.concrete;
    for (const c of manifest.landmarks.chaurahas) {
      // plaza disc
      const R = 4.4, segs = 14;
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
        g.addTri([c.x, 0.075, c.z], [c.x + Math.cos(a1) * R, 0.075, c.z + Math.sin(a1) * R], [c.x + Math.cos(a0) * R, 0.075, c.z + Math.sin(a0) * R],
          [0, 0], [0, 0], [0, 0], 0.82, 0.8, 0.74, 0, 1, 0);
      }
      // flag post with tricolour
      g.addCylinder(c.x, c.z, 0.07, 6.6, 0.11, 0.07, 8, 0.78, 0.8, 0.82, true);
      const fw = 1.5, fh = 0.42;
      for (let k = 0; k < 3; k++) {
        const y0 = 6.5 - k * fh;
        const col: [number, number, number] = k === 0 ? [1.0, 0.45, 0.08] : k === 1 ? [0.95, 0.95, 0.95] : [0.1, 0.6, 0.2];
        g.addQuad(
          [c.x + 0.1, y0, c.z], [c.x + 0.1, y0 - fh, c.z], [c.x + 0.1 + fw, y0 - fh, c.z], [c.x + 0.1 + fw, y0, c.z],
          [0, 1], [0, 0], [1, 0], [1, 1], col[0], col[1], col[2], 0, 0, 1,
        );
        // back face
        g.addQuad(
          [c.x + 0.1, y0, c.z], [c.x + 0.1 + fw, y0, c.z], [c.x + 0.1 + fw, y0 - fh, c.z], [c.x + 0.1, y0 - fh, c.z],
          [0, 1], [1, 1], [1, 0], [0, 0], col[0] * 0.85, col[1] * 0.85, col[2] * 0.85, 0, 0, -1,
        );
      }
      // low kerb ring posts
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2 + 0.4;
        g.addCylinder(c.x + Math.cos(a) * (R - 0.5), c.z + Math.sin(a) * (R - 0.5), 0.07, 0.62, 0.12, 0.1, 6, 0.7, 0.68, 0.62, true);
      }
    }
  }

  private buildStuntRamps(manifest: Manifest): void {
    const g = this.concrete;
    for (const s of manifest.landmarks.stunts) {
      const L = 8.5, W = 6.0, H = 2.5;
      this.ramps.push({ x: s.x, z: s.z, yaw: s.yaw, length: L, width: W, height: H });
      const c = Math.cos(s.yaw), sn = Math.sin(s.yaw);
      // local +x = along ramp (start at s.x,s.z, rising), local +z = lateral
      const P = (lx: number, _ly: number, lz: number): number[] => [s.x + lx * c + lz * sn, _ly, s.z - lx * sn + lz * c];
      const hw = W / 2;
      const a0 = P(0, 0.07, -hw), b0 = P(0, 0.07, hw), a1 = P(L, H, -hw), b1 = P(L, H, hw);
      // top sloped surface (yellow), wound so the normal points up
      g.addQuad(a0, b0, b1, a1, [0, 0], [0, W * 0.4], [L * 0.4, W * 0.4], [L * 0.4, 0], 0.95, 0.74, 0.12);
      // black chevrons on the ramp surface for visibility
      for (let k = 1; k < 4; k++) {
        const t = k / 4;
        const y = 0.07 + (H - 0.07) * t + 0.02;
        const px = L * t;
        const p0 = P(px, y, -hw * 0.8), p1 = P(px + 0.55, y + 0.13, -hw * 0.8), p2 = P(px + 0.55, y + 0.13, hw * 0.8), p3 = P(px, y, hw * 0.8);
        g.addQuad(p0, p3, p2, p1, [0, 0], [0, 1], [0.2, 1], [0.2, 0], 0.08, 0.08, 0.08);
      }
      // sides (triangles)
      g.addTri(P(0, 0.07, -hw), P(L, H, -hw), P(L, 0.07, -hw), [0, 0], [1, 1], [1, 0], 0.35, 0.35, 0.36);
      g.addTri(P(0, 0.07, hw), P(L, 0.07, hw), P(L, H, hw), [0, 0], [1, 0], [1, 1], 0.35, 0.35, 0.36);
      // back wall (at the high end)
      g.addQuad(P(L, 0.07, -hw), P(L, H, -hw), P(L, H, hw), P(L, 0.07, hw), [0, 0], [0, 0.5], [1, 0.5], [1, 0], 0.3, 0.3, 0.32);
    }
  }

  private buildStationShell(manifest: Manifest): void {
    const st = manifest.landmarks.station;
    if (!st) return;
    // platform, canopy and the parked train are built once the rail direction is known
    this.stationPos = { x: st.x, z: st.z };
    this.stationLen = 64;
    this.stationWid = 5.5;
  }
  private stationPos: { x: number; z: number } | null = null;
  private stationLen = 0;
  private stationWid = 0;

  /** True once the platform, canopy, sign and parked train have been placed on the real track. */
  get trainBuilt(): boolean {
    return this.trainBuiltDone;
  }

  /** Called once after the chunks around the station are loaded (retried until the rail chunk is active). */
  placeStationAndTrain(mgr: ChunkManager): void {
    if (!this.stationPos || this.trainBuiltDone) return;
    const hit = this.findNearestRail(mgr, this.stationPos.x, this.stationPos.z, 400);
    if (!hit) return;
    this.trainBuiltDone = true;
    // station buildings sit beside the track, aligned with it
    // (own builder: the chauraha / stunt-ramp mesh from the constructor must stay intact)
    const g = this.station;
    const yaw = yawOf(hit.dx, hit.dz);
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    // local +x along the track, local +z to its right side
    const P = (lx: number, ly: number, lz: number): number[] => [hit.x + lx * c + lz * sn, ly, hit.z - lx * sn + lz * c];
    const L = this.stationLen, W = this.stationWid;
    // platform on the right side of the track (4.2m from track centre)
    const off = 4.3;
    g.addBox(hit.x + sn * (off + W / 2), hit.z + c * (off + W / 2), 0, 0.95, L / 2, W / 2, 0.8, 0.78, 0.72, yaw);
    // yellow safety line along the platform edge
    g.addBox(hit.x + sn * (off + 0.25), hit.z + c * (off + 0.25), 0.95, 0.99, L / 2, 0.14, 0.95, 0.75, 0.1, yaw);
    // canopy roof + pillars
    g.addBox(hit.x + sn * (off + W / 2 - 0.3), hit.z + c * (off + W / 2 - 0.3), 4.7, 5.05, L / 2 - 3, W / 2 + 0.9, 0.55, 0.56, 0.6, yaw);
    for (let k = -3; k <= 3; k++) {
      const lx = k * 8.5;
      const pt = P(lx, 0, off + W - 0.6);
      g.addBox(pt[0], pt[2], 0.95, 4.7, 0.16, 0.16, 0.72, 0.72, 0.76, yaw);
      const pt2 = P(lx, 0, off + 0.9);
      g.addBox(pt2[0], pt2[2], 0.95, 4.7, 0.14, 0.14, 0.72, 0.72, 0.76, yaw);
    }
    // station building block behind the platform
    const bpt = P(0, 0, off + W + 4.2);
    g.addBox(bpt[0], bpt[2], 0, 4.2, 13, 3.6, 0.9, 0.78, 0.6, yaw);
    g.addBox(bpt[0], bpt[2], 4.2, 4.5, 13.4, 4.0, 0.55, 0.42, 0.36, yaw);
    this.train.clear();
    this.buildTrainGeometry(hit.x, hit.z, hit.dx, hit.dz);
    // sign board
    this.addSignBoard(P(0, 0, off + 1.3), yaw);
    // flush the station shell and the parked train into their own meshes
    this.flushInto('landmark-station', this.station);
    this.flushInto('landmark-train', this.train);
    void mgr;
  }

  private addSignBoard(pos: number[], yaw: number): void {
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    const canvas = document.createElement('canvas');
    canvas.width = 1024; canvas.height = 192;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#123a7a';
    ctx.fillRect(0, 0, 1024, 192);
    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 10;
    ctx.strokeRect(10, 10, 1004, 172);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = "900 74px 'Noto Sans Devanagari','Nirmala UI','Mangal',Arial,sans-serif";
    ctx.fillText('रायबरेली जंक्शन', 512, 62);
    ctx.fillStyle = '#ffd23f';
    ctx.font = "900 60px Impact,'Arial Black',Arial,sans-serif";
    ctx.fillText('RAE BARELI JUNCTION  ·  UP-33', 512, 140);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6, metalness: 0.1, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.35 });
    const board = new THREE.Mesh(new THREE.PlaneGeometry(11, 2.05), mat);
    const nx = sn, nz = c; // facing the track side (left of local +z)
    board.position.set(pos[0] - nx * 0.2, 3.3, pos[2] - nz * 0.2);
    board.rotation.y = Math.atan2(-nx, -nz);
    // two support posts
    const pg = new THREE.BoxGeometry(0.14, 3.3, 0.14);
    const pm = this.mats.metal;
    for (const dx of [-4.6, 4.6]) {
      const post = new THREE.Mesh(pg, pm);
      post.position.set(pos[0] + dx * c, 2.6, pos[2] - dx * sn);
      post.castShadow = true;
      this.group.add(post);
    }
    this.group.add(board);
    this.signMaterial = mat;
  }
  private signMaterial: THREE.MeshStandardMaterial | null = null;

  /** Parked Indian train: diesel loco + 4 coaches on the real track behind the station. */
  private buildTrainGeometry(x: number, z: number, dx: number, dz: number): void {
    const g = this.train;
    const yaw = yawOf(dx, dz);
    const c = Math.cos(yaw), sn = Math.sin(yaw);
    // local +x along the track. Start 96m back so the train stops in front of the platform.
    const startX = x - dx * 96, startZ = z - dz * 96;
    const P = (lx: number, _ly: number, lz: number): [number, number] => [startX + lx * c + lz * sn, startZ - lx * sn + lz * c];
    const parts: { len: number; col: [number, number, number]; roof: [number, number, number]; loco?: boolean }[] = [
      { len: 15.5, col: [0.12, 0.33, 0.2], roof: [0.75, 0.72, 0.2], loco: true },
      { len: 21, col: [0.78, 0.16, 0.13], roof: [0.82, 0.82, 0.8] },
      { len: 21, col: [0.78, 0.16, 0.13], roof: [0.82, 0.82, 0.8] },
      { len: 21, col: [0.16, 0.42, 0.3], roof: [0.82, 0.82, 0.8] },
      { len: 21, col: [0.78, 0.16, 0.13], roof: [0.82, 0.82, 0.8] },
    ];
    let cursor = 0;
    for (const part of parts) {
      const mid = cursor + part.len / 2;
      const p = P(mid, 0, 0);
      const bodyHalf = part.len / 2 - 0.25;
      if (part.loco) {
        // loco: hood body, cab, roof, fuel tank
        g.addBox(p[0], p[1], 0.75, 3.85, bodyHalf, 1.48, part.col[0], part.col[1], part.col[2], yaw);
        const cab = P(cursor + part.len - 3.2, 0, 0);
        g.addBox(cab[0], cab[1], 0.75, 4.35, 2.6, 1.42, 0.14, 0.36, 0.22, yaw);
        g.addBox(p[0], p[1], 3.85, 4.15, bodyHalf, 1.32, part.roof[0], part.roof[1], part.roof[2], yaw);
        g.addBox(p[0], p[1], 0.35, 0.8, bodyHalf * 0.7, 1.1, 0.1, 0.1, 0.11, yaw);
        // yellow front nose stripe
        const nose = P(cursor + 0.1, 0, 0);
        g.addBox(nose[0], nose[1], 0.8, 2.0, 0.14, 1.42, 0.95, 0.78, 0.12, yaw);
        // headlight
        g.addBox(nose[0] + dx * 0.2, nose[1] + dz * 0.2, 2.45, 2.9, 0.12, 0.3, 1.0, 0.95, 0.75, yaw);
      } else {
        // coach: lower + upper body, roof, window strip (dark), underframe
        g.addBox(p[0], p[1], 0.85, 2.5, bodyHalf, 1.44, part.col[0], part.col[1], part.col[2], yaw);
        g.addBox(p[0], p[1], 2.5, 3.75, bodyHalf, 1.44, 0.9, 0.86, 0.74, yaw);
        g.addBox(p[0], p[1], 3.75, 4.08, bodyHalf - 0.1, 1.3, part.roof[0], part.roof[1], part.roof[2], yaw);
        g.addBox(p[0], p[1], 0.35, 0.85, bodyHalf * 0.8, 1.15, 0.12, 0.12, 0.13, yaw);
        // windows on both sides
        const count = 7;
        for (let k = 0; k < count; k++) {
          const lx = cursor + 2.2 + (k / (count - 1)) * (part.len - 4.4);
          const q = P(lx, 0, 0);
          g.addBox(q[0], q[1], 2.72, 3.5, 0.85, 1.47, 0.08, 0.11, 0.14, yaw);
        }
        // yellow stripe
        g.addBox(p[0], p[1], 2.38, 2.52, bodyHalf, 1.46, 0.95, 0.78, 0.16, yaw);
      }
      // bogies
      for (const lx of [cursor + 3, cursor + part.len - 3]) {
        const q = P(lx, 0, 0);
        g.addBox(q[0], q[1], 0.25, 0.72, 1.3, 1.1, 0.09, 0.09, 0.1, yaw);
      }
      cursor += part.len + 0.35;
    }
  }

  private findNearestRail(mgr: ChunkManager, x: number, z: number, maxDist: number): RailHit | null {
    let best: RailHit | null = null;
    for (const ch of mgr.active.values()) {
      // rough chunk reject
      const cx = (ch.cx + 0.5) * 250, cz = (ch.cz + 0.5) * 250;
      if (Math.hypot(cx - x, cz - z) > maxDist + 200) continue;
      for (const r of ch.data.rails) {
        const p = r.p;
        for (let i = 0; i + 3 < p.length; i += 2) {
          const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
          const dx = bx - ax, dz = bz - az;
          const len2 = dx * dx + dz * dz;
          if (len2 < 1) continue;
          let t = ((x - ax) * dx + (z - az) * dz) / len2;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const px = ax + dx * t, pz = az + dz * t;
          const d = Math.hypot(x - px, z - pz);
          if (d < maxDist && (!best || d < best.dist)) {
            const l = Math.sqrt(len2);
            best = { x: px, z: pz, dx: dx / l, dz: dz / l, dist: d };
          }
        }
      }
    }
    return best;
  }

  /** Height of a stunt ramp at world (x,z), or 0 if not on a ramp. */
  rampHeightAt(x: number, z: number): number {
    for (const r of this.ramps) {
      const c = Math.cos(r.yaw), sn = Math.sin(r.yaw);
      const rx = x - r.x, rz = z - r.z;
      // local x = rx*c - rz*sn ; local z = rx*sn + rz*c
      const lx = rx * c - rz * sn, lz = rx * sn + rz * c;
      if (lx >= 0 && lx <= r.length && Math.abs(lz) <= r.width / 2) return (lx / r.length) * r.height;
    }
    return 0;
  }

  /** True when (x,z) is on the upper (launch) half of a ramp. */
  rampLaunchAt(x: number, z: number): RampDef | null {
    for (const r of this.ramps) {
      const c = Math.cos(r.yaw), sn = Math.sin(r.yaw);
      const rx = x - r.x, rz = z - r.z;
      const lx = rx * c - rz * sn, lz = rx * sn + rz * c;
      if (lx >= r.length * 0.55 && lx <= r.length + 1.5 && Math.abs(lz) <= r.width / 2 + 0.3) return r;
    }
    return null;
  }

  private flush(): void {
    this.flushInto('landmark-concrete', this.concrete);
  }

  /** Build a GeoBuilder into (or replace) a named static mesh in the landmark group. */
  private flushInto(name: string, gb: GeoBuilder): void {
    const geo = gb.build();
    gb.clear();
    const existing = this.group.getObjectByName(name) as THREE.Mesh | undefined;
    if (geo) {
      const mesh = new THREE.Mesh(geo, this.mats.concrete);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = name;
      if (existing) {
        existing.geometry.dispose();
        existing.geometry = geo;
      } else {
        this.group.add(mesh);
      }
    }
  }

  setNight(night: boolean): void {
    if (this.signMaterial) this.signMaterial.emissiveIntensity = night ? 1.1 : 0.3;
  }

  dispose(): void {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        const mat = m.material as THREE.MeshStandardMaterial;
        if (mat.map) mat.map.dispose();
        if (mat !== this.mats.concrete && mat !== this.mats.metal) mat.dispose();
      }
    });
    this.scene.remove(this.group);
  }
}

function yawOf(dx: number, dz: number): number {
  return Math.atan2(-dz, dx);
}
