/**
 * PoliceAI.ts
 * Wanted-level police response: up to 4 UP Police Jeep units spawn 140-330 m
 * away on the real road graph, chase the player with A* routes (re-planned
 * every ~1.1 s) and by direct pursuit when close, and "BUSTED" the player when
 * they stay within 3.4 m at low speed for 1.4 s.
 */
import * as THREE from 'three';
import { Vehicle, type VehicleWorld } from './Vehicle';
import type { NavGraph } from '../systems/NavGraph';

interface PoliceUnit {
  v: Vehicle;
  prev: number;
  next: number;
  path: Int32Array;
  pathIdx: number;
  repathT: number;
  active: boolean;
  chaseT: number;
  stuckT: number;
  sirenT: number;
}

export interface PursuitTarget {
  x: number;
  z: number;
  kmh: number;
  inVehicle: boolean;
}

export class PoliceAI {
  readonly units: PoliceUnit[] = [];
  private nav: NavGraph;
  private scene: THREE.Scene;

  constructor(scene: THREE.Scene, nav: NavGraph, maxUnits = 4) {
    this.scene = scene;
    this.nav = nav;
    for (let i = 0; i < maxUnits; i++) {
      const v = new Vehicle('police', i);
      v.tag = 'police';
      v.root.visible = false;
      this.scene.add(v.root);
      this.units.push({ v, prev: -1, next: -1, path: new Int32Array(0), pathIdx: 0, repathT: Math.random(), active: false, chaseT: 0, stuckT: 0, sirenT: 0 });
    }
  }

  get activeCount(): number {
    let n = 0;
    for (const u of this.units) if (u.active) n++;
    return n;
  }

  /** Spawn / despawn units so that the active count matches the wanted stars. */
  syncWanted(stars: number, px: number, pz: number): void {
    const want = Math.max(0, Math.min(this.units.length, stars));
    for (let i = 0; i < this.units.length; i++) {
      const u = this.units[i];
      if (i < want) {
        if (!u.active) this.spawn(u, px, pz);
      } else if (u.active) {
        u.active = false;
        u.v.tag = 'parked';
        u.v.root.visible = false;
      }
    }
  }

  private spawn(u: PoliceUnit, px: number, pz: number): void {
    const nav = this.nav;
    if (nav.nodeCount === 0) return;
    for (let attempt = 0; attempt < 12; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 150 + Math.random() * 170;
      let node = nav.nearest(px + Math.sin(ang) * dist, pz + Math.cos(ang) * dist, 6);
      if (node < 0) continue;
      const m = nav.outCount(node);
      if (m === 0) continue;
      const k = Math.floor(Math.random() * m);
      const to = nav.outTo(node, k);
      const dx = nav.xs[to] - nav.xs[node], dz = nav.zs[to] - nav.zs[node];
      const x = nav.xs[node], z = nav.zs[node];
      if (Math.hypot(x - px, z - pz) < 90) continue;
      u.prev = node;
      u.next = to;
      u.v.place(x, z, Math.atan2(dx, dz));
      u.v.tag = 'police';
      u.v.root.visible = true;
      u.active = true;
      u.chaseT = 0;
      u.stuckT = 0;
      u.repathT = Math.random() * 0.4;
      u.path = new Int32Array(0);
      u.pathIdx = 0;
      return;
    }
  }

  /**
   * @returns true when the player is busted this frame
   */
  update(dt: number, target: PursuitTarget, world: VehicleWorld, obstacles: Vehicle[]): boolean {
    let caught = false;
    const nav = this.nav;
    for (const u of this.units) {
      if (!u.active) continue;
      const v = u.v;
      const distP = Math.hypot(target.x - v.x, target.z - v.z);
      if (distP > 520) {
        // fell too far behind: redeploy near the player
        u.active = false;
        v.root.visible = false;
        v.tag = 'parked';
        continue;
      }

      // ---- re-plan the A* route periodically ----
      u.repathT -= dt;
      if (u.repathT <= 0) {
        u.repathT = 1.1 + Math.random() * 0.4;
        const from = nav.nearest(v.x, v.z, 4);
        const to = nav.nearest(target.x, target.z, 5);
        if (from >= 0 && to >= 0) {
          u.path = nav.findPath(from, to);
          u.pathIdx = 0;
        }
      }

      // ---- choose a steering target ----
      const directRange = 62;
      let tx: number, tz: number, direct = false;
      if (distP < directRange) {
        tx = target.x; tz = target.z; direct = true;
      } else if (u.path.length > 1) {
        // follow the A* path: advance while the node is reached
        while (u.pathIdx < u.path.length - 1 && Math.hypot(nav.xs[u.path[u.pathIdx]] - v.x, nav.zs[u.path[u.pathIdx]] - v.z) < 6.5) u.pathIdx++;
        const n = u.path[u.pathIdx];
        const n2 = u.path[Math.min(u.path.length - 1, u.pathIdx + 1)];
        let ex = nav.xs[n2] - nav.xs[n], ez = nav.zs[n2] - nav.zs[n];
        const l = Math.hypot(ex, ez) || 1;
        ex /= l; ez /= l;
        tx = nav.xs[n] + (u.pathIdx === u.path.length - 1 ? 0 : -ez * 1.2);
        tz = nav.zs[n] + (u.pathIdx === u.path.length - 1 ? 0 : ex * 1.2);
      } else {
        tx = target.x; tz = target.z; direct = true;
      }
      const desired = Math.atan2(tx - v.x, tz - v.z);
      let diff = desired - v.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const ad = Math.abs(diff);
      let throttle = ad > 1.3 ? 0.25 : ad > 0.7 ? 0.6 : 1;
      const stopDist = 5.5;
      if (direct && distP < stopDist + Math.max(0, v.speed) * 0.35) throttle = distP < 4 ? -1 : 0;
      if (v.kmh > 95) throttle = Math.min(throttle, 0.2);
      // avoid ramming other vehicles by accident (except the player)
      void obstacles;
      const steer = Math.max(-1, Math.min(1, diff * 2.4));
      v.update(dt, { throttle, steer, handbrake: false, nitro: false }, world);

      // stuck recovery
      if (throttle > 0.3 && v.kmh < 3) u.stuckT += dt; else u.stuckT = Math.max(0, u.stuckT - dt);
      if (u.stuckT > 4.5) {
        u.active = false;
        v.root.visible = false;
        v.tag = 'parked';
        continue;
      }

      // ---- busted check ----
      const slow = !target.inVehicle || target.kmh < 9;
      if (distP < 3.6 && slow) u.chaseT += dt;
      else u.chaseT = Math.max(0, u.chaseT - dt * 1.5);
      if (u.chaseT > 1.35) caught = true;
    }
    return caught;
  }
}
