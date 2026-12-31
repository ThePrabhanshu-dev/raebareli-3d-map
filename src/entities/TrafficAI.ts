/**
 * TrafficAI.ts
 * Real-graph traffic: a pool of AI vehicles (hatchbacks, SUVs, auto-rickshaws,
 * bikes) that drive along the OSM road graph, keep to the left lane (India),
 * pick the straightest continuation at every junction, slow down / brake for
 * the player and for each other, and respawn around the player as the world
 * streams.
 */
import * as THREE from 'three';
import { Vehicle, type VehicleWorld } from './Vehicle';
import type { VehicleType } from './VehicleModels';
import type { NavGraph } from '../systems/NavGraph';

interface TrafficCar {
  v: Vehicle;
  prev: number;
  next: number;
  active: boolean;
  cruise: number; // km/h
  stuckT: number;
  laneOff: number;
  type: VehicleType;
}

const TYPES: VehicleType[] = ['hatchback', 'hatchback', 'scorpio', 'auto', 'hatchback', 'auto', 'bike', 'scorpio', 'hatchback', 'auto'];

export class TrafficAI {
  readonly cars: TrafficCar[] = [];
  private nav: NavGraph;
  private scene: THREE.Scene;

  constructor(scene: THREE.Scene, nav: NavGraph, count = 10) {
    this.scene = scene;
    this.nav = nav;
    for (let i = 0; i < count; i++) {
      const type = TYPES[i % TYPES.length];
      const v = new Vehicle(type, i);
      v.tag = 'traffic';
      if (v.visual.rider) v.visual.rider.visible = type === 'bike';
      this.scene.add(v.root);
      this.cars.push({ v, prev: -1, next: -1, active: false, cruise: 28, stuckT: 0, laneOff: type === 'bike' ? 1.3 : type === 'auto' ? 1.5 : 1.75, type });
    }
  }

  private place(car: TrafficCar, px: number, pz: number, range: number): void {
    const nav = this.nav;
    if (nav.nodeCount === 0) return;
    for (let attempt = 0; attempt < 8; attempt++) {
      let node = nav.nearest(px + (Math.random() - 0.5) * range * 1.6, pz + (Math.random() - 0.5) * range * 1.6, 6);
      if (node < 0) node = nav.nearest(px, pz, 8);
      if (node < 0) return;
      let prev = -1;
      let cur = node;
      const steps = 1 + Math.floor(Math.random() * 5);
      let ok = false;
      for (let s = 0; s < steps; s++) {
        const m = nav.outCount(cur);
        if (m === 0) break;
        const k = Math.floor(Math.random() * m);
        const to = nav.outTo(cur, k);
        prev = cur;
        cur = to;
        ok = true;
      }
      if (!ok || prev < 0) continue;
      const ax = nav.xs[prev], az = nav.zs[prev], bx = nav.xs[cur], bz = nav.zs[cur];
      let dx = bx - ax, dz = bz - az;
      const l = Math.hypot(dx, dz);
      if (l < 6) continue;
      dx /= l; dz /= l;
      const t = 0.2 + Math.random() * 0.6;
      // India drives on the left: offset to the left of the travel direction
      const x = ax + (bx - ax) * t + dz * car.laneOff;
      const z = az + (bz - az) * t - dx * car.laneOff;
      if (Math.hypot(x - px, z - pz) < 34) continue;
      car.prev = prev;
      car.next = cur;
      car.active = true;
      car.stuckT = 0;
      car.cruise = this.edgeSpeed(prev, cur) * (0.66 + Math.random() * 0.22);
      const yaw = Math.atan2(dx, dz);
      car.v.place(x, z, yaw);
      car.v.tag = 'traffic';
      return;
    }
  }

  private edgeSpeed(prev: number, next: number): number {
    const nav = this.nav;
    const s = nav.outCount(prev);
    for (let k = 0; k < s; k++) if (nav.outTo(prev, k) === next) return nav.outSpeed(prev, k);
    return 30;
  }

  /**
   * @param obstacles all other vehicles (player, police, parked) to avoid
   * @param onHorn optional callback when an AI car honks at the player
   */
  update(dt: number, px: number, pz: number, world: VehicleWorld, range: number, obstacles: Vehicle[], onHorn: (() => void) | null): void {
    const nav = this.nav;
    for (const car of this.cars) {
      const v = car.v;
      const distP = Math.hypot(v.x - px, v.z - pz);
      if (!car.active || distP > range + 120) {
        this.place(car, px, pz, range);
        continue;
      }
      const nx = nav.xs[car.next], nz = nav.zs[car.next];
      const pxn = nav.xs[car.prev], pzn = nav.zs[car.prev];
      let dx = nx - pxn, dz = nz - pzn;
      const el = Math.hypot(dx, dz) || 1;
      dx /= el; dz /= el;
      // left-hand traffic: target sits in the left lane of the current edge
      const tx = nx + dz * car.laneOff;
      const tz = nz - dx * car.laneOff;
      const desired = Math.atan2(tx - v.x, tz - v.z);
      let diff = desired - v.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;

      // ---- advance to the next edge at the node ----
      const nd = Math.hypot(nx - v.x, nz - v.z);
      if (nd < 4.6) {
        const m = nav.outCount(car.next);
        let best = -1, bestScore = -2, fallback = -1;
        for (let k = 0; k < m; k++) {
          const to = nav.outTo(car.next, k);
          if (to === car.prev) { fallback = to; continue; }
          const ex = nav.xs[to] - nav.xs[car.next], ez = nav.zs[to] - nav.zs[car.next];
          const l = Math.hypot(ex, ez) || 1;
          const dot = (ex / l) * dx + (ez / l) * dz + Math.random() * 0.02;
          if (dot > bestScore) { bestScore = dot; best = to; }
        }
        const nextNode = best >= 0 ? best : fallback;
        if (nextNode < 0) {
          // dead end: turn around
          const tmp = car.prev; car.prev = car.next; car.next = tmp;
        } else {
          car.prev = car.next;
          car.next = nextNode;
          car.cruise = this.edgeSpeed(car.prev, car.next) * (0.66 + Math.random() * 0.22);
        }
      }

      // ---- throttle / brake ----
      let throttle = 0.5;
      const ad = Math.abs(diff);
      if (ad > 1.2) throttle = 0.1;
      else if (ad > 0.6) throttle = 0.28;
      if (v.kmh > car.cruise + 4) throttle = -0.25;
      if (v.kmh > car.cruise + 14) throttle = -1;

      // ---- avoid other vehicles ahead ----
      const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
      const rx = Math.cos(v.yaw), rz = -Math.sin(v.yaw);
      let blockedByPlayer = false;
      for (let i = 0; i < obstacles.length; i++) {
        const o = obstacles[i];
        if (o === v) continue;
        const ox = o.x - v.x, oz = o.z - v.z;
        const ahead = ox * fx + oz * fz;
        if (ahead < 0.5) continue;
        const d2 = ox * ox + oz * oz;
        if (d2 > 400) continue;
        const lat = Math.abs(ox * rx + oz * rz);
        const gap = ahead - (o.spec.radius + v.spec.radius) * 0.9;
        const safe = 2.2 + Math.max(0, v.speed) * 0.62;
        if (lat < 2.1 && gap < safe) {
          if (gap < 1.6 + Math.max(0, v.speed) * 0.2) throttle = -0.9;
          else throttle = Math.min(throttle, 0);
          if (o.tag === 'player' || o === obstacles[0]) blockedByPlayer = true;
        }
      }
      if (blockedByPlayer && Math.random() < dt * 0.9) onHorn?.();

      const steer = Math.max(-1, Math.min(1, diff * 2.1));
      car.v.update(dt, { throttle, steer, handbrake: false, nitro: false }, world);

      // stuck recovery
      if (throttle > 0.05 && v.kmh < 2) car.stuckT += dt; else car.stuckT = Math.max(0, car.stuckT - dt * 2);
      if (car.stuckT > 5) {
        car.active = false;
        this.place(car, px, pz, range);
      }
    }
  }
}
