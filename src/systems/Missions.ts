/**
 * Missions.ts
 * Four replayable missions between real Raebareli POIs (Rae Bareli Junction,
 * District / Nirmal hospitals, the bus stand, major chaurahas and the stunt
 * ramps). Each mission has ordered objectives, a countdown, a glowing beacon
 * and a rupee reward. Finishing all four restarts the circuit with a higher
 * payout.
 */
import * as THREE from 'three';
import type { Manifest } from '../world/types';

export interface Objective {
  x: number;
  z: number;
  label: string;
  radius: number;
  /** 'goto' = reach the circle; 'ramp' = launch off the stunt ramp here */
  kind: 'goto' | 'ramp';
}

export interface MissionDef {
  id: number;
  title: string;
  brief: string;
  objectives: Objective[];
  timeLimit: number;
  reward: number;
}

export type MissionState = 'idle' | 'running' | 'success' | 'failed';

export class MissionSystem {
  missions: MissionDef[] = [];
  index = 0;
  state: MissionState = 'idle';
  objIndex = 0;
  timeLeft = 0;
  replay = 0;
  completed = 0;
  private stateT = 0;
  private beacon: THREE.Group;
  private beamMat: THREE.MeshBasicMaterial;
  private ringMat: THREE.MeshBasicMaterial;
  private t = 0;

  onRoute: ((x: number, z: number) => void) | null = null;
  onObjective: ((label: string) => void) | null = null;
  onSuccess: ((reward: number, title: string, replay: number) => void) | null = null;
  onFail: ((title: string) => void) | null = null;

  constructor(scene: THREE.Scene, manifest: Manifest) {
    this.buildMissions(manifest);
    this.beacon = new THREE.Group();
    this.beamMat = new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.4, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.ringMat = new THREE.MeshBasicMaterial({ color: 0x37e6ff, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 70, 12, 1, true), this.beamMat);
    beam.position.y = 35;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.16, 8, 28), this.ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 1.4;
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.9, 0), new THREE.MeshBasicMaterial({ color: 0xffd23f, toneMapped: false }));
    gem.position.y = 2.6;
    gem.name = 'gem';
    this.beacon.add(beam, ring, gem);
    this.beacon.visible = false;
    this.beacon.renderOrder = 5;
    scene.add(this.beacon);
  }

  private buildMissions(manifest: Manifest): void {
    const pois = manifest.pois;
    const spawn = manifest.spawn;
    const station = manifest.landmarks.station;
    const hospital = pois.find((p) => p.k === 'hospital' && /district/i.test(p.n)) ?? pois.find((p) => p.k === 'hospital');
    const hospital2 = pois.find((p) => p.k === 'hospital' && p !== hospital);
    const bus = pois.find((p) => p.k === 'bus_station') ?? pois.find((p) => /bus stand/i.test(p.n));
    const stunts = manifest.landmarks.stunts;
    const chaur = manifest.landmarks.chaurahas
      .slice()
      .sort((a, b) => Math.hypot(a.x - spawn.x, a.z - spawn.z) - Math.hypot(b.x - spawn.x, b.z - spawn.z));

    const ms: MissionDef[] = [];
    // 1. Junction -> Hospital parcel run
    if (station && hospital) {
      ms.push({
        id: 1, title: 'Junction Parcel Run',
        brief: `Collect a parcel from ${station.n} and deliver it to ${hospital.n}.`,
        objectives: [
          { x: station.x, z: station.z, label: `Collect the parcel at ${station.n}`, radius: 16, kind: 'goto' },
          { x: hospital.x, z: hospital.z, label: `Deliver the parcel to ${hospital.n}`, radius: 13, kind: 'goto' },
        ],
        timeLimit: 260, reward: 1500,
      });
    }
    // 2. Hospital -> Bus stand medicine express
    if (hospital && bus) {
      ms.push({
        id: 2, title: 'Medicine Express',
        brief: `Pick up medicines at ${hospital.n} and race to ${bus.n}.`,
        objectives: [
          { x: hospital.x, z: hospital.z, label: `Collect medicines at ${hospital.n}`, radius: 13, kind: 'goto' },
          { x: bus.x, z: bus.z, label: `Deliver medicines to ${bus.n}`, radius: 14, kind: 'goto' },
        ],
        timeLimit: 210, reward: 2000,
      });
    }
    // 3. Chauraha circuit (3 real junctions, spread around the city centre)
    if (chaur.length >= 3) {
      const picked: typeof chaur = [];
      for (const c of chaur) {
        if (picked.length >= 3) break;
        if (Math.hypot(c.x - spawn.x, c.z - spawn.z) > 3200) continue;
        if (picked.some((p) => Math.hypot(p.x - c.x, p.z - c.z) < 450)) continue;
        picked.push(c);
      }
      if (picked.length >= 3) {
        ms.push({
          id: 3, title: 'Chauraha Circuit',
          brief: 'Blaze through three of Raebareli\'s busiest chaurahas before the clock runs out.',
          objectives: picked.map((c, i) => ({ x: c.x, z: c.z, label: `Reach Chauraha ${i + 1} of ${picked.length}`, radius: 13, kind: 'goto' as const })),
          timeLimit: 230, reward: 2500,
        });
      }
    }
    // 4. Stunt ramp rush
    if (stunts.length > 0) {
      const s0 = stunts[0];
      ms.push({
        id: 4, title: 'Ramp Rush',
        brief: `Hit the stunt ramp on ${s0.name} at full speed and fly!`,
        objectives: [{ x: s0.x, z: s0.z, label: `Launch off the stunt ramp on ${s0.name}`, radius: 26, kind: 'ramp' }],
        timeLimit: 180, reward: 3000,
      });
    }
    // 5. Fallback: hospital -> second hospital courier
    if (hospital && hospital2 && ms.length < 4) {
      ms.push({
        id: 5, title: 'City Courier',
        brief: `Carry a medical file from ${hospital.n} to ${hospital2.n}.`,
        objectives: [
          { x: hospital.x, z: hospital.z, label: `Collect the file at ${hospital.n}`, radius: 13, kind: 'goto' },
          { x: hospital2.x, z: hospital2.z, label: `Deliver the file to ${hospital2.n}`, radius: 13, kind: 'goto' },
        ],
        timeLimit: 240, reward: 1800,
      });
    }
    this.missions = ms;
  }

  get currentDef(): MissionDef | null {
    return this.missions[this.index] ?? null;
  }
  get currentObjective(): Objective | null {
    const d = this.currentDef;
    return d ? d.objectives[this.objIndex] ?? null : null;
  }
  get rewardNow(): number {
    const d = this.currentDef;
    return d ? Math.round(d.reward * (1 + this.replay * 0.25)) : 0;
  }
  get timeLimitNow(): number {
    const d = this.currentDef;
    return d ? Math.round(d.timeLimit * (1 + this.replay * 0.1)) : 0;
  }

  startCurrent(): void {
    const d = this.currentDef;
    if (!d) return;
    this.state = 'running';
    this.objIndex = 0;
    this.timeLeft = this.timeLimitNow;
    this.stateT = 0;
    const o = this.currentObjective;
    if (o) {
      this.beacon.position.set(o.x, 0, o.z);
      this.beacon.visible = true;
      this.onObjective?.(o.label);
      this.onRoute?.(o.x, o.z);
    }
  }

  next(): void {
    if (this.missions.length === 0) return;
    this.index = (this.index + 1) % this.missions.length;
    if (this.index === 0) this.replay++;
    this.startCurrent();
  }

  /** Called by the Search & Teleport / GPS feature. */
  setRouteTo(x: number, z: number): void {
    this.onRoute?.(x, z);
  }

  /**
   * @param airborne true while the player's vehicle is in the air
   */
  update(dt: number, px: number, pz: number, airborne: boolean): void {
    this.t += dt;
    if (this.state === 'running') {
      this.timeLeft -= dt;
      const o = this.currentObjective;
      const d = this.currentDef;
      if (!o || !d) return;
      // re-aim the beacon/route if a teleport moved the mission target
      this.beacon.position.set(o.x, 0, o.z);
      this.beacon.rotation.y += dt * 1.2;
      const gem = this.beacon.getObjectByName('gem');
      if (gem) gem.position.y = 2.6 + Math.sin(this.t * 3) * 0.3;
      this.beamMat.opacity = 0.3 + 0.12 * Math.sin(this.t * 5);
      const dist = Math.hypot(px - o.x, pz - o.z);
      let done = false;
      if (o.kind === 'goto') done = dist < o.radius;
      else done = dist < o.radius && airborne;
      if (done) {
        this.objIndex++;
        if (this.objIndex >= d.objectives.length) {
          this.state = 'success';
          this.stateT = 0;
          this.completed++;
          this.beacon.visible = false;
          this.onSuccess?.(this.rewardNow, d.title, this.replay);
        } else {
          const n = this.currentObjective;
          if (n) {
            this.beacon.position.set(n.x, 0, n.z);
            this.onObjective?.(n.label);
            this.onRoute?.(n.x, n.z);
          }
        }
      } else if (this.timeLeft <= 0) {
        this.state = 'failed';
        this.stateT = 0;
        this.onFail?.(d.title);
      }
    } else if (this.state === 'success') {
      this.stateT += dt;
      if (this.stateT > 3.2) this.next();
    } else if (this.state === 'failed') {
      this.stateT += dt;
      if (this.stateT > 3.2) this.startCurrent();
    }
  }
}
