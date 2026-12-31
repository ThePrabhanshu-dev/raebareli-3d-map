/**
 * ChunkManager.ts
 * Streams the baked 250m x 250m real-map chunks around the player.
 *  - dynamic active window: 5x5 High, 3x3 Medium, 2x2 Low
 *  - LRU cache of parsed chunk JSON (instant re-entry)
 *  - incremental builds: at most 2 chunks per frame and a small time budget
 *  - full geometry disposal + collider / prop cleanup on unload
 */
import * as THREE from 'three';
import type { ChunkData, Manifest, RoadPiece } from './types';
import type { Materials } from './Textures';
import { GeoBuilder, flatToVec, seededRandom } from './GeomUtil';
import { addStrip, buildRoadGeometry, roadsideTreeSpots, type RoadSegment, type LightSpot, type Pothole } from './RoadBuilder';
import { buildBuildingGeometry } from './BuildingBuilder';
import { PropsField, type TreeSpot, type StreetProp } from './Props';
import { SpatialHash, type Collider } from './SpatialHash';
import { collectMajorSegments, distToMajor, zoneAt } from './Zones';

const CS = 250;
const CACHE_MAX = 90;

export interface ActiveChunk {
  key: string;
  cx: number;
  cz: number;
  group: THREE.Group;
  data: ChunkData;
  segments: RoadSegment[];
  potholes: Pothole[];
  tris: number;
  draws: number;
  /** textures owned by this chunk that must be disposed on unload */
  ownedTextures: THREE.Texture[];
  /** detail meshes (facade panels, roof props) hidden when the chunk is far away (LOD) */
  lodDetail: THREE.Object3D[];
}

export interface StreetHit {
  name: string;
  hi: string;
  h: string;
  dist: number;
}

/** Scatter deterministic trees inside a park polygon (grid jitter, inside test). */
function scatterTrees(poly: number[], seed: number, maxCount: number, kind: number): TreeSpot[] {
  const out: TreeSpot[] = [];
  const n = poly.length / 2;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = poly[i * 2], z = poly[i * 2 + 1];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const rnd = seededRandom(seed);
  const step = 8.5;
  for (let z = minZ + 4; z < maxZ - 3; z += step) {
    for (let x = minX + 4; x < maxX - 3; x += step) {
      const px = x + (rnd() - 0.5) * 5, pz = z + (rnd() - 0.5) * 5;
      if (rnd() < 0.22) continue;
      if (!pointInRing(poly, n, px, pz)) continue;
      // keep trees away from the polygon border
      if (!pointInRing(poly, n, px + 3, pz) || !pointInRing(poly, n, px - 3, pz) || !pointInRing(poly, n, px, pz + 3) || !pointInRing(poly, n, px, pz - 3)) continue;
      out.push({ x: px, z: pz, h: 5.5 + rnd() * 4.2, kind: pickTreeKind(kind, rnd) });
      if (out.length >= maxCount) return out;
    }
  }
  return out;
}

function pointInRing(pts: number[], n: number, x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2], zi = pts[i * 2 + 1];
    const xj = pts[j * 2], zj = pts[j * 2 + 1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Neem / ashoka / mango, with occasional peepal (3) and banyan (4) trees. */
function pickTreeKind(base: number, rnd: () => number): number {
  const r = rnd();
  if (r < 0.16) return 3; // peepal
  if (r < 0.28) return 4; // banyan
  return (base + Math.floor(rnd() * 3)) % 3;
}

/** Distance from (x,z) to a flat [x,z,...] polyline (meters). */
function distToLine(pts: number[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i], az = pts[i + 1], bx = pts[i + 2], bz = pts[i + 3];
    const dx = bx - ax, dz = bz - az;
    const len2 = dx * dx + dz * dz;
    let t = len2 > 1e-6 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
    if (d < best) best = d;
  }
  return best;
}

/**
 * Ground tint at (x,z) so the terrain blends soil, dust, dry grass, damp earth
 * and paving by the OSM features: green polygons, water, and road proximity.
 * Colours multiply the procedural ground texture (ground material has vertexColors).
 */
function groundTint(x: number, z: number, data: ChunkData): [number, number, number] {
  // inside a park / garden / grass polygon
  for (const g of data.greens) {
    if (pointInRing(g.p, g.p.length / 2, x, z)) return [0.72, 0.92, 0.56];
  }
  // damp earth next to the Sai River, canals, drains and ponds
  for (const w of data.waterways) if (distToLine(w.p, x, z) < 9) return [0.7, 0.76, 0.6];
  for (const w of data.waterAreas) if (distToLine(w.p, x, z) < 9) return [0.7, 0.76, 0.6];
  // dusty shoulder / packed earth next to roads
  for (const r of data.roads) if (distToLine(r.p, x, z) < 12) return [1.02, 0.95, 0.82];
  // open plots: patchy dry grass over soil and dust
  const n = Math.abs(Math.sin(x * 0.017 + z * 0.023) * 43758.5453) % 1;
  const m = Math.abs(Math.sin(x * 0.061 - z * 0.047 + 1.7) * 24634.6345) % 1;
  if (m > 0.78) return [0.8, 0.92, 0.62]; // dry grass patch
  return [0.98 + n * 0.12, 0.86 + n * 0.08, 0.66 + n * 0.1]; // soil / dust
}

/**
 * Street furniture spots for one chunk (thelas, tea stalls, hand pumps, parked
 * cycles), picked by neighbourhood look and road class. Deterministic per chunk.
 */
function streetPropsForChunk(data: ChunkData, segments: RoadSegment[], cx: number, cz: number): StreetProp[] {
  const out: StreetProp[] = [];
  const rnd = seededRandom(((Math.imul(cx | 0, 73856093) ^ Math.imul(cz | 0, 19349663) ^ 0x51ed270b) >>> 0));
  const majors = collectMajorSegments(data);
  let guard = 0;
  for (const s of segments) {
    if (guard++ > 36 || out.length >= 12) break;
    if (s.b) continue;
    if (s.w < 4.2) continue;
    if (s.h === 'footway' || s.h === 'path' || s.h === 'steps' || s.h === 'pedestrian' || s.h === 'cycleway' || s.h === 'track') continue;
    const dx = s.x2 - s.x1, dz = s.z2 - s.z1;
    const L = Math.hypot(dx, dz);
    if (L < 12) continue;
    const mx = (s.x1 + s.x2) / 2, mz = (s.z1 + s.z2) / 2;
    const zone = zoneAt(mx, mz, distToMajor(mx, mz, majors));
    const r = rnd();
    let type: StreetProp['type'] | null = null;
    if (zone === 'bazaar') {
      if (r < 0.34) type = 'teastall'; else if (r < 0.68) type = 'thela'; else if (r < 0.92) type = 'cycle';
    } else if (zone === 'mohalla') {
      if (r < 0.28) type = 'handpump'; else if (r < 0.52) type = 'cycle'; else if (r < 0.68) type = 'thela'; else if (r < 0.78) type = 'teastall';
    } else if (zone === 'civil') {
      if (r < 0.24) type = 'cycle'; else if (r < 0.32) type = 'handpump'; else if (r < 0.37) type = 'thela';
    } else {
      if (r < 0.3) type = 'handpump'; else if (r < 0.45) type = 'cycle'; else if (r < 0.56) type = 'thela'; else if (r < 0.64) type = 'teastall';
    }
    if (!type) continue;
    const t = 0.25 + rnd() * 0.5;
    const side = rnd() < 0.5 ? -1 : 1;
    const nx = -dz / L, nz = dx / L;
    const lat = side * (s.w / 2 + 1.0 + rnd() * 0.5);
    out.push({
      x: s.x1 + dx * t + nx * lat,
      z: s.z1 + dz * t + nz * lat,
      y: 0.06,
      yaw: rnd() * Math.PI * 2,
      s: 0.9 + rnd() * 0.25,
      type,
    });
  }
  return out;
}

export class ChunkManager {
  readonly props: PropsField;
  readonly hash = new SpatialHash();
  active = new Map<string, ActiveChunk>();
  readonly base: string;
  /** called after a chunk finished building (systems can register their data) */
  onChunkBuilt: ((key: string, chunk: ActiveChunk) => void) | null = null;
  /** called right before a chunk is unloaded (systems can drop their data) */
  onChunkUnloaded: ((key: string) => void) | null = null;
  private scene: THREE.Scene;
  private mats: Materials;
  private radius = 2;
  private detailDist = 330;
  private lastAx = NaN;
  private lastAz = NaN;
  private cache = new Map<string, ChunkData>();
  private missing = new Set<string>();
  private loading = new Set<string>();
  private fetchQueue: string[] = [];
  private readyList: string[] = [];
  private wanted = new Set<string>();
  private activeFetches = 0;
  private maxFetches = 8;
  private builtTotal = 0;
  private destroyed = false;
  /** diagnostics: synchronous CPU time spent in buildChunk() (ms) */
  buildMsTotal = 0;
  buildMsMax = 0;
  buildMsCount = 0;
  lastBuildMs = 0;

  resetBuildStats(): void {
    this.buildMsTotal = 0;
    this.buildMsMax = 0;
    this.buildMsCount = 0;
  }

  constructor(scene: THREE.Scene, manifest: Manifest, mats: Materials, base: string) {
    this.scene = scene;
    this.mats = mats;
    this.base = base;
    this.props = new PropsField(scene, mats);
    this.hash.setBounds(manifest.bounds);
  }

  static key(cx: number, cz: number): string {
    return `${cx}|${cz}`;
  }

  setRadius(radius: number): void {
    if (radius === this.radius) return;
    this.radius = radius;
    this.lastAx = NaN;
  }
  get currentRadius(): number {
    return this.radius;
  }
  /** Distance (m) beyond which facade detail and roof props are hidden. */
  setDetailDistance(d: number): void {
    this.detailDist = Math.max(60, d);
  }
  get builtChunks(): number {
    return this.builtTotal;
  }
  get pendingCount(): number {
    return this.fetchQueue.length + this.readyList.length + this.activeFetches;
  }
  get wantedCount(): number {
    return this.wanted.size;
  }

  /** Call every frame. px,pz = player position. */
  update(px: number, pz: number, budgetMs = 4.5): void {
    const chunkX = Math.floor(px / CS), chunkZ = Math.floor(pz / CS);
    // anchor for the 2x2 window: the 2x2 block of chunks that contains the player
    const ax = this.radius === 0 ? Math.floor((px - CS / 2) / CS) : chunkX;
    const az = this.radius === 0 ? Math.floor((pz - CS / 2) / CS) : chunkZ;
    if (ax !== this.lastAx || az !== this.lastAz) {
      this.lastAx = ax;
      this.lastAz = az;
      this.refreshWindow(px, pz, ax, az);
    }
    this.pumpFetches();
    this.buildReady(px, pz, chunkX, chunkZ, budgetMs);
    this.updateLod(px, pz);
    this.props.update();
  }

  /** Chunk-level LOD: hide facade detail + roof-property instances of far chunks. */
  private updateLod(px: number, pz: number): void {
    const d2 = this.detailDist * this.detailDist;
    for (const ch of this.active.values()) {
      const dx = (ch.cx + 0.5) * CS - px, dz = (ch.cz + 0.5) * CS - pz;
      const show = dx * dx + dz * dz <= d2;
      for (let i = 0; i < ch.lodDetail.length; i++) {
        const o = ch.lodDetail[i];
        if (o.visible !== show) o.visible = show;
      }
    }
  }

  private refreshWindow(px: number, pz: number, ax: number, az: number): void {
    const list: [number, number][] = [];
    if (this.radius === 0) {
      for (let dx = 0; dx <= 1; dx++) for (let dz = 0; dz <= 1; dz++) list.push([ax + dx, az + dz]);
    } else {
      for (let dx = -this.radius; dx <= this.radius; dx++) {
        for (let dz = -this.radius; dz <= this.radius; dz++) list.push([ax + dx, az + dz]);
      }
    }
    const wanted = new Set<string>();
    const queue: { key: string; d: number; cx: number; cz: number }[] = [];
    for (const [cx, cz] of list) {
      const key = ChunkManager.key(cx, cz);
      wanted.add(key);
      if (this.active.has(key) || this.loading.has(key) || this.missing.has(key)) continue;
      const d = Math.hypot((cx + 0.5) * CS - px, (cz + 0.5) * CS - pz);
      queue.push({ key, d, cx, cz });
    }
    // drop entries for chunks that left the window
    this.fetchQueue = this.fetchQueue.filter((k) => wanted.has(k));
    this.readyList = this.readyList.filter((k) => wanted.has(k));
    queue.sort((a, b) => a.d - b.d);
    for (const q of queue) {
      if (this.cache.has(q.key)) {
        if (!this.readyList.includes(q.key)) this.readyList.push(q.key);
      } else if (!this.fetchQueue.includes(q.key)) {
        this.fetchQueue.push(q.key);
      }
    }
    // unload chunks outside the window
    for (const [key, ch] of this.active) {
      if (!wanted.has(key)) this.unloadChunk(key, ch);
    }
    this.wanted = wanted;
  }

  private pumpFetches(): void {
    while (this.activeFetches < this.maxFetches && this.fetchQueue.length > 0) {
      const key = this.fetchQueue.shift() as string;
      if (this.active.has(key) || this.loading.has(key) || this.missing.has(key) || this.readyList.includes(key)) continue;
      if (this.cache.has(key)) {
        this.readyList.push(key);
        continue;
      }
      const [cxs, czs] = key.split('|');
      const cx = parseInt(cxs, 10), cz = parseInt(czs, 10);
      this.loading.add(key);
      this.activeFetches++;
      const url = `${this.base}world/chunks/c_${cx}_${cz}.json`;
      fetch(url)
        .then((res) => {
          if (res.status === 404) return null;
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json() as Promise<ChunkData>;
        })
        .then((data) => {
          if (this.destroyed) return;
          if (data) {
            this.cachePut(key, data);
            if (this.wanted.has(key)) this.readyList.push(key);
          } else {
            this.missing.add(key);
          }
        })
        .catch(() => {
          // transient network error: allow a later retry
        })
        .finally(() => {
          this.loading.delete(key);
          this.activeFetches--;
        });
    }
  }

  private buildReady(px: number, pz: number, chunkX: number, chunkZ: number, budgetMs: number): void {
    if (this.readyList.length === 0) return;
    // only build chunks inside the current window, nearest first
    const dist = (key: string): number => {
      const [a, b] = key.split('|');
      const cx = parseInt(a, 10), cz = parseInt(b, 10);
      if (this.radius === 0) {
        const ax = this.lastAx, az = this.lastAz;
        return (cx === ax || cx === ax + 1) && (cz === az || cz === az + 1) ? Math.hypot((cx + 0.5) * CS - px, (cz + 0.5) * CS - pz) : Infinity;
      }
      const inWin = Math.abs(cx - chunkX) <= this.radius && Math.abs(cz - chunkZ) <= this.radius;
      return inWin ? Math.hypot((cx + 0.5) * CS - px, (cz + 0.5) * CS - pz) : Infinity;
    };
    this.readyList.sort((a, b) => dist(a) - dist(b));
    const t0 = performance.now();
    let built = 0;
    // Adaptive: build up to 2 cheap (empty / small) chunks per frame, but stop
    // right after any chunk that used the whole time budget so an expensive
    // build never stacks a second one into the same frame.
    while (this.readyList.length > 0 && built < 2) {
      const key = this.readyList[0];
      const d = dist(key);
      if (!Number.isFinite(d)) {
        // left the window while loading
        this.readyList.shift();
        continue;
      }
      this.readyList.shift();
      if (this.active.has(key)) continue;
      const data = this.cacheGet(key);
      if (!data) continue;
      this.buildChunk(key, data);
      built++;
      if (built >= 1 && performance.now() - t0 > budgetMs) break;
    }
  }

  private cachePut(key: string, data: ChunkData): void {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, data);
    if (this.cache.size > CACHE_MAX) {
      // evict the least recently used entry that is not active
      for (const k of this.cache.keys()) {
        if (!this.active.has(k)) {
          this.cache.delete(k);
          break;
        }
      }
    }
  }

  private cacheGet(key: string): ChunkData | undefined {
    const d = this.cache.get(key);
    if (d) {
      this.cache.delete(key);
      this.cache.set(key, d);
    }
    return d;
  }

  // -------------------------------------------------------------------------
  // Chunk building
  // -------------------------------------------------------------------------
  private buildChunk(key: string, data: ChunkData): void {
    const t0 = performance.now();
    const m = this.mats;
    const road = new GeoBuilder();
    const concrete = new GeoBuilder();
    const wall = new GeoBuilder();
    const detail = new GeoBuilder();
    const boundary = new GeoBuilder();
    const grass = new GeoBuilder();
    const rail = new GeoBuilder();
    const water = new GeoBuilder();

    // roads, sidewalks, bridges, junction pads, street lights
    const { segments, lights, potholes } = buildRoadGeometry(data, road, concrete);

    // buildings: walls/roofs, facade details, silhouettes, roof props, boundary walls
    const { boxes, tanks } = buildBuildingGeometry(data, wall, detail, boundary);

    // railways
    for (const r of data.rails) {
      const pts = flatToVec(r.p);
      if (pts.length >= 2) addStrip(rail, pts, -1.8, 1.8, 0.07, [1, 1, 1], 'rail');
    }

    // water: areas (rivers, ponds) + waterway ribbons (Sai River line, Sharda canal, drains)
    for (const wa of data.waterAreas) {
      addWaterPolygon(water, wa.p, 0.03);
    }
    for (const ww of data.waterways) {
      // real DEM elevation profile: the water surface follows the carved river bed / canal
      const pts = flatToVec(ww.p, ww.e);
      if (pts.length < 2) continue;
      const hw = Math.max(1.5, ww.w / 2);
      addStrip(water, pts, -hw, hw, 0.05, [1, 1, 1], 'metric', 0.05);
    }

    // green areas
    const trees: TreeSpot[] = [];
    for (const g of data.greens) {
      addGreenPolygon(grass, g.p, g.id);
      const kind = g.t === 'garden' ? 1 : g.t === 'park' ? 2 : 0;
      trees.push(...scatterTrees(g.p, g.id, g.t === 'grass' ? 18 : 64, kind));
    }
    // roadside trees
    trees.push(...roadsideTreeSpots(segments, data.cx, data.cz));

    // ---- terrain (real elevation grid) -------------------------------------
    const terrain = new GeoBuilder();
    const tN = data.terrainN ?? 11;
    const tStep = data.terrainStep ?? 25;
    const tGrid = data.terrain;
    // Orthorectified ground / satellite atlas for this chunk (optional).
    // It is drawn as a thin overlay on top of the procedural terrain, so the
    // imagery sits UNDERNEATH the OSM roads and plots while the procedural
    // ground still shows through where no imagery is available.
    const groundAtlas = data.ground ? `${this.base}world/${data.ground}` : null;
    const ownedTextures: THREE.Texture[] = [];
    let groundOverlayMaterial: THREE.Material | null = null;
    const overlay = new GeoBuilder();
    if (groundAtlas) {
      // The base ground material tiles its maps in world space, which does not
      // work with chunk-local UVs, so the atlas gets its own simple material.
      const gm = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.95,
        metalness: 0.0,
        alphaTest: 0.5,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        envMapIntensity: 0.35,
      });
      gm.userData.__perChunkMaterial = true;
      const tex = new THREE.TextureLoader().load(groundAtlas, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = 4;
        t.needsUpdate = true;
        gm.map = t;
        gm.needsUpdate = true;
      });
      tex.colorSpace = THREE.SRGBColorSpace;
      ownedTextures.push(tex);
      groundOverlayMaterial = gm;
    }
    if (tGrid && tGrid.length >= tN * tN) {
      const baseX = data.cx * CS;
      const baseZ = data.cz * CS;
      for (let iz = 0; iz < tN - 1; iz++) {
        for (let ix = 0; ix < tN - 1; ix++) {
          const i0 = iz * tN + ix;
          const i1 = iz * tN + (ix + 1);
          const i2 = (iz + 1) * tN + (ix + 1);
          const i3 = (iz + 1) * tN + ix;
          const x0 = baseX + ix * tStep, z0 = baseZ + iz * tStep;
          const x1 = baseX + (ix + 1) * tStep, z1 = baseZ + (iz + 1) * tStep;
          const A: number[] = [x0, tGrid[i0], z0];
          const B: number[] = [x1, tGrid[i1], z0];
          const C: number[] = [x1, tGrid[i2], z1];
          const D: number[] = [x0, tGrid[i3], z1];
          const uA = [x0 * 0.08, z0 * 0.08];
          const uB = [x1 * 0.08, z0 * 0.08];
          const uC = [x1 * 0.08, z1 * 0.08];
          const uD = [x0 * 0.08, z1 * 0.08];
          // two triangles (A,B,C) and (A,C,D) with upward winding
          const ny1 = (B[2]-A[2])*(C[0]-A[0]) - (B[0]-A[0])*(C[2]-A[2]);
          // ground colour blends soil / dust / dry grass / damp earth / paving by OSM features
          const [tr, tg, tb] = groundTint((x0 + x1) / 2, (z0 + z1) / 2, data);
          if (ny1 >= 0) terrain.addTri(A, B, C, uA, uB, uC, tr, tg, tb, 0, 1, 0);
          else terrain.addTri(A, C, B, uA, uC, uB, tr, tg, tb, 0, 1, 0);
          const ny2 = (C[2]-A[2])*(D[0]-A[0]) - (C[0]-A[0])*(D[2]-A[2]);
          if (ny2 >= 0) terrain.addTri(A, C, D, uA, uC, uD, tr, tg, tb, 0, 1, 0);
          else terrain.addTri(A, D, C, uA, uD, uC, tr, tg, tb, 0, 1, 0);

          // ortho ground overlay: same grid, chunk-local UVs, lifted a hair
          if (groundOverlayMaterial) {
            const lift = 0.02;
            const oA: number[] = [A[0], A[1] + lift, A[2]];
            const oB: number[] = [B[0], B[1] + lift, B[2]];
            const oC: number[] = [C[0], C[1] + lift, C[2]];
            const oD: number[] = [D[0], D[1] + lift, D[2]];
            const vA: number[] = [ix / (tN - 1), iz / (tN - 1)];
            const vB: number[] = [(ix + 1) / (tN - 1), iz / (tN - 1)];
            const vC: number[] = [(ix + 1) / (tN - 1), (iz + 1) / (tN - 1)];
            const vD: number[] = [ix / (tN - 1), (iz + 1) / (tN - 1)];
            if (ny1 >= 0) overlay.addTri(oA, oB, oC, vA, vB, vC, 1, 1, 1, 0, 1, 0);
            else overlay.addTri(oA, oC, oB, vA, vC, vB, 1, 1, 1, 0, 1, 0);
            if (ny2 >= 0) overlay.addTri(oA, oC, oD, vA, vC, vD, 1, 1, 1, 0, 1, 0);
            else overlay.addTri(oA, oD, oC, vA, vD, vC, 1, 1, 1, 0, 1, 0);
          }
        }
      }
    }

    // ---- meshes -------------------------------------------------------------
    const group = new THREE.Group();
    group.name = `chunk_${key}`;
    let draws = 0, tris = 0;
    const addMesh = (gb: GeoBuilder, mat: THREE.Material, opts: { cast?: boolean; receive?: boolean; renderOrder?: number; name: string }): void => {
      const geo = gb.build();
      gb.clear();
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = !!opts.cast;
      mesh.receiveShadow = !!opts.receive;
      if (opts.renderOrder !== undefined) mesh.renderOrder = opts.renderOrder;
      mesh.name = `${opts.name}_${key}`;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);
      draws++;
      tris += geo.index ? geo.index.count / 3 : 0;
    };
    addMesh(road, m.road, { receive: true, name: 'road' });
    addMesh(concrete, m.concrete, { receive: true, cast: false, name: 'concrete' });
    addMesh(wall, m.wall, { cast: true, receive: true, name: 'walls' });
    addMesh(boundary, m.wall, { cast: false, receive: true, name: 'boundary' });
    addMesh(detail, m.detail, { receive: true, cast: false, name: 'detail' });
    addMesh(grass, m.grass, { receive: true, name: 'grass' });
    addMesh(rail, m.rail, { receive: true, name: 'rail' });
    addMesh(water, m.water, { receive: false, renderOrder: 1, name: 'water' });
    addMesh(terrain, m.ground, { receive: true, name: 'terrain' });
    if (groundOverlayMaterial) {
      addMesh(overlay, groundOverlayMaterial, { receive: true, name: 'groundAtlas' });
    }

    // roof props: parapet slabs + AC units (unit box) and water tanks (unit cylinder)
    if (boxes.length || tanks.length) {
      const propMats = makePropMaterials(m);
      if (boxes.length) {
        const im = new THREE.InstancedMesh(UNIT_BOX, propMats.box, boxes.length);
        fillInstances(im, boxes);
        im.castShadow = false;
        im.receiveShadow = true;
        im.name = `roofbox_${key}`;
        group.add(im);
        draws++;
        tris += 12 * boxes.length;
      }
      if (tanks.length) {
        const im = new THREE.InstancedMesh(UNIT_CYL, propMats.tank, tanks.length);
        fillInstances(im, tanks);
        im.castShadow = true;
        im.receiveShadow = true;
        im.name = `rooftank_${key}`;
        group.add(im);
        draws++;
        tris += 40 * tanks.length;
      }
    }

    this.scene.add(group);
    const lodDetail: THREE.Object3D[] = [];
    for (const o of group.children) {
      if (o.name.startsWith('detail_') || o.name.startsWith('boundary_') || o.name.startsWith('roofbox_') || o.name.startsWith('rooftank_')) lodDetail.push(o);
    }
    const activeChunk: ActiveChunk = { key, cx: data.cx, cz: data.cz, group, data, segments, potholes, tris, draws, ownedTextures, lodDetail };
    this.active.set(key, activeChunk);
    this.builtTotal++;
    this.lastBuildMs = performance.now() - t0;
    this.buildMsTotal += this.lastBuildMs;
    if (this.lastBuildMs > this.buildMsMax) this.buildMsMax = this.lastBuildMs;
    this.buildMsCount++;
    this.onChunkBuilt?.(key, activeChunk);

    // colliders for buildings
    for (const b of data.buildings) {
      const pts = b.p;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < pts.length; i += 2) {
        const x = pts[i], z = pts[i + 1];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      const col: Collider = { id: b.id, pts, minX, minZ, maxX, maxZ, stamp: 0 };
      this.hash.addCollider(key, col);
    }
    // street life: thelas, tea stalls, hand pumps, parked cycles (by zone)
    const streetProps = streetPropsForChunk(data, segments, data.cx, data.cz);
    // instanced props
    this.props.addChunk(key, lights, trees, data, streetProps);
  }

  /** Sample the real-terrain height (meters, relative to origin) at (x,z) from loaded/cached chunks. */
  terrainHeightAt(x: number, z: number): number {
    const cx = Math.floor(x / CS), cz = Math.floor(z / CS);
    const key = ChunkManager.key(cx, cz);
    let data = this.active.get(key)?.data;
    if (!data) data = this.cache.get(key);
    if (!data || !data.terrain || !data.terrainN || !data.terrainStep) return 0;
    const n = data.terrainN;
    const step = data.terrainStep;
    const baseX = cx * CS, baseZ = cz * CS;
    // local grid coords
    let gx = (x - baseX) / step;
    let gz = (z - baseZ) / step;
    gx = Math.max(0, Math.min(n - 1, gx));
    gz = Math.max(0, Math.min(n - 1, gz));
    const x0 = Math.floor(gx), z0 = Math.floor(gz);
    const x1 = Math.min(n - 1, x0 + 1), z1 = Math.min(n - 1, z0 + 1);
    const fx = gx - x0, fz = gz - z0;
    const h00 = data.terrain[z0 * n + x0];
    const h10 = data.terrain[z0 * n + x1];
    const h01 = data.terrain[z1 * n + x0];
    const h11 = data.terrain[z1 * n + x1];
    return h00 * (1 - fx) * (1 - fz) + h10 * fx * (1 - fz) + h01 * (1 - fx) * fz + h11 * fx * fz;
  }

  /** Radius of the pothole covering (x,z), or 0 when the point is on good road. */
  potholeAt(x: number, z: number): number {
    const ch = this.active.get(ChunkManager.key(Math.floor(x / CS), Math.floor(z / CS)));
    if (!ch) return 0;
    const list = ch.potholes;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const dx = x - p.x, dz = z - p.z;
      if (dx * dx + dz * dz < p.r * p.r) return p.r;
    }
    return 0;
  }

  private unloadChunk(key: string, ch: ActiveChunk): void {
    this.scene.remove(ch.group);
    ch.group.traverse((o) => {
      const inst = o as THREE.InstancedMesh;
      if (inst.isInstancedMesh) {
        inst.dispose();
        return;
      }
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry && mesh.geometry !== UNIT_BOX && mesh.geometry !== UNIT_CYL) {
        mesh.geometry.dispose();
      }
    });
    // dispose per-chunk GPU resources (ground atlas texture + its material)
    for (const tex of ch.ownedTextures) tex.dispose();
    ch.ownedTextures.length = 0;
    for (const o of ch.group.children) {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh.material && (mesh.material as THREE.Material).userData.__perChunkMaterial) {
        (mesh.material as THREE.Material).dispose();
      }
    }
    this.hash.removeChunk(key);
    this.props.removeChunk(key);
    this.active.delete(key);
    this.onChunkUnloaded?.(key);
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------
  /** Nearest named road segment to (x,z) within maxDist, from active chunks. */
  streetAt(x: number, z: number, maxDist = 26): StreetHit | null {
    let best: StreetHit | null = null;
    for (const ch of this.active.values()) {
      // quick reject using chunk bounds
      const minX = ch.cx * CS, minZ = ch.cz * CS;
      if (x < minX - maxDist - 20 || x > minX + CS + maxDist + 20 || z < minZ - maxDist - 20 || z > minZ + CS + maxDist + 20) continue;
      for (const s of ch.segments) {
        const dx = s.x2 - s.x1, dz = s.z2 - s.z1;
        const len2 = dx * dx + dz * dz;
        if (len2 < 1e-6) continue;
        let t = ((x - s.x1) * dx + (z - s.z1) * dz) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = s.x1 + dx * t, pz = s.z1 + dz * t;
        const d = Math.hypot(x - px, z - pz) - s.w / 2;
        if (d > maxDist) continue;
        const major = s.h === 'trunk' || s.h === 'primary' || s.h === 'secondary' ? -6 : 0;
        const score = Math.max(0, d) + major;
        if (!best || score < best.dist) {
          best = {
            name: s.n || s.nh || (s.h === 'footway' ? 'Footpath' : ''),
            hi: s.nh,
            h: s.h,
            dist: score,
          };
        }
      }
    }
    return best;
  }

  /**
   * Surface classifier used by the Pacejka tyre model:
   * 0 = asphalt (on the carriageway), 1 = dusty shoulder, 2 = dirt / grass.
   */
  surfaceAt(x: number, z: number): number {
    let best = Infinity;
    for (const ch of this.active.values()) {
      const minX = ch.cx * CS, minZ = ch.cz * CS;
      if (x < minX - 30 || x > minX + CS + 30 || z < minZ - 30 || z > minZ + CS + 30) continue;
      for (const s of ch.segments) {
        if (s.h === 'footway' || s.h === 'path' || s.h === 'track') continue;
        const dx = s.x2 - s.x1, dz = s.z2 - s.z1;
        const len2 = dx * dx + dz * dz;
        if (len2 < 1e-6) continue;
        let t = ((x - s.x1) * dx + (z - s.z1) * dz) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = s.x1 + dx * t, pz = s.z1 + dz * t;
        const d = Math.hypot(x - px, z - pz) - s.w / 2;
        if (d < best) best = d;
      }
    }
    if (best <= 0) return 0;
    if (best <= 3.5) return 1;
    return 2;
  }

  /** All active motor segments (used by PedestrianAI / TrafficAI helpers). */
  forEachSegment(cb: (seg: RoadSegment, chunk: ActiveChunk) => void): void {
    for (const ch of this.active.values()) for (const s of ch.segments) cb(s, ch);
  }

  /** Warm up the chunks around a point (used by the loading screen). */
  async preload(px: number, pz: number, minChunks: number, onProgress: (loaded: number, total: number) => void, timeoutMs = 9000): Promise<void> {
    this.radius = 1;
    this.lastAx = NaN;
    const t0 = performance.now();
    this.update(px, pz, 1000);
    // build immediately (ignore the per-frame budget while loading)
    while (performance.now() - t0 < timeoutMs) {
      this.pumpFetches();
      const before = this.readyList.length;
      if (before > 0) {
        this.readyList.sort((a, b) => {
          const [ax, az] = a.split('|'), [bx, bz] = b.split('|');
          const da = Math.hypot((+ax + 0.5) * CS - px, (+az + 0.5) * CS - pz);
          const db = Math.hypot((+bx + 0.5) * CS - px, (+bz + 0.5) * CS - pz);
          return da - db;
        });
        const key = this.readyList.shift() as string;
        const data = this.cache.get(key);
        if (data && !this.active.has(key)) this.buildChunk(key, data);
      }
      const total = Math.max(minChunks, this.wanted.size);
      onProgress(Math.min(this.active.size, total), total);
      if (this.active.size >= minChunks) break;
      await new Promise((r) => setTimeout(r, 16));
    }
    this.props.update();
  }

  dispose(): void {
    this.destroyed = true;
    for (const [key, ch] of this.active) this.unloadChunk(key, ch);
  }
}

// ---------------------------------------------------------------------------
// Shared unit geometries & instanced prop materials
// ---------------------------------------------------------------------------
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const UNIT_CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);

interface PropMats {
  box: THREE.Material;
  tank: THREE.Material;
}

function makePropMaterials(m: Materials): PropMats {
  // instance colours multiply the roof texture; one material per instanced mesh type
  return { box: m.roof, tank: m.roof };
}

function fillInstances(im: THREE.InstancedMesh, list: { x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; r: number; g: number; b: number }[]): void {
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, p.yaw, 0);
    dummy.scale.set(p.sx, p.sy, p.sz);
    dummy.updateMatrix();
    im.setMatrixAt(i, dummy.matrix);
    color.setRGB(p.r, p.g, p.b);
    im.setColorAt(i, color);
  }
  im.instanceMatrix.needsUpdate = true;
  if (im.instanceColor) im.instanceColor.needsUpdate = true;
  im.computeBoundingSphere();
}

/** Add a triangle with upward geometric winding regardless of the contour orientation. */
function addUpTri(
  gb: GeoBuilder, A: number[], B: number[], C: number[],
  uA: number[], uB: number[], uC: number[], r: number, g: number, b: number,
): void {
  const ny = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]);
  if (ny >= 0) gb.addTri(A, B, C, uA, uB, uC, r, g, b, 0, 1, 0);
  else gb.addTri(A, C, B, uA, uC, uB, r, g, b, 0, 1, 0);
}

/** Triangulated water polygon at height y (up-facing). */
function addWaterPolygon(gb: GeoBuilder, p: number[], y: number): void {
  const contour = [] as THREE.Vector2[];
  for (let i = 0; i < p.length; i += 2) contour.push(new THREE.Vector2(p[i], p[i + 1]));
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  for (const t of tris) {
    const A: number[] = [p[t[0] * 2], y, p[t[0] * 2 + 1]];
    const B: number[] = [p[t[1] * 2], y, p[t[1] * 2 + 1]];
    const C: number[] = [p[t[2] * 2], y, p[t[2] * 2 + 1]];
    addUpTri(gb, A, B, C, [A[0] * 0.05, A[2] * 0.05], [B[0] * 0.05, B[2] * 0.05], [C[0] * 0.05, C[2] * 0.05], 1, 1, 1);
  }
}

/** Grass / park polygon at y=0.02 with slight per-polygon colour variation. */
function addGreenPolygon(gb: GeoBuilder, p: number[], seed: number): void {
  const contour = [] as THREE.Vector2[];
  for (let i = 0; i < p.length; i += 2) contour.push(new THREE.Vector2(p[i], p[i + 1]));
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  const rnd = seededRandom(seed);
  for (const t of tris) {
    const A: number[] = [p[t[0] * 2], 0.025, p[t[0] * 2 + 1]];
    const B: number[] = [p[t[1] * 2], 0.025, p[t[1] * 2 + 1]];
    const C: number[] = [p[t[2] * 2], 0.025, p[t[2] * 2 + 1]];
    const v = 0.82 + rnd() * 0.25;
    addUpTri(gb, A, B, C, [A[0], A[2]], [B[0], B[2]], [C[0], C[2]], v, v * 1.02, v * 0.9);
  }
}

export type { LightSpot, RoadPiece };
