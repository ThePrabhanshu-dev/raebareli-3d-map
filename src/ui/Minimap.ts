/**
 * Minimap.ts
 * Circular 2D canvas minimap (north-up) that draws the exact OSM geometry of
 * the active chunks: roads by class, Sai River / canals / ponds, railway
 * tracks, parks, building footprints, the glowing A* GPS route, traffic and
 * police dots, the mission beacon and the player's heading arrow.
 */
import type { ChunkManager } from '../world/ChunkManager';
import type { Vehicle } from '../entities/Vehicle';

export interface MinimapState {
  px: number;
  pz: number;
  /** facing yaw (forward = sin, cos) */
  yaw: number;
  /** flat [x,z,...] GPS route points */
  gps: number[];
  mission: { x: number; z: number } | null;
  police: Vehicle[];
  traffic: Vehicle[];
  /** meters from the centre to the rim of the minimap */
  viewRadius: number;
}

const CSS_SIZE = 220;

export class Minimap {
  private ctx: CanvasRenderingContext2D;
  private dpr: number;

  constructor(canvas: HTMLCanvasElement) {
    const dpr = Math.min(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    this.dpr = dpr;
    canvas.width = Math.round(CSS_SIZE * dpr);
    canvas.height = Math.round(CSS_SIZE * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('minimap 2d context missing');
    this.ctx = ctx;
  }

  draw(mgr: ChunkManager, s: MinimapState, t: number): void {
    const ctx = this.ctx;
    const R = CSS_SIZE / 2;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, CSS_SIZE, CSS_SIZE);
    ctx.save();
    // circular clip
    ctx.beginPath();
    ctx.arc(R, R, R - 1, 0, Math.PI * 2);
    ctx.clip();
    // background
    ctx.fillStyle = '#121a26';
    ctx.fillRect(0, 0, CSS_SIZE, CSS_SIZE);
    const grad = ctx.createRadialGradient(R, R, 10, R, R, R);
    grad.addColorStop(0, 'rgba(40, 55, 78, 0.55)');
    grad.addColorStop(1, 'rgba(10, 14, 22, 0.2)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, CSS_SIZE, CSS_SIZE);

    const scale = (R - 5) / s.viewRadius;
    const px = s.px, pz = s.pz;
    // world -> screen offsets relative to centre
    const tx = (wx: number): number => R + (wx - px) * scale;
    const ty = (wz: number): number => R + (wz - pz) * scale;
    const rWorld = s.viewRadius + 60;

    const inView = (minX: number, minZ: number, maxX: number, maxZ: number): boolean =>
      !(maxX < px - rWorld || minX > px + rWorld || maxZ < pz - rWorld || minZ > pz + rWorld);

    const chunks = [...mgr.active.values()];
    const minor = new Path2D(), major = new Path2D(), highway = new Path2D(), foot = new Path2D();

    // ---- polygons (parks, water, buildings) ----
    for (const ch of chunks) {
      const bx = ch.cx * 250, bz = ch.cz * 250;
      if (!inView(bx, bz, bx + 250, bz + 250)) continue;
      for (const g of ch.data.greens) {
        ctx.beginPath();
        polyPath(ctx, g.p, tx, ty);
        ctx.fillStyle = g.t === 'park' || g.t === 'garden' ? 'rgba(46, 125, 70, 0.75)' : 'rgba(52, 110, 62, 0.55)';
        ctx.fill();
      }
      for (const w of ch.data.waterAreas) {
        ctx.beginPath();
        polyPath(ctx, w.p, tx, ty);
        ctx.fillStyle = 'rgba(42, 120, 170, 0.9)';
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(72, 82, 102, 0.55)';
      for (const b of ch.data.buildings) {
        if (b.p.length < 6) continue;
        ctx.beginPath();
        polyPath(ctx, b.p, tx, ty);
        ctx.fill();
      }
    }

    // ---- waterway ribbons, rails, roads into Path2D batches ----
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const ch of chunks) {
      const bx = ch.cx * 250, bz = ch.cz * 250;
      if (!inView(bx, bz, bx + 250, bz + 250)) continue;
      for (const w of ch.data.waterways) {
        ctx.beginPath();
        linePath(ctx, w.p, tx, ty);
        ctx.strokeStyle = '#2a84b8';
        ctx.lineWidth = Math.max(1.6, w.w * scale);
        ctx.stroke();
      }
      for (const r of ch.data.rails) {
        ctx.beginPath();
        linePath(ctx, r.p, tx, ty);
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = 'rgba(226, 220, 200, 0.9)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      for (const r of ch.data.roads) {
        const p = r.p;
        let path: Path2D;
        const h = r.h;
        if (h === 'footway' || h === 'pedestrian' || h === 'path' || h === 'steps') { path = foot; ctx.setLineDash([]); }
        else if (h === 'trunk' || h === 'primary' || h === 'trunk_link' || h === 'primary_link' || h === 'motorway') path = highway;
        else if (h === 'secondary' || h === 'tertiary' || h === 'secondary_link' || h === 'tertiary_link') path = major;
        else path = minor;
        path.moveTo(tx(p[0]), ty(p[1]));
        for (let i = 2; i < p.length; i += 2) path.lineTo(tx(p[i]), ty(p[i + 1]));
      }
    }
    ctx.strokeStyle = 'rgba(120, 132, 150, 0.8)';
    ctx.lineWidth = 1.3;
    ctx.stroke(minor);
    ctx.strokeStyle = '#d9dee6';
    ctx.lineWidth = 2.4;
    ctx.stroke(major);
    ctx.strokeStyle = '#ffb347';
    ctx.lineWidth = 3.6;
    ctx.stroke(highway);

    // ---- GPS route ----
    if (s.gps.length >= 4) {
      ctx.beginPath();
      linePath(ctx, s.gps, tx, ty);
      ctx.strokeStyle = 'rgba(55, 230, 255, 0.35)';
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.strokeStyle = '#37e6ff';
      ctx.lineWidth = 2.6;
      ctx.stroke();
    }

    // ---- traffic + police dots ----
    for (const v of s.traffic) {
      const dx = v.x - px, dz = v.z - pz;
      if (dx * dx + dz * dz > rWorld * rWorld) continue;
      ctx.beginPath();
      ctx.arc(tx(v.x), ty(v.z), 2.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(235, 240, 248, 0.85)';
      ctx.fill();
    }
    const flash = Math.sin(t * 12) > 0;
    for (const v of s.police) {
      const m = clampToRim(tx(v.x), ty(v.z), R);
      ctx.beginPath();
      ctx.arc(m[0], m[1], 3.6, 0, Math.PI * 2);
      ctx.fillStyle = flash ? '#ff3b3b' : '#3b7bff';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1;
      ctx.fill();
      ctx.stroke();
    }

    // ---- mission beacon (clamped to rim if far) ----
    if (s.mission) {
      let mx = tx(s.mission.x), my = ty(s.mission.z);
      const dx = mx - R, dy = my - R;
      const d = Math.hypot(dx, dy);
      const maxD = R - 12;
      if (d > maxD) { mx = R + (dx / d) * maxD; my = R + (dy / d) * maxD; }
      const pulse = 5 + Math.sin(t * 6) * 2;
      ctx.beginPath();
      ctx.arc(mx, my, pulse, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 210, 63, 0.35)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(mx, my, 3.4, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd23f';
      ctx.fill();
      ctx.strokeStyle = '#1a1300';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // ---- player arrow ----
    ctx.save();
    ctx.translate(R, R);
    ctx.rotate(Math.PI - s.yaw);
    ctx.beginPath();
    ctx.moveTo(0, -9.5);
    ctx.lineTo(6.4, 7.5);
    ctx.lineTo(0, 4.2);
    ctx.lineTo(-6.4, 7.5);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#0b0f17';
    ctx.lineWidth = 1.8;
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.restore();
  }
}

function polyPath(ctx: CanvasRenderingContext2D, p: number[], tx: (x: number) => number, ty: (z: number) => number): void {
  if (p.length < 6) return;
  ctx.moveTo(tx(p[0]), ty(p[1]));
  for (let i = 2; i < p.length; i += 2) ctx.lineTo(tx(p[i]), ty(p[i + 1]));
  ctx.closePath();
}

function linePath(ctx: CanvasRenderingContext2D, p: number[], tx: (x: number) => number, ty: (z: number) => number): void {
  if (p.length < 4) return;
  ctx.moveTo(tx(p[0]), ty(p[1]));
  for (let i = 2; i < p.length; i += 2) ctx.lineTo(tx(p[i]), ty(p[i + 1]));
}

/** Clamp a minimap point to the inner rim of the circular map (centre = (R, R)). */
function clampToRim(x: number, y: number, R: number): [number, number] {
  const dx = x - R, dy = y - R;
  const d = Math.hypot(dx, dy);
  const max = R - 7;
  if (d <= max || d === 0) return [x, y];
  return [R + (dx / d) * max, R + (dy / d) * max];
}
