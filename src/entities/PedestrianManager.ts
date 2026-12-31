/**
 * PedestrianManager.ts
 * Pool manager for the lifelike pedestrians of "UP-33: Raebareli 1:1".
 *
 * The manager owns a pool of `PedestrianAI` single agents around the player
 * and keeps the population in sync with the streaming world:
 *
 *  - every active chunk registers its sidewalk **paths** with
 *    `registerChunk(chunkKey, paths)`; when the chunk is unloaded
 *    `unregisterChunk(chunkKey)` removes them again;
 *  - pedestrians are spawned on the paths close to the player and walk
 *    between the waypoints of their path;
 *  - the pool size is capped by `QualityScaler.settings.maxActivePedestrians`
 *    (48 / 26 / 12 for Auto-High / Medium / Low), so the mobile tiers stay
 *    smooth;
 *  - pedestrians further away than `pedActiveRadius` are *frozen* (no AI
 *    updates, no animation) - they keep their last pose so the transition
 *    back into the active radius is seamless;
 *  - pedestrians further away than `pedDespawnRadius` are recycled back into
 *    the free list, which keeps the CPU / GPU cost flat while driving around.
 *
 * The distance checks are throttled (a few times per second) - the exact
 * position of every pedestrian does not need to be checked every frame.
 */
import * as THREE from 'three';
import { PedestrianAI, PED_VARIANT_COUNT, pedestrianLook, type PedestrianOptions } from './PedestrianAI';
import { AssetLoader } from '../core/AssetLoader';
import { RagdollPool } from './Ragdoll';
import type { QualityScaler } from '../core/QualityScaler';
import type { ChunkManager } from '../world/ChunkManager';
import type { RoadSegment } from '../world/RoadBuilder';

/** A single waypoint of a pedestrian path. */
export interface PathPoint {
  x: number;
  z: number;
  /** `true` when the waypoint is a crosswalk: the pedestrian waits there */
  crosswalk?: boolean;
  /** seconds a pedestrian waits at a crosswalk waypoint */
  pauseSeconds?: number;
}

/** A sidewalk path a pedestrian can walk along. */
export interface PedestrianPath {
  /** the waypoints, in walking order */
  points: PathPoint[];
  /** chunk the path belongs to (set by the manager) */
  chunkKey?: string;
}

export interface PedestrianManagerOptions {
  scene: THREE.Scene;
  quality: QualityScaler;
  renderer?: THREE.WebGLRenderer | null;
  /** glTF of the rigged humanoid (falls back to the procedural mesh) */
  modelUrl?: string | null;
}

interface PoolEntry {
  ped: PedestrianAI;
  /** the path the pedestrian currently walks on */
  path: PedestrianPath | null;
  /** index of the current waypoint inside `path` */
  waypoint: number;
  /** walking direction along the path (1 = forward, -1 = backward) */
  dir: 1 | -1;
  /** false while the pedestrian is frozen (outside the active radius) */
  simulated: boolean;
  /** seconds until the pedestrian may be recycled (keeps it from flickering) */
  recycleDelay: number;
  /** colour variant of the procedural fallback / ragdoll */
  variant: number;
  /** seconds left of the ragdoll lie time (0 = no ragdoll running) */
  ragdollT: number;
}

/**
 * Build the sidewalk paths of a chunk from its road segments.
 *
 * Every road segment gets a pavement line on both sides (offset by half the
 * road width plus the pavement width).  Segments that are marked as a
 * footway are used directly.  The waypoints are pushed every ~14 m so the
 * pedestrians turn smoothly along the road.
 */
export function buildSidewalkPaths(segments: RoadSegment[]): PedestrianPath[] {
  const paths: PedestrianPath[] = [];
  const PAVEMENT = 1.35;
  const STEP = 14;

  // waypoints that sit on a road crossing become crosswalks
  const crosswalkAt = (x: number, z: number): boolean => {
    for (const s of segments) {
      if (s.h === 'footway') continue;
      const dx = s.x2 - s.x1, dz = s.z2 - s.z1;
      const len2 = dx * dx + dz * dz;
      if (len2 < 1e-6) continue;
      let t = ((x - s.x1) * dx + (z - s.z1) * dz) / len2;
      t = t < 0 ? 0 : t > 1 ? 0.0001 : t; // only the ends count
      const px = s.x1 + dx * t, pz = s.z1 + dz * t;
      if (Math.hypot(x - px, z - pz) < 3.2) return true;
    }
    return false;
  };

  for (const s of segments) {
    const dx = s.x2 - s.x1;
    const dz = s.z2 - s.z1;
    const len = Math.hypot(dx, dz);
    if (len < 8) continue;
    const ux = dx / len;
    const uz = dz / len;
    const nx = -uz;
    const nz = ux;

    if (s.h === 'footway') {
      // a real footway: walk along its centre line
      const pts: PathPoint[] = [];
      const count = Math.max(2, Math.round(len / STEP));
      for (let i = 0; i <= count; i++) {
        const t = i / count;
        const x = s.x1 + dx * t, z = s.z1 + dz * t;
        const cross = i > 0 && i < count && crosswalkAt(x, z);
        pts.push({ x, z, crosswalk: cross, pauseSeconds: 1.8 });
      }
      if (pts.length >= 2) paths.push({ points: pts });
      continue;
    }

    const off = s.w / 2 + PAVEMENT;
    for (const side of [1, -1]) {
      const pts: PathPoint[] = [];
      const count = Math.max(2, Math.round(len / STEP));
      for (let i = 0; i <= count; i++) {
        const t = i / count;
        const x = s.x1 + dx * t + nx * off * side;
        const z = s.z1 + dz * t + nz * off * side;
        const cross = i > 0 && i < count && crosswalkAt(x, z);
        pts.push({ x, z, crosswalk: cross, pauseSeconds: 1.8 });
      }
      if (pts.length >= 2) paths.push({ points: pts });
    }
  }
  return paths;
}

export class PedestrianManager {
  /** called whenever a pedestrian is knocked down by the player or a vehicle */
  onPedHit: ((x: number, z: number) => void) | null = null;

  private readonly scene: THREE.Scene;
  private readonly quality: QualityScaler;
  private readonly renderer: THREE.WebGLRenderer | null;
  private readonly modelUrl: string | null;

  /** chunk key -> the paths registered for that chunk */
  private readonly paths = new Map<string, PedestrianPath[]>();

  private readonly pool: PoolEntry[] = [];
  private readonly free: PoolEntry[] = [];
  /** physical ragdolls (only on the High tier) */
  private ragdolls: RagdollPool | null = null;

  /** seconds between two distance checks */
  private static readonly CHECK_INTERVAL = 0.25;
  private checkTimer = 0;

  /** number of pedestrians currently simulated (debug / HUD) */
  private simulatedCount = 0;

  constructor(opts: PedestrianManagerOptions) {
    this.scene = opts.scene;
    this.quality = opts.quality;
    this.renderer = opts.renderer ?? null;
    this.modelUrl = opts.modelUrl ?? null;

    // the AssetLoader needs the renderer for the KTX2 support detection
    if (this.renderer) void AssetLoader.instance.init(this.renderer);

    // the physical ragdolls are only simulated on the High tier
    if (this.quality.settings.ragdolls) this.ragdolls = new RagdollPool(this.scene);
  }

  // ---------------------------------------------------------------------------
  // chunk registration
  // ---------------------------------------------------------------------------

  /**
   * Register the sidewalk paths of a chunk.  Called when the chunk becomes
   * active.  Re-registering the same chunk replaces the old paths.
   */
  registerChunk(chunkKey: string, paths: PedestrianPath[]): void {
    this.unregisterChunk(chunkKey);
    if (!paths || paths.length === 0) return;
    const list: PedestrianPath[] = [];
    for (const p of paths) {
      if (!p.points || p.points.length < 2) continue;
      p.chunkKey = chunkKey;
      list.push(p);
    }
    if (list.length === 0) return;
    this.paths.set(chunkKey, list);
  }

  /** Remove the paths of a chunk (the chunk was unloaded). */
  unregisterChunk(chunkKey: string): void {
    if (!this.paths.has(chunkKey)) return;
    this.paths.delete(chunkKey);
    // pedestrians that walked on a path of that chunk need a new one
    for (const entry of this.pool) {
      if (entry.path?.chunkKey === chunkKey) {
        entry.path = null;
        entry.waypoint = 0;
      }
    }
  }

  /** Number of registered paths (debug). */
  get pathCount(): number {
    let n = 0;
    for (const list of this.paths.values()) n += list.length;
    return n;
  }

  // ---------------------------------------------------------------------------
  // population
  // ---------------------------------------------------------------------------

  /** Maximum number of pedestrians, scaled by the quality tier. */
  get maxActive(): number {
    return Math.max(1, Math.floor(this.quality.settings.maxActivePedestrians));
  }

  /** Radius (m) inside which pedestrians are simulated. */
  get activeRadius(): number {
    return this.quality.settings.pedActiveRadius;
  }

  /** Radius (m) beyond which pedestrians are recycled. */
  get despawnRadius(): number {
    return this.quality.settings.pedDespawnRadius;
  }

  /** Number of pedestrians currently in the pool. */
  get count(): number {
    return this.pool.length;
  }

  /** Number of pedestrians currently being simulated. */
  get activeCount(): number {
    return this.simulatedCount;
  }

  /**
   * The pedestrians that are currently alive and visible.  Returns the
   * `PedestrianAI` instances so callers can query position / heading.
   */
  getActivePedestrians(): PedestrianAI[] {
    const out: PedestrianAI[] = [];
    for (const e of this.pool) {
      if (e.ped.isActive) out.push(e.ped);
    }
    return out;
  }

  /** Get the nearest living pedestrian within `maxDist` (for hit tests). */
  findNearest(x: number, z: number, maxDist: number): PedestrianAI | null {
    let best: PedestrianAI | null = null;
    let bestD = maxDist;
    for (const e of this.pool) {
      if (!e.ped.isActive) continue;
      const p = e.ped.position;
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < bestD) {
        bestD = d;
        best = e.ped;
      }
    }
    return best;
  }

  /** Knock the nearest pedestrian down (player punch / vehicle hit). */
  hitNearest(x: number, z: number, dirX: number, dirZ: number, power: number): PedestrianAI | null {
    const ped = this.findNearest(x, z, 2.6);
    if (!ped) return null;
    ped.hit(dirX, dirZ, power);
    return ped;
  }

  /**
   * Player punch: knock down the nearest pedestrian *in front of* the player.
   * Returns true when somebody was hit.
   */
  punch(px: number, pz: number, yaw: number): boolean {
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    let best: PedestrianAI | null = null;
    let bestD = 2.4;
    for (const e of this.pool) {
      if (!e.ped.isActive || e.ped.isDown) continue;
      const p = e.ped.position;
      const dx = p.x - px;
      const dz = p.z - pz;
      const d = Math.hypot(dx, dz);
      if (d > bestD) continue;
      const dot = d > 0.01 ? (dx * fx + dz * fz) / d : 1;
      if (dot < 0.15) continue; // must be in front
      bestD = d;
      best = e.ped;
    }
    if (!best) return false;
    const p = best.position;
    const dx = p.x - px;
    const dz = p.z - pz;
    const len = Math.hypot(dx, dz) || 1;
    const entry = this.pool.find((e) => e.ped === best);
    if (entry) {
      this.knockDown(entry, dx / len, dz / len, 3.6, 1.25, 4.2, 2.6 + Math.random() * 1.6);
      this.onPedHit?.(p.x, p.z);
    }
    return true;
  }

  /**
   * Run over the pedestrians that are in the way of a fast vehicle.
   * `x,z` is the vehicle position, `vx,vz` its velocity, `radius` its half
   * width plus the pedestrian radius and `speed` its absolute speed.
   */
  runOver(x: number, z: number, vx: number, vz: number, speed: number, radius: number): boolean {
    if (speed < 2.6) return false;
    let hit = false;
    for (const e of this.pool) {
      if (!e.ped.isActive || e.ped.isDown) continue;
      const p = e.ped.position;
      if (Math.hypot(p.x - x, p.z - z) > radius + 0.5) continue;
      const sp = Math.min(Math.abs(speed), 16);
      const spin = (Math.random() < 0.5 ? -1 : 1) * (2.2 + sp * 0.32 + Math.random() * 1.6);
      this.knockDown(e, vx, vz, Math.min(11, 2.2 + sp * 0.55), Math.min(4.8, 0.5 + sp * 0.26), 5 + Math.random() * 3, spin);
      this.onPedHit?.(p.x, p.z);
      hit = true;
    }
    return hit;
  }

  /**
   * Knock a pedestrian down with an optional physical ragdoll (only on the
   * High tier - the cheaper tiers just use the `fall` / `get_up` animation).
   */
  private knockDown(entry: PoolEntry, dirX: number, dirZ: number, power: number, launch: number, lieTime: number, spin: number): void {
    const len = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / len;
    const nz = dirZ / len;
    const ped = entry.ped;
    ped.hit(nx, nz, power);
    if (this.quality.settings.ragdolls && this.ragdolls) {
      const p = ped.position;
      ped.setVisualVisible(false);
      entry.ragdollT = lieTime;
      this.ragdolls.spawn(
        p.x, p.z, Math.atan2(nx, nz),
        pedestrianLook(entry.variant),
        nx * power, launch, nz * power, lieTime, spin,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // update
  // ---------------------------------------------------------------------------

  /**
   * Advance the population.  `px,pz` is the player position, `dt` the frame
   * delta in seconds.
   */
  update(dt: number, px: number, pz: number, mgr?: ChunkManager): void {
    this.checkTimer -= dt;
    if (this.checkTimer <= 0) {
      this.checkTimer = PedestrianManager.CHECK_INTERVAL;
      this.rebalance(px, pz, mgr);
    }

    // the ragdolls are simulated every frame (they are cheap instanced boxes)
    if (this.ragdolls && mgr) this.ragdolls.update(dt, mgr.hash);

    let simulated = 0;
    for (const e of this.pool) {
      // a pedestrian that is lying as a ragdoll comes back after the lie time
      if (e.ragdollT > 0) {
        e.ragdollT -= dt;
        if (e.ragdollT <= 0) {
          e.ragdollT = 0;
          e.ped.setVisualVisible(true);
          e.ped.reactivate();
        }
        continue;
      }
      if (!e.ped.isActive || !e.simulated) continue;
      e.ped.step(dt);
      simulated++;
    }
    this.simulatedCount = simulated;
  }

  /**
   * Throttled population management: spawn near the player, recycle the ones
   * that went too far away and freeze the ones in between.
   */
  private rebalance(px: number, pz: number, mgr?: ChunkManager): void {
    const activeR = this.activeRadius;
    const despawnR = this.despawnRadius;
    const max = this.maxActive;

    // ---- 1) freeze / thaw -----------------------------------------------
    for (const e of this.pool) {
      if (!e.ped.isActive) {
        e.simulated = false;
        continue;
      }
      const p = e.ped.position;
      const d = Math.hypot(p.x - px, p.z - pz);
      const shouldSimulate = d <= activeR;
      if (shouldSimulate === e.simulated) continue;
      e.simulated = shouldSimulate;
      if (shouldSimulate) {
        e.ped.reactivate();
        if (e.path) this.aimAtWaypoint(e);
      } else {
        e.ped.setWalkSpeed(0);
      }
    }

    // ---- 2) recycle the far away ones -----------------------------------
    for (const e of this.pool) {
      if (!e.ped.isActive) continue;
      const p = e.ped.position;
      const d = Math.hypot(p.x - px, p.z - pz);
      if (d <= despawnR) continue;
      if (e.recycleDelay > 0) {
        e.recycleDelay -= PedestrianManager.CHECK_INTERVAL;
        continue;
      }
      this.recycle(e);
    }

    // ---- 3) spawn up to the cap -----------------------------------------
    let budget = max - this.pool.filter((e) => e.ped.isActive).length;
    if (budget <= 0) return;

    for (const [chunkKey, list] of this.paths) {
      if (budget <= 0) break;
      for (const path of list) {
        if (budget <= 0) break;
        const p0 = path.points[0];
        const p1 = path.points[path.points.length - 1];
        const cx = (p0.x + p1.x) / 2;
        const cz = (p0.z + p1.z) / 2;
        if (Math.hypot(cx - px, cz - pz) > despawnR) continue;

        const wanted = path.points.length > 2 ? 2 : 1;
        let onPath = 0;
        for (const e of this.pool) if (e.ped.isActive && e.path === path) onPath++;
        for (let i = onPath; i < wanted && budget > 0; i++) {
          const entry = this.take();
          if (!entry) return;
          if (!this.spawnOn(entry, path, px, pz, mgr)) {
            this.give(entry);
            break;
          }
          budget--;
        }
      }
      void chunkKey;
    }
  }

  /** Take a free pool entry (creating one if the pool is below the cap). */
  private take(): PoolEntry | null {
    const free = this.free.pop();
    if (free) return free;
    if (this.pool.length >= this.maxActive) return null;
    const variant = Math.floor(Math.random() * PED_VARIANT_COUNT);
    const options: PedestrianOptions = {
      modelUrl: this.modelUrl,
      quality: this.quality,
      renderer: this.renderer,
      variant,
    };
    const ped = new PedestrianAI(this.scene, options);
    const entry: PoolEntry = {
      ped,
      path: null,
      waypoint: 0,
      dir: 1,
      simulated: false,
      recycleDelay: 0,
      variant,
      ragdollT: 0,
    };
    this.pool.push(entry);
    return entry;
  }

  /** Return a pool entry to the free list. */
  private give(entry: PoolEntry): void {
    entry.ped.deactivate();
    entry.path = null;
    entry.waypoint = 0;
    entry.simulated = false;
    this.free.push(entry);
  }

  /** Recycle a pedestrian (despawn, then respawn elsewhere later). */
  private recycle(entry: PoolEntry): void {
    entry.ped.deactivate();
    entry.path = null;
    entry.waypoint = 0;
    entry.simulated = false;
    entry.recycleDelay = 1.0;
    this.free.push(entry);
  }

  /** Place a pedestrian on the given path and start it walking. */
  private spawnOn(entry: PoolEntry, path: PedestrianPath, px: number, pz: number, mgr?: ChunkManager): boolean {
    const pts = path.points;
    if (pts.length < 2) return false;

    // pick the start waypoint closest to the player
    let bestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const d = Math.hypot(pts[i].x - px, pts[i].z - pz);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    if (bestD > this.despawnRadius) return false;

    const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
    const from = pts[bestIdx];
    const to = pts[bestIdx + dir];
    if (!to) return false;

    // offset the pedestrian onto the side of the road
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const len = Math.hypot(dx, dz) || 1;
    const side = Math.random() < 0.5 ? 1 : -1;
    const off = side * 1.05;
    const sx = from.x + (-dz / len) * off;
    const sz = from.z + (dx / len) * off;

    if (mgr && mgr.hash.pointBlocked(sx, sz)) return false;

    entry.path = path;
    entry.waypoint = bestIdx + dir;
    entry.dir = dir;
    entry.simulated = true;
    entry.recycleDelay = 0;

    entry.ped.place(sx, sz, Math.atan2(to.x - sx, to.z - sz));
    entry.ped.setWalkSpeed(1.05 + Math.random() * 0.6);
    this.aimAtWaypoint(entry);
    return true;
  }

  /** Point the pedestrian at the next waypoint of its path. */
  private aimAtWaypoint(entry: PoolEntry): void {
    const path = entry.path;
    if (!path) return;
    const pts = path.points;
    let idx = entry.waypoint;
    if (idx < 0) idx = 0;
    if (idx >= pts.length) {
      // reached the end of the path -> turn around
      entry.dir = entry.dir === 1 ? -1 : 1;
      idx = entry.waypoint = Math.max(0, Math.min(pts.length - 1, pts.length - 1 - entry.dir));
    }
    const wp = pts[idx];
    if (!wp) return;
    entry.ped.setTarget(wp.x, wp.z);

    // crosswalk: wait at the waypoint before crossing
    if (wp.crosswalk) entry.ped.setPause(wp.pauseSeconds ?? 1.6);
  }

  // ---------------------------------------------------------------------------
  // teardown
  // ---------------------------------------------------------------------------

  /** Free every pedestrian and clear the registered paths. */
  dispose(): void {
    for (const e of this.pool) e.ped.dispose();
    this.pool.length = 0;
    this.free.length = 0;
    this.paths.clear();
    this.simulatedCount = 0;
    if (this.ragdolls) {
      this.ragdolls.reset();
      this.ragdolls = null;
    }
  }

  /** Reset the population (used when the game restarts). */
  reset(): void {
    for (const e of this.pool) {
      e.ped.reset();
      e.path = null;
      e.waypoint = 0;
      e.simulated = false;
      e.recycleDelay = 0;
      e.ragdollT = 0;
      e.ped.setVisualVisible(true);
    }
    this.ragdolls?.reset();
  }
}
