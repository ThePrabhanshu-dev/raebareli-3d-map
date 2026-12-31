/**
 * Props.ts
 * Global instanced fields that are shared across all active chunks:
 *   - street lights (pole + arm + lamp head) and night-time lamp glow
 *   - trees (trunk + two-blob canopy) with per-tree colour and size
 *   - overhead utility cables: concrete poles with crossarms, sagging catenary
 *     wires strung along the street and across it, plus the occasional
 *     transformer drum
 * Each chunk registers/unregisters its spots; the instance buffers are rebuilt
 * only when the active set changes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Materials } from './Textures';
import type { LightSpot } from './RoadBuilder';
import type { ChunkData } from './types';
import { seededRandom } from './GeomUtil';

export interface TreeSpot {
  x: number;
  z: number;
  h: number;
  /** 0 neem, 1 ashoka, 2 mango, 3 peepal, 4 banyan */
  kind: number;
}

export type StreetPropType = 'thela' | 'teastall' | 'handpump' | 'cycle';

/** One street-life prop spot (hand cart, tea stall, hand pump, parked cycle). */
export interface StreetProp {
  x: number;
  y: number;
  z: number;
  yaw: number;
  s: number;
  type: StreetPropType;
}

const MAX_LIGHTS = 2600;
const MAX_TREES = 3600;
/** upper bound of instanced cable segments (a catenary span is split into pieces) */
const MAX_CABLES = 2800;
/** upper bound of instanced utility (electric) poles */
const MAX_UTILITY_POLES = 320;
/** upper bound of instanced transformer drums */
const MAX_TRANSFORMERS = 160;

/** road classes that get utility poles strung along them */
const CABLE_ROADS = new Set([
  'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'service',
]);

const TREE_COLORS: [number, number, number][] = [
  [0.16, 0.38, 0.13], // neem
  [0.11, 0.3, 0.16], // ashoka
  [0.2, 0.42, 0.12], // mango
  [0.2, 0.44, 0.14], // peepal
  [0.13, 0.34, 0.12], // banyan
];
const TREE_COLORS2: [number, number, number][] = [
  [0.24, 0.46, 0.16],
  [0.17, 0.4, 0.2],
  [0.32, 0.5, 0.14],
  [0.29, 0.52, 0.17],
  [0.2, 0.42, 0.15],
];

/** Per-tree-kind proportions: trunk scale, trunk height factor, canopy width, canopy height. */
const TREE_TRUNK_SCALE = [1.0, 0.62, 1.18, 1.25, 1.7];
const TREE_TRUNK_H = [0.42, 0.55, 0.36, 0.5, 0.3];
const TREE_CANOPY_Z = [1.0, 0.5, 1.22, 1.2, 1.62];
const TREE_CANOPY_Y = [0.85, 1.35, 0.68, 0.95, 0.72];

// ---- street furniture geometries (vertex-coloured, merged into 4 instanced meshes) ----
function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.Float32BufferAttribute(arr, 3));
  if (g !== geo) geo.dispose();
  return g;
}
function mergeTinted(parts: [THREE.BufferGeometry, number][]): THREE.BufferGeometry {
  const list = parts.map(([g, hex]) => tinted(g, hex));
  const merged = mergeGeometries(list, false);
  for (const g of list) g.dispose();
  if (!merged) throw new Error('street furniture merge failed');
  merged.computeVertexNormals();
  return merged;
}

/** Hand cart (thela) with wooden bed, two spoked wheels, handles and fruit crates. */
function buildThelaGeometry(): THREE.BufferGeometry {
  const parts: [THREE.BufferGeometry, number][] = [];
  const add = (g: THREE.BufferGeometry, hex: number): void => { parts.push([g, hex]); };
  const bed = new THREE.BoxGeometry(1.5, 0.12, 0.9); bed.translate(0, 0.62, 0); add(bed, 0x7a5230);
  for (const x of [-0.72, 0.72]) { const s = new THREE.BoxGeometry(0.08, 0.26, 0.9); s.translate(x, 0.8, 0); add(s, 0x6a4527); }
  for (const x of [-0.52, 0.52]) {
    const w = new THREE.CylinderGeometry(0.33, 0.33, 0.07, 10); w.rotateX(Math.PI / 2); w.translate(x, 0.33, 0.48); add(w, 0x2b2622);
    const leg = new THREE.BoxGeometry(0.07, 0.5, 0.07); leg.translate(x, 0.25, -0.4); add(leg, 0x5e3f26);
  }
  for (const z of [-0.3, 0.3]) { const h = new THREE.BoxGeometry(0.95, 0.06, 0.06); h.translate(-1.15, 0.74, z); add(h, 0x6a4527); }
  // [x, width, depth, height above the cart bed]
  const goods: [number, number, number, number][] = [[-0.45, 0.46, 0.6, 0.12], [0.0, 0.52, 0.78, 0.16], [0.45, 0.46, 0.6, 0.12]];
  for (const [x, gx, gz, gy] of goods) {
    const g = new THREE.BoxGeometry(gx, 0.24, gz);
    g.translate(x, 0.68 + gy, 0);
    add(g, x < -0.2 ? 0xe07a1c : x < 0.2 ? 0xc9b23a : 0x3f8a3a);
  }
  return mergeTinted(parts);
}

/** Roadside tea stall: wooden kiosk, corrugated roof, counter, kettle and a yellow board. */
function buildTeaStallGeometry(): THREE.BufferGeometry {
  const parts: [THREE.BufferGeometry, number][] = [];
  const add = (g: THREE.BufferGeometry, hex: number): void => { parts.push([g, hex]); };
  const kiosk = new THREE.BoxGeometry(1.7, 1.9, 1.2); kiosk.translate(0, 0.95, 0); add(kiosk, 0x3f6f9a);
  const roof = new THREE.BoxGeometry(2.1, 0.08, 1.55); roof.translate(0, 1.98, 0.05); add(roof, 0x9aa0a4);
  const counter = new THREE.BoxGeometry(1.75, 0.1, 0.36); counter.translate(0, 1.02, 0.74); add(counter, 0x7a5230);
  const front = new THREE.BoxGeometry(1.5, 0.5, 0.05); front.translate(0, 1.35, 0.62); add(front, 0x2e4f70);
  const kettle = new THREE.CylinderGeometry(0.12, 0.14, 0.24, 8); kettle.translate(0.45, 1.19, 0.62); add(kettle, 0xc8ccd0);
  const board = new THREE.BoxGeometry(1.5, 0.3, 0.05); board.translate(0, 1.8, 0.63); add(board, 0xe8b52a);
  for (const x of [-0.75, 0.75]) for (const z of [-0.55, 0.55]) {
    const leg = new THREE.BoxGeometry(0.06, 0.16, 0.06); leg.translate(x, 0.08, z); add(leg, 0x4a3626);
  }
  return mergeTinted(parts);
}

/** India Mark II hand pump on a concrete apron. */
function buildHandPumpGeometry(): THREE.BufferGeometry {
  const parts: [THREE.BufferGeometry, number][] = [];
  const add = (g: THREE.BufferGeometry, hex: number): void => { parts.push([g, hex]); };
  const apron = new THREE.BoxGeometry(0.9, 0.1, 0.9); apron.translate(0, 0.05, 0); add(apron, 0x8d8a82);
  const body = new THREE.CylinderGeometry(0.1, 0.13, 1.15, 8); body.translate(0, 0.68, 0); add(body, 0x2f4a3c);
  const head = new THREE.CylinderGeometry(0.14, 0.11, 0.16, 8); head.translate(0, 1.3, 0); add(head, 0x3a5a48);
  const spout = new THREE.BoxGeometry(0.42, 0.07, 0.08); spout.translate(0.22, 0.9, 0); add(spout, 0x2f4a3c);
  const handle = new THREE.BoxGeometry(0.7, 0.06, 0.06); handle.rotateZ(0.32); handle.translate(-0.22, 1.38, 0); add(handle, 0x4a4f52);
  return mergeTinted(parts);
}

/** Parked bicycle (two wheels, frame, saddle, handlebar). */
function buildCycleGeometry(): THREE.BufferGeometry {
  const parts: [THREE.BufferGeometry, number][] = [];
  const add = (g: THREE.BufferGeometry, hex: number): void => { parts.push([g, hex]); };
  for (const x of [-0.52, 0.52]) {
    const w = new THREE.CylinderGeometry(0.33, 0.33, 0.05, 12); w.rotateX(Math.PI / 2); w.translate(x, 0.33, 0); add(w, 0x24211f);
  }
  const frame = new THREE.BoxGeometry(0.95, 0.06, 0.05); frame.rotateZ(-0.12); frame.translate(0, 0.6, 0); add(frame, 0x30343a);
  const seatPost = new THREE.BoxGeometry(0.05, 0.45, 0.05); seatPost.translate(-0.28, 0.72, 0); add(seatPost, 0x30343a);
  const saddle = new THREE.BoxGeometry(0.26, 0.07, 0.14); saddle.translate(-0.3, 0.96, 0); add(saddle, 0x2a2220);
  const stem = new THREE.BoxGeometry(0.05, 0.5, 0.05); stem.translate(0.42, 0.78, 0); add(stem, 0x30343a);
  const bar = new THREE.BoxGeometry(0.05, 0.05, 0.52); bar.translate(0.42, 1.02, 0); add(bar, 0x3a3d42);
  return mergeTinted(parts);
}

/** toNonIndexed() that tolerates geometries which are already non-indexed. */
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  return g.index ? g.toNonIndexed() : g;
}

function buildPoleGeometry(): THREE.BufferGeometry {
  const pole = new THREE.CylinderGeometry(0.07, 0.11, 6.4, 6);
  pole.translate(0, 3.2, 0);
  const base = new THREE.CylinderGeometry(0.2, 0.24, 0.5, 6);
  base.translate(0, 0.25, 0);
  const arm = new THREE.BoxGeometry(2.3, 0.09, 0.09);
  arm.rotateZ(-0.12);
  arm.translate(1.05, 6.35, 0);
  const head = new THREE.BoxGeometry(0.78, 0.16, 0.3);
  head.translate(2.15, 6.2, 0);
  const merged = mergeGeometries([flat(pole), flat(base), flat(arm), flat(head)], false);
  pole.dispose(); base.dispose(); arm.dispose(); head.dispose();
  if (!merged) throw new Error('streetlight geometry merge failed');
  merged.computeVertexNormals();
  return merged;
}

function buildLampGeometry(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(0.6, 0.06, 0.22);
  g.translate(2.15, 6.1, 0);
  return g;
}

function buildCanopyGeometry(): THREE.BufferGeometry {
  const a = new THREE.IcosahedronGeometry(1, 1);
  a.scale(1, 0.82, 1);
  const b = new THREE.IcosahedronGeometry(0.72, 1);
  b.scale(1, 0.85, 1);
  b.translate(0.38, 0.42, 0.12);
  const c = new THREE.IcosahedronGeometry(0.62, 1);
  c.scale(1, 0.8, 1);
  c.translate(-0.4, 0.34, -0.16);
  const merged = mergeGeometries([flat(a), flat(b), flat(c)], false);
  a.dispose(); b.dispose(); c.dispose();
  if (!merged) throw new Error('canopy merge failed');
  merged.computeVertexNormals();
  return merged;
}

function buildTrunkGeometry(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.035, 0.06, 1, 6);
  g.translate(0, 0.5, 0);
  return g;
}

/** Concrete electricity pole with a crossarm and three insulators (y = 0 at the base). */
function buildUtilityPoleGeometry(): THREE.BufferGeometry {
  const shaft = new THREE.CylinderGeometry(0.075, 0.12, 6.9, 6);
  shaft.translate(0, 3.45, 0);
  const arm = new THREE.BoxGeometry(1.6, 0.08, 0.08);
  arm.translate(0, 6.55, 0);
  const parts: THREE.BufferGeometry[] = [flat(shaft), flat(arm)];
  for (const x of [-0.58, 0, 0.58]) {
    const ins = new THREE.BoxGeometry(0.09, 0.17, 0.09);
    ins.translate(x, 6.68, 0);
    parts.push(flat(ins));
  }
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error('utility pole geometry merge failed');
  merged.computeVertexNormals();
  return merged;
}

/** Transformer drum clamped to a pole (origin = drum centre). */
function buildTransformerGeometry(): THREE.BufferGeometry {
  const drum = new THREE.CylinderGeometry(0.29, 0.29, 0.58, 10);
  const lid = new THREE.CylinderGeometry(0.31, 0.31, 0.07, 10);
  lid.translate(0, 0.3, 0);
  const merged = mergeGeometries([flat(drum), flat(lid)], false);
  drum.dispose(); lid.dispose();
  if (!merged) throw new Error('transformer geometry merge failed');
  merged.computeVertexNormals();
  return merged;
}

/** One cable segment: a 5 cm square bar, 1 m long along local +Z. */
function buildCableGeometry(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(0.045, 0.045, 1);
  return g;
}

/* ------------------------------------------------------------------ *
 *  Cable generation (deterministic, per chunk)
 * ------------------------------------------------------------------ */

/** A utility pole standing at ground level. */
interface UtilityPole {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** this pole carries a transformer drum */
  transformer: boolean;
}

/** One straight piece of a catenary wire between two poles. */
interface CableSegment {
  /** start point */
  ax: number; ay: number; az: number;
  /** end point */
  bx: number; by: number; bz: number;
}

interface ChunkCables {
  poles: UtilityPole[];
  segments: CableSegment[];
}

/**
 * Split a sagging span into straight pieces. A catenary is approximated with
 * a parabola: the wire sags by `sag` metres at mid-span.
 */
function catenary(a: THREE.Vector3, b: THREE.Vector3, sag: number, pieces: number, out: CableSegment[]): void {
  const n = Math.max(2, pieces);
  const prev = new THREE.Vector3();
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = new THREE.Vector3().lerpVectors(a, b, t);
    p.y -= 4 * sag * t * (1 - t);
    if (i > 0) {
      out.push({ ax: prev.x, ay: prev.y, az: prev.z, bx: p.x, by: p.y, bz: p.z });
    }
    prev.copy(p);
  }
}

/**
 * Derive utility poles and overhead wires for one chunk from its road pieces.
 * Poles march along one side of every street; wires sag between neighbouring
 * poles and, every now and then, a bundle crosses the street.
 */
export function buildChunkCables(data: ChunkData): ChunkCables {
  const poles: UtilityPole[] = [];
  const segments: CableSegment[] = [];
  const rnd = seededRandom(((data.cx * 73856093) ^ (data.cz * 19349663)) >>> 0);

  for (const piece of data.roads) {
    if (!CABLE_ROADS.has(piece.h)) continue;
    if (piece.b) continue; // no poles on bridges
    if (piece.w < 4.2) continue;
    const pts = piece.p;
    const count = pts.length >> 1;
    if (count < 2) continue;
    const elev = piece.e;

    // walk the polyline, dropping a pole every ~26 m
    const spacing = 24 + rnd() * 6;
    const side = rnd() < 0.5 ? 1 : -1;
    const halfW = piece.w / 2;
    const station: { x: number; y: number; z: number; ox: number; oy: number; oz: number }[] = [];
    let acc = 0;
    let next = 10 + rnd() * 8;
    for (let i = 0; i < count - 1; i++) {
      const ax = pts[i * 2], az = pts[i * 2 + 1];
      const bx = pts[i * 2 + 2], bz = pts[i * 2 + 3];
      const dx = bx - ax, dz = bz - az;
      const seg = Math.hypot(dx, dz);
      if (seg < 1e-4) continue;
      const tx = dx / seg, tz = dz / seg;
      const nx = -tz, nz = tx;
      let s = next - acc;
      while (s < seg) {
        const off = halfW + 0.75 + rnd() * 0.35;
        const py = elev ? elev[i] + (elev[i + 1] - elev[i]) * (s / seg) : 0;
        const px = ax + tx * s + nx * side * off;
        const pz = az + tz * s + nz * side * off;
        // mirror point on the far side of the carriageway (crossing wires)
        const ox = ax + tx * s + nx * -side * (halfW + 0.6);
        const oz = az + tz * s + nz * -side * (halfW + 0.6);
        station.push({ x: px, y: py, z: pz, ox, oy: py, oz });
        next += spacing;
        s = next - acc;
      }
      acc += seg;
    }

    // poles (leaning very slightly, like the real ones)
    for (const p of station) {
      poles.push({
        x: p.x,
        y: p.y,
        z: p.z,
        yaw: rnd() * Math.PI * 2,
        transformer: rnd() < 0.11,
      });
    }

    // wires between neighbouring poles
    const topY = 6.62;
    for (let i = 0; i + 1 < station.length; i++) {
      const a = station[i], b = station[i + 1];
      const span = Math.hypot(b.x - a.x, b.z - a.z);
      if (span < 4 || span > 44) continue;
      const a0 = new THREE.Vector3(a.x, a.y + topY, a.z);
      const b0 = new THREE.Vector3(b.x, b.y + topY, b.z);
      // two wires: a distribution line and a slightly lower telecom line
      catenary(a0, b0, Math.min(0.9, 0.035 * span), 5, segments);
      const a1 = a0.clone(); a1.y -= 0.55;
      const b1 = b0.clone(); b1.y -= 0.55;
      catenary(a1, b1, Math.min(0.75, 0.03 * span), 4, segments);
    }

    // an occasional bundle crossing the street to the opposite kerb
    for (let i = 0; i < station.length; i += 3) {
      if (rnd() > 0.42) continue;
      const p = station[i];
      const a0 = new THREE.Vector3(p.x, p.y + topY, p.z);
      const b0 = new THREE.Vector3(p.ox, p.oy + topY - 0.15, p.oz);
      catenary(a0, b0, 0.55, 3, segments);
    }
  }

  return { poles, segments };
}

/* ------------------------------------------------------------------ *
 *  PropsField
 * ------------------------------------------------------------------ */

export class PropsField {
  private poleMesh: THREE.InstancedMesh;
  private lampMesh: THREE.InstancedMesh;
  private trunkMesh: THREE.InstancedMesh;
  private canopyMesh: THREE.InstancedMesh;
  private utilityPoleMesh: THREE.InstancedMesh;
  private transformerMesh: THREE.InstancedMesh;
  private cableMesh: THREE.InstancedMesh;
  // street life: hand carts, tea stalls, hand pumps, parked cycles
  private thelaMesh: THREE.InstancedMesh;
  private teaMesh: THREE.InstancedMesh;
  private pumpMesh: THREE.InstancedMesh;
  private cycleMesh: THREE.InstancedMesh;
  private lightSources = new Map<string, LightSpot[]>();
  private treeSources = new Map<string, TreeSpot[]>();
  private cableSources = new Map<string, ChunkCables>();
  private streetSources = new Map<string, StreetProp[]>();
  private dirty = true;
  private night = false;
  private dummy = new THREE.Object3D();
  private color = new THREE.Color();
  private group = new THREE.Group();
  private zAxis = new THREE.Vector3(0, 0, 1);
  private dir = new THREE.Vector3();
  private mid = new THREE.Vector3();

  constructor(scene: THREE.Scene, mats: Materials) {
    this.poleMesh = new THREE.InstancedMesh(buildPoleGeometry(), mats.metal, MAX_LIGHTS);
    this.poleMesh.count = 0;
    this.poleMesh.frustumCulled = false;
    this.poleMesh.castShadow = false;
    this.poleMesh.receiveShadow = true;

    const lampMat = new THREE.MeshBasicMaterial({ color: 0xffd98a, fog: true, toneMapped: false });
    this.lampMesh = new THREE.InstancedMesh(buildLampGeometry(), lampMat, MAX_LIGHTS);
    this.lampMesh.count = 0;
    this.lampMesh.frustumCulled = false;
    this.lampMesh.visible = false;

    this.trunkMesh = new THREE.InstancedMesh(buildTrunkGeometry(), mats.trunk, MAX_TREES);
    this.trunkMesh.count = 0;
    this.trunkMesh.frustumCulled = false;
    this.trunkMesh.castShadow = true;

    this.canopyMesh = new THREE.InstancedMesh(buildCanopyGeometry(), mats.canopy, MAX_TREES);
    this.canopyMesh.count = 0;
    this.canopyMesh.frustumCulled = false;
    this.canopyMesh.castShadow = true;

    this.utilityPoleMesh = new THREE.InstancedMesh(buildUtilityPoleGeometry(), mats.concrete, MAX_UTILITY_POLES);
    this.utilityPoleMesh.count = 0;
    this.utilityPoleMesh.frustumCulled = false;
    this.utilityPoleMesh.castShadow = true;

    this.transformerMesh = new THREE.InstancedMesh(buildTransformerGeometry(), mats.metal, MAX_TRANSFORMERS);
    this.transformerMesh.count = 0;
    this.transformerMesh.frustumCulled = false;
    this.transformerMesh.castShadow = true;

    const cableMat = new THREE.MeshStandardMaterial({ color: 0x1b1b1e, roughness: 0.85, metalness: 0.1 });
    this.cableMesh = new THREE.InstancedMesh(buildCableGeometry(), cableMat, MAX_CABLES);
    this.cableMesh.count = 0;
    this.cableMesh.frustumCulled = false;
    this.cableMesh.castShadow = false;

    // street furniture: one shared vertex-coloured material, 4 instanced meshes
    const streetMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86, metalness: 0.05, vertexColors: true });
    const mkStreet = (geo: THREE.BufferGeometry, cap: number): THREE.InstancedMesh => {
      const im = new THREE.InstancedMesh(geo, streetMat, cap);
      im.count = 0;
      im.frustumCulled = false;
      im.castShadow = true;
      im.receiveShadow = true;
      return im;
    };
    this.thelaMesh = mkStreet(buildThelaGeometry(), 140);
    this.teaMesh = mkStreet(buildTeaStallGeometry(), 120);
    this.pumpMesh = mkStreet(buildHandPumpGeometry(), 160);
    this.cycleMesh = mkStreet(buildCycleGeometry(), 180);

    this.group.add(
      this.poleMesh, this.lampMesh, this.trunkMesh, this.canopyMesh,
      this.utilityPoleMesh, this.transformerMesh, this.cableMesh,
      this.thelaMesh, this.teaMesh, this.pumpMesh, this.cycleMesh,
    );
    this.group.name = 'props-field';
    scene.add(this.group);
  }

  /**
   * Register the props of one chunk.
   * `data` is optional: when the chunk data is supplied, utility poles and
   * overhead cables are derived from its road pieces.
   */
  addChunk(key: string, lights: LightSpot[], trees: TreeSpot[], data?: ChunkData, street?: StreetProp[]): void {
    if (lights.length) this.lightSources.set(key, lights);
    if (trees.length) this.treeSources.set(key, trees);
    if (data) {
      const cables = buildChunkCables(data);
      if (cables.poles.length || cables.segments.length) this.cableSources.set(key, cables);
    }
    if (street && street.length) this.streetSources.set(key, street);
    this.dirty = true;
  }

  removeChunk(key: string): void {
    const a = this.lightSources.delete(key);
    const b = this.treeSources.delete(key);
    const c = this.cableSources.delete(key);
    const d = this.streetSources.delete(key);
    if (a || b || c || d) this.dirty = true;
  }

  setNight(night: boolean): void {
    if (this.night === night) return;
    this.night = night;
    this.lampMesh.visible = night;
  }

  /** Rebuild instance buffers when the active set changed. */
  update(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const d = this.dummy, c = this.color;

    let li = 0;
    for (const list of this.lightSources.values()) {
      for (const s of list) {
        if (li >= MAX_LIGHTS) break;
        d.position.set(s.x, s.y, s.z);
        d.rotation.set(0, s.yaw, 0);
        d.scale.set(1, 1, 1);
        d.updateMatrix();
        this.poleMesh.setMatrixAt(li, d.matrix);
        this.lampMesh.setMatrixAt(li, d.matrix);
        li++;
      }
    }
    this.poleMesh.count = li;
    this.lampMesh.count = li;
    this.poleMesh.instanceMatrix.needsUpdate = true;
    this.lampMesh.instanceMatrix.needsUpdate = true;

    let ti = 0;
    for (const list of this.treeSources.values()) {
      for (const s of list) {
        if (ti >= MAX_TREES) break;
        const kind = Math.max(0, Math.min(4, s.kind));
        // per-kind proportions: neem / ashoka / mango / peepal / banyan
        const trunkScale = TREE_TRUNK_SCALE[kind];
        const trunkH = s.h * TREE_TRUNK_H[kind];
        d.position.set(s.x, 0, s.z);
        d.rotation.set(0, (s.x * 0.37 + s.z * 0.73) % 6.28, 0);
        d.scale.set((s.h * 0.12 + 0.6) * trunkScale, trunkH, (s.h * 0.12 + 0.6) * trunkScale);
        d.updateMatrix();
        this.trunkMesh.setMatrixAt(ti, d.matrix);
        const cs = s.h * 0.3;
        // per-kind canopy silhouette
        const cz = TREE_CANOPY_Z[kind];
        const cy = TREE_CANOPY_Y[kind];
        d.position.set(s.x, trunkH * 0.92, s.z);
        d.scale.set(cs * cz, cs * cy, cs * cz);
        d.updateMatrix();
        this.canopyMesh.setMatrixAt(ti, d.matrix);
        // mix two greens by a per-tree hash so each canopy is unique
        const hsh = Math.abs(Math.sin(s.x * 12.9898 + s.z * 78.233) * 43758.5453) % 1;
        const a = TREE_COLORS[kind], b = TREE_COLORS2[kind];
        c.setRGB(a[0] + (b[0] - a[0]) * hsh, a[1] + (b[1] - a[1]) * hsh, a[2] + (b[2] - a[2]) * hsh);
        this.canopyMesh.setColorAt(ti, c);
        ti++;
      }
    }
    // zero out the remaining trunk/canopy slots so stale instances never render
    if (ti < this.trunkMesh.count) {
      d.position.set(0, -1000, 0);
      d.scale.set(0.001, 0.001, 0.001);
      d.rotation.set(0, 0, 0);
      d.updateMatrix();
      for (let k = ti; k < this.trunkMesh.count; k++) {
        this.trunkMesh.setMatrixAt(k, d.matrix);
        this.canopyMesh.setMatrixAt(k, d.matrix);
      }
    }
    this.trunkMesh.count = ti;
    this.canopyMesh.count = ti;
    this.trunkMesh.instanceMatrix.needsUpdate = true;
    this.canopyMesh.instanceMatrix.needsUpdate = true;
    if (this.canopyMesh.instanceColor) this.canopyMesh.instanceColor.needsUpdate = true;

    this.updateCables();
    this.updateStreet();
  }

  /** Rebuild the thela / tea stall / hand pump / cycle instance buffers. */
  private updateStreet(): void {
    const d = this.dummy;
    const meshes: Record<StreetPropType, THREE.InstancedMesh> = {
      thela: this.thelaMesh, teastall: this.teaMesh, handpump: this.pumpMesh, cycle: this.cycleMesh,
    };
    const used: Record<StreetPropType, number> = { thela: 0, teastall: 0, handpump: 0, cycle: 0 };
    const caps: Record<StreetPropType, number> = {
      thela: this.thelaMesh.instanceMatrix.count, teastall: this.teaMesh.instanceMatrix.count,
      handpump: this.pumpMesh.instanceMatrix.count, cycle: this.cycleMesh.instanceMatrix.count,
    };
    for (const list of this.streetSources.values()) {
      for (const p of list) {
        const mesh = meshes[p.type];
        const i = used[p.type];
        if (i >= caps[p.type]) continue;
        d.position.set(p.x, p.y, p.z);
        d.rotation.set(0, p.yaw, 0);
        d.scale.set(p.s, p.s, p.s);
        d.updateMatrix();
        mesh.setMatrixAt(i, d.matrix);
        used[p.type] = i + 1;
      }
    }
    (Object.keys(meshes) as StreetPropType[]).forEach((t) => {
      const mesh = meshes[t];
      const n = used[t];
      if (n < mesh.count) {
        d.position.set(0, -1000, 0);
        d.rotation.set(0, 0, 0);
        d.scale.set(0.001, 0.001, 0.001);
        d.updateMatrix();
        for (let k = n; k < mesh.count; k++) mesh.setMatrixAt(k, d.matrix);
      }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
    });
  }

  /** Rebuild the utility pole / transformer / cable instance buffers. */
  private updateCables(): void {
    const d = this.dummy;
    let pi = 0, ti = 0, ci = 0;

    for (const set of this.cableSources.values()) {
      for (const p of set.poles) {
        if (pi >= MAX_UTILITY_POLES) break;
        d.position.set(p.x, p.y, p.z);
        d.rotation.set(0, p.yaw, 0);
        d.scale.set(1, 1, 1);
        d.updateMatrix();
        this.utilityPoleMesh.setMatrixAt(pi, d.matrix);
        pi++;
        if (p.transformer && ti < MAX_TRANSFORMERS) {
          d.position.set(p.x, p.y + 5.05, p.z);
          d.updateMatrix();
          this.transformerMesh.setMatrixAt(ti, d.matrix);
          ti++;
        }
      }
      for (const s of set.segments) {
        if (ci >= MAX_CABLES) break;
        this.dir.set(s.bx - s.ax, s.by - s.ay, s.bz - s.az);
        const len = this.dir.length();
        if (len < 1e-4) continue;
        this.dir.multiplyScalar(1 / len);
        this.mid.set((s.ax + s.bx) / 2, (s.ay + s.by) / 2, (s.az + s.bz) / 2);
        d.position.copy(this.mid);
        d.quaternion.setFromUnitVectors(this.zAxis, this.dir);
        d.scale.set(1, 1, len);
        d.updateMatrix();
        this.cableMesh.setMatrixAt(ci, d.matrix);
        ci++;
      }
    }

    // hide the leftovers of a previous (larger) set
    const hide = (mesh: THREE.InstancedMesh, used: number): void => {
      if (used >= mesh.count) return;
      d.position.set(0, -1000, 0);
      d.rotation.set(0, 0, 0);
      d.quaternion.identity();
      d.scale.set(0.001, 0.001, 0.001);
      d.updateMatrix();
      for (let k = used; k < mesh.count; k++) mesh.setMatrixAt(k, d.matrix);
      mesh.instanceMatrix.needsUpdate = true;
    };
    hide(this.utilityPoleMesh, pi);
    hide(this.transformerMesh, ti);
    hide(this.cableMesh, ci);

    this.utilityPoleMesh.count = pi;
    this.transformerMesh.count = ti;
    this.cableMesh.count = ci;
    this.utilityPoleMesh.instanceMatrix.needsUpdate = true;
    this.transformerMesh.instanceMatrix.needsUpdate = true;
    this.cableMesh.instanceMatrix.needsUpdate = true;
  }

  get lightCount(): number {
    let n = 0;
    for (const l of this.lightSources.values()) n += l.length;
    return Math.min(n, MAX_LIGHTS);
  }
  get treeCount(): number {
    let n = 0;
    for (const l of this.treeSources.values()) n += l.length;
    return Math.min(n, MAX_TREES);
  }
  get cableCount(): number {
    let n = 0;
    for (const l of this.cableSources.values()) n += l.segments.length;
    return Math.min(n, MAX_CABLES);
  }
  get utilityPoleCount(): number {
    let n = 0;
    for (const l of this.cableSources.values()) n += l.poles.length;
    return Math.min(n, MAX_UTILITY_POLES);
  }
}
