/**
 * Vehicle.ts
 * Vehicle physics shared by the 5 drivable vehicles, TrafficAI cars and
 * PoliceAI jeeps.
 *
 * Two handling models live behind the same API:
 *  - ARCADE (default, used on the Low tier): the original kinematic model -
 *    throttle/brake/reverse, speed sensitive steering, handbrake drift with
 *    lateral slip, nitro boost, ramp launches and airborne flight, building
 *    collision through the SpatialHash, fake roll/pitch, wheel spin +
 *    steering and headlight / brake-light / siren state.
 *  - SUSPENSION (quality.vehicleSuspension, High + Medium tier): a 4-wheel
 *    raycast suspension (per axle spring rate, compression/rebound damping,
 *    anti-roll bars, independent per wheel compression) whose chassis plane
 *    is fitted over the wheel contact heights, plus a simplified Pacejka
 *    lateral tyre curve with per surface grip and a handbrake that kills the
 *    rear grip so the car oversteers.
 *
 * The ground height for the suspension rays is taken from the very same
 * source the arcade model already uses: Landmarks.rampHeightAt(x, z).
 */
import * as THREE from 'three';
import {
  buildVehicleVisual,
  createHeadlightRig,
  setVehicleVisualQuality,
  VEHICLE_SPECS,
  type HeadlightRig,
  type VehicleType,
  type VehicleVisual,
  type VehicleSpec,
} from './VehicleModels';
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
  /**
   * optional surface classifier: 0 = asphalt, 1 = dusty shoulder,
   * 2 = dirt / grass. Used by the Pacejka tyre model to pick the friction
   * coefficient. Absent -> the vehicle always drives on asphalt.
   */
  surfaceAt?: (x: number, z: number) => number;
}

/** Quality flags, normally fed from QualityScaler.settings. */
export interface VehicleQuality {
  /** enable the 4-wheel raycast suspension + Pacejka tyre model */
  vehicleSuspension?: boolean;
  /** clearcoat paint + transmissive glass */
  pbrHigh?: boolean;
}

const GRAVITY = 24;
/**
 * The tyre constants in VehicleModels are tuned in "arcade grip" units
 * (1/s). The world uses GRAVITY = 24 m/s^2, so the peak lateral
 * acceleration of the tyres is converted into world units with this factor
 * (a tyre with mu = 1 can hold roughly GRAVITY m/s^2 sideways).
 */
const ACCEL_SCALE = GRAVITY / 8;
/** the rear axle loses this share of its grip while the handbrake is pulled */
const HANDBRAKE_REAR_GRIP = 0.32;

/**
 * Simplified Pacejka "magic formula" lateral tyre curve.
 *   Fy = D * sin(C * atan(B * a - E * (B * a - atan(B * a))))
 * The returned value is the normalised shape (0..1); D is applied by the
 * caller so the peak force can follow the surface / handbrake state.
 */
function pacejkaShape(alpha: number): number {
  const B = 9.0, C = 1.45, E = 0.95;
  const bx = B * alpha;
  const inner = bx - E * (bx - Math.atan(bx));
  return Math.sin(C * Math.atan(inner));
}

/** friction multiplier per surface class reported by world.surfaceAt */
function surfaceMu(cls: number): number {
  if (cls >= 2) return 0.5;   // dirt / grass
  if (cls >= 1) return 0.62;  // dusty shoulder
  return 1.0;                 // asphalt
}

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

  // ---------------------------------------------------------------------
  // suspension / tyre model state
  // ---------------------------------------------------------------------
  /** true when the raycast suspension + Pacejka model is active */
  private suspensionEnabled = false;
  /** true when the clearcoat + transmissive material set is active */
  private pbrHigh = true;
  /** per wheel strut compression (m) */
  private comp = new Float32Array(4);
  /** per wheel compression velocity (m/s) */
  private compVel = new Float32Array(4);
  /** per wheel vertical load (N) */
  private wheelLoad = new Float32Array(4);
  /** per wheel ground height under the contact patch */
  private wheelGround = new Float32Array(4);
  /** per wheel chassis plane height offset (m) */
  private planeOff = new Float32Array(4);
  /** static (sag) compression of a single strut (m) */
  private staticComp = 0;
  private pitchTarget = 0;
  private rollTarget = 0;
  // cached spec.susp values
  private mountY = 0;
  private maxTravel = 0;
  private maxDroop = 0;
  private kFront = 0;
  private kRear = 0;
  private cComp = 0;
  private cReb = 0;
  private arbFront = 0;
  private arbRear = 0;
  private gripAccel = 0;
  private cgHeight = 0;
  /** sprung mass (kg) */
  private mass = 0;
  /** yaw inertia (kg m^2) */
  private inertia = 0;
  /** static vertical load carried by a single wheel (N) */
  private staticWheelLoad = 0;
  /** longitudinal acceleration of the chassis (m/s^2), drives the load transfer */
  private aLong = 0;
  /** lateral acceleration of the chassis (m/s^2), drives the load transfer */
  private aLat = 0;
  /** body attitude smoothing rate (1/s), derived from the yaw inertia */
  private bodyRate = 8;
  /** arb / spring ratio used to flatten the roll */
  private arbRatio = 1;
  /** grip factor per axle (0..1.4) derived from the wheel loads */
  private axleLoadFactor = new Float32Array([1, 1]);
  /** fraction of the weight that is currently on the wheels (0..1.1) */
  private loadFactor = 1;

  /** number of wheels of this vehicle */
  private wheelCount = 4;
  /** night head-light rig (cookie spotlight + ground pool), created on demand */
  private rig: HeadlightRig | null = null;
  /** whether this vehicle owns a cookie-textured spotlight (texture unit) */
  private headlightCookie = false;

  constructor(type: VehicleType, variant = 0) {
    this.type = type;
    this.spec = VEHICLE_SPECS[type];
    this.visual = buildVehicleVisual(type, variant);
    this.root = this.visual.root;
    this.nitro = 1;

    // ---- cache the suspension constants ----
    const s = this.spec.susp;
    this.wheelCount = this.spec.wheels.length;
    this.mountY = s.mountY;
    this.maxTravel = s.maxTravel;
    this.maxDroop = s.maxDroop;
    this.kFront = s.kFront;
    this.kRear = s.kRear;
    this.cComp = s.cComp;
    this.cReb = s.cReb;
    this.arbFront = s.arbFront;
    this.arbRear = s.arbRear;
    this.gripAccel = s.gripAccel;
    this.cgHeight = s.cgHeight;
    this.mass = s.mass;
    this.inertia = s.inertia;
    this.staticWheelLoad = (s.mass * GRAVITY) / Math.max(1, this.wheelCount);
    // the body attitude follows the springs: a heavier car reacts slower
    this.bodyRate = THREE.MathUtils.clamp(26000 / Math.max(1, this.inertia), 6, 12);
    const kAvg = (s.kFront + s.kRear) * 0.5;
    this.staticComp = (s.mass * GRAVITY) / Math.max(1, this.wheelCount * kAvg);
    for (let i = 0; i < this.wheelCount; i++) {
      this.comp[i] = this.staticComp;
      this.wheelLoad[i] = this.staticWheelLoad;
    }
    // anti-roll bar flattening factor (average over the axles)
    let arbSum = 0, arbCnt = 0;
    if (this.hasSidePair(0)) { arbSum += s.arbFront / s.kFront; arbCnt++; }
    if (this.hasSidePair(1)) { arbSum += s.arbRear / s.kRear; arbCnt++; }
    this.arbRatio = 1 + (arbCnt > 0 ? arbSum / arbCnt : 0);
  }

  get forwardX(): number { return Math.sin(this.yaw); }
  get forwardZ(): number { return Math.cos(this.yaw); }
  get kmh(): number { return Math.abs(this.speed) * 3.6; }
  get length(): number { return this.spec.wheelbase + 1.9; }

  place(x: number, z: number, yaw: number): void {
    this.x = x; this.z = z; this.yaw = yaw;
    this.y = 0; this.vx = 0; this.vz = 0; this.vy = 0; this.speed = 0; this.slip = 0; this.steer = 0;
    this.airborne = false; this.roll = 0; this.pitch = 0; this.bump = 0; this.potholeCool = 0;
    for (let i = 0; i < this.wheelCount; i++) {
      this.comp[i] = this.staticComp;
      this.compVel[i] = 0;
      this.wheelGround[i] = 0;
      this.planeOff[i] = 0;
    }
    this.pitchTarget = 0; this.rollTarget = 0;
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
    this.pitchTarget = 0; this.rollTarget = 0;
    for (let i = 0; i < this.wheelCount; i++) {
      this.comp[i] = this.staticComp;
      this.compVel[i] = 0;
      this.wheelGround[i] = 0;
      this.planeOff[i] = 0;
    }
  }

  /**
   * Apply the quality flags (normally QualityScaler.settings).
   * vehicleSuspension = false keeps the original arcade handling.
   * pbrHigh switches the body between clearcoat paint and the cheap material.
   */
  setQuality(q: VehicleQuality): void {
    if (q.vehicleSuspension !== undefined) this.suspensionEnabled = q.vehicleSuspension;
    const pbr = q.pbrHigh ?? this.pbrHigh;
    if (pbr !== this.pbrHigh) {
      this.pbrHigh = pbr;
      setVehicleVisualQuality(this.visual, pbr);
    }
    if (!this.suspensionEnabled) {
      this.pitchTarget = 0;
      this.rollTarget = 0;
      for (let i = 0; i < this.wheelCount; i++) {
        this.comp[i] = this.staticComp;
        this.compVel[i] = 0;
        this.planeOff[i] = 0;
      }
    }
  }

  /** true when the raycast suspension model is active */
  get suspensionActive(): boolean { return this.suspensionEnabled; }

  /**
   * Enable / disable the night head-light rig (cookie spotlight + ground
   * projected light pool). The rig is created lazily so traffic cars do not
   * add spot lights to the scene by default.
   */
  enableHeadlightCookies(on: boolean): void {
    if (on) {
      if (!this.rig) {
        this.rig = createHeadlightRig(this.type);
        this.root.add(this.rig.spot);
        this.root.add(this.rig.target);
        this.root.add(this.rig.pool);
      }
      this.rig.setEnabled(true);
      this.rig.setSpotCookie(this.headlightCookie);
    } else if (this.rig) {
      this.root.remove(this.rig.spot);
      this.root.remove(this.rig.target);
      this.root.remove(this.rig.pool);
      this.rig.dispose();
      this.rig = null;
    }
  }

  /**
   * Give this vehicle a cookie-textured spotlight.
   *
   * Each textured spotlight consumes one texture unit in every lit shader of
   * the scene, and WebGL2 only exposes 16 of them. Only the vehicle the player
   * drives should own the textured spot; all others keep the additive ground
   * pool that renders the very same cookie on the road.
   */
  setHeadlightCookie(on: boolean): void {
    this.headlightCookie = on;
    if (this.rig) this.rig.setSpotCookie(on);
  }

  /** Main physics step. */
  update(dt: number, input: VehicleInput, world: VehicleWorld): void {
    if (this.suspensionEnabled) {
      this.updateSuspension(dt, input, world);
      return;
    }
    this.updateArcade(dt, input, world);
  }

  // ---------------------------------------------------------------------
  // ARCADE model (unchanged legacy behaviour, Low tier)
  // ---------------------------------------------------------------------
  private updateArcade(dt: number, input: VehicleInput, world: VehicleWorld): void {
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

    this.updateLamps(dt, input, vf);
  }

  // ---------------------------------------------------------------------
  // SUSPENSION model (raycast struts + Pacejka tyres)
  // ---------------------------------------------------------------------
  private updateSuspension(dt: number, input: VehicleInput, world: VehicleWorld): void {
    const spec = this.spec;
    this.contact = 0;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    let vf = this.vx * fx + this.vz * fz;
    let vl = this.vx * rx + this.vz * rz;
    // longitudinal speed before the traction forces are applied (for the load transfer)
    const vf0 = vf;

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
      const drag = input.handbrake ? 2.2 : 0.28;
      vf -= vf * drag * dt * 0.35;
      vf -= Math.sign(vf) * Math.min(Math.abs(vf), 0.35 * dt);
      if (input.handbrake && Math.abs(vf) > 0.1) {
        vf = Math.sign(vf) * Math.max(0, Math.abs(vf) - spec.brake * 0.45 * dt);
        this.braking = true;
      }
    } else {
      vf -= vf * 0.02 * dt;
    }

    // ---- steering ----
    const speedFactor = 1 - Math.min(0.66, (Math.abs(vf) / spec.maxSpeed) * 0.68);
    const steerTarget = input.steer * spec.steerMax * speedFactor;
    this.steer += (steerTarget - this.steer) * Math.min(1, dt * 7.5);

    // write the updated longitudinal speed back into the world velocity (old heading basis)
    this.vx = fx * vf + rx * vl;
    this.vz = fz * vf + rz * vl;

    // ---- surface grip (asphalt / dusty shoulder / dirt) ----
    const surfClass = world.surfaceAt ? world.surfaceAt(this.x, this.z) : 0;
    let mu = surfaceMu(surfClass);
    if (world.potholeAt && world.potholeAt(this.x, this.z) > 0) mu = Math.min(mu, 0.8);
    // a wheel that lost its contact patch cannot contribute grip
    const contact = THREE.MathUtils.clamp(this.loadFactor, 0.3, 1);
    // peak lateral acceleration of the tyres (world units, m/s^2)
    const aMax = this.gripAccel * mu * ACCEL_SCALE * contact;
    // the front axle carries the grip the driver can use before the car
    // starts to push (understeer); a light front axle pushes even earlier
    const aMaxFront = aMax * THREE.MathUtils.clamp(this.axleLoadFactor[0], 0.45, 1.25);
    // the rear axle loses most of its grip on the handbrake -> oversteer
    const rearGrip = input.handbrake ? HANDBRAKE_REAR_GRIP : 1;

    // ---- yaw with an understeer limit ----
    const prevYaw = this.yaw;
    let yawRateApplied = 0;
    if (!this.airborne && Math.abs(vf) > 0.25) {
      let yawRate = (vf / spec.wheelbase) * Math.tan(this.steer);
      if (input.handbrake) {
        // the rear axle loses grip -> the car rotates freely (oversteer)
        yawRate *= 1 + (1 - rearGrip) * 0.65;
      } else {
        // understeer: the front axle can only hold so much lateral load
        const aReq = Math.abs(vf * yawRate);
        if (aReq > aMaxFront) yawRate *= aMaxFront / aReq;
      }
      yawRateApplied = yawRate;
      this.yaw += yawRate * dt;
    }
    // chassis accelerations in the body frame (m/s^2): they drive the load
    // transfer and the body lean
    this.aLat = vf * yawRateApplied;
    this.aLong = dt > 1e-4 ? (vf - vf0) / dt : 0;
    // heading changed -> re-project the velocity and bleed lateral grip
    const nfx = Math.sin(this.yaw), nfz = Math.cos(this.yaw);
    const nrx = Math.cos(this.yaw), nrz = -Math.sin(this.yaw);
    const dyaw = this.yaw - prevYaw;
    if (!this.airborne && Math.abs(dyaw) > 1e-6) {
      const keep = input.handbrake ? 0.35 : 0.82;
      const a = -dyaw * keep;
      const ca = Math.cos(a), sa = Math.sin(a);
      const nvx = this.vx * ca + this.vz * sa;
      const nvz = -this.vx * sa + this.vz * ca;
      this.vx = nvx; this.vz = nvz;
    }
    vf = this.vx * nfx + this.vz * nfz;
    vl = this.vx * nrx + this.vz * nrz;
    if (!this.airborne) {
      // ---- lateral tyre force (simplified Pacejka) ----
      const alpha = Math.atan2(vl, Math.max(1, Math.abs(vf)));
      const shape = pacejkaShape(alpha);
      let dec = Math.sign(vl) * Math.min(Math.abs(aMax * shape * dt), Math.abs(vl));
      // the handbrake keeps the slide alive
      if (input.handbrake) dec *= 0.35;
      vl -= dec;
    }
    this.speed = vf;
    this.slip = vl;
    if (!this.airborne) {
      this.vx = nfx * vf + nrx * vl;
      this.vz = nfz * vf + nrz * vl;
    }

    // ---- skid intensity ----
    const sliding = Math.abs(vl) > 2.6 || (input.handbrake && Math.abs(vf) > 5);
    const skidTarget = sliding && !this.airborne ? Math.min(1, Math.abs(vl) / 7 + (input.handbrake ? 0.45 : 0)) : 0;
    this.skid += (skidTarget - this.skid) * Math.min(1, dt * 12);

    // ---- integrate ----
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // ---- suspension: 4 ground rays, chassis plane fit, per wheel load ----
    this.solveSuspension(dt, fx, fz, rx, rz, world);

    // ---- vertical: ramps, launch, flight (ground = mean of the 4 rays) ----
    const rampH = this.meanGround();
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
        this.speed = this.vx * nfx + this.vz * nfz;
        this.slip = this.vx * nrx + this.vz * nrz;
      }
    }

    // ---- visual body dynamics: pitch / roll from the suspension ----
    if (this.airborne) {
      const targetPitch = THREE.MathUtils.clamp(-this.vy * 0.03, -0.3, 0.25);
      this.pitch += (targetPitch - this.pitch) * Math.min(1, dt * 9);
    } else {
      // the springs and the dampers smooth the body attitude
      this.pitch += (this.pitchTarget - this.pitch) * Math.min(1, dt * this.bodyRate);
      this.roll += (this.rollTarget - this.roll) * Math.min(1, dt * this.bodyRate);
    }

    this.updateLamps(dt, input, vf);
  }

  /** brake lights + police lightbar (shared by both handling models) */
  private updateLamps(dt: number, input: VehicleInput, vf: number): void {
    const spec = this.spec;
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

  /** true when the given axle (0 = front, 1 = rear) has a wheel on both sides */
  private hasSidePair(axle: number): boolean {
    let neg = false, pos = false;
    for (const w of this.spec.wheels) {
      if ((w.z > 0 ? 0 : 1) !== axle) continue;
      if (w.x < -0.01) neg = true;
      else if (w.x > 0.01) pos = true;
    }
    return neg && pos;
  }

  /** mean of the sampled ground heights */
  private meanGround(): number {
    let s = 0;
    for (let i = 0; i < this.wheelCount; i++) s += this.wheelGround[i];
    return s / Math.max(1, this.wheelCount);
  }

  /**
   * 4-wheel raycast suspension:
   *  - one ground ray per wheel (the same source the arcade model uses)
   *  - strut compression from the strut length needed to touch the ground
   *  - spring + compression/rebound damper force, anti-roll bar transfer
   *  - longitudinal / lateral load transfer from the chassis accelerations
   *  - the chassis plane is fitted over the wheel contact heights
   *    (front/rear average -> pitch, left/right average -> roll)
   */
  private solveSuspension(dt: number, fx: number, fz: number, rx: number, rz: number, world: VehicleWorld): void {
    const spec = this.spec;
    const wheels = spec.wheels;
    const n = this.wheelCount;

    // ---- 1) ground rays ----
    for (let i = 0; i < n; i++) {
      const w = wheels[i];
      const wx = this.x + w.x * rx + w.z * fx;
      const wz = this.z + w.x * rz + w.z * fz;
      this.wheelGround[i] = world.landmarks.rampHeightAt(wx, wz);
    }

    // ---- 2) fit the chassis plane over the wheel contact heights ----
    let liftSum = 0;
    for (let i = 0; i < n; i++) liftSum += this.wheelGround[i] - this.y;
    const liftAvg = liftSum / n;
    // least squares fit of the plane [pitch, roll] against the per wheel residual
    let szz = 0, sxx = 0, szx = 0, szA = 0, sxA = 0;
    for (let i = 0; i < n; i++) {
      const w = wheels[i];
      const a = (this.wheelGround[i] - this.y) - liftAvg;
      szz += w.z * w.z;
      sxx += w.x * w.x;
      szx += w.z * w.x;
      szA += w.z * a;
      sxA += w.x * a;
    }
    const det = szz * sxx - szx * szx;
    let pitchFit = 0, rollFit = 0;
    if (Math.abs(det) > 1e-6) {
      // a ≈ z*pz + x*px  ->  the chassis attitude is the negated plane
      const pz = (sxx * szA - szx * sxA) / det;
      const px = (szx * szA - szz * sxA) / det;
      pitchFit = -pz;
      rollFit = -px;
    }

    // ---- 3) chassis plane height at each wheel + strut compression ----
    for (let i = 0; i < n; i++) {
      const w = wheels[i];
      // body plane: rotation.x = pitch, rotation.z = -roll -> y offset = -pitch*lz - roll*lx
      const off = -this.pitch * w.z - this.roll * w.x;
      this.planeOff[i] = off;
      // strut length needed to touch the ground
      const strut = (this.y + this.mountY + off) - (this.wheelGround[i] + w.r);
      const rest = this.mountY - w.r + this.staticComp;
      const comp = THREE.MathUtils.clamp(rest - strut, -this.maxDroop, this.maxTravel);
      this.compVel[i] = (comp - this.comp[i]) / Math.max(dt, 1e-4);
      this.comp[i] = comp;
    }

    // ---- 4) spring + damper force, anti-roll bar transfer ----
    const force = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const w = wheels[i];
      const k = w.z > 0 ? this.kFront : this.kRear;
      const damper = this.compVel[i] > 0 ? this.cComp : this.cReb;
      force[i] = k * this.comp[i] + damper * this.compVel[i];
    }
    for (let axle = 0; axle < 2; axle++) {
      const arb = axle === 0 ? this.arbFront : this.arbRear;
      let neg = -1, pos = -1;
      for (let i = 0; i < n; i++) {
        const w = wheels[i];
        if ((w.z > 0 ? 0 : 1) !== axle) continue;
        if (w.x < -0.01) neg = i;
        else if (w.x > 0.01) pos = i;
      }
      if (neg >= 0 && pos >= 0) {
        // the bar pushes the chassis up on the compressed side and down on the
        // extended one, so the roll is resisted
        const transfer = arb * (this.comp[neg] - this.comp[pos]);
        force[neg] += transfer;
        force[pos] -= transfer;
      }
    }

    // ---- 5) load transfer: the chassis accelerations shift the vertical load ----
    const track = this.trackWidth();
    const longTransfer = (this.mass * this.aLong * this.cgHeight) / Math.max(0.5, spec.wheelbase);
    const latTransfer = (this.mass * this.aLat * this.cgHeight) / Math.max(0.5, track);
    for (let i = 0; i < n; i++) {
      const w = wheels[i];
      let load = force[i];
      // longitudinal: accelerating loads the rear, braking loads the front
      load += w.z > 0 ? -longTransfer : longTransfer;
      // lateral: the outside wheels of the corner carry the load
      load += w.x > 0 ? latTransfer : -latTransfer;
      this.wheelLoad[i] = Math.max(0, load);
    }

    // ---- 6) per axle grip factor and the overall contact factor ----
    let totalLoad = 0;
    for (let axle = 0; axle < 2; axle++) {
      let axleLoad = 0, axleCount = 0;
      for (let i = 0; i < n; i++) {
        const w = wheels[i];
        if ((w.z > 0 ? 0 : 1) !== axle) continue;
        axleLoad += this.wheelLoad[i];
        axleCount++;
      }
      const staticAxle = this.staticWheelLoad * Math.max(1, axleCount);
      this.axleLoadFactor[axle] = THREE.MathUtils.clamp(axleLoad / staticAxle, 0.2, 1.6);
      totalLoad += axleLoad;
    }
    this.loadFactor = THREE.MathUtils.clamp(totalLoad / (this.mass * GRAVITY), 0.15, 1.1);

    // ---- 7) body attitude: terrain plane + load transfer, softened by the anti-roll bar ----
    const kAvg = (this.kFront + this.kRear) * 0.5;
    // roll stiffness ~ k * track^2 / 2, pitch stiffness ~ k * wheelbase^2 / 2
    const kRoll = Math.max(1, kAvg * track * track * 0.5);
    const kPitch = Math.max(1, kAvg * spec.wheelbase * spec.wheelbase * 0.5);
    const rollDyn = (this.mass * this.aLat * this.cgHeight) / kRoll;
    const pitchDyn = -(this.mass * this.aLong * this.cgHeight) / kPitch;
    // the anti-roll bar flattens the roll
    const rollTotal = (rollFit + rollDyn) / this.arbRatio;
    const pitchTotal = pitchFit + pitchDyn;
    this.pitchTarget = THREE.MathUtils.clamp(pitchTotal, -0.35, 0.35);
    if (this.hasSidePair(0) || this.hasSidePair(1)) {
      this.rollTarget = THREE.MathUtils.clamp(rollTotal, -0.35, 0.35);
    } else {
      // no left/right pair (motorcycle): keep the lean behaviour
      this.rollTarget = THREE.MathUtils.clamp(this.aLat * spec.lean, -0.5, 0.5);
    }
  }

  /** distance between the left and the right wheel of an axle (m) */
  private trackWidth(): number {
    let min = 0, max = 0;
    for (const w of this.spec.wheels) {
      if (w.x < min) min = w.x;
      if (w.x > max) max = w.x;
    }
    return Math.max(0.5, max - min);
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
      e[12] = w.x;
      // vertical offset: the strut compression moves this wheel relative to
      // the chassis plane (one corner dropping into a pothole only moves
      // that corner).
      e[13] = this.suspensionEnabled ? w.r + this.planeOff[i] + (this.comp[i] - this.staticComp) : w.r;
      e[14] = w.z;
      this.visual.wheels.setMatrixAt(i, m);
    }
    this.visual.wheels.instanceMatrix.needsUpdate = true;
    // lights at night
    const head = night && this.tag !== 'parked';
    if (head !== this.headOn) {
      this.headOn = head;
      this.visual.headMesh.visible = head;
    }
    // night head-light rig (cookie spotlight + ground projected pool)
    if (this.rig) {
      this.rig.setEnabled(this.tag !== 'parked');
      this.rig.update(dt, night ? 1 : 0);
    }
  }

  setRiderVisible(v: boolean): void {
    if (this.visual.rider) this.visual.rider.visible = v;
  }

  dispose(scene: THREE.Scene): void {
    if (this.rig) {
      this.root.remove(this.rig.spot);
      this.root.remove(this.rig.target);
      this.root.remove(this.rig.pool);
      this.rig.dispose();
      this.rig = null;
    }
    scene.remove(this.root);
    this.visual.dispose();
  }
}
