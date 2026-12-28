/**
 * Vehicle.ts
 * Arcade vehicle physics shared by the 5 drivable vehicles, TrafficAI cars and
 * PoliceAI jeeps: throttle/brake/reverse, speed-sensitive steering, handbrake
 * drift with lateral slip, nitro boost, ramp launches and airborne flight,
 * building collision through the SpatialHash, suspension roll/pitch, wheel
 * spin + steering and headlight / brake-light / siren state.
 */
import * as THREE from 'three';
import { buildVehicleVisual, VEHICLE_SPECS, type VehicleType, type VehicleVisual, type VehicleSpec } from './VehicleModels';
import type { SpatialHash } from '../world/SpatialHash';
import type { Landmarks } from '../world/Landmarks';

export interface VehicleInput {
  throttle: number; // -1 (brake/reverse) .. 1 (full throttle)
  steer: number; // -1 (left) .. 1 (right)
  handbrake: boolean;
  nitro: boolean;
}

export interface VehicleWorld {
  hash: SpatialHash;
  landmarks: Landmarks;
  /** returns the radius of a pothole covering (x,z), or 0 when the point is on good road */
  potholeAt?: (x: number, z: number) => number;
}

const GRAVITY = 24;

export class Vehicle {
  readonly type: VehicleType;
  readonly spec: VehicleSpec;
  readonly visual: VehicleVisual;
  readonly root: THREE.Group;
  x = 0;
  y = 0;
  z = 0;
  yaw = 0;
  vx = 0;
  vz = 0;
  vy = 0;
  /** forward speed m/s (signed) */
  speed = 0;
  /** lateral slip speed m/s */
  slip = 0;
  steer = 0;
  airborne = false;
  wheelSpin = 0;
  /** 0..1 nitro tank */
  nitro = 1;
  nitroActive = false;
  braking = false;
  skid = 0;
  contact = 0;
  /** wall-hit point and surface normal (from the wall toward the car) of the last impact > 2.5 m/s */
  hitX = 0; hitY = 0.7; hitZ = 0; hitNX = 0; hitNZ = 0;
  /** 0..1 pothole jolt pulse set when a wheel drops into a pothole; the caller plays FX and clears it */
  bump = 0;
  /** free-form tag used by AI systems ("player", "traffic", "police", "parked") */
  tag = 'parked';
  driverName: string | null = null;
  private roll = 0;
  private pitch = 0;
  private headOn = false;
  private brakeOn = false;
  private sirenPhase = 0;
  private wheelDummy = new THREE.Object3D();
  private wheelTmp = new THREE.Matrix4();
  private tmpPos = { x: 0, z: 0 };
  private tmpHit = { hit: false };
  private contactCooldown = 0;
  private potholeCool = 0;

  constructor(type: VehicleType, variant = 0) {
    this.type = type;
    this.spec = VEHICLE_SPECS[type];
    this.visual = buildVehicleVisual(type, variant);
    this.root = this.visual.root;
    this.nitro = 1;
  }

  get forwardX(): number { return Math.sin(this.yaw); }
  get forwardZ(): number { return Math.cos(this.yaw); }
  get kmh(): number { return Math.abs(this.speed) * 3.6; }
  get length(): number { return this.spec.wheelbase + 1.9; }

  place(x: number, z: number, yaw: number): void {
    this.x = x; this.z = z; this.yaw = yaw;
    this.y = 0; this.vx = 0; this.vz = 0; this.vy = 0; this.speed = 0; this.slip = 0; this.steer = 0;
    this.airborne = false; this.roll = 0; this.pitch = 0; this.bump = 0; this.potholeCool = 0;
    this.syncTransform();
  }

  resetUpright(world: VehicleWorld): void {
    this.airborne = false;
    this.vy = 0;
    this.y = world.landmarks.rampHeightAt(this.x, this.z);
    const p = { x: this.x, z: this.z };
    world.hash.resolveCircle(p, this.spec.radius);
    this.x = p.x; this.z = p.z;
    this.roll = 0; this.pitch = 0; this.bump = 0; this.potholeCool = 0;
  }

  /** Main physics step. */
  update(dt: number, input: VehicleInput, world: VehicleWorld): void {
    const spec = this.spec;
    // contact is a per-step pulse: the collision block below sets it again on a hard wall hit
    this.contact = 0;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    let vf = this.vx * fx + this.vz * fz;
    let vl = this.vx * rx + this.vz * rz;

    // ---- nitro ----
    this.nitroActive = input.nitro && this.nitro > 0.02 && input.throttle > 0.1 && vf > 1;
    const nitroMul = this.nitroActive ? 1.32 : 1;
    if (this.nitroActive) this.nitro = Math.max(0, this.nitro - dt * 0.22);
    else this.nitro = Math.min(1, this.nitro + dt * (input.throttle > 0.1 ? 0.035 : 0.075));
    const maxSpeed = spec.maxSpeed * nitroMul;

    // ---- longitudinal ----
    let throttle = input.throttle;
    this.braking = false;
    if (!this.airborne) {
      if (throttle > 0.05) {
        if (vf < -0.5) {
          // braking out of reverse
          vf = Math.min(0, vf + spec.brake * dt);
          this.braking = true;
        } else {
          const t = Math.max(0, 1 - vf / maxSpeed);
          const boost = this.nitroActive ? 1.75 : 1;
          vf += spec.accel * boost * throttle * (0.35 + 0.65 * t) * dt;
          if (vf > maxSpeed) vf = Math.max(maxSpeed, vf - 6 * dt);
        }
      } else if (throttle < -0.05) {
        if (vf > 0.5) {
          vf = Math.max(0, vf + spec.brake * throttle * dt);
          this.braking = true;
        } else {
          // reverse
          const revMax = spec.maxSpeed * 0.28;
          if (vf > -revMax) vf += spec.accel * 0.6 * throttle * dt;
        }
      }
      // rolling resistance + drag
      const drag = input.handbrake ? 2.2 : 0.28;
      vf -= vf * drag * dt * 0.35;
      vf -= Math.sign(vf) * Math.min(Math.abs(vf), 0.35 * dt);
      if (input.handbrake && Math.abs(vf) > 0.1) {
        vf = Math.sign(vf) * Math.max(0, Math.abs(vf) - spec.brake * 0.45 * dt);
        this.braking = true;
      }
    } else {
      // a little air drag
      vf -= vf * 0.02 * dt;
    }

    // ---- steering ----
    const speedFactor = 1 - Math.min(0.66, (Math.abs(vf) / spec.maxSpeed) * 0.68);
    const steerTarget = input.steer * spec.steerMax * speedFactor;
    this.steer += (steerTarget - this.steer) * Math.min(1, dt * 7.5);

    // write the updated longitudinal speed back into the world velocity (old heading basis)
    this.vx = fx * vf + rx * vl;
    this.vz = fz * vf + rz * vl;

    // ---- yaw ----
    const grip = input.handbrake ? spec.grip * 0.16 : spec.grip;
    const prevYaw = this.yaw;
    if (!this.airborne && Math.abs(vf) > 0.25) {
      const yawRate = (vf / spec.wheelbase) * Math.tan(this.steer) * (input.handbrake ? 1.45 : 1);
      this.yaw += yawRate * dt;
    }
    // heading changed -> re-project the velocity and bleed lateral grip
    const nfx = Math.sin(this.yaw), nfz = Math.cos(this.yaw);
    const nrx = Math.cos(this.yaw), nrz = -Math.sin(this.yaw);
    // keep world velocity when drifting: rotate the old vector by the yaw delta partially
    const dyaw = this.yaw - prevYaw;
    if (!this.airborne && Math.abs(dyaw) > 1e-6) {
      // rotate (vx,vz) by only part of the yaw change: the rest becomes lateral slip that grip eats
      const keep = input.handbrake ? 0.35 : 0.82;
      const a = -dyaw * keep;
      const ca = Math.cos(a), sa = Math.sin(a);
      // rotate world velocity by -dyaw*keep around Y: (x,z) -> (x*ca + z*sa, -x*sa + z*ca)
      const nvx = this.vx * ca + this.vz * sa;
      const nvz = -this.vx * sa + this.vz * ca;
      this.vx = nvx; this.vz = nvz;
    }
    vf = this.vx * nfx + this.vz * nfz;
    vl = this.vx * nrx + this.vz * nrz;
    if (!this.airborne) {
      // lateral grip
      const gripKill = 1 - Math.exp(-grip * dt);
      vl -= vl * gripKill;
      // handbrake keeps some slide alive
      if (input.handbrake) vl *= 1.0;
    }
    this.speed = vf;
    this.slip = vl;
    // recompose world velocity (in air, velocity stays ballistic)
    if (!this.airborne) {
      this.vx = nfx * vf + nrx * vl;
      this.vz = nfz * vf + nrz * vl;
    }

    // ---- skid intensity (for particles, marks, audio) ----
    const sliding = Math.abs(vl) > 2.6 || (input.handbrake && Math.abs(vf) > 5);
    const skidTarget = sliding && !this.airborne ? Math.min(1, Math.abs(vl) / 7 + (input.handbrake ? 0.45 : 0)) : 0;
    this.skid += (skidTarget - this.skid) * Math.min(1, dt * 12);

    // ---- integrate ----
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // ---- vertical: ramps, launch, flight ----
    const rampH = world.landmarks.rampHeightAt(this.x, this.z);
    if (!this.airborne) {
      if (rampH > 0.02) {
        this.y = rampH;
        const launch = world.landmarks.rampLaunchAt(this.x, this.z);
        if (launch && Math.abs(vf) > 7) {
          const slope = launch.height / launch.length;
          this.airborne = true;
          this.vy = Math.abs(vf) * slope * 1.12 + 0.6;
          this.y = rampH + 0.02;
        }
      } else {
        // stepped off a ramp edge or bridge-less height: fall
        if (this.y > 0.02) {
          this.airborne = true;
          this.vy = 0;
        } else this.y = 0;
      }
    } else {
      this.vy -= GRAVITY * dt;
      this.y += this.vy * dt;
      const ground = rampH > 0.02 ? rampH : 0;
      if (this.y <= ground) {
        const impact = -this.vy;
        this.y = ground;
        this.airborne = false;
        this.vy = 0;
        if (impact > 5) {
          vf *= 0.93;
          this.vx = nfx * vf + nrx * vl;
          this.vz = nfz * vf + nrz * vl;
        }
      }
    }

    // ---- potholes: short suspension hop + small speed loss, flags FX for the caller ----
    this.potholeCool -= dt;
    if (!this.airborne && this.y < 0.05 && world.potholeAt && this.potholeCool <= 0) {
      const pr = world.potholeAt(this.x, this.z);
      const sp = Math.abs(vf);
      if (pr > 0 && sp > 2.2) {
        const k = Math.min(1, (pr / 0.9) * (0.45 + sp / 26));
        this.potholeCool = 0.35;
        this.airborne = true;
        this.vy = 0.55 + sp * 0.075 * k;
        this.y = 0.02;
        vf *= 1 - 0.04 * k;
        this.vx = nfx * vf + nrx * vl;
        this.vz = nfz * vf + nrz * vl;
        this.bump = Math.max(0.3, k);
      }
    }

    // ---- collision with buildings & world bounds ----
    this.contactCooldown = Math.max(0, this.contactCooldown - dt);
    if (this.y < 1.2) {
      const pos = this.tmpPos;
      pos.x = this.x; pos.z = this.z;
      const bx = this.x, bz = this.z;
      const contacts = world.hash.resolveCircle(pos, spec.radius, this.tmpHit);
      if (contacts > 0) {
        const px = pos.x - bx, pz = pos.z - bz;
        const pl = Math.hypot(px, pz);
        this.x = pos.x;
        this.z = pos.z;
        if (pl > 1e-4) {
          const nx = px / pl, nz = pz / pl;
          const vn = this.vx * nx + this.vz * nz;
          if (vn < 0) {
            // remove the velocity component into the wall and bounce a little
            const impact = -vn;
            this.vx -= nx * vn * 1.25;
            this.vz -= nz * vn * 1.25;
            this.vx *= 0.82; this.vz *= 0.82;
            if (impact > 2.5) {
              this.contact = Math.max(this.contact, Math.min(1, impact / 16));
              this.hitX = this.x - nx * spec.radius;
              this.hitY = 0.65;
              this.hitZ = this.z - nz * spec.radius;
              this.hitNX = nx; this.hitNZ = nz;
              if (this.contactCooldown <= 0) this.contactCooldown = 0.35;
            }
          }
        }
        // recompute forward/lateral speeds after the hit
        this.speed = this.vx * nfx + this.vz * nfz;
        this.slip = this.vx * nrx + this.vz * nrz;
      }
    }

    // ---- visual body dynamics ----
    const latAccel = (Math.abs(vf) > 0.5 ? (vf * vf) / spec.wheelbase * Math.tan(this.steer) : 0);
    const targetRoll = THREE.MathUtils.clamp(latAccel * spec.lean, -0.5, 0.5);
    this.roll += (targetRoll - this.roll) * Math.min(1, dt * 8);
    let targetPitch = 0;
    if (this.airborne) targetPitch = THREE.MathUtils.clamp(-this.vy * 0.03, -0.3, 0.25);
    else if (rampH > 0.02) targetPitch = -Math.atan((world.landmarks.rampLaunchAt(this.x, this.z)?.height ?? 2.5) / (world.landmarks.rampLaunchAt(this.x, this.z)?.length ?? 8.5));
    else targetPitch = this.braking ? 0.035 : -Math.min(0.03, Math.abs(vf) * 0.0008 + (input.throttle > 0.3 ? 0.02 : 0));
    this.pitch += (targetPitch - this.pitch) * Math.min(1, dt * 9);

    // ---- lights ----
    const wantBrake = this.braking || (input.handbrake && Math.abs(vf) > 0.3);
    if (wantBrake !== this.brakeOn) {
      this.brakeOn = wantBrake;
      if (wantBrake) this.visual.brakeMat.color.setRGB(1, 0.16, 0.1);
      else this.visual.brakeMat.color.setRGB(0.3, 0.04, 0.03);
    }
    if (spec.siren) {
      this.sirenPhase += dt * 7;
      const on = Math.sin(this.sirenPhase) > 0;
      if (this.visual.lightbar) {
        this.visual.lightbar.redMat.color.setRGB(on ? 1 : 0.12, on ? 0.1 : 0.01, on ? 0.06 : 0.01);
        this.visual.lightbar.blueMat.color.setRGB(on ? 0.08 : 0.1, on ? 0.25 : 0.02, on ? 1 : 0.25);
      }
    }
  }

  /** Per-frame transform sync (render interpolation uses the same fixed step as physics). */
  syncTransform(): void {
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.set(0, this.yaw, 0);
    this.visual.tilt.rotation.set(this.pitch, 0, -this.roll);
  }

  /** Update wheel instances + visual transforms. Call after physics every frame. */
  updateVisual(dt: number, night: boolean): void {
    const spec = this.spec;
    this.syncTransform();
    // wheels: compose Ry(steer) * Rx(spin) * scale, no per-frame allocations
    this.wheelSpin += (this.speed / Math.max(0.1, spec.wheels[0].r)) * dt;
    const m = this.wheelDummy.matrix;
    const tmp = this.wheelTmp;
    const w0 = spec.wheels[0];
    for (let i = 0; i < spec.wheels.length; i++) {
      const w = spec.wheels[i];
      const steerY = w.steer ? -this.steer : 0;
      const sy = w.r / w0.r;
      const sx = w.w / w0.w, sz = sy;
      m.makeRotationY(steerY);
      tmp.makeRotationX(this.wheelSpin);
      m.multiply(tmp);
      const e = m.elements;
      e[0] *= sx; e[1] *= sx; e[2] *= sx;
      e[4] *= sy; e[5] *= sy; e[6] *= sy;
      e[8] *= sz; e[9] *= sz; e[10] *= sz;
      e[12] = w.x; e[13] = w.r; e[14] = w.z;
      this.visual.wheels.setMatrixAt(i, m);
    }
    this.visual.wheels.instanceMatrix.needsUpdate = true;
    // lights at night
    const head = night && this.tag !== 'parked';
    if (head !== this.headOn) {
      this.headOn = head;
      this.visual.headMesh.visible = head;
    }
  }

  setRiderVisible(v: boolean): void {
    if (this.visual.rider) this.visual.rider.visible = v;
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.root);
    this.visual.dispose();
  }
}
