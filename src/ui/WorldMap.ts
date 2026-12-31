/**
 * WorldMap.ts
 * Full-screen 2D map of Raebareli drawn from the whole baked road graph
 * (public/world/road_graph.json) plus the manifest landmarks.
 *
 *  - opens when the player clicks the minimap (or presses M)
 *  - click the map to drop a pin and set the A* GPS route to that point
 *  - drag to pan, mouse wheel or +/- buttons to zoom
 *  - shows Prabhanshu Shukla's house (Civil Lines), the railway station,
 *    the player arrow, the GPS route and the current pin
 */
import type { Manifest, RoadGraphData } from '../world/types';

export interface WorldMapState {
  px: number;
  pz: number;
  yaw: number;
  gps: number[];
  target: { x: number; z: number; label: string } | null;
}

export interface WorldMapCallbacks {
  onPin: (x: number, z: number, label: string) => void;
}

interface HomePoint {
  n: string;
  x: number;
  z: number;
  gateZ: number;
}

const CSS_BG = '#0e1520';

export class WorldMap {
  isOpen = false;
  private overlay: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private info: HTMLDivElement;
  private pinInfo: HTMLSpanElement;
  private wrap: HTMLDivElement;
  private cb: WorldMapCallbacks;

  private graph: RoadGraphData;
  private bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  private home: HomePoint | null;
  private station: { n: string; x: number; z: number } | null;

  // view: world point at the canvas centre and CSS pixels per metre
  private cx = 0;
  private cz = 0;
  private scale = 0.1;
  private baseScale = 0.1;
  private fitted = false;

  private pin: { x: number; z: number; label: string } | null = null;
  private state: WorldMapState = { px: 0, pz: 0, yaw: 0, gps: [], target: null };

  private dragging = false;
  private dragId = -1;
  private lastX = 0;
  private lastY = 0;
  private moved = 0;
  private dirty = true;
  private lastDraw = 0;
  private dpr = 1;

  constructor(manifest: Manifest, graph: RoadGraphData, cb: WorldMapCallbacks) {
    this.graph = graph;
    this.cb = cb;
    this.bounds = {
      minX: manifest.bounds.minX, maxX: manifest.bounds.maxX,
      minZ: manifest.bounds.minZ, maxZ: manifest.bounds.maxZ,
    };
    this.home = manifest.landmarks.home ?? null;
    this.station = manifest.landmarks.station;

    this.overlay = document.getElementById('world-map') as HTMLDivElement;
    this.canvas = document.getElementById('map-canvas') as HTMLCanvasElement;
    this.wrap = document.getElementById('map-wrap') as HTMLDivElement;
    this.info = document.getElementById('map-info') as HTMLDivElement;
    this.pinInfo = document.getElementById('map-pin') as HTMLSpanElement;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('world map 2d context missing');
    this.ctx = ctx;

    document.getElementById('map-close')?.addEventListener('click', () => this.close());
    this.overlay.addEventListener('pointerdown', (e) => { if (e.target === this.overlay) this.close(); });
    document.getElementById('map-zoom-in')?.addEventListener('click', () => this.zoomAt(1.5));
    document.getElementById('map-zoom-out')?.addEventListener('click', () => this.zoomAt(1 / 1.5));
    document.getElementById('map-home')?.addEventListener('click', () => this.focusHome());
    document.getElementById('map-gps')?.addEventListener('click', () => {
      if (this.pin) this.cb.onPin(this.pin.x, this.pin.z, this.pin.label);
      else this.info.textContent = 'Click the map to place a pin first.';
    });

    this.canvas.addEventListener('pointerdown', this.onDown);
    this.canvas.addEventListener('pointermove', this.onMove);
    this.canvas.addEventListener('pointerup', this.onUp);
    this.canvas.addEventListener('pointercancel', this.onUp);
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      this.zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - rect.left, e.clientY - rect.top);
    }, { passive: false });
  }

  open(state: WorldMapState): void {
    this.isOpen = true;
    this.state = state;
    if (state.target) this.pin = { ...state.target };
    this.overlay.classList.remove('hidden');
    this.resize();
    if (this.home && !this.fitted) {
      // start focused on the city around the house / spawn
      this.cx = this.home.x;
      this.cz = this.home.z + 350;
      this.scale = Math.max(this.baseScale * 3.5, 0.35);
      this.fitted = true;
    }
    this.updatePinInfo();
    this.info.textContent = 'Click the map to drop a pin and set the A* GPS route.';
    this.dirty = true;
    this.draw(performance.now(), true);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.overlay.classList.add('hidden');
    this.dragging = false;
  }

  toggle(state: WorldMapState): void {
    if (this.isOpen) this.close(); else this.open(state);
  }

  /** Call every frame while the map is open. Redraw is throttled to ~10 fps unless dirty. */
  render(state: WorldMapState): void {
    if (!this.isOpen) return;
    this.state = state;
    const now = performance.now();
    if (!this.dirty && now - this.lastDraw < 100) return;
    this.draw(now, false);
  }

  /** Drop a pin at world (x,z) and notify the game (sets the A* GPS route). */
  setPin(x: number, z: number, label: string, notify = true): void {
    this.pin = { x, z, label };
    this.updatePinInfo();
    this.dirty = true;
    if (notify) this.cb.onPin(x, z, label);
  }

  private updatePinInfo(): void {
    this.pinInfo.textContent = this.pin
      ? `Pin: ${this.pin.label} · x ${this.pin.x.toFixed(0)}, z ${this.pin.z.toFixed(0)}`
      : 'No pin yet.';
  }

  private resize(): void {
    const r = this.wrap.getBoundingClientRect();
    this.dpr = Math.min(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    const w = Math.max(200, Math.round(r.width));
    const h = Math.max(200, Math.round(r.height));
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.baseScale = Math.min(w / (this.bounds.maxX - this.bounds.minX), h / (this.bounds.maxZ - this.bounds.minZ)) * 0.96;
    if (this.scale <= 0) this.scale = this.baseScale;
    this.dirty = true;
  }

  private zoomAt(factor: number, sx?: number, sy?: number): void {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const px = sx ?? w / 2, py = sy ?? h / 2;
    // keep the world point under the cursor fixed while zooming
    const wx = this.cx + (px - w / 2) / this.scale;
    const wz = this.cz + (py - h / 2) / this.scale;
    const minS = this.baseScale * 0.9;
    const maxS = Math.max(this.baseScale * 80, 2.2);
    this.scale = Math.max(minS, Math.min(maxS, this.scale * factor));
    this.cx = wx - (px - w / 2) / this.scale;
    this.cz = wz - (py - h / 2) / this.scale;
    this.clampCentre();
    this.dirty = true;
    if (this.isOpen) this.draw(performance.now(), true);
  }

  private clampCentre(): void {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const halfW = w / 2 / this.scale, halfH = h / 2 / this.scale;
    const b = this.bounds;
    this.cx = Math.max(b.minX + halfW, Math.min(b.maxX - halfW, this.cx));
    this.cz = Math.max(b.minZ + halfH, Math.min(b.maxZ - halfH, this.cz));
  }

  private focusHome(): void {
    if (!this.home) return;
    this.cx = this.home.x;
    this.cz = this.home.z;
    this.scale = Math.max(this.baseScale * 14, 1.0);
    this.clampCentre();
    this.setPin(this.home.x, this.home.z, `${this.home.n} · Civil Lines`);
    this.info.textContent = `${this.home.n} · Civil Lines — GPS route set.`;
    this.draw(performance.now(), true);
  }

  private onDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    this.dragging = true;
    this.dragId = e.pointerId;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.moved = 0;
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  };

  private onMove = (e: PointerEvent): void => {
    if (!this.dragging || e.pointerId !== this.dragId) return;
    const dx = e.clientX - this.lastX, dy = e.clientY - this.lastY;
    this.lastX = e.clientX; this.lastY = e.clientY;
    this.moved += Math.abs(dx) + Math.abs(dy);
    if (this.moved > 4) {
      this.cx -= dx / this.scale;
      this.cz -= dy / this.scale;
      this.clampCentre();
      this.dirty = true;
      if (this.isOpen) this.draw(performance.now(), true);
    }
  };

  private onUp = (e: PointerEvent): void => {
    if (!this.dragging || e.pointerId !== this.dragId) return;
    this.dragging = false;
    this.dragId = -1;
    if (this.moved <= 5) {
      // quick click: drop the pin at the clicked world point
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
      const w = rect.width, h = rect.height;
      const wx = this.cx + (sx - w / 2) / this.scale;
      const wz = this.cz + (sy - h / 2) / this.scale;
      const label = this.labelAt(wx, wz);
      this.setPin(Math.round(wx * 10) / 10, Math.round(wz * 10) / 10, label);
      this.info.textContent = `Pin set to ${label} (${wx.toFixed(0)}, ${wz.toFixed(0)}). A* GPS route updated.`;
      this.draw(performance.now(), true);
    }
  };

  /** Nearest landmark name for a click, so the route label is meaningful. */
  private labelAt(x: number, z: number): string {
    let best = 'Pinned point';
    let bestD = 70;
    const consider = (name: string, lx: number, lz: number, radius: number): void => {
      const d = Math.hypot(lx - x, lz - z);
      if (d < Math.min(radius, bestD)) { bestD = d; best = name; }
    };
    if (this.home) consider(`${this.home.n} · Civil Lines`, this.home.x, this.home.z, 90);
    if (this.station) consider(this.station.n, this.station.x, this.station.z, 120);
    return best;
  }

  private draw(now: number, force: boolean): void {
    if (!this.isOpen) return;
    if (!force && !this.dirty && now - this.lastDraw < 100) return;
    this.lastDraw = now;
    this.dirty = false;

    const ctx = this.ctx;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const dpr = this.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = CSS_BG;
    ctx.fillRect(0, 0, w, h);

    const sx = (wx: number): number => w / 2 + (wx - this.cx) * this.scale;
    const sy = (wz: number): number => h / 2 + (wz - this.cz) * this.scale;

    // ---- roads: all graph edges, bucketed by highway class into four Path2D batches ----
    const g = this.graph;
    const minor = new Path2D(), major = new Path2D(), highway = new Path2D();
    const hw = g.hw;
    const nodes = g.n;
    const edges = g.e;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const a = nodes[e[0]], b = nodes[e[1]];
      if (!a || !b) continue;
      const ax = sx(a[0]), ay = sy(a[1]), bx = sx(b[0]), by = sy(b[1]);
      // quick reject off-screen edges
      if ((ax < -20 && bx < -20) || (ax > w + 20 && bx > w + 20) || (ay < -20 && by < -20) || (ay > h + 20 && by > h + 20)) continue;
      const cls = hw[e[5]] ?? '';
      const path = cls === 'trunk' || cls === 'primary' || cls.startsWith('trunk_link') || cls.startsWith('primary_link') || cls === 'motorway'
        ? highway
        : (cls === 'secondary' || cls === 'tertiary' || cls === 'secondary_link' || cls === 'tertiary_link' ? major : minor);
      path.moveTo(ax, ay);
      path.lineTo(bx, by);
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(110, 124, 146, 0.55)';
    ctx.lineWidth = this.scale > 0.25 ? 1.1 : 0.7;
    ctx.stroke(minor);
    ctx.strokeStyle = '#cfd6e2';
    ctx.lineWidth = this.scale > 0.25 ? 1.9 : 1.2;
    ctx.stroke(major);
    ctx.strokeStyle = '#ffb347';
    ctx.lineWidth = this.scale > 0.25 ? 3.0 : 1.9;
    ctx.stroke(highway);

    // ---- GPS route ----
    const gps = this.state.gps;
    if (gps.length >= 4) {
      ctx.beginPath();
      ctx.moveTo(sx(gps[0]), sy(gps[1]));
      for (let i = 2; i < gps.length; i += 2) ctx.lineTo(sx(gps[i]), sy(gps[i + 1]));
      ctx.strokeStyle = 'rgba(55, 230, 255, 0.35)';
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.strokeStyle = '#37e6ff';
      ctx.lineWidth = 2.6;
      ctx.stroke();
    }

    // ---- landmark markers ----
    // railway station
    if (this.station) {
      const x = sx(this.station.x), y = sy(this.station.z);
      ctx.fillStyle = '#3b82f6';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.rect(x - 5, y - 5, 10, 10);
      ctx.fill();
      ctx.stroke();
      this.label(ctx, this.station.n, x + 9, y + 4, '#dbeafe');
    }
    // Prabhanshu Shukla's house
    if (this.home) {
      const x = sx(this.home.x), y = sy(this.home.z);
      // gold house icon
      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = '#ffd23f';
      ctx.strokeStyle = '#1a1300';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(0, -11);
      ctx.lineTo(11, -1);
      ctx.lineTo(8, -1);
      ctx.lineTo(8, 9);
      ctx.lineTo(-8, 9);
      ctx.lineTo(-8, -1);
      ctx.lineTo(-11, -1);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      this.label(ctx, `${this.home.n} · Civil Lines`, x + 14, y + 4, '#ffe58a', true);
    }
    // pin
    if (this.pin) {
      const x = sx(this.pin.x), y = sy(this.pin.z);
      const pulse = 7 + Math.sin(now / 250) * 2;
      ctx.beginPath();
      ctx.arc(x, y, pulse, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 75, 75, 0.3)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ff4b4b';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.6;
      ctx.fill();
      ctx.stroke();
      // when the pin is on the house, the gold house label above already names it
      const onHome = !!this.home && Math.hypot(this.pin.x - this.home.x, this.pin.z - this.home.z) < 2;
      if (!onHome) this.label(ctx, this.pin.label, x + 10, y - 8, '#ffd6d6');
    }
    // player arrow
    {
      const x = sx(this.state.px), y = sy(this.state.pz);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.PI - this.state.yaw);
      ctx.beginPath();
      ctx.moveTo(0, -11);
      ctx.lineTo(7.5, 8.5);
      ctx.lineTo(0, 4.8);
      ctx.lineTo(-7.5, 8.5);
      ctx.closePath();
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#0b0f17';
      ctx.lineWidth = 2;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // scale bar (bottom right)
    const barM = this.scale > 0.5 ? 100 : this.scale > 0.12 ? 500 : 1000;
    const barPx = barM * this.scale;
    const bx = w - 24 - barPx, by = h - 22;
    ctx.strokeStyle = '#e5e7eb';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + barPx, by);
    ctx.moveTo(bx, by - 5); ctx.lineTo(bx, by + 5);
    ctx.moveTo(bx + barPx, by - 5); ctx.lineTo(bx + barPx, by + 5);
    ctx.stroke();
    ctx.fillStyle = '#e5e7eb';
    ctx.font = '600 11px Segoe UI, system-ui, Arial';
    ctx.textAlign = 'center';
    ctx.fillText(barM >= 1000 ? `${barM / 1000} km` : `${barM} m`, bx + barPx / 2, by - 8);
    ctx.textAlign = 'left';
  }

  private label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, strong = false): void {
    ctx.font = `${strong ? '800 13px' : '700 11.5px'} Segoe UI, system-ui, Arial`;
    const tw = ctx.measureText(text).width;
    ctx.fillStyle = 'rgba(6, 9, 14, 0.78)';
    ctx.fillRect(x - 4, y - 12, tw + 8, strong ? 19 : 17);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y + (strong ? 2 : 1));
  }
}
