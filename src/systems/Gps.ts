/**
 * Gps.ts
 * Glowing A* route ribbon drawn on the real road graph + compact path data for
 * the minimap. The geometry is rebuilt only when the route changes.
 */
import * as THREE from 'three';
import type { NavGraph } from './NavGraph';

export class GpsRoute {
  readonly mesh: THREE.Mesh;
  /** flat [x,z,...] node positions of the active route */
  points: number[] = [];
  lengthM = 0;
  targetX = 0;
  targetZ = 0;
  active = false;
  private material: THREE.MeshBasicMaterial;
  private geo: THREE.BufferGeometry | null = null;
  private t = 0;

  constructor(scene: THREE.Scene) {
    this.material = new THREE.MeshBasicMaterial({
      color: 0x37e6ff, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false,
      side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.mesh.visible = false;
    this.mesh.name = 'gps-route';
    scene.add(this.mesh);
  }

  /** Build a route from graph node indices (as returned by NavGraph.findPath). */
  setNodes(nav: NavGraph, nodes: Int32Array, targetX: number, targetZ: number): void {
    this.clearGeometry();
    if (nodes.length < 2) {
      // still show a short beam to the target if it is off-graph
      this.points = [];
      this.active = false;
      this.mesh.visible = false;
      return;
    }
    const pts: number[] = [];
    let len = 0;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      pts.push(nav.xs[n], nav.zs[n]);
      if (i > 0) len += Math.hypot(nav.xs[n] - nav.xs[nodes[i - 1]], nav.zs[n] - nav.zs[nodes[i - 1]]);
    }
    this.setPoints(pts, len, targetX, targetZ);
  }

  /** Direct polyline route (e.g. from the player to the nearest graph node). */
  setPoints(pts: number[], lengthM: number, targetX: number, targetZ: number): void {
    this.clearGeometry();
    this.points = pts;
    this.lengthM = lengthM;
    this.targetX = targetX;
    this.targetZ = targetZ;
    this.active = pts.length >= 4;
    if (!this.active) {
      this.mesh.visible = false;
      return;
    }
    const n = pts.length / 2;
    const half = 0.42;
    const pos = new Float32Array(n * 2 * 3);
    const idx: number[] = [];
    for (let i = 0; i < n; i++) {
      const x = pts[i * 2], z = pts[i * 2 + 1];
      const a = i > 0 ? i - 1 : 0, b = i < n - 1 ? i + 1 : n - 1;
      let tx = pts[b * 2] - pts[a * 2], tz = pts[b * 2 + 1] - pts[a * 2 + 1];
      const l = Math.hypot(tx, tz) || 1;
      tx /= l; tz /= l;
      const nx = -tz, nz = tx;
      const y = 0.16 + Math.min(0.1, i * 0.0002);
      pos[i * 6] = x + nx * half; pos[i * 6 + 1] = y; pos[i * 6 + 2] = z + nz * half;
      pos[i * 6 + 3] = x - nx * half; pos[i * 6 + 4] = y; pos[i * 6 + 5] = z - nz * half;
      if (i > 0) {
        const p = (i - 1) * 2, q = i * 2;
        idx.push(p, q, q + 1, p, q + 1, p + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    this.geo = geo;
    this.mesh.geometry = geo;
    this.mesh.visible = true;
  }

  private clearGeometry(): void {
    if (this.geo) {
      this.geo.dispose();
      this.geo = null;
    }
  }

  clear(): void {
    this.clearGeometry();
    this.points = [];
    this.active = false;
    this.mesh.visible = false;
  }

  update(dt: number): void {
    if (!this.active) return;
    this.t += dt;
    this.material.opacity = 0.68 + 0.25 * Math.sin(this.t * 6);
  }
}
