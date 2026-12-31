/**
 * CameraRig.ts
 * Third-person camera with four modes cycled by V: Chase, Close, Hood, Orbit.
 * Mouse / touch drag orbits the view; the chase camera follows the heading
 * smoothly and pulls back at speed.
 */
import * as THREE from 'three';

export type CamMode = 'Chase' | 'Close' | 'Hood' | 'Orbit';
export const CAM_MODES: CamMode[] = ['Chase', 'Close', 'Hood', 'Orbit'];

export interface CameraTarget {
  x: number;
  y: number;
  z: number;
  /** facing yaw in forward=(sin,cos) convention */
  yaw: number;
  speed: number;
  inVehicle: boolean;
  hood: { x: number; y: number; z: number };
}

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  mode: CamMode = 'Chase';
  private heading = 0;
  private userYaw = 0;
  private orbitYaw = 0;
  private orbitPitch = 0.42;
  private orbitDist = 12;
  private pitch = 0.24;
  private curX = 0;
  private curY = 8;
  private curZ = 0;
  private initialized = false;
  private lookX = 0;
  private lookY = 0;
  private lookZ = 0;
  private lastDragT = 0;
  private shakeAmt = 0;
  /** optional wall test (x,z) -> true when the point is inside a building */
  private blocker: ((x: number, z: number) => boolean) | null = null;

  /** Give the rig a wall-collision test so the camera never clips through buildings. */
  setBlocker(fn: ((x: number, z: number) => boolean) | null): void {
    this.blocker = fn;
  }

  /**
   * Pull a desired camera point toward the look origin until the line of sight
   * is clear of walls. Returns true when the point was moved.
   */
  private clampToWalls(origin: { x: number; y: number; z: number }, p: { x: number; y: number; z: number }): boolean {
    const blocked = this.blocker;
    if (!blocked) return false;
    const dx = p.x - origin.x, dy = p.y - origin.y, dz = p.z - origin.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1e-4) return false;
    const step = 0.35;
    const n = Math.ceil(dist / step);
    let lastFree = 0;
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      if (blocked(origin.x + dx * t, origin.z + dz * t)) break;
      lastFree = t;
    }
    if (lastFree >= 1) return false;
    // keep the camera a little in front of the wall and at least 0.7 m from the head
    const freeDist = Math.max(0.7, dist * lastFree - 0.35);
    const t = Math.min(1, freeDist / dist);
    p.x = origin.x + dx * t;
    p.y = origin.y + dy * t;
    p.z = origin.z + dz * t;
    return true;
  }

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(62, aspect, 0.25, 7000);
  }

  cycle(): CamMode {
    const i = CAM_MODES.indexOf(this.mode);
    this.mode = CAM_MODES[(i + 1) % CAM_MODES.length];
    return this.mode;
  }

  resize(w: number, h: number): void {
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  /** Snap the camera behind the target (after teleports). */
  snap(): void {
    this.initialized = false;
  }

  /** Add a short camera shake (0..1); impacts and pothole hits call this. */
  addShake(amount: number): void {
    this.shakeAmt = Math.min(1, this.shakeAmt + amount);
  }

  update(dt: number, t: CameraTarget, dragX: number, dragY: number, now: number): void {
    this.solve(dt, t, dragX, dragY, now);
    // impact shake: decaying high-frequency offset added on top of the solved pose
    if (this.shakeAmt > 0.002) {
      this.shakeAmt *= Math.exp(-dt * 7.5);
      const a = this.shakeAmt;
      const k = now * 0.001;
      this.camera.position.x += Math.sin(k * 97.1) * a * 0.34;
      this.camera.position.y += Math.sin(k * 83.7 + 1.3) * a * 0.28;
      this.camera.position.z += Math.cos(k * 71.3 + 0.4) * a * 0.34;
    } else {
      this.shakeAmt = 0;
    }
  }

  private solve(dt: number, t: CameraTarget, dragX: number, dragY: number, now: number): void {
    // ---- user orbit input ----
    if (dragX !== 0 || dragY !== 0) {
      this.lastDragT = now;
      if (this.mode === 'Orbit') {
        this.orbitYaw -= dragX * 0.006;
        this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dragY * 0.004, 0.1, 1.3);
      } else {
        this.userYaw -= dragX * 0.006;
        this.pitch = THREE.MathUtils.clamp(this.pitch + dragY * 0.003, 0.06, 0.9);
      }
    }
    // user look offset relaxes back while moving fast (or after 1.2s idle)
    const sinceDrag = now - this.lastDragT;
    if (this.mode !== 'Orbit' && t.inVehicle && (Math.abs(t.speed) > 4 || sinceDrag > 1600)) {
      this.userYaw *= Math.exp(-dt * (this.mode === 'Hood' ? 6 : 1.8));
    }
    if (this.mode === 'Orbit' && now - this.lastDragT > 2500 && Math.abs(t.speed) < 0.5) {
      this.orbitYaw += dt * 0.12;
    }

    // ---- heading follow ----
    if (!this.initialized) this.heading = t.yaw;
    let diff = t.yaw - this.heading;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    // On foot the camera never auto-follows or auto-recentres; it only turns by user drag.
    const followRate = !t.inVehicle || this.mode === 'Orbit' ? 0 : this.mode === 'Hood' ? 20 : 5.5;
    this.heading += diff * Math.min(1, dt * followRate);

    if (this.mode === 'Hood') {
      const fx = Math.sin(t.yaw), fz = Math.cos(t.yaw);
      const rx = Math.cos(t.yaw), rz = -Math.sin(t.yaw);
      const px = t.x + fx * t.hood.z + rx * t.hood.x;
      const py = t.y + t.hood.y + (t.inVehicle ? 0 : 1.62);
      const pz = t.z + fz * t.hood.z + rz * t.hood.x;
      this.curX = px; this.curY = py; this.curZ = pz;
      this.camera.position.set(px, py, pz);
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.set(-0.02 + (0.22 - this.pitch) * 0.8, (t.inVehicle ? t.yaw : this.heading) + Math.PI + this.userYaw * 0.6, 0);
      this.initialized = true;
      this.lookX = px + fx * 10; this.lookY = py; this.lookZ = pz + fz * 10;
      return;
    }

    let dist: number, pitch: number, yaw: number, lookH: number;
    if (this.mode === 'Orbit') {
      dist = this.orbitDist;
      pitch = this.orbitPitch;
      yaw = t.inVehicle ? this.heading : t.yaw; // orbit is world-relative around the target
      lookH = 1.4;
      const horiz = dist * Math.cos(pitch);
      const orbitP = { x: t.x + Math.sin(this.orbitYaw) * horiz, y: t.y + 1.4 + dist * Math.sin(pitch), z: t.z + Math.cos(this.orbitYaw) * horiz };
      this.clampToWalls({ x: t.x, y: t.y + 1.4, z: t.z }, orbitP);
      const tx = orbitP.x, ty = orbitP.y, tz = orbitP.z;
      if (!this.initialized) { this.curX = tx; this.curY = ty; this.curZ = tz; this.initialized = true; }
      const k = 1 - Math.exp(-dt * (this.mode === 'Orbit' ? 7 : 9));
      this.curX += (tx - this.curX) * k; this.curY += (ty - this.curY) * k; this.curZ += (tz - this.curZ) * k;
      this.camera.position.set(this.curX, this.curY, this.curZ);
      this.camera.lookAt(t.x, t.y + lookH, t.z);
      this.lookX = t.x; this.lookY = t.y + lookH; this.lookZ = t.z;
      void yaw;
      return;
    }

    if (this.mode === 'Close') {
      dist = t.inVehicle ? 5.4 : 4.2;
      pitch = this.pitch * 0.8 + 0.04;
      lookH = 1.35;
    } else {
      // Chase: pulls back and up a little with speed
      const sp = Math.min(1, Math.abs(t.speed) / 38);
      dist = (t.inVehicle ? 8.2 : 6.4) + sp * (t.inVehicle ? 2.6 : 1.2);
      pitch = this.pitch + 0.02;
      lookH = 1.5 + (t.inVehicle ? 0.2 : 0);
    }
    yaw = this.heading + this.userYaw;
    const horiz = dist * Math.cos(pitch);
    const camP = { x: t.x - Math.sin(yaw) * horiz, y: t.y + lookH + dist * Math.sin(pitch), z: t.z - Math.cos(yaw) * horiz };
    if (camP.y < 0.6) camP.y = 0.6;
    const origin = { x: t.x, y: t.y + lookH, z: t.z };
    this.clampToWalls(origin, camP);
    const tx = camP.x, ty = camP.y, tz = camP.z;
    if (!this.initialized) { this.curX = tx; this.curY = ty; this.curZ = tz; this.initialized = true; }
    const k = 1 - Math.exp(-dt * (t.inVehicle ? 10 : 30));
    this.curX += (tx - this.curX) * k;
    this.curY += (ty - this.curY) * k;
    this.curZ += (tz - this.curZ) * k;
    // if the smoothed position ended up inside a wall, snap it back out at once
    if (this.blocker && this.blocker(this.curX, this.curZ)) { this.curX = tx; this.curY = ty; this.curZ = tz; }
    this.camera.position.set(this.curX, this.curY, this.curZ);
    // look slightly ahead of the target
    const ahead = t.inVehicle ? 1.6 : 0.6;
    const lx = t.x + Math.sin(this.heading) * ahead;
    const lz = t.z + Math.cos(this.heading) * ahead;
    // on foot the look point tracks the player exactly (camera stays steady while strafing)
    const lk = t.inVehicle ? 1 - Math.exp(-dt * 14) : 1;
    this.lookX += (lx - this.lookX) * lk;
    this.lookY += (t.y + lookH - this.lookY) * lk;
    this.lookZ += (lz - this.lookZ) * lk;
    if (Math.abs(this.lookX - lx) > 30 || Math.abs(this.lookZ - lz) > 30) { this.lookX = lx; this.lookY = t.y + lookH; this.lookZ = lz; }
    this.camera.lookAt(this.lookX, this.lookY, this.lookZ);
  }
}
