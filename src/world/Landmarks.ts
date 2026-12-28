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
import type { Collider, SpatialHash } from './SpatialHash';
import { GeoBuilder } from './GeomUtil';
import { ATLAS, atlasUV } from './Textures';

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
  private homeWall = new GeoBuilder();
  private homeDetail = new GeoBuilder();
  private homeConcrete = new GeoBuilder();
  private homeSignMaterial: THREE.MeshStandardMaterial | null = null;
  private homeColliders: Collider[] = [];
  private scene: THREE.Scene;
  private mats: Materials;
  private group = new THREE.Group();
  private trainBuiltDone = false;
  private terrainFn: ((x: number, z: number) => number) | null = null;
  setTerrainSampler(fn: (x: number, z: number) => number): void { this.terrainFn = fn; }

  constructor(scene: THREE.Scene, manifest: Manifest, mats: Materials) {
    this.scene = scene;
    this.mats = mats;
    this.stunts = manifest.landmarks.stunts.slice();
    this.group.name = 'landmarks';
    this.buildChaurahas(manifest);
    this.buildStuntRamps(manifest);
    this.buildStationShell(manifest);
    this.buildHome(manifest);
    this.flush();
    scene.add(this.group);
  }

  // -------------------------------------------------------------------------
  // Prabhanshu Shukla's house: start location on the Civil Lines service lane.
  // Two-storey courtyard home, porch with two columns, boundary wall with an
  // open gate, rooftop water tank and a Hindi/English name board over the gate.
  // -------------------------------------------------------------------------
  private buildHome(manifest: Manifest): void {
    const h = manifest.landmarks.home;
    if (!h) return;
    const baseY = h.y ?? 0;
    const homeGroup = new THREE.Group();
    homeGroup.position.y = baseY;
    this.group.add(homeGroup);
    const W = this.homeWall, D = this.homeDetail, C = this.homeConcrete;
    const hx = h.x, gz = h.gateZ;
    const wuv = 1; // addBox UVs are in metres; the wall material repeats every 3.4 m
    const x0 = hx - 6, x1 = hx + 6;            // house footprint 12 m wide
    const zBack = gz - 16.4;                   // back plot wall
    const zFront = zBack + 8.5;                // house front wall (7.9 m behind the gate)
    const zc = (zBack + zFront) / 2;
    const halfZ = (zFront - zBack) / 2;        // 4.25 m
    const floorY = 3.3, wallH = 6.8;
    const px0 = hx - 11, px1 = hx + 11;        // plot side walls
    const gateHalf = 3.4;
    const cream: [number, number, number] = [0.95, 0.88, 0.78];
    const peach: [number, number, number] = [0.96, 0.82, 0.71];
    const plinth: [number, number, number] = [0.82, 0.78, 0.72];

    // ---- main two-storey block ----
    W.addBox(hx, zc, 0, floorY, 6, halfZ, cream[0], cream[1], cream[2], 0, wuv);
    W.addBox(hx, zc, floorY, wallH, 6, halfZ, peach[0], peach[1], peach[2], 0, wuv);
    // plinth band, floor slab band and roof slab
    C.addBox(hx, zc, 0, 0.45, 6.06, halfZ + 0.06, plinth[0], plinth[1], plinth[2]);
    C.addBox(hx, zc, floorY - 0.14, floorY + 0.08, 6.18, halfZ + 0.18, 0.85, 0.83, 0.79);
    C.addBox(hx, zc, wallH, wallH + 0.22, 6.22, halfZ + 0.22, 0.8, 0.78, 0.74);
    // parapet on the roof edge
    const parH = wallH + 0.22, parTop = parH + 0.55;
    W.addBox(hx, zFront + 0.08, parH, parTop, 6.22, 0.14, 0.9, 0.82, 0.72, 0, wuv);
    W.addBox(hx, zBack - 0.08, parH, parTop, 6.22, 0.14, 0.9, 0.82, 0.72, 0, wuv);
    W.addBox(x0 - 0.08, zc, parH, parTop, 0.14, halfZ + 0.08, 0.9, 0.82, 0.72, 0, wuv);
    W.addBox(x1 + 0.08, zc, parH, parTop, 0.14, halfZ + 0.08, 0.9, 0.82, 0.72, 0, wuv);
    // rooftop water tank (black plastic)
    C.addCylinder(x1 - 1.9, zBack + 1.9, parH, parH + 1.35, 0.55, 0.55, 10, 0.07, 0.07, 0.08, true);

    // ---- paved courtyard inside the boundary wall ----
    C.addBox(hx, (gz + zBack) / 2, 0, 0.045, 10.8, (gz - zBack) / 2 - 0.16, 0.68, 0.65, 0.6);

    // ---- porch: slab on two columns, driveway floor up to the gate ----
    const porchDepth = 4.4;
    C.addBox(hx, zFront + porchDepth / 2, floorY - 0.06, floorY + 0.2, 3.65, porchDepth / 2 + 0.08, 0.86, 0.84, 0.8);
    for (const sx of [-1, 1]) {
      W.addBox(hx + sx * 3.3, zFront + porchDepth - 0.25, 0.07, floorY - 0.06, 0.17, 0.17, cream[0], cream[1], cream[2], 0, wuv);
    }
    C.addBox(hx, (zFront + porchDepth + gz) / 2, 0.045, 0.08, 3.5, (gz - (zFront + porchDepth)) / 2 + 0.05, 0.74, 0.72, 0.68);

    // ---- boundary wall with open gate + pillars + arch beam ----
    const wallTop = 1.65;
    const wallCol: [number, number, number] = [0.9, 0.82, 0.72];
    const halfSpan = (px1 - hx - gateHalf) / 2; // width of each front wall segment / 2
    W.addBox((px0 + hx - gateHalf) / 2, gz, 0, wallTop, halfSpan, 0.14, wallCol[0], wallCol[1], wallCol[2], 0, wuv);
    W.addBox((hx + gateHalf + px1) / 2, gz, 0, wallTop, halfSpan, 0.14, wallCol[0], wallCol[1], wallCol[2], 0, wuv);
    W.addBox(px0, (gz + zBack) / 2, 0, wallTop, 0.14, (gz - zBack) / 2, wallCol[0], wallCol[1], wallCol[2], 0, wuv);
    W.addBox(px1, (gz + zBack) / 2, 0, wallTop, 0.14, (gz - zBack) / 2, wallCol[0], wallCol[1], wallCol[2], 0, wuv);
    W.addBox(hx, zBack, 0, wallTop, 11, 0.14, wallCol[0], wallCol[1], wallCol[2], 0, wuv);
    // wall coping
    C.addBox((px0 + hx - gateHalf) / 2, gz, wallTop, wallTop + 0.09, halfSpan + 0.02, 0.2, plinth[0], plinth[1], plinth[2]);
    C.addBox((hx + gateHalf + px1) / 2, gz, wallTop, wallTop + 0.09, halfSpan + 0.02, 0.2, plinth[0], plinth[1], plinth[2]);
    // gate pillars + arch beam carrying the name board
    for (const sx of [-1, 1]) {
      W.addBox(hx + sx * (gateHalf + 0.15), gz, 0, 2.7, 0.25, 0.25, cream[0], cream[1], cream[2], 0, wuv);
      C.addBox(hx + sx * (gateHalf + 0.15), gz, 2.7, 2.86, 0.33, 0.33, 0.82, 0.8, 0.76);
    }
    W.addBox(hx, gz, 2.86, 3.5, gateHalf + 0.4, 0.17, cream[0], cream[1], cream[2], 0, wuv);
    C.addBox(hx, gz, 3.5, 3.6, gateHalf + 0.46, 0.23, plinth[0], plinth[1], plinth[2]);
    // open gate leaves (dark metal) swung inward along the driveway edges
    for (const sx of [-1, 1]) {
      C.addBox(hx + sx * (gateHalf - 0.34), gz - 0.92, 0.1, 1.7, 0.06, 0.9, 0.12, 0.13, 0.15);
    }

    // ---- facade panels: door + windows (shared facade atlas) ----
    const panel = (cx: number, cz: number, nx: number, nz: number, tCenter: number, width: number, y0: number, y1: number, cell: number): void => {
      const [u0, v0, u1, v1] = atlasUV(cell);
      const tx = nz, tz = -nx; // to the viewer's right, looking at the face from outside
      const px = cx + tx * tCenter + nx * 0.035, pz = cz + tz * tCenter + nz * 0.035;
      const hw = width / 2;
      const bl = [px - tx * hw, y0, pz - tz * hw], br = [px + tx * hw, y0, pz + tz * hw];
      const tr = [px + tx * hw, y1, pz + tz * hw], tl = [px - tx * hw, y1, pz - tz * hw];
      D.addQuad(bl, br, tr, tl, [u0, v0], [u1, v0], [u1, v1], [u0, v1], 1, 1, 1, nx, 0, nz);
    };
    // front (faces +z, the lane)
    panel(hx, zFront, 0, 1, 0, 1.6, 0, 2.55, ATLAS.DOOR);
    panel(hx, zFront, 0, 1, -4.1, 1.8, 1.15, 2.6, ATLAS.WINDOWS[1]);
    panel(hx, zFront, 0, 1, 4.1, 1.8, 1.15, 2.6, ATLAS.WINDOWS[2]);
    panel(hx, zFront, 0, 1, -4.1, 1.7, 4.05, 5.45, ATLAS.WINDOWS[0]);
    panel(hx, zFront, 0, 1, 0, 1.7, 4.05, 5.45, ATLAS.WINDOWS[3]);
    panel(hx, zFront, 0, 1, 4.1, 1.7, 4.05, 5.45, ATLAS.WINDOWS[1]);
    // east side (+x)
    for (const t of [-2.2, 2.2]) {
      panel(x1, zc, 1, 0, t, 1.6, 1.15, 2.6, ATLAS.WINDOWS[0]);
      panel(x1, zc, 1, 0, t, 1.5, 4.05, 5.45, ATLAS.WINDOWS[2]);
    }
    // west side (-x)
    for (const t of [-2.2, 2.2]) {
      panel(x0, zc, -1, 0, t, 1.6, 1.15, 2.6, ATLAS.WINDOWS[2]);
      panel(x0, zc, -1, 0, t, 1.5, 4.05, 5.45, ATLAS.WINDOWS[1]);
    }
    // back (-z)
    for (const t of [-3.2, 3.2]) {
      panel(hx, zBack, 0, -1, t, 1.6, 1.15, 2.6, ATLAS.WINDOWS[3]);
      panel(hx, zBack, 0, -1, t, 1.5, 4.05, 5.45, ATLAS.WINDOWS[0]);
    }
    panel(hx, zBack, 0, -1, 0, 1.7, 4.05, 5.45, ATLAS.WINDOWS[2]);

    // ---- name board over the gate ----
    this.addHomeNamePlate(hx, 3.18, gz + 0.19, h.hi, `${h.n}  ·  CIVIL LINES`);

    // ---- collision rings ----
    const box = (bx0: number, bz0: number, bx1: number, bz1: number): void => {
      this.homeColliders.push({
        id: 0, stamp: 0, pts: [bx0, bz0, bx1, bz0, bx1, bz1, bx0, bz1],
        minX: bx0, minZ: bz0, maxX: bx1, maxZ: bz1,
      });
    };
    box(x0 - 0.3, zBack - 0.3, x1 + 0.3, zFront + 0.3);          // house block
    box(px0 - 0.2, gz - 0.16, hx - gateHalf, gz + 0.16);          // front wall left
    box(hx + gateHalf, gz - 0.16, px1 + 0.2, gz + 0.16);          // front wall right
    box(px0 - 0.16, zBack, px0 + 0.16, gz);                       // west boundary wall
    box(px1 - 0.16, zBack, px1 + 0.16, gz);                       // east boundary wall
    box(px0, zBack - 0.16, px1, zBack + 0.16);                    // back wall
    for (const sx of [-1, 1]) {
      const px = hx + sx * (gateHalf + 0.15);
      box(px - 0.26, gz - 0.26, px + 0.26, gz + 0.26);           // gate pillars
      const gx = hx + sx * (gateHalf - 0.34);
      box(gx - 0.07, gz - 1.84, gx + 0.07, gz - 0.02);            // open gate leaves
      const cx = hx + sx * 3.3;
      box(cx - 0.18, zFront + porchDepth - 0.43, cx + 0.18, zFront + porchDepth - 0.07); // porch columns
    }

    this.flushInto('landmark-home-wall', this.homeWall, this.mats.wall, homeGroup);
    this.flushInto('landmark-home-detail', this.homeDetail, this.mats.detail, homeGroup);
    this.flushInto('landmark-home-concrete', this.homeConcrete, this.mats.concrete, homeGroup);
  }

  private addHomeNamePlate(x: number, y: number, z: number, hi: string, en: string): void {
    const canvas = document.createElement('canvas');
    canvas.width = 1024; canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#5a1712';
    ctx.fillRect(0, 0, 1024, 128);
    ctx.strokeStyle = '#ffd23f';
    ctx.lineWidth = 7;
    ctx.strokeRect(8, 8, 1008, 112);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffe9a8';
    ctx.font = "900 46px 'Noto Sans Devanagari','Nirmala UI','Mangal',Arial,sans-serif";
    ctx.fillText(hi, 512, 42);
    ctx.fillStyle = '#ffffff';
    ctx.font = "900 30px Impact,'Arial Black',Arial,sans-serif";
    ctx.fillText(en.toUpperCase(), 512, 96);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, metalness: 0.1, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.35 });
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 0.8), mat);
    plate.position.set(x, y, z);
    plate.name = 'home-nameplate';
    this.group.add(plate);
    this.homeSignMaterial = mat;
  }

  /** Register the house walls and gate with the collision hash (call once after ChunkManager exists). */
  addColliders(hash: SpatialHash): void {
    for (const c of this.homeColliders) hash.addCollider('landmark-home', c);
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
    const baseY = this.terrainFn ? this.terrainFn(this.stationPos!.x, this.stationPos!.z) : 0;
    const stationGroup = new THREE.Group();
    stationGroup.position.y = baseY;
    this.group.add(stationGroup);
    this.train.clear();
    this.buildTrainGeometry(hit.x, hit.z, hit.dx, hit.dz);
    // sign board
    this.addSignBoard(P(0, 0, off + 1.3), yaw, baseY);
    // flush the station shell and the parked train into their own meshes
    this.flushInto('landmark-station', this.station, this.mats.concrete, stationGroup);
    this.flushInto('landmark-train', this.train, this.mats.concrete, stationGroup);
    void mgr;
  }

  private addSignBoard(pos: number[], yaw: number, baseY = 0): void {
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
    board.position.set(pos[0] - nx * 0.2, 3.3 + baseY, pos[2] - nz * 0.2);
    board.rotation.y = Math.atan2(-nx, -nz);
    // two support posts
    const pg = new THREE.BoxGeometry(0.14, 3.3, 0.14);
    const pm = this.mats.metal;
    for (const dx of [-4.6, 4.6]) {
      const post = new THREE.Mesh(pg, pm);
      post.position.set(pos[0] + dx * c, 2.6 + baseY, pos[2] - dx * sn);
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

  /** Height of the ground (real terrain + stunt ramp) at world (x,z). */
  rampHeightAt(x: number, z: number): number {
    const base = this.terrainFn ? this.terrainFn(x, z) : 0;
    for (const r of this.ramps) {
      const c = Math.cos(r.yaw), sn = Math.sin(r.yaw);
      const rx = x - r.x, rz = z - r.z;
      // local x = rx*c - rz*sn ; local z = rx*sn + rz*c
      const lx = rx * c - rz * sn, lz = rx * sn + rz * c;
      if (lx >= 0 && lx <= r.length && Math.abs(lz) <= r.width / 2) return base + (lx / r.length) * r.height;
    }
    return base;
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
  private flushInto(name: string, gb: GeoBuilder, mat: THREE.Material = this.mats.concrete, parent: THREE.Object3D = this.group): void {
    const geo = gb.build();
    gb.clear();
    const existing = this.group.getObjectByName(name) as THREE.Mesh | undefined;
    if (geo) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = name;
      if (existing) {
        existing.geometry.dispose();
        existing.geometry = geo;
      } else {
        parent.add(mesh);
      }
    }
  }

  setNight(night: boolean): void {
    if (this.signMaterial) this.signMaterial.emissiveIntensity = night ? 1.1 : 0.3;
    if (this.homeSignMaterial) this.homeSignMaterial.emissiveIntensity = night ? 1.05 : 0.35;
  }

  dispose(): void {
    const shared = new Set<THREE.Material>([
      this.mats.concrete, this.mats.metal, this.mats.wall, this.mats.detail, this.mats.roof, this.mats.trunk,
    ]);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        const mat = m.material as THREE.MeshStandardMaterial;
        if (shared.has(mat)) return;
        if (mat.map) mat.map.dispose();
        mat.dispose();
      }
    });
    this.scene.remove(this.group);
  }
}

function yawOf(dx: number, dz: number): number {
  return Math.atan2(-dz, dx);
}
