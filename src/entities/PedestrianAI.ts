/**
 * PedestrianAI.ts
 * Sidewalk walkers: simple pooled pedestrians (one merged vertex-coloured mesh
 * each) that stroll along the real sidewalks of active chunks, bob while
 * walking and respawn near the player as the world streams. The player's
 * vehicle can knock them down (wanted heat + respawn).
 */
import * as THREE from 'three';
import { GeoBuilder } from '../world/GeomUtil';
import type { ChunkManager } from '../world/ChunkManager';
import type { Vehicle } from './Vehicle';

interface Ped {
  mesh: THREE.Mesh;
  x: number;
  z: number;
  yaw: number;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  speed: number;
  phase: number;
  active: boolean;
  downT: number;
  variant: number;
}

const VARIANTS: { shirt: string; pants: string; skin: string }[] = [
  { shirt: '#c0392b', pants: '#243b5e', skin: '#b9784f' },
  { shirt: '#2e86c1', pants: '#1b1d22', skin: '#8d5a36' },
  { shirt: '#e8e2d0', pants: '#6b5b3e', skin: '#c68a62' },
  { shirt: '#27ae60', pants: '#3a3f4a', skin: '#a56a42' },
  { shirt: '#f39c12', pants: '#2c3e50', skin: '#7a4a2c' },
  { shirt: '#8e44ad', pants: '#20242c', skin: '#c99270' },
];

function buildPedGeometry(variant: number): THREE.BufferGeometry {
  const v = VARIANTS[variant % VARIANTS.length];
  const g = new GeoBuilder();
  const shirt = new THREE.Color(v.shirt);
  const pants = new THREE.Color(v.pants);
  const skin = new THREE.Color(v.skin);
  const hair = new THREE.Color('#14100d');
  const shoe = new THREE.Color('#15161a');
  // legs
  g.addBox(-0.1, 0, 0.0, 0.86, 0.075, 0.085, pants.r, pants.g, pants.b);
  g.addBox(0.1, 0, 0.0, 0.86, 0.075, 0.085, pants.r, pants.g, pants.b);
  g.addBox(-0.1, 0.04, 0.0, 0.09, 0.08, 0.13, shoe.r, shoe.g, shoe.b);
  g.addBox(0.1, 0.04, 0.0, 0.09, 0.08, 0.13, shoe.r, shoe.g, shoe.b);
  // torso
  g.addBox(0, 0, 0.86, 1.45, 0.21, 0.115, shirt.r, shirt.g, shirt.b);
  // arms
  g.addBox(-0.28, 0, 0.88, 1.42, 0.055, 0.06, shirt.r, shirt.g, shirt.b);
  g.addBox(0.28, 0, 0.88, 1.42, 0.055, 0.06, shirt.r, shirt.g, shirt.b);
  g.addBox(-0.28, 0, 0.74, 0.9, 0.05, 0.055, skin.r, skin.g, skin.b);
  g.addBox(0.28, 0, 0.74, 0.9, 0.05, 0.055, skin.r, skin.g, skin.b);
  // head + hair
  g.addBox(0, 0, 1.5, 1.74, 0.115, 0.115, skin.r, skin.g, skin.b);
  g.addBox(0, -0.01, 1.68, 1.78, 0.125, 0.125, hair.r, hair.g, hair.b);
  // women's dupatta / shoulder cloth for every third variant
  if (variant % 3 === 2) {
    const d = new THREE.Color(variant % 2 ? '#e74c3c' : '#f1c40f');
    g.addBox(0, 0, 1.15, 1.46, 0.225, 0.13, d.r, d.g, d.b);
  }
  const geo = g.build();
  return geo ?? new THREE.BufferGeometry();
}

export class PedestrianAI {
  readonly peds: Ped[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private mat: THREE.MeshStandardMaterial;
  private variantCount = 6;
  onPedHit: ((x: number, z: number) => void) | null = null;

  constructor(scene: THREE.Scene, count = 16) {
    this.mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.0 });
    for (let i = 0; i < this.variantCount; i++) this.geos.push(buildPedGeometry(i));
    for (let i = 0; i < count; i++) {
      const variant = i % this.variantCount;
      const mesh = new THREE.Mesh(this.geos[variant], this.mat);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = true;
      mesh.visible = false;
      scene.add(mesh);
      this.peds.push({ mesh, x: 0, z: 0, yaw: 0, ax: 0, az: 0, bx: 0, bz: 0, speed: 1.3, phase: 0, active: false, downT: 0, variant });
    }
  }

  /** Pick a random sidewalk line near (px,pz) from the active chunks. */
  private assign(ped: Ped, mgr: ChunkManager, px: number, pz: number, range: number): boolean {
    const chunks = [...mgr.active.values()];
    if (chunks.length === 0) return false;
    for (let attempt = 0; attempt < 14; attempt++) {
      const ch = chunks[Math.floor(Math.random() * chunks.length)];
      const segs = ch.segments;
      if (segs.length === 0) continue;
      const s = segs[Math.floor(Math.random() * segs.length)];
      if (s.w < 5 || s.b) continue;
      const dx = s.x2 - s.x1, dz = s.z2 - s.z1;
      const l = Math.hypot(dx, dz);
      if (l < 6) continue;
      const nx = -dz / l, nz = dx / l;
      const side = Math.random() < 0.5 ? 1 : -1;
      const off = side * (s.w / 2 + 1.05);
      let ax = s.x1 + nx * off, az = s.z1 + nz * off;
      let bx = s.x2 + nx * off, bz = s.z2 + nz * off;
      // start a random distance along the segment
      const t = Math.random() * 0.85;
      const sx = ax + (bx - ax) * t, sz = az + (bz - az) * t;
      if (Math.abs(sx - px) > range || Math.abs(sz - pz) > range) continue;
      if (Math.hypot(sx - px, sz - pz) < 14) continue;
      if (mgr.hash.pointBlocked(sx, sz)) continue;
      let ex = bx, ez = bz;
      if (Math.random() < 0.5) { // walk the other way
        ex = ax; ez = az;
        ax = bx; az = bz; // now start at (sx,sz) heading to (ex,ez)
      }
      ped.ax = sx; ped.az = sz; ped.bx = ex; ped.bz = ez;
      ped.x = sx; ped.z = sz;
      ped.yaw = Math.atan2(ex - sx, ez - sz);
      ped.speed = 1.1 + Math.random() * 0.55;
      ped.active = true;
      ped.downT = 0;
      ped.mesh.visible = true;
      return true;
    }
    return false;
  }

  update(dt: number, mgr: ChunkManager, px: number, pz: number, range: number, playerVehicle: Vehicle | null): void {
    for (const ped of this.peds) {
      if (!ped.active) {
        if (ped.downT > 0) {
          ped.downT -= dt;
          if (ped.downT <= 0) { ped.mesh.visible = false; ped.downT = 0; }
        }
        continue;
      }
      const dP = Math.hypot(ped.x - px, ped.z - pz);
      if (dP > range + 60) {
        if (!this.assign(ped, mgr, px, pz, range)) { ped.active = false; ped.mesh.visible = false; }
        continue;
      }
      // walk toward b
      let dx = ped.bx - ped.x, dz = ped.bz - ped.z;
      const d = Math.hypot(dx, dz);
      if (d < 1.2) {
        if (!this.assign(ped, mgr, px, pz, range)) { ped.active = false; ped.mesh.visible = false; continue; }
        continue;
      }
      dx /= d; dz /= d;
      // sidestep the player on foot
      const toPlayer = Math.hypot(px - ped.x, pz - ped.z);
      if (!playerVehicle && toPlayer < 1.4) {
        const side = ((px - ped.x) * -dz + (pz - ped.z) * dx) > 0 ? -1 : 1;
        ped.x += -dz * side * dt * 1.6;
        ped.z += dx * side * dt * 1.6;
      }
      ped.x += dx * ped.speed * dt;
      ped.z += dz * ped.speed * dt;
      // smooth yaw
      const targetYaw = Math.atan2(dx, dz);
      let dy = targetYaw - ped.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      ped.yaw += dy * Math.min(1, dt * 6);
      // hit by the player's vehicle?
      if (playerVehicle && Math.abs(playerVehicle.speed) > 2.6 && Math.hypot(playerVehicle.x - ped.x, playerVehicle.z - ped.z) < playerVehicle.spec.radius + 0.5) {
        ped.active = false;
        ped.mesh.visible = false;
        ped.downT = 5 + Math.random() * 4;
        this.onPedHit?.(ped.x, ped.z);
        continue;
      }
      ped.phase += dt * ped.speed * 4.6;
      const bob = Math.abs(Math.sin(ped.phase)) * 0.045;
      ped.mesh.position.set(ped.x, bob, ped.z);
      ped.mesh.rotation.set(0, ped.yaw, Math.sin(ped.phase) * 0.035);
    }
  }

  reset(): void {
    for (const p of this.peds) {
      p.active = false;
      p.downT = 0;
      p.mesh.visible = false;
    }
  }
}
