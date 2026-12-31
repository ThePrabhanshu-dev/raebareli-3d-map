/**
 * Headless control-convention tests.
 * Run with: npm test   (node --import tsx --test tests/*.test.ts)
 *
 * These lock the screen-space conventions in place so the steering and camera
 * signs cannot silently flip again:
 *  - on foot, D moves the player to screen-right for any camera yaw
 *  - on foot, holding A, S or D never rotates the camera (no auto-follow)
 *  - in a vehicle, D (steer = left - right = -1) turns to screen-right
 *  - Strong steering (1.3x) steers more than Normal
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { PlayerController } from '../src/entities/PlayerController';
import { CameraRig, type CameraTarget } from '../src/systems/CameraRig';
import { Vehicle } from '../src/entities/Vehicle';
import type { SpatialHash } from '../src/world/SpatialHash';
import type { Landmarks } from '../src/world/Landmarks';

// Minimal canvas stub: Vehicle builds procedural number-plate and headlight
// textures with document.createElement('canvas') at construction time.
const noop = (): void => undefined;
const ctxStub: unknown = new Proxy({}, {
  get: (_t, k) => {
    if (k === 'createRadialGradient' || k === 'createLinearGradient' || k === 'createPattern') {
      return () => ({ addColorStop: noop });
    }
    if (k === 'measureText') return () => ({ width: 10 });
    return noop;
  },
  set: () => true,
});
(globalThis as unknown as { document?: unknown }).document = {
  createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => ctxStub }),
};

const freeHash = { resolveCircle: () => 0, pointBlocked: () => false } as unknown as SpatialHash;
const flatLandmarks = { rampHeightAt: () => 0 } as unknown as Landmarks;
const world = { hash: freeHash, landmarks: flatLandmarks, potholeAt: () => 0, surfaceAt: () => 0 };

/** Forward / screen-right in world (x,z) for a heading yaw where forward = (sin, cos). */
const fwd = (yaw: number): [number, number] => [Math.sin(yaw), Math.cos(yaw)];
const right = (yaw: number): [number, number] => [-Math.cos(yaw), Math.sin(yaw)];

function screenX(of: { x: number; y: number; z: number }, camYaw: number, camPos: THREE.Vector3, aspect = 16 / 9): number {
  const cam = new THREE.PerspectiveCamera(62, aspect, 0.1, 1000);
  cam.position.copy(camPos);
  const [fx, fz] = fwd(camYaw);
  cam.lookAt(camPos.x + fx * 10, camPos.y, camPos.z + fz * 10);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  const p = new THREE.Vector3(of.x, of.y, of.z).project(cam);
  return p.x;
}

test('on foot: D moves the player to screen-right for any camera yaw', () => {
  for (const camYaw of [0, 0.7, Math.PI / 2, -1.9, 3.0]) {
    const scene = new THREE.Scene();
    const player = new PlayerController(scene);
    player.teleport(12, 7, camYaw);
    const [fx, fz] = fwd(camYaw);
    const camPos = new THREE.Vector3(12 - fx * 6, 2.4, 7 - fz * 6);
    const before = player.position;
    const sx0 = screenX(before, camYaw, camPos);
    const start = { x: before.x, z: before.z };
    for (let i = 0; i < 45; i++) {
      player.update(1 / 60, { forward: 0, strafe: 1, jump: false, sprint: false }, camYaw, freeHash, flatLandmarks);
    }
    const after = player.position;
    const sx1 = screenX(after, camYaw, camPos);
    assert.ok(sx1 > sx0 + 0.05, `D must move screen-right (camYaw=${camYaw}): ${sx0} -> ${sx1}`);
    const mx = after.x - start.x, mz = after.z - start.z;
    const [rx, rz] = right(camYaw);
    assert.ok(mx * rx + mz * rz > 1, 'D movement aligns with the screen-right axis');
  }
});

test('on foot: A moves screen-left', () => {
  const scene = new THREE.Scene();
  const player = new PlayerController(scene);
  player.teleport(0, 0, 0);
  const camPos = new THREE.Vector3(0, 2.4, -6);
  for (let i = 0; i < 45; i++) {
    player.update(1 / 60, { forward: 0, strafe: -1, jump: false, sprint: false }, 0, freeHash, flatLandmarks);
  }
  const sx = screenX(player.position, 0, camPos);
  assert.ok(sx < -0.05, `A must move screen-left, got ndc x ${sx}`);
});

test('on foot: holding A, S or D never rotates the camera', () => {
  const rig = new CameraRig(16 / 9);
  rig.snap();
  const target: CameraTarget = {
    x: 0, y: 0, z: 0, yaw: 0, speed: 0, inVehicle: false,
    hood: { x: 0, y: 0, z: 0 },
  };
  let now = 1000;
  rig.update(1 / 60, target, 0, 0, now);
  const dir0 = rig.camera.getWorldDirection(new THREE.Vector3());
  const pos0 = rig.camera.position.clone();
  const scene = new THREE.Scene();
  const player = new PlayerController(scene);
  player.teleport(0, 0, 0);
  // hold each of A, S, D: the player turns to face the move direction, the camera must not turn
  for (const [strafe, forward] of [[-1, 0], [0, -1], [1, 0]]) {
    player.teleport(0, 0, 0);
    for (let i = 0; i < 90; i++) {
      now += 16.7;
      player.update(1 / 60, { forward, strafe, jump: false, sprint: false }, 0, freeHash, flatLandmarks);
      target.x = player.x; target.z = player.z; target.yaw = player.yaw; target.speed = player.speed;
      rig.update(1 / 60, target, 0, 0, now);
    }
    const dir = rig.camera.getWorldDirection(new THREE.Vector3());
    const angle = Math.acos(THREE.MathUtils.clamp(dir.dot(dir0), -1, 1));
    assert.ok(angle < 0.03, `camera must not auto-follow on foot (strafe=${strafe}, forward=${forward}): turned ${angle} rad`);
    // the camera keeps the same offset from the player (it translates with them, never orbits)
    const off = rig.camera.position.clone().sub(new THREE.Vector3(target.x, 0, target.z));
    // (a small lag while accelerating is fine; what matters is the camera never swings around to the player's facing)
    assert.ok(Math.abs(off.length() - pos0.length()) < 0.35, 'camera keeps its distance from the player on foot');
    assert.ok(off.x * pos0.x + off.z * pos0.z > 0.995 * Math.hypot(off.x, off.z) * Math.hypot(pos0.x, pos0.z), 'camera keeps its bearing relative to the player on foot');
  }
});

test('in a vehicle the chase camera follows the vehicle heading', () => {
  const rig = new CameraRig(16 / 9);
  rig.snap();
  const target: CameraTarget = {
    x: 0, y: 0, z: 0, yaw: 0, speed: 12, inVehicle: true,
    hood: { x: 0, y: 1.1, z: 0.4 },
  };
  let now = 1000;
  rig.update(1 / 60, target, 0, 0, now);
  for (let i = 0; i < 120; i++) {
    now += 16.7;
    target.yaw = Math.min(1.2, target.yaw + 0.02);
    target.x = Math.sin(target.yaw) * 20;
    target.z = Math.cos(target.yaw) * 20;
    rig.update(1 / 60, target, 0, 0, now);
  }
  // camera looks roughly along the vehicle forward (sin yaw, cos yaw)
  const dir = rig.camera.getWorldDirection(new THREE.Vector3());
  const horizontal = new THREE.Vector2(dir.x, dir.z).normalize();
  const [fx, fz] = fwd(target.yaw);
  assert.ok(horizontal.x * fx + horizontal.y * fz > 0.98, 'chase camera looks along the vehicle heading');
});

test('camera never goes through a wall', () => {
  const rig = new CameraRig(16 / 9);
  // a wall 1.8 m behind the player (player faces +Z, chase camera sits at -Z)
  rig.setBlocker((_x, z) => z < -1.8);
  rig.snap();
  const target: CameraTarget = {
    x: 0, y: 0, z: 0, yaw: 0, speed: 0, inVehicle: true,
    hood: { x: 0, y: 1.1, z: 0.4 },
  };
  let now = 1000;
  for (let i = 0; i < 60; i++) {
    now += 16.7;
    rig.update(1 / 60, target, 0, 0, now);
  }
  assert.ok(rig.camera.position.z > -1.8, `camera must stay in front of the wall, got z=${rig.camera.position.z}`);
});

test('driving: D (steer = left - right) turns to screen-right for any heading', () => {
  for (const yaw0 of [0, 1.1, -2.4]) {
    const v = new Vehicle('hatchback', 0);
    v.place(0, 0, yaw0);
    // build speed
    for (let i = 0; i < 90; i++) v.update(1 / 60, { throttle: 1, steer: 0, handbrake: false, nitro: false }, world);
    // D is pressed: main.ts computes steer = left - right = -1
    for (let i = 0; i < 30; i++) v.update(1 / 60, { throttle: 0.6, steer: -1, handbrake: false, nitro: false }, world);
    const [fx0, fz0] = fwd(yaw0);
    const [rx0, rz0] = right(yaw0);
    const [fx1, fz1] = fwd(v.yaw);
    // the heading turned toward the initial screen-right axis
    assert.ok(fx1 * rx0 + fz1 * rz0 > 0.05, `D must turn right (yaw0=${yaw0}, yaw=${v.yaw})`);
    assert.ok(fx1 * fx0 + fz1 * fz0 > 0, 'the car still moves forward');
  }
});

test('driving: A turns to screen-left', () => {
  const v = new Vehicle('hatchback', 0);
  v.place(0, 0, 0);
  for (let i = 0; i < 90; i++) v.update(1 / 60, { throttle: 1, steer: 0, handbrake: false, nitro: false }, world);
  for (let i = 0; i < 30; i++) v.update(1 / 60, { throttle: 0.6, steer: 1, handbrake: false, nitro: false }, world);
  assert.ok(v.yaw > 0.05, `A must turn left (yaw=${v.yaw})`);
});

test('Strong steering (1.3x) turns more than Normal (1.0x)', () => {
  const run = (scale: number): number => {
    const v = new Vehicle('hatchback', 0);
    v.place(0, 0, 0);
    for (let i = 0; i < 60; i++) v.update(1 / 60, { throttle: 1, steer: 0, handbrake: false, nitro: false }, world);
    for (let i = 0; i < 40; i++) {
      const steer = Math.max(-1.3, Math.min(1.3, -1 * scale));
      v.update(1 / 60, { throttle: 0.6, steer, handbrake: false, nitro: false }, world);
    }
    return Math.abs(v.yaw);
  };
  const normal = run(1.0);
  const strong = run(1.3);
  assert.ok(strong > normal * 1.15, `strong steering must turn more: normal=${normal}, strong=${strong}`);
});
