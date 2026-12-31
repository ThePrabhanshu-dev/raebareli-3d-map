/**
 * PlayerController.ts
 * Articulated third-person character (torso, head, upper/lower arms, upper/lower
 * legs, shoes) with procedural idle, walk, sprint and jump poses, camera-relative
 * movement, sprint, jump, ramp support and O(1) building collision.
 */
import * as THREE from 'three';
import type { SpatialHash } from '../world/SpatialHash';
import type { Landmarks } from '../world/Landmarks';

export interface PlayerInput {
  forward: number; // -1..1
  strafe: number; // -1..1
  jump: boolean;
  sprint: boolean;
}

const WALK_SPEED = 4.3;
const SPRINT_SPEED = 7.6;
const JUMP_VEL = 7.6;
const GRAVITY = 23;

export class PlayerController {
  x = 0;
  y = 0;
  z = 0;
  yaw = 0;
  vy = 0;
  grounded = true;
  speed = 0;
  readonly root = new THREE.Group();
  private body = new THREE.Group();
  private torso = new THREE.Group();
  private head = new THREE.Group();
  private armL = new THREE.Group();
  private armR = new THREE.Group();
  private foreL = new THREE.Group();
  private foreR = new THREE.Group();
  private legL = new THREE.Group();
  private legR = new THREE.Group();
  private shinL = new THREE.Group();
  private shinR = new THREE.Group();
  private phase = 0;
  private idleT = 0;
  private punchT = 0;
  private airT = 0;
  private tmpPos = { x: 0, z: 0 };
  private tmpHit = { hit: false };
  private vx = 0;
  private vz = 0;
  /** called with impact strength when landing from a jump */
  onLand: ((impact: number) => void) | null = null;

  constructor(scene: THREE.Scene) {
    this.root.name = 'player';
    this.root.add(this.body);
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const skin = new THREE.MeshStandardMaterial({ color: 0xc68a62, roughness: 0.75 });
    const shirt = new THREE.MeshStandardMaterial({ color: 0x1f8a8a, roughness: 0.8 });
    const inner = new THREE.MeshStandardMaterial({ color: 0xe9e2d0, roughness: 0.85 });
    const pants = new THREE.MeshStandardMaterial({ color: 0x27354f, roughness: 0.88 });
    const shoes = new THREE.MeshStandardMaterial({ color: 0x17181b, roughness: 0.7 });
    const hair = new THREE.MeshStandardMaterial({ color: 0x14100d, roughness: 0.9 });

    const part = (parent: THREE.Object3D, mat: THREE.Material, sx: number, sy: number, sz: number, px: number, py: number, pz: number): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.scale.set(sx, sy, sz);
      m.position.set(px, py, pz);
      m.castShadow = true;
      parent.add(m);
      return m;
    };

    // hips at y = 0.92 inside body
    this.torso.position.set(0, 0.92, 0);
    this.body.add(this.torso);
    // torso + shoulders + hips
    part(this.torso, shirt, 0.44, 0.58, 0.24, 0, 0.3, 0);
    part(this.torso, inner, 0.2, 0.5, 0.02, 0, 0.32, 0.125);
    part(this.torso, pants, 0.42, 0.16, 0.25, 0, 0.0, 0);
    // head
    this.head.position.set(0, 0.6, 0);
    this.torso.add(this.head);
    part(this.head, skin, 0.14, 0.08, 0.14, 0, 0.03, 0);
    part(this.head, skin, 0.26, 0.28, 0.26, 0, 0.2, 0);
    part(this.head, hair, 0.28, 0.1, 0.28, 0, 0.34, -0.01);
    part(this.head, hair, 0.28, 0.16, 0.06, 0, 0.24, -0.12);
    // eyes
    part(this.head, shoes, 0.04, 0.04, 0.02, -0.06, 0.21, 0.135);
    part(this.head, shoes, 0.04, 0.04, 0.02, 0.06, 0.21, 0.135);

    // arms (pivot at shoulder)
    this.armL.position.set(-0.29, 0.54, 0);
    this.armR.position.set(0.29, 0.54, 0);
    this.torso.add(this.armL, this.armR);
    for (const [arm, fore] of [[this.armL, this.foreL], [this.armR, this.foreR]] as [THREE.Group, THREE.Group][]) {
      part(arm, shirt, 0.13, 0.3, 0.14, 0, -0.15, 0);
      fore.position.set(0, -0.3, 0);
      arm.add(fore);
      part(fore, skin, 0.11, 0.28, 0.12, 0, -0.14, 0);
      part(fore, skin, 0.1, 0.1, 0.12, 0, -0.32, 0);
    }
    // legs (pivot at hip)
    this.legL.position.set(-0.11, 0, 0);
    this.legR.position.set(0.11, 0, 0);
    this.torso.add(this.legL, this.legR);
    for (const [leg, shin] of [[this.legL, this.shinL], [this.legR, this.shinR]] as [THREE.Group, THREE.Group][]) {
      part(leg, pants, 0.18, 0.46, 0.2, 0, -0.23, 0);
      shin.position.set(0, -0.46, 0);
      leg.add(shin);
      part(shin, pants, 0.15, 0.44, 0.17, 0, -0.22, 0);
      part(shin, shoes, 0.16, 0.1, 0.29, 0, -0.45, 0.05);
    }
    scene.add(this.root);
  }

  get position(): { x: number; y: number; z: number } {
    return { x: this.x, y: this.y, z: this.z };
  }
  get speedMps(): number {
    return Math.hypot(this.vx, this.vz);
  }

  teleport(x: number, z: number, yaw = 0): void {
    this.x = x; this.z = z; this.yaw = yaw; this.y = 0; this.vy = 0; this.grounded = true;
    this.vx = 0; this.vz = 0; this.speed = 0;
    this.sync(0);
  }

  setVisible(v: boolean): void {
    this.root.visible = v;
  }

  /** Swing the right arm forward for a punch. */
  punch(): void {
    if (this.punchT <= 0) this.punchT = 0.34;
  }

  update(dt: number, input: PlayerInput, camYaw: number, hash: SpatialHash, landmarks: Landmarks): void {
    // ---- horizontal movement (camera relative) ----
    const f = input.forward, s = input.strafe;
    const mag = Math.hypot(f, s);
    let targetVx = 0, targetVz = 0;
    if (mag > 0.05) {
      const nf = f / Math.max(1, mag), ns = s / Math.max(1, mag);
      // camera forward on ground for yaw convention forward = (sin, cos)
      const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
      // screen-right = forward x up: facing (sin, cos) puts right at (-cos, sin)
      const rx = -Math.cos(camYaw), rz = Math.sin(camYaw);
      const dx = fx * nf + rx * ns;
      const dz = fz * nf + rz * ns;
      const dl = Math.hypot(dx, dz) || 1;
      const maxSp = input.sprint ? SPRINT_SPEED : WALK_SPEED;
      targetVx = (dx / dl) * maxSp;
      targetVz = (dz / dl) * maxSp;
      // turn towards the movement direction
      const targetYaw = Math.atan2(dx, dz);
      let diff = targetYaw - this.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.yaw += diff * Math.min(1, dt * 14);
    }
    const accel = this.grounded ? 38 : 9;
    const k = Math.min(1, accel * dt / Math.max(0.001, Math.max(Math.hypot(targetVx, targetVz), Math.hypot(this.vx, this.vz), 1)));
    this.vx += (targetVx - this.vx) * k;
    this.vz += (targetVz - this.vz) * k;
    if (mag <= 0.05 && this.grounded) {
      // quick stop
      this.vx *= Math.max(0, 1 - dt * 12);
      this.vz *= Math.max(0, 1 - dt * 12);
    }
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // ---- collision ----
    const pos = this.tmpPos;
    pos.x = this.x; pos.z = this.z;
    if (hash.resolveCircle(pos, 0.42, this.tmpHit) > 0) {
      this.x = pos.x; this.z = pos.z;
    }

    // ---- vertical ----
    const ground = landmarks.rampHeightAt(this.x, this.z);
    if (this.grounded) {
      this.y = ground;
      if (input.jump) {
        this.vy = JUMP_VEL;
        this.grounded = false;
        this.airT = 0;
      } else if (this.y < ground - 0.01) {
        this.y = ground;
      }
    }
    if (!this.grounded) {
      this.airT += dt;
      this.vy -= GRAVITY * dt;
      this.y += this.vy * dt;
      if (this.y <= ground && this.vy <= 0) {
        const impact = -this.vy;
        this.y = ground;
        this.grounded = true;
        this.vy = 0;
        if (impact > 5 && this.onLand) this.onLand(impact);
      }
    }

    this.speed = Math.hypot(this.vx, this.vz);
    this.animate(dt);
  }

  /** Pose the articulated model. */
  private animate(dt: number): void {
    if (this.punchT > 0) this.punchT = Math.max(0, this.punchT - dt);
    const speed = this.speed;
    const moving = speed > 0.25;
    const sprint = speed > 5.4;
    const idleT = (this.idleT += dt);

    if (!this.grounded) {
      // jump / fall pose
      const t = Math.min(1, this.airT * 8);
      const rising = this.vy > 0;
      this.legL.rotation.x = THREE.MathUtils.lerp(this.legL.rotation.x, rising ? -0.75 : -0.25, t);
      this.legR.rotation.x = THREE.MathUtils.lerp(this.legR.rotation.x, rising ? 0.4 : 0.15, t);
      this.shinL.rotation.x = THREE.MathUtils.lerp(this.shinL.rotation.x, rising ? 1.15 : 0.45, t);
      this.shinR.rotation.x = THREE.MathUtils.lerp(this.shinR.rotation.x, rising ? 0.55 : 0.3, t);
      this.armL.rotation.x = THREE.MathUtils.lerp(this.armL.rotation.x, rising ? -2.3 : -0.6, t);
      this.armR.rotation.x = THREE.MathUtils.lerp(this.armR.rotation.x, rising ? -2.0 : 0.5, t);
      this.armL.rotation.z = 0.25;
      this.armR.rotation.z = -0.25;
      this.foreL.rotation.x = -0.35;
      this.foreR.rotation.x = -0.35;
      this.torso.rotation.x = rising ? -0.08 : 0.12;
      this.torso.rotation.y = 0;
      this.body.position.y = 0;
    } else if (moving) {
      const rate = sprint ? 11.5 : 8.2;
      this.phase += dt * rate * Math.min(1.25, speed / (sprint ? SPRINT_SPEED : WALK_SPEED));
      const s = Math.sin(this.phase), c = Math.cos(this.phase);
      const amp = Math.min(1, speed / WALK_SPEED) * (sprint ? 0.95 : 0.62);
      this.legL.rotation.x = s * amp;
      this.legR.rotation.x = -s * amp;
      this.shinL.rotation.x = Math.max(0, -c) * 1.05 * amp + 0.08;
      this.shinR.rotation.x = Math.max(0, c) * 1.05 * amp + 0.08;
      this.armL.rotation.x = -s * amp * 0.85;
      this.armR.rotation.x = s * amp * 0.85;
      this.armL.rotation.z = 0.08;
      this.armR.rotation.z = -0.08;
      this.foreL.rotation.x = -0.35 - Math.max(0, s) * 0.7 * amp;
      this.foreR.rotation.x = -0.35 - Math.max(0, -s) * 0.7 * amp;
      this.torso.rotation.x = 0.05 + (sprint ? 0.16 : 0.05);
      this.torso.rotation.y = s * 0.09;
      this.head.rotation.x = sprint ? -0.12 : -0.02;
      this.body.position.y = Math.abs(c) * 0.05 * amp + (sprint ? 0.02 : 0);
    } else {
      // idle: gentle breathing + arm sway
      const b = Math.sin(idleT * 1.9);
      const ease = Math.min(1, dt * 8);
      this.legL.rotation.x += (0 - this.legL.rotation.x) * ease;
      this.legR.rotation.x += (0 - this.legR.rotation.x) * ease;
      this.shinL.rotation.x += (0.04 - this.shinL.rotation.x) * ease;
      this.shinR.rotation.x += (0.04 - this.shinR.rotation.x) * ease;
      this.armL.rotation.x += (b * 0.05 - this.armL.rotation.x) * ease;
      this.armR.rotation.x += (-b * 0.05 - this.armR.rotation.x) * ease;
      this.armL.rotation.z = 0.09 + b * 0.015;
      this.armR.rotation.z = -0.09 - b * 0.015;
      this.foreL.rotation.x = -0.18 - Math.abs(b) * 0.04;
      this.foreR.rotation.x = -0.18 - Math.abs(b) * 0.04;
      this.torso.rotation.x = 0.02 + b * 0.012;
      this.torso.rotation.y = Math.sin(idleT * 0.6) * 0.03;
      this.head.rotation.x = 0;
      this.body.position.y = b * 0.008;
    }

    // punch swing overrides the right arm and twists the torso
    if (this.punchT > 0) {
      const p = 1 - this.punchT / 0.34;
      const swing = Math.sin(Math.min(1, p * 1.2) * Math.PI);
      this.armR.rotation.x = -0.4 - swing * 1.95;
      this.armR.rotation.z = -0.05;
      this.foreR.rotation.x = -0.22 - swing * 0.2;
      this.torso.rotation.y -= 0.32 * swing;
    }
  }

  /** Push transforms to the scene graph (called every frame). */
  sync(_dt: number): void {
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw, 0);
  }
}
