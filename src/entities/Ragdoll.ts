/**
 * Ragdoll.ts
 * Lightweight Verlet ragdoll pool for knocked-down pedestrians.
 * Each body is 11 point masses (head, neck, hips, elbows, hands, knees, feet)
 * linked by distance constraints, with gravity, ground friction / small bounce
 * and building (spatial hash) collision. Bodies are drawn by 9 InstancedMesh
 * objects that share one unit box geometry and one material (per-instance
 * colour), so the whole pool costs 9 draw calls no matter how many are active.
 * Bodies fall, tumble, slide, settle (sleep) and are hidden when their timer ends.
 */
import * as THREE from 'three';
import type { SpatialHash } from '../world/SpatialHash';

export interface RagdollLook {
  shirt: string;
  pants: string;
  skin: string;
}

const BODIES = 4;
const PTS = 11;
const NECK = 0, HEAD = 1, HIPS = 2, ELBL = 3, HANDL = 4, ELBR = 5, HANDR = 6, KNEEL = 7, FOOTL = 8, KNEER = 9, FOOTR = 10;
const GRAVITY = 24;
const SUBSTEPS = 2;
const ITERATIONS = 4;
/** collision radius (and resting height) per point */
const RADIUS = [0.12, 0.14, 0.15, 0.06, 0.05, 0.06, 0.05, 0.07, 0.06, 0.07, 0.06];
/** initial local pose: [right, up, forward] offsets from the body origin */
const POSE: [number, number, number][] = [
  [0, 1.42, 0],      // neck
  [0, 1.69, 0],      // head
  [0, 0.92, 0],      // hips
  [-0.28, 1.15, 0], [0.28, 1.15, 0],   // elbows L/R
  [-0.3, 0.88, 0.02], [0.3, 0.88, 0.02], // hands L/R
  [-0.1, 0.47, 0], [0.1, 0.47, 0],     // knees L/R
  [-0.1, 0.04, 0.03], [0.1, 0.04, 0.03], // feet L/R
];

interface Link {
  a: number;
  b: number;
  len: number;
  /** stiffness 0..1 */
  k: number;
}

const LINKS: Link[] = [
  { a: NECK, b: HIPS, len: 0.5, k: 1 },
  { a: NECK, b: HEAD, len: 0.27, k: 1 },
  { a: HEAD, b: HIPS, len: 0.7, k: 0.55 },
  { a: NECK, b: ELBL, len: 0.27, k: 1 },
  { a: NECK, b: ELBR, len: 0.27, k: 1 },
  { a: ELBL, b: ELBR, len: 0.5, k: 0.75 },
  { a: ELBL, b: HANDL, len: 0.27, k: 1 },
  { a: ELBR, b: HANDR, len: 0.27, k: 1 },
  { a: HIPS, b: KNEEL, len: 0.45, k: 1 },
  { a: HIPS, b: KNEER, len: 0.45, k: 1 },
  { a: KNEEL, b: KNEER, len: 0.2, k: 0.75 },
  { a: KNEEL, b: FOOTL, len: 0.46, k: 1 },
  { a: KNEER, b: FOOTR, len: 0.46, k: 1 },
];

const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);
const HAIR = new THREE.Color('#14100d');
const SHOE = new THREE.Color('#15161a');

interface Parts {
  head: THREE.InstancedMesh;
  hair: THREE.InstancedMesh;
  torso: THREE.InstancedMesh;
  pelvis: THREE.InstancedMesh;
  upper: THREE.InstancedMesh;
  lower: THREE.InstancedMesh;
  thigh: THREE.InstancedMesh;
  shin: THREE.InstancedMesh;
  shoe: THREE.InstancedMesh;
}

interface Body {
  active: boolean;
  /** seconds of lie time left */
  t: number;
  sleep: number;
  sleeping: boolean;
  pos: Float32Array;
  prev: Float32Array;
  /** positions after the last simulated frame (for the sleep test) */
  last: Float32Array;
}

export class RagdollPool {
  private parts: Parts;
  private bodies: Body[] = [];
  private dir = new THREE.Vector3();
  private quat = new THREE.Quaternion();
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private tmp = { x: 0, z: 0 };
  private zero = new THREE.Matrix4().makeScale(0, 0, 0);
  private white = new THREE.Color(1, 1, 1);

  constructor(scene: THREE.Scene) {
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.86, metalness: 0 });
    const make = (n: number, name: string): THREE.InstancedMesh => {
      const im = new THREE.InstancedMesh(UNIT_BOX, mat, n);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.frustumCulled = false;
      im.castShadow = false;
      im.receiveShadow = false;
      im.name = name;
      for (let i = 0; i < n; i++) {
        im.setMatrixAt(i, this.zero);
        im.setColorAt(i, this.white);
      }
      const colAttr = im.instanceColor;
      if (colAttr) colAttr.setUsage(THREE.DynamicDrawUsage);
      scene.add(im);
      return im;
    };
    this.parts = {
      head: make(BODIES, 'ragdoll-head'),
      hair: make(BODIES, 'ragdoll-hair'),
      torso: make(BODIES, 'ragdoll-torso'),
      pelvis: make(BODIES, 'ragdoll-pelvis'),
      upper: make(BODIES * 2, 'ragdoll-upper-arm'),
      lower: make(BODIES * 2, 'ragdoll-lower-arm'),
      thigh: make(BODIES * 2, 'ragdoll-thigh'),
      shin: make(BODIES * 2, 'ragdoll-shin'),
      shoe: make(BODIES * 2, 'ragdoll-shoe'),
    };
    for (let i = 0; i < BODIES; i++) {
      this.bodies.push({
        active: false, t: 0, sleep: 0, sleeping: false,
        pos: new Float32Array(PTS * 3), prev: new Float32Array(PTS * 3), last: new Float32Array(PTS * 3),
      });
    }
  }

  /** Number of bodies currently falling or lying on the ground (debug / tests). */
  get activeCount(): number {
    let n = 0;
    for (const b of this.bodies) if (b.active) n++;
    return n;
  }

  /**
   * Launch a ragdoll at (x, z) facing yaw: initial velocity (vx, vy, vz) in m/s,
   * a tumble rate spin (rad/s around the up axis) and the total lie time in seconds.
   */
  spawn(x: number, z: number, yaw: number, look: RagdollLook, vx: number, vy: number, vz: number, lieTime: number, spin: number): void {
    let slot = -1;
    let oldest = Infinity;
    for (let i = 0; i < BODIES; i++) {
      const b = this.bodies[i];
      if (!b.active) { slot = i; break; }
      if (b.t < oldest) { oldest = b.t; slot = i; }
    }
    const bd = this.bodies[slot];
    bd.active = true;
    bd.t = lieTime;
    bd.sleep = 0;
    bd.sleeping = false;
    const p = bd.pos, q = bd.prev;
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const h = 1 / 60;
    const headKick = 0.8 + Math.min(2.2, Math.hypot(vx, vz) * 0.14);
    for (let i = 0; i < PTS; i++) {
      const o = POSE[i];
      const ox = rx * o[0] + fx * o[2];
      const oz = rz * o[0] + fz * o[2];
      const k = i * 3;
      p[k] = x + ox;
      p[k + 1] = o[1];
      p[k + 2] = z + oz;
      // base velocity + vertical-axis tumble (omega x r) + extra kick for the head
      let pxv = vx + spin * oz;
      let pzv = vz - spin * ox;
      if (i === HEAD) { pxv += fx * headKick; pzv += fz * headKick; }
      q[k] = p[k] - pxv * h;
      q[k + 1] = p[k + 1] - (vy + (i === HEAD ? 0.5 : 0)) * h;
      q[k + 2] = p[k + 2] - pzv * h;
    }
    bd.last.set(p);
    this.paint(slot, look);
    this.write(slot, bd);
    this.touch();
  }

  /** Advance all active bodies. Call once per simulation step. */
  update(dt: number, hash: SpatialHash): void {
    const step = Math.min(dt, 1 / 30);
    let any = false;
    for (let i = 0; i < BODIES; i++) {
      const bd = this.bodies[i];
      if (!bd.active) continue;
      any = true;
      bd.t -= dt;
      if (bd.t <= 0) {
        bd.active = false;
        this.erase(i);
        continue;
      }
      if (!bd.sleeping) this.simulate(bd, step, hash);
      this.write(i, bd);
    }
    if (any) this.touch();
  }

  /** Hide every body (used when the game resets / respawns). */
  reset(): void {
    for (let i = 0; i < BODIES; i++) {
      this.bodies[i].active = false;
      this.bodies[i].t = 0;
      this.erase(i);
    }
    this.touch();
  }

  // ---------------------------------------------------------------------

  private simulate(bd: Body, dt: number, hash: SpatialHash): void {
    const h = dt / SUBSTEPS;
    const h2 = h * h;
    const p = bd.pos, q = bd.prev;
    const tmp = this.tmp;
    for (let s = 0; s < SUBSTEPS; s++) {
      // integrate (Verlet)
      for (let i = 0; i < PTS; i++) {
        const k = i * 3;
        const vx = (p[k] - q[k]) * 0.985;
        const vy = (p[k + 1] - q[k + 1]) * 0.985;
        const vz = (p[k + 2] - q[k + 2]) * 0.985;
        q[k] = p[k]; q[k + 1] = p[k + 1]; q[k + 2] = p[k + 2];
        p[k] += vx;
        p[k + 1] += vy - GRAVITY * h2;
        p[k + 2] += vz;
      }
      // distance constraints
      for (let it = 0; it < ITERATIONS; it++) {
        for (let l = 0; l < LINKS.length; l++) {
          const L = LINKS[l];
          const a = L.a * 3, b = L.b * 3;
          const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
          const d = Math.hypot(dx, dy, dz);
          if (d < 1e-5) continue;
          const f = ((d - L.len) / d) * 0.5 * L.k;
          p[a] += dx * f; p[a + 1] += dy * f; p[a + 2] += dz * f;
          p[b] -= dx * f; p[b + 1] -= dy * f; p[b + 2] -= dz * f;
        }
      }
      // ground + building collision, friction and a small bounce
      for (let i = 0; i < PTS; i++) {
        const k = i * 3;
        const r = RADIUS[i];
        if (p[k + 1] < r) {
          p[k + 1] = r;
          const vy = p[k + 1] - q[k + 1];
          q[k] += (p[k] - q[k]) * 0.5;
          q[k + 2] += (p[k + 2] - q[k + 2]) * 0.5;
          q[k + 1] = vy < 0 ? p[k + 1] + vy * 0.2 : p[k + 1];
        }
        if (p[k + 1] < 1.8) {
          tmp.x = p[k]; tmp.z = p[k + 2];
          if (hash.resolveCircle(tmp, r) > 0) {
            p[k] = tmp.x; p[k + 2] = tmp.z;
            q[k] += (p[k] - q[k]) * 0.7;
            q[k + 2] += (p[k + 2] - q[k + 2]) * 0.7;
          }
        }
      }
    }
    // sleep test: how far did the body move this frame?
    let m2 = 0;
    const last = bd.last;
    for (let k = 0; k < PTS * 3; k++) {
      const d = p[k] - last[k];
      m2 += d * d;
      last[k] = p[k];
    }
    const speed = Math.sqrt(m2 / PTS) / Math.max(1e-3, dt);
    if (speed < 0.09) {
      bd.sleep += dt;
      if (bd.sleep > 0.55) bd.sleeping = true;
    } else {
      bd.sleep = 0;
    }
  }

  /** Recolour the instances of one body. */
  private paint(slot: number, look: RagdollLook): void {
    const P = this.parts, c = this.col, a = slot * 2, b = a + 1;
    c.set(look.skin);
    P.head.setColorAt(slot, c); P.lower.setColorAt(a, c); P.lower.setColorAt(b, c);
    c.set(look.shirt);
    P.torso.setColorAt(slot, c); P.upper.setColorAt(a, c); P.upper.setColorAt(b, c);
    c.set(look.pants);
    P.pelvis.setColorAt(slot, c); P.thigh.setColorAt(a, c); P.thigh.setColorAt(b, c);
    P.shin.setColorAt(a, c); P.shin.setColorAt(b, c);
    P.hair.setColorAt(slot, HAIR);
    P.shoe.setColorAt(a, SHOE); P.shoe.setColorAt(b, SHOE);
    const ims = [P.head, P.hair, P.torso, P.pelvis, P.upper, P.lower, P.thigh, P.shin, P.shoe];
    for (const im of ims) if (im.instanceColor) im.instanceColor.needsUpdate = true;
  }

  /** Write all part matrices of one body. */
  private write(slot: number, bd: Body): void {
    const P = this.parts, p = bd.pos, l = slot * 2, r = l + 1;
    this.seg(P.torso, slot, p, NECK, HIPS, 0.42, 0.24);
    this.point(P.head, slot, p, NECK, HEAD, 0.23, 0.25, 0.23, 0);
    this.point(P.hair, slot, p, NECK, HEAD, 0.25, 0.09, 0.25, 0.085);
    this.point(P.pelvis, slot, p, NECK, HIPS, 0.42, 0.2, 0.25, -0.03);
    this.seg(P.upper, l, p, NECK, ELBL, 0.13, 0.15);
    this.seg(P.upper, r, p, NECK, ELBR, 0.13, 0.15);
    this.seg(P.lower, l, p, ELBL, HANDL, 0.11, 0.12);
    this.seg(P.lower, r, p, ELBR, HANDR, 0.11, 0.12);
    this.seg(P.thigh, l, p, HIPS, KNEEL, 0.17, 0.19);
    this.seg(P.thigh, r, p, HIPS, KNEER, 0.17, 0.19);
    this.seg(P.shin, l, p, KNEEL, FOOTL, 0.15, 0.17);
    this.seg(P.shin, r, p, KNEER, FOOTR, 0.15, 0.17);
    this.point(P.shoe, l, p, KNEEL, FOOTL, 0.15, 0.09, 0.27, 0.05);
    this.point(P.shoe, r, p, KNEER, FOOTR, 0.15, 0.09, 0.27, 0.05);
  }

  /** Box stretched between points a and b (limbs). */
  private seg(im: THREE.InstancedMesh, idx: number, p: Float32Array, a: number, b: number, sx: number, sz: number): void {
    const ia = a * 3, ib = b * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const dx = p[ib] - ax, dy = p[ib + 1] - ay, dz = p[ib + 2] - az;
    const len = Math.hypot(dx, dy, dz) || 1e-4;
    const d = this.dir.set(dx / len, dy / len, dz / len);
    this.quat.setFromUnitVectors(UP, d);
    const o = this.dummy;
    o.position.set(ax + dx * 0.5, ay + dy * 0.5, az + dz * 0.5);
    o.quaternion.copy(this.quat);
    o.scale.set(sx, len, sz);
    o.updateMatrix();
    im.setMatrixAt(idx, o.matrix);
  }

  /** Box placed at point b, aligned with the direction a -> b and offset along it. */
  private point(im: THREE.InstancedMesh, idx: number, p: Float32Array, a: number, b: number, sx: number, sy: number, sz: number, ext: number): void {
    const ia = a * 3, ib = b * 3;
    const dx = p[ib] - p[ia], dy = p[ib + 1] - p[ia + 1], dz = p[ib + 2] - p[ia + 2];
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-4) this.dir.set(dx / len, dy / len, dz / len);
    else this.dir.set(0, 1, 0);
    this.quat.setFromUnitVectors(UP, this.dir);
    const o = this.dummy;
    o.position.set(p[ib] + this.dir.x * ext, p[ib + 1] + this.dir.y * ext, p[ib + 2] + this.dir.z * ext);
    o.quaternion.copy(this.quat);
    o.scale.set(sx, sy, sz);
    o.updateMatrix();
    im.setMatrixAt(idx, o.matrix);
  }

  private erase(slot: number): void {
    const P = this.parts, l = slot * 2, r = l + 1;
    P.head.setMatrixAt(slot, this.zero);
    P.hair.setMatrixAt(slot, this.zero);
    P.torso.setMatrixAt(slot, this.zero);
    P.pelvis.setMatrixAt(slot, this.zero);
    for (const im of [P.upper, P.lower, P.thigh, P.shin, P.shoe]) {
      im.setMatrixAt(l, this.zero);
      im.setMatrixAt(r, this.zero);
    }
  }

  private touch(): void {
    const P = this.parts;
    P.head.instanceMatrix.needsUpdate = true;
    P.hair.instanceMatrix.needsUpdate = true;
    P.torso.instanceMatrix.needsUpdate = true;
    P.pelvis.instanceMatrix.needsUpdate = true;
    P.upper.instanceMatrix.needsUpdate = true;
    P.lower.instanceMatrix.needsUpdate = true;
    P.thigh.instanceMatrix.needsUpdate = true;
    P.shin.instanceMatrix.needsUpdate = true;
    P.shoe.instanceMatrix.needsUpdate = true;
  }
}
