/**
 * UP-33: Raebareli 1:1 — main game orchestrator.
 * Boots the renderer, loads the baked real-map files, preloads chunks around
 * the railway station and the Civil Lines spawn, creates every entity system
 * and runs the fixed 1/60 s simulation loop + render loop.
 */
import './style.css';
import * as THREE from 'three';
import { createMaterials, setTextureAnisotropy, type Materials } from './world/Textures';
import { ChunkManager } from './world/ChunkManager';
import { DayNightCycle } from './world/DayNightCycle';
import { CsmShadows } from './world/CsmShadows';
import { setFacadeQuality } from './world/BuildingBuilder';
import { Landmarks } from './world/Landmarks';
import { formatLatLon } from './world/Projection';
import { highwayLabel, type Manifest, type RoadGraphData } from './world/types';
import { QualityScaler, type QualityMode } from './core/QualityScaler';
import { Input } from './core/Input';
import { AudioSys } from './core/AudioSys';
import { AssetLoader } from './core/AssetLoader';
import type { NavGraph } from './systems/NavGraph';
import { CameraRig, type CameraTarget } from './systems/CameraRig';
import { GpsRoute } from './systems/Gps';
import type { Effects } from './systems/Effects';
import { PostFX } from './systems/PostFX';
import type { MissionSystem } from './systems/Missions';
import { PlayerController } from './entities/PlayerController';
import { Vehicle, type VehicleInput, type VehicleWorld } from './entities/Vehicle';
import { VEHICLE_SPECS, type VehicleType } from './entities/VehicleModels';
import type { TrafficAI } from './entities/TrafficAI';
import { PedestrianManager, buildSidewalkPaths } from './entities/PedestrianManager';
import type { PoliceAI } from './entities/PoliceAI';
import { Hud, type SearchEntry } from './ui/Hud';
import { Minimap } from './ui/Minimap';
import { TouchControls } from './ui/TouchControls';
import { CorrectionMode } from './ui/CorrectionMode';
import { WorldMap } from './ui/WorldMap';
import { setZoneContext } from './world/Zones';

const STEP = 1 / 60; // fixed physics step
const BASE = import.meta.env.BASE_URL || './';

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return (await res.json()) as T;
}

class Game {
  // core
  private renderer!: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private rig!: CameraRig;
  private mats!: Materials;
  private input!: Input;
  private audio = new AudioSys();
  private quality = new QualityScaler();
  private hud!: Hud;
  private minimap!: Minimap;
  private touch!: TouchControls;
  private correction!: CorrectionMode;
  private worldMap!: WorldMap;

  // world
  private manifest!: Manifest;
  private graphData!: RoadGraphData;
  private mgr!: ChunkManager;
  private dayNight!: DayNightCycle;
  private landmarks!: Landmarks;
  private nav!: NavGraph;

  // entities & systems
  private player!: PlayerController;
  private drivables: Vehicle[] = [];
  private driving: Vehicle | null = null;
  private traffic!: TrafficAI;
  private peds!: PedestrianManager;
  private police!: PoliceAI;
  private missions!: MissionSystem;
  private gps!: GpsRoute;
  private effects!: Effects;
  private headSpot!: THREE.SpotLight;
  private world!: VehicleWorld;
  private postfx!: PostFX;
  private csm!: CsmShadows;

  // state
  private running = false;
  private paused = false;
  private raining = false;
  private saveTimer = 0;
  private debugOn = false;
  private cash = 500;
  private steerScale = 1;
  private steerSmooth = 0;
  private heat = 0;
  private stars = 0;
  private sinceCrime = 0;
  private crashCooldown = 0;
  private hornCooldown = 0;
  private skidPrevValid = false;
  private skidLX = 0; private skidLZ = 0; private skidRX = 0; private skidRZ = 0;
  private smokeT = 0;
  private streetT = 0;
  private lastArea = '';
  private searchEntries: SearchEntry[] = [];
  private gpsTarget: { x: number; z: number; label: string } | null = null;
  private gpsLastNode = -1;
  private gpsT = 0;
  private timeIcons = ['🌫', '☀', '🌇', '🌙'];
  private last = 0;
  private acc = 0;
  private simTime = 0;
  private resizeW = 0;
  private resizeH = 0;

  // ---------------------------------------------------------------------
  async boot(): Promise<void> {
    this.hud = new Hud();
    this.hud.setLoading(0.02, 'Loading real-map manifest…');
    this.manifest = await fetchJson<Manifest>(`${BASE}world/manifest.json`);
    // neighbourhood looks (bazaar / Civil Lines / mohalla / village edge) use real anchors
    {
      const city = this.manifest.zones.find((z) => z.k === 'city');
      const h = this.manifest.landmarks.home;
      setZoneContext({
        ...(city ? { cityX: city.x, cityZ: city.z } : {}),
        ...(h ? { homeX: h.x, homeZ: h.z } : {}),
      });
    }
    this.hud.setLoading(0.07, 'Loading road graph for A* GPS & AI traffic…');
    this.graphData = await fetchJson<RoadGraphData>(`${BASE}world/road_graph.json`);
    this.hud.setLoading(0.14, 'Starting WebGL2 renderer…');

    const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.rig = new CameraRig(window.innerWidth / Math.max(1, window.innerHeight));

    this.hud.setLoading(0.2, 'Baking procedural PBR textures…');
    this.mats = createMaterials();
    setTextureAnisotropy(this.mats, this.renderer.capabilities.getMaxAnisotropy());

    // one shared GLTF/Draco/KTX2/Meshopt pipeline for the whole game
    this.hud.setLoading(0.24, 'Initialising the shared asset decoders…');
    await AssetLoader.instance.init(this.renderer);

    this.input = new Input(canvas);
    try {
      const raw = localStorage.getItem('up33_keymap');
      if (raw) this.input.setRemap(JSON.parse(raw));
    } catch { /* ignore */ }
    this.hud.input = this.input;
    this.hud.onLookSettings = (sens, invertY, pointerLock) => {
      this.input.setLookSettings(sens, invertY);
      this.input.setPointerLockEnabled(pointerLock);
    };
    this.hud.applyLookSettings();
    this.touch = new TouchControls(this.input);
    this.minimap = new Minimap(document.getElementById('minimap') as HTMLCanvasElement);

    this.dayNight = new DayNightCycle(this.scene, this.renderer, this.mats);
    this.dayNight.setPreset(2); // Warm Golden Hour by default

    // Cascaded shadow maps + the post-processing chain (SSAO/SSR, god rays,
    // velocity blur, HDR bloom). Both are driven by the quality tier.
    this.postfx = new PostFX(this.renderer, this.scene, this.rig.camera);
    this.csm = new CsmShadows(this.scene, this.rig.camera);
    this.csm.setLegacySun(this.dayNight.sun);
    this.csm.syncSun(this.dayNight.sunColor, this.dayNight.sunIntensity, this.dayNight.sunDirection);

    this.hud.setLoading(0.28, 'Preparing landmarks (Rae Bareli Junction, chaurahas, ramps)…');
    this.landmarks = new Landmarks(this.scene, this.manifest, this.mats);
    this.mgr = new ChunkManager(this.scene, this.manifest, this.mats, BASE);
    setFacadeQuality(this.quality);
    this.rig.setBlocker((x, z) => this.mgr.hash.pointBlocked(x, z));
    this.landmarks.setTerrainSampler((x, z) => this.mgr.terrainHeightAt(x, z));
    this.landmarks.addColliders(this.mgr.hash);
    this.world = {
      hash: this.mgr.hash,
      landmarks: this.landmarks,
      potholeAt: (x, z) => this.mgr.potholeAt(x, z),
      surfaceAt: (x, z) => this.mgr.surfaceAt(x, z),
    };
    const home = this.manifest.landmarks.home;
    if (home) this.hud.setStartLocation(`${home.n} · Civil Lines, Raebareli`);

    // The crowd manager has to exist *before* the first chunk is streamed:
    // every chunk hands its sidewalk paths to the manager as soon as it is
    // built, and the preloads below already build the chunks around the
    // spawn point and the railway station.
    this.peds = new PedestrianManager({
      scene: this.scene,
      quality: this.quality,
      renderer: this.renderer,
      modelUrl: './models/pedestrian.glb',
    });
    this.peds.onPedHit = () => {
      this.addHeat(1.25);
      this.audio.play('crash');
      this.rig.addShake(0.22);
      this.hud.toast('You hit a pedestrian! Wanted level rising…');
    };

    // the crowd follows the streamed world: every chunk hands its sidewalk
    // paths to the manager, every unloaded chunk takes them away again
    this.mgr.onChunkBuilt = (key, chunk) => {
      this.peds.registerChunk(key, buildSidewalkPaths(chunk.segments));
    };
    this.mgr.onChunkUnloaded = (key) => {
      this.peds.unregisterChunk(key);
    };

    // preload around the railway station first so the parked train finds the real track
    const station = this.manifest.landmarks.station;
    if (station) {
      this.hud.setLoading(0.32, 'Streaming chunks around Rae Bareli Junction…');
      await this.mgr.preload(station.x, station.z, 4, (a, b) => this.hud.setLoading(0.32 + 0.1 * (a / b), `Streaming chunks around Rae Bareli Junction… ${a}/${b}`));
      this.landmarks.placeStationAndTrain(this.mgr);
    }

    const sp = this.manifest.spawn;
    this.hud.setLoading(0.44, 'Streaming real Raebareli chunks…');
    await this.mgr.preload(sp.x, sp.z, 4, (a, b) => this.hud.setLoading(0.44 + 0.36 * (a / b), `Streaming real Raebareli chunks… ${a}/${b}`));

    // ---- systems ----
    this.hud.setLoading(0.84, 'Building A* navigation & traffic…');
    const [{ NavGraph }, { Effects }, { MissionSystem }, { TrafficAI }, { PoliceAI }] = await Promise.all([
      import('./systems/NavGraph'),
      import('./systems/Effects'),
      import('./systems/Missions'),
      import('./entities/TrafficAI'),
      import('./entities/PoliceAI'),
    ]);
    this.nav = new NavGraph(this.graphData);
    this.buildSearchIndex();

    // correction mode needs the chunk manager, which is created above
    this.correction = new CorrectionMode(this.rig.camera, this.mgr, document.getElementById('game-canvas') as HTMLCanvasElement, (m) => this.hud.toast(m, 2200));
    // full Raebareli map: opens from the minimap or M, click to pin a destination
    this.worldMap = new WorldMap(this.manifest, this.graphData, {
      onPin: (x, z, label) => {
        this.setGpsTarget(x, z, label);
        const d = this.gps.lengthM;
        this.hud.toast(`Pin set: ${label} · A* GPS route ${d > 900 ? (d / 1000).toFixed(2) + ' km' : Math.round(d) + ' m'}`, 3200);
      },
    });
    this.hud.minimapElement.addEventListener('click', () => this.toggleMap());

    this.player = new PlayerController(this.scene);
    this.player.onLand = (impact) => { if (impact > 6) this.audio.play('land'); };
    let sx = sp.x, sz = sp.z, syaw = sp.yaw;
    try {
      const raw = localStorage.getItem('up33_save');
      if (raw) {
        const o = JSON.parse(raw) as { x?: unknown; z?: unknown; yaw?: unknown; t?: unknown };
        const stale = typeof o.t === 'number' && Date.now() - o.t > 7 * 24 * 60 * 60 * 1000;
        if (!stale && typeof o.x === 'number' && typeof o.z === 'number' && Number.isFinite(o.x) && Number.isFinite(o.z)) {
          sx = o.x; sz = o.z;
          if (typeof o.yaw === 'number' && Number.isFinite(o.yaw)) syaw = o.yaw;
        }
      }
    } catch { /* ignore blocked or corrupt storage */ }
    this.player.teleport(sx, sz, syaw);

    this.spawnDrivables(sp.x, sp.z, sp.yaw);
    window.addEventListener('beforeunload', () => this.saveGame(this.player.x, this.player.z, this.player.yaw));

    this.traffic = new TrafficAI(this.scene, this.nav, 10);
    this.police = new PoliceAI(this.scene, this.nav, 4);
    this.police.syncWanted(0, sp.x, sp.z);

    this.effects = new Effects(this.scene);
    this.gps = new GpsRoute(this.scene);

    this.missions = new MissionSystem(this.scene, this.manifest);
    this.missions.onRoute = (x, z) => this.setGpsTarget(x, z, this.missions.currentObjective?.label ?? 'Mission objective');
    this.missions.onObjective = (label) => {
      this.hud.toast(`OBJECTIVE · ${label}`, 3200);
      this.audio.play('pickup');
    };
    this.missions.onSuccess = (reward, title, replay) => {
      this.cash += reward;
      this.hud.setCash(this.cash, true);
      this.audio.play('mission');
      this.hud.banner('MISSION PASSED', `${title} · +₹${reward.toLocaleString('en-IN')}${replay > 0 ? ` (replay ×${(1 + replay * 0.25).toFixed(2)})` : ''}`, 3200);
      this.gps.clear();
      this.gpsTarget = null;
    };
    this.missions.onFail = (title) => {
      this.hud.banner('MISSION FAILED', `${title} — time ran out. Restarting…`, 3200);
      this.audio.play('wanted');
      this.gps.clear();
      this.gpsTarget = null;
    };

    // player's headlights (one spotlight, only at night while driving)
    this.headSpot = new THREE.SpotLight(0xfff0c8, 0, 72, 0.56, 0.6, 1.4);
    this.headSpot.castShadow = false;
    this.scene.add(this.headSpot);
    this.scene.add(this.headSpot.target);

    // ---- UI wiring ----
    this.hud.onPlay(() => this.startGame());
    this.hud.onSearchPick = (e) => this.onSearchPick(e);
    this.hud.onSearchClose = () => { /* nothing else to do */ };
    this.hud.onResume = () => this.setPaused(false);
    this.hud.onQuality = (mode) => {
      this.quality.setMode(mode as QualityMode);
      this.applyQuality();
    };
    this.hud.onTimeCycle = () => this.cycleTime();
    this.hud.onMute = () => {
      this.audio.setMuted(!this.audio.muted);
      this.hud.setMuteLabel(this.audio.muted);
    };
    this.hud.onSkipMission = () => { this.missions.next(); };
    this.hud.onRestartMission = () => { this.missions.startCurrent(); };
    this.hud.onTimePick = (i) => {
      this.dayNight.setPreset(i);
      this.applyTimeUI();
    };
    this.hud.onSteerPick = (mode) => {
      this.steerScale = mode === 'soft' ? 0.7 : mode === 'strong' ? 1.3 : 1;
    };

    window.addEventListener('resize', () => this.onResize());
    window.addEventListener('orientationchange', () => { this.onResize(); setTimeout(() => this.onResize(), 250); });
    window.visualViewport?.addEventListener('resize', () => this.onResize());

    this.onResize();
    this.applyQuality();
    this.hud.setCash(this.cash);
    this.hud.setWanted(0);
    this.applyTimeUI();

    // ---- ready ----
    this.hud.setLoading(1, 'World ready.');
    this.hud.setReady();
    this.hud.showTouch(this.touch.isTouchDevice);

    // dev-only diagnostics hook (stripped from production builds)
    if (import.meta.env.DEV) {
      (window as unknown as Record<string, unknown>).__up33 = this;
    }

    // initial camera placement behind the player
    this.rig.snap();
    this.last = performance.now();
    requestAnimationFrame((t) => this.frame(t));
    this.hud.setLoading(1, 'Press PLAY to enter Raebareli. Map data © OpenStreetMap contributors.');
  }

  // ---------------------------------------------------------------------
  // Setup helpers
  // ---------------------------------------------------------------------
  private spawnDrivables(x: number, z: number, yaw: number): void {
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const home = this.manifest.landmarks.home;
    let defs: { type: VehicleType; x: number; z: number; yaw: number; variant: number }[];
    if (home) {
      // Start at Prabhanshu Shukla's house: the Scorpio waits under the porch,
      // the other vehicles are parked along the lane right outside the gate.
      const laneZ = home.gateZ + 1.7;
      defs = [
        { type: 'scorpio', x: home.x, z: home.z - 4.15, yaw: 0, variant: 0 },
        { type: 'hatchback', x: home.x + 10.6, z: laneZ, yaw: Math.PI / 2, variant: 0 },
        { type: 'auto', x: home.x + 16.2, z: laneZ, yaw: Math.PI / 2, variant: 0 },
        { type: 'bike', x: home.x + 21.2, z: laneZ, yaw: Math.PI / 2, variant: 0 },
        { type: 'police', x: home.x - 20, z: laneZ, yaw: -Math.PI / 2, variant: 0 },
      ];
    } else {
      defs = [
        { type: 'scorpio', x: x + fx * 9 + rx * -2.2, z: z + fz * 9 + rz * -2.2, yaw, variant: 0 },
        { type: 'hatchback', x: x + fx * 16.5 + rx * -2.2, z: z + fz * 16.5 + rz * -2.2, yaw, variant: 0 },
        { type: 'auto', x: x + fx * 7.5 + rx * 2.1, z: z + fz * 7.5 + rz * 2.1, yaw: yaw + Math.PI, variant: 0 },
        { type: 'bike', x: x + fx * 12 + rx * 2.15, z: z + fz * 12 + rz * 2.15, yaw: yaw + Math.PI, variant: 0 },
        { type: 'police', x: x + fx * 18 + rx * 2.25, z: z + fz * 18 + rz * 2.25, yaw: yaw + Math.PI, variant: 0 },
      ];
    }
    for (const d of defs) {
      const v = new Vehicle(d.type, d.variant);
      const pos = { x: d.x, z: d.z };
      // keep clear of buildings and walls
      this.mgr.hash.resolveCircle(pos, VEHICLE_SPECS[d.type].radius);
      v.place(pos.x, pos.z, d.yaw);
      v.tag = 'parked';
      this.drivables.push(v);
      this.scene.add(v.root);
    }
  }

  private buildSearchIndex(): void {
    const entries: SearchEntry[] = [];
    const m = this.manifest;
    const sp = m.spawn;
    const dist = (x: number, z: number): string => {
      const d = Math.hypot(x - sp.x, z - sp.z);
      return d > 950 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d)} m`;
    };
    const g = this.graphData;
    // first graph node of every named street
    const streetNode = new Map<number, number>();
    for (const e of g.e) {
      const ni = e[4];
      if (ni >= 0 && !streetNode.has(ni)) streetNode.set(ni, e[0]);
    }
    const gIdx = new Map<string, number>();
    g.streets.forEach((n, i) => gIdx.set(n, i));
    for (const s of m.streets) {
      const gi = gIdx.get(s.n);
      const node = gi !== undefined ? streetNode.get(gi) : undefined;
      if (node === undefined) continue;
      entries.push({
        label: s.n,
        sub: `${highwayLabel(s.h)}${s.hi ? ' · ' + s.hi : ''} · ${dist(this.nav.xs[node], this.nav.zs[node])}`,
        kind: 'STREET', x: this.nav.xs[node], z: this.nav.zs[node],
      });
    }
    // zones
    for (const z of m.zones) {
      entries.push({ label: z.n, sub: `${z.k} · ${dist(z.x, z.z)}`, kind: 'AREA', x: z.x, z: z.z });
    }
    // start location: Prabhanshu Shukla's house
    const homeSpot = m.landmarks.home;
    if (homeSpot) {
      entries.push({
        label: homeSpot.n, sub: `${homeSpot.hi} · Civil Lines · ${dist(homeSpot.x, homeSpot.z)}`, kind: 'HOME', x: homeSpot.x, z: homeSpot.z,
      });
    }
    // chaurahas
    m.landmarks.chaurahas.forEach((c, i) => {
      entries.push({
        label: c.n || `Chauraha ${i + 1} (${c.deg}-way junction)`,
        sub: `${c.deg} roads meet · ${dist(c.x, c.z)}`,
        kind: 'CHAURAHA', x: c.x, z: c.z,
      });
    });
    // stunt ramps
    for (const s of m.landmarks.stunts) {
      entries.push({ label: `Stunt Ramp — ${s.name}`, sub: `Ramp on ${s.name} · ${dist(s.x, s.z)}`, kind: 'STUNT RAMP', x: s.x, z: s.z });
    }
    // POIs
    for (const p of m.pois) {
      entries.push({
        label: p.n,
        sub: `${p.k.replace(/_/g, ' ')} · ${dist(p.x, p.z)}`,
        kind: p.k.replace(/_/g, ' ').toUpperCase(), x: p.x, z: p.z,
      });
    }
    entries.sort((a, b) => a.label.localeCompare(b.label));
    this.searchEntries = entries;
  }

  // ---------------------------------------------------------------------
  // Quality / time / resize
  // ---------------------------------------------------------------------
  private applyQuality(): void {
    const q = this.quality.settings;
    this.renderer.setPixelRatio(q.pixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.mgr.setRadius(q.windowRadius);
    this.mgr.setDetailDistance(q.tier === 'High' ? 280 : q.tier === 'Medium' ? 210 : 140);
    setFacadeQuality(this.quality);
    this.dayNight.configureShadow(q.shadows, q.shadowSize, q.tier === 'High' ? 108 : 74);
    this.dayNight.configureQuality({
      csm: q.csm,
      volumetrics: q.volumetrics,
      shadowSize: q.shadowSize,
      pbrHigh: q.pbrHigh,
    });
    this.csm.apply({
      enabled: q.csm && q.shadows,
      cascades: q.csmCascades,
      shadowSize: q.shadowSize,
      maxFar: q.tier === 'High' ? 340 : 220,
    });
    this.postfx.setSettings({
      ao: q.ao,
      bloom: q.bloom,
      reflections: q.reflections,
      motionBlur: q.motionBlur,
      volumetrics: q.volumetrics,
    });
    this.postfx.setSize(window.innerWidth, window.innerHeight, q.pixelRatio);
    this.applyVehicleQuality();
    const win = this.quality.tier === 'Low' ? '2x2' : q.windowRadius === 2 ? '5x5' : '3x3';
    this.hud.setQualityUI(
      this.quality.mode,
      `Active tier: ${q.tier} (${this.quality.mode}) · window ${win} · shadows ${q.shadows ? `${q.shadowSize}px${q.csm ? ` ×${q.csmCascades} CSM` : ''}` : 'off'} · pixel ratio ${q.pixelRatio.toFixed(2)}`,
    );
  }

  /** Pushes the quality tier into every vehicle: suspension, PBR paint, light cookies. */
  private applyVehicleQuality(): void {
    const q = this.quality.settings;
    const night = this.dayNight.isNight;
    const apply = (v: Vehicle | null | undefined): void => {
      if (!v) return;
      v.setQuality({ vehicleSuspension: q.vehicleSuspension, pbrHigh: q.pbrHigh });
      v.enableHeadlightCookies(night);
      // Only the driven vehicle owns a cookie-textured spotlight: every
      // textured spot light costs one scene-wide texture unit.
      v.setHeadlightCookie(v === this.driving);
    };
    for (const d of this.drivables) apply(d);
    if (this.traffic) for (const c of this.traffic.cars) if (c.active) apply(c.v);
    if (this.police) for (const u of this.police.units) if (u.active) apply(u.v);
  }

  private mapState(): { px: number; pz: number; yaw: number; gps: number[]; target: { x: number; z: number; label: string } | null } {
    const v = this.driving;
    return {
      px: v ? v.x : this.player.x,
      pz: v ? v.z : this.player.z,
      yaw: v ? v.yaw : this.player.yaw,
      gps: this.gps.points,
      target: this.gpsTarget,
    };
  }

  private toggleMap(): void {
    if (!this.running || this.paused) return;
    this.worldMap.toggle(this.mapState());
    this.audio.play('click');
  }

  private cycleTime(): void {
    this.dayNight.cycle();
    this.applyTimeUI();
    this.hud.toast(`Time of day · ${this.dayNight.preset.name}`);
  }

  private applyTimeUI(): void {
    const p = this.dayNight.preset;
    const night = this.dayNight.isNight;
    this.hud.setTime(p.name, this.timeIcons[this.dayNight.index] ?? '☀');
    this.mgr.props.setNight(night);
    this.landmarks.setNight(night);
    this.effects.setNight(night);
    // the sun colour / direction changed: cascades and head lights follow
    this.csm.syncSun(this.dayNight.sunColor, this.dayNight.sunIntensity, this.dayNight.sunDirection);
    this.applyVehicleQuality();
  }

  private onResize(): void {
    // Use the visual viewport so phones with a retracting URL bar get the real visible height.
    const vv = window.visualViewport;
    const w = Math.max(1, Math.round(vv ? vv.width : window.innerWidth));
    const h = Math.max(1, Math.round(vv ? vv.height : window.innerHeight));
    document.documentElement.style.setProperty('--app-w', `${w}px`);
    document.documentElement.style.setProperty('--app-h', `${h}px`);
    const rot = document.getElementById('rotate-hint');
    if (rot) rot.classList.toggle('hidden', !(this.touch.isTouchDevice && h > w));
    if (w === this.resizeW && h === this.resizeH) return;
    this.resizeW = w; this.resizeH = h;
    this.rig.resize(w, h);
    this.renderer.setPixelRatio(this.quality.settings.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.postfx.setSize(w, h, this.quality.settings.pixelRatio);
    this.csm.updateFrustums();
  }

  // ---------------------------------------------------------------------
  // Game flow
  // ---------------------------------------------------------------------
  private startGame(): void {
    if (this.running) return;
    this.audio.unlock();
    this.running = true;
    this.paused = false;
    this.hud.hideLoading();
    this.hud.setCam(this.rig.mode);
    this.rig.snap();
    this.hud.setCash(this.cash);
    this.missions.startCurrent();
    const home = this.manifest.landmarks.home;
    this.hud.toast(
      home
        ? (this.touch.isTouchDevice
          ? "You start at Prabhanshu Shukla's house. Push the stick to walk, tap ENTER to drive the Scorpio."
          : "You start at Prabhanshu Shukla's house. Walk up and press F to drive the Scorpio.")
        : 'Welcome to Raebareli! Walk, ride or drive the real streets.',
      5200,
    );
  }

  private setPaused(p: boolean): void {
    if (!this.running) return;
    this.paused = p;
    if (p) {
      this.saveGame(this.player.x, this.player.z, (this.driving ? this.driving.yaw : this.player.yaw));
      this.hud.openPause();
      this.audio.setHorn(false);
      this.touch.reset();
      this.hud.setPauseStats(`FPS ${this.quality.fps.toFixed(0)} · tier ${this.quality.tier} · chunks ${this.mgr.active.size}/${this.mgr.wantedCount} · draw calls ${this.renderer.info.render.calls} · cash ₹${this.cash} · missions passed ${this.missions.completed}`);
      this.hud.setQualityUI(this.quality.mode, `Active tier: ${this.quality.tier}`);
    } else {
      this.hud.closePause();
      this.last = performance.now();
      this.acc = 0;
    }
  }

  // ---------------------------------------------------------------------
  // GPS
  // ---------------------------------------------------------------------
  private setGpsTarget(x: number, z: number, label: string): void {
    this.gpsTarget = { x, z, label };
    this.gpsLastNode = -1;
    this.gpsT = 0;
    this.recomputeGps();
  }

  private recomputeGps(): void {
    const t = this.gpsTarget;
    if (!t) return;
    const p = this.driving ?? this.player;
    const from = this.nav.nearest(p.x, p.z, 8);
    const to = this.nav.nearest(t.x, t.z, 8);
    if (from < 0 || to < 0) return;
    this.gpsLastNode = from;
    this.gpsT = 0;
    const path = this.nav.findPath(from, to);
    const pts: number[] = [];
    let len = 0;
    const push = (x: number, z: number): void => {
      if (pts.length >= 2) {
        const lx = pts[pts.length - 2], lz = pts[pts.length - 1];
        const d = Math.hypot(x - lx, z - lz);
        if (d < 0.5) return;
        len += d;
      }
      pts.push(x, z);
    };
    push(p.x, p.z);
    for (let i = 0; i < path.length; i++) push(this.nav.xs[path[i]], this.nav.zs[path[i]]);
    if (Math.hypot(pts[pts.length - 2] - t.x, pts[pts.length - 1] - t.z) > 3) push(t.x, t.z);
    if (pts.length >= 4) this.gps.setPoints(pts, len, t.x, t.z);
    else this.gps.clear();
  }

  private onSearchPick(e: SearchEntry): void {
    // snap to the nearest real road node so we never teleport inside a building
    const node = this.nav.nearest(e.x, e.z, 10);
    if (node < 0) return;
    let tx = this.nav.xs[node], tz = this.nav.zs[node];
    let tyaw = 0;
    // heading along an outgoing edge when possible
    const deg = this.nav.outCount(node);
    if (deg > 0) {
      const to = this.nav.outTo(node, 0);
      tyaw = Math.atan2(this.nav.xs[to] - tx, this.nav.zs[to] - tz);
    }
    if (this.driving) {
      this.driving.place(tx, tz, tyaw);
      this.player.x = tx; this.player.z = tz;
    } else {
      // step off the exact node so we don't stand in the middle of traffic
      tx += Math.cos(tyaw) * 1.6;
      tz += -Math.sin(tyaw) * 1.6;
      const pos = { x: tx, z: tz };
      this.mgr.hash.resolveCircle(pos, 0.45);
      this.player.teleport(pos.x, pos.z, tyaw);
    }
    this.rig.snap();
    this.audio.play('teleport');
    this.setGpsTarget(e.x, e.z, e.label);
    this.hud.toast(`Teleported to ${e.label} · A* GPS route set (${this.gps.lengthM > 900 ? (this.gps.lengthM / 1000).toFixed(2) + ' km' : Math.round(this.gps.lengthM) + ' m'})`, 3400);
  }

  // ---------------------------------------------------------------------
  // Vehicles: enter / exit / unstuck
  // ---------------------------------------------------------------------
  private toggleVehicle(): void {
    if (this.driving) {
      this.exitVehicle();
      return;
    }
    // nearest parked drivable within reach
    let best: Vehicle | null = null, bestD = 4.2;
    for (const v of this.drivables) {
      const d = Math.hypot(v.x - this.player.x, v.z - this.player.z);
      if (d < bestD) { bestD = d; best = v; }
    }
    if (!best) return;
    this.driving = best;
    best.tag = 'player';
    best.setRiderVisible(true);
    this.player.setVisible(false);
    this.audio.play('enter');
    this.skidPrevValid = false;
    this.steerSmooth = 0;
    this.applyVehicleQuality();   // the driven car now owns the head-light cookie
    this.hud.setPrompt(null);
    if (this.gpsTarget) this.recomputeGps();
  }

  private exitVehicle(): void {
    const v = this.driving;
    if (!v) return;
    v.tag = 'parked';
    v.vx = 0; v.vz = 0; v.speed = 0; v.steer = 0;
    v.setRiderVisible(false);
    const r = v.spec.radius + 0.85;
    // the driver steps out on the right-hand side of the vehicle
    const rx = -Math.cos(v.yaw), rz = Math.sin(v.yaw);
    const pos = { x: v.x + rx * r, z: v.z + rz * r };
    if (this.mgr.hash.pointBlocked(pos.x, pos.z)) {
      pos.x = v.x - rx * r; pos.z = v.z - rz * r;
    }
    this.mgr.hash.resolveCircle(pos, 0.45);
    this.driving = null;
    this.player.setVisible(true);
    this.player.teleport(pos.x, pos.z, v.yaw);
    this.player.y = v.y;
    this.audio.play('exit');
    this.steerSmooth = 0;
    this.applyVehicleQuality();   // the cookie goes back to no vehicle
    if (this.gpsTarget) this.recomputeGps();
  }

  private saveGame(x: number, z: number, yaw: number): void {
    try {
      localStorage.setItem('up33_save', JSON.stringify({ x, z, yaw, t: Date.now() }));
    } catch { /* ignore blocked storage */ }
  }

  private unstuck(): void {
    if (this.driving) {
      this.driving.resetUpright(this.world);
      this.driving.yaw += 0.4;
      this.skidPrevValid = false;
      this.hud.toast('Vehicle flipped upright.');
    } else {
      const node = this.nav.nearest(this.player.x, this.player.z, 8);
      if (node >= 0) {
        this.player.teleport(this.nav.xs[node], this.nav.zs[node], this.player.yaw);
        this.rig.snap();
        this.hud.toast('Unstuck: moved to the nearest road.');
      }
    }
    this.audio.play('click');
  }

  // ---------------------------------------------------------------------
  // Wanted system
  // ---------------------------------------------------------------------
  private addHeat(amount: number): void {
    this.heat = Math.min(5.4, this.heat + amount);
    this.sinceCrime = 0;
    this.refreshStars();
  }
  private refreshStars(): void {
    const s = this.heat < 1 ? 0 : Math.min(5, Math.floor(this.heat));
    if (s !== this.stars) {
      const up = s > this.stars;
      this.stars = s;
      this.hud.setWanted(s);
      this.police.syncWanted(s, this.player.x, this.player.z);
      if (up && s > 0) {
        this.audio.play('wanted');
        this.hud.toast(`WANTED LEVEL ${s} ★ — UP Police is on the way!`, 2600);
      } else if (s === 0) {
        this.hud.toast('You lost the police.', 2200);
      }
    }
  }
  private updateWanted(dt: number): void {
    this.sinceCrime += dt;
    if (this.heat > 0 && this.sinceCrime > 9) this.heat = Math.max(0, this.heat - dt * 0.1);
    this.refreshStars();
  }
  private busted(): void {
    this.heat = 0;
    this.sinceCrime = 0;
    this.stars = 0;
    this.hud.setWanted(0);
    this.police.syncWanted(0, this.player.x, this.player.z);
    const fine = Math.min(this.cash, 250);
    this.cash -= fine;
    this.hud.setCash(this.cash, true);
    if (this.driving) {
      const v = this.driving;
      v.tag = 'parked';
      v.vx = 0; v.vz = 0; v.speed = 0;
      v.setRiderVisible(false);
      this.driving = null;
      this.player.setVisible(true);
    }
    const sp = this.manifest.spawn;
    this.player.teleport(sp.x, sp.z, sp.yaw);
    this.rig.snap();
    this.skidPrevValid = false;
    this.audio.play('busted');
    this.hud.banner('BUSTED', `UP Police caught you. Fine ₹${fine}. Released at ${sp.label}.`, 3200);
  }

  // ---------------------------------------------------------------------
  // Fixed-step simulation
  // ---------------------------------------------------------------------
  private readVehicleInput(dt: number): VehicleInput {
    const inp = this.input;
    const ax = inp.analogX, ay = inp.analogY;
    const stick = Math.abs(ax) > 0.05 || Math.abs(ay) > 0.05;
    const up = inp.any('KeyW', 'ArrowUp');
    const down = inp.any('KeyS', 'ArrowDown');
    const left = inp.any('KeyA', 'ArrowLeft');
    const right = inp.any('KeyD', 'ArrowRight');
    // Vehicle convention: steer > 0 turns left (yaw increases), so D (right) = -1.
    // Analog sticks are proportional; keyboard steering ramps in smoothly.
    const keySteer = (left ? 1 : 0) - (right ? 1 : 0);
    const target = stick ? -ax : keySteer;
    this.steerSmooth += (target - this.steerSmooth) * Math.min(1, dt * (stick ? 14 : 8));
    return {
      throttle: stick && Math.abs(ay) > 0.05 ? Math.max(-1, Math.min(1, ay)) : (up ? 1 : 0) - (down ? 1 : 0),
      // "Strong" (1.3x) pushes past full lock to sharpen the turn; Soft is 0.7x.
      steer: Math.max(-1.3, Math.min(1.3, this.steerSmooth * this.steerScale)),
      handbrake: inp.isDown('Space'),
      nitro: inp.any('ShiftLeft', 'ShiftRight'),
    };
  }

  private simulate(dt: number): void {
    this.simTime += dt;
    const inp = this.input;
    const camYaw = this.player.yaw; // camera-relative movement uses the camera heading below
    void camYaw;
    const camHeading = this.rig.mode === 'Orbit' ? Math.atan2(this.player.x - this.rig.camera.position.x, this.player.z - this.rig.camera.position.z) : this.rigHeading;

    // ---- player / driven vehicle ----
    let px: number, pz: number;
    let vehAirborne = false;
    const v = this.driving;
    if (v) {
      const vin = this.readVehicleInput(dt);
      const prevSpeed = Math.abs(v.speed);
      v.update(dt, vin, this.world);
      if (v.contact > 0.35 && this.crashCooldown <= 0) {
        this.audio.play('crash');
        this.crashFx(v.hitX, v.hitY, v.hitZ, v.hitNX, v.hitNZ, v.contact);
        this.crashCooldown = 0.45;
      }
      // pothole jolt: thump, small camera shake, dust kicked up under the car
      if (v.bump > 0) {
        this.audio.play('pothole');
        this.rig.addShake(0.1 + v.bump * 0.22);
        const bx = v.x - Math.sin(v.yaw) * v.spec.wheelbase * 0.5;
        const bz = v.z - Math.cos(v.yaw) * v.spec.wheelbase * 0.5;
        for (let i = 0; i < 2; i++) {
          this.effects.addSmoke(bx + (Math.random() - 0.5) * 1.1, 0.16, bz + (Math.random() - 0.5) * 1.1, (Math.random() - 0.5) * 1.2, 0.45 + Math.random() * 0.5, (Math.random() - 0.5) * 1.2);
        }
        v.bump = 0;
      }
      // AI / parked vehicle bumper collisions
      this.resolveVehicleBumps(v, prevSpeed);
      // skid marks + smoke
      this.emitSkidAndSmoke(v, dt);
      // keep the hidden player glued to the vehicle for camera / GPS maths
      this.player.x = v.x; this.player.z = v.z; this.player.y = v.y;
      px = v.x; pz = v.z;
      vehAirborne = v.airborne;
    } else {
      const ax = inp.analogX, ay = inp.analogY;
      const stick = Math.abs(ax) > 0.05 || Math.abs(ay) > 0.05;
      const f = stick ? Math.max(-1, Math.min(1, ay)) : (inp.any('KeyW', 'ArrowUp') ? 1 : 0) - (inp.any('KeyS', 'ArrowDown') ? 1 : 0);
      const s = stick ? Math.max(-1, Math.min(1, ax)) : (inp.any('KeyD', 'ArrowRight') ? 1 : 0) - (inp.any('KeyA', 'ArrowLeft') ? 1 : 0);
      const jump = inp.wasPressed('Space');
      if (jump) this.audio.play('jump');
      this.player.update(dt, { forward: f, strafe: s, jump, sprint: inp.any('ShiftLeft', 'ShiftRight') }, camHeading, this.mgr.hash, this.landmarks);
      // punch on foot: X key, PUNCH touch button, or a quick left click on the canvas
      if (!this.correction.active && (inp.wasPressed('KeyX') || inp.wasClicked())) this.tryPunch();
      px = this.player.x; pz = this.player.z;
      this.skidPrevValid = false;
    }
    this.player.sync(dt);
    if (this.crashCooldown > 0) this.crashCooldown -= dt;

    // ---- traffic, pedestrians, police ----
    const range = this.quality.settings.entityRange;
    const obstacles: Vehicle[] = [];
    if (v) obstacles.push(v);
    for (const d of this.drivables) if (d !== v) obstacles.push(d);
    for (const c of this.traffic.cars) obstacles.push(c.v);
    for (const u of this.police.units) if (u.active) obstacles.push(u.v);
    this.traffic.update(dt, px, pz, this.world, range, obstacles, () => {
      if (this.hornCooldown <= 0) {
        this.audio.play('click');
        this.hornCooldown = 1.2;
      }
    });
    if (this.hornCooldown > 0) this.hornCooldown -= dt;
    this.peds.update(dt, px, pz, this.mgr);
    // fast vehicles run the pedestrians over
    if (v && Math.abs(v.speed) > 2.6) {
      this.peds.runOver(v.x, v.z, v.vx, v.vz, v.speed, v.spec.radius);
    }

    if (this.stars > 0) {
      const caught = this.police.update(dt, { x: px, z: pz, kmh: v ? v.kmh : this.player.speed * 3.6, inVehicle: !!v }, this.world, obstacles);
      if (caught) this.busted();
    }

    // ---- wanted decay, missions ----
    this.updateWanted(dt);
    this.missions.update(dt, px, pz, vehAirborne);

    // ---- GPS refresh when the player left the route or after a detour ----
    if (this.gpsTarget) {
      this.gpsT += dt;
      if (this.gpsT > 1.6) {
        const nn = this.nav.nearest(px, pz, 6);
        if (nn >= 0 && nn !== this.gpsLastNode) this.recomputeGps();
        else this.gpsT = 0;
      }
    }
  }

  /** camera heading used for camera-relative on-foot movement */
  private get rigHeading(): number {
    const c = this.rig.camera;
    // horizontal look direction of the camera
    const dx = this.rigLookX - c.position.x, dz = this.rigLookZ - c.position.z;
    if (Math.abs(dx) + Math.abs(dz) < 1e-4) return this.player.yaw;
    return Math.atan2(dx, dz);
  }
  private rigLookX = 0;
  private rigLookZ = 0;

  private tryPunch(): void {
    this.player.punch();
    // the pedestrian manager calls onPedHit (heat, toast, sound) when someone is hit
    this.peds.punch(this.player.x, this.player.z, this.player.yaw);
  }

  /** Sparks, dust and camera shake for a crash at (x,y,z) with surface normal (nx,nz); strength 0..1. */
  private crashFx(x: number, y: number, z: number, nx: number, nz: number, strength: number): void {
    const s = Math.min(1, Math.max(0.25, strength));
    this.effects.addSparks(x, y, z, nx, nz, Math.round(8 + 14 * s), 3 + 5 * s);
    for (let i = 0; i < 3; i++) {
      this.effects.addSmoke(
        x + (Math.random() - 0.5) * 0.6, y + 0.1, z + (Math.random() - 0.5) * 0.6,
        nx * (0.8 + Math.random()) + (Math.random() - 0.5) * 1.2, 0.6 + Math.random() * 0.8,
        nz * (0.8 + Math.random()) + (Math.random() - 0.5) * 1.2,
      );
    }
    this.rig.addShake(0.22 + 0.45 * s);
  }

  private resolveVehicleBumps(v: Vehicle, prevSpeed: number): void {
    const others: Vehicle[] = [];
    for (const c of this.traffic.cars) if (c.active) others.push(c.v);
    for (const d of this.drivables) if (d !== v) others.push(d);
    for (const u of this.police.units) if (u.active) others.push(u.v);
    for (const o of others) {
      const dx = o.x - v.x, dz = o.z - v.z;
      const rs = v.spec.radius + o.spec.radius;
      const d2 = dx * dx + dz * dz;
      if (d2 > rs * rs || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      const nx = dx / d, nz = dz / d;
      const overlap = rs - d;
      // separate both bodies
      v.x -= nx * overlap * 0.55; v.z -= nz * overlap * 0.55;
      if (o.tag === 'parked') {
        // parked cars stay put unless hit hard
        if (prevSpeed > 3) { o.x += nx * overlap * 0.25; o.z += nz * overlap * 0.25; }
      } else {
        o.x += nx * overlap * 0.45; o.z += nz * overlap * 0.45;
      }
      // exchange a bit of momentum along the collision normal
      const rvx = v.vx - o.vx, rvz = v.vz - o.vz;
      const vn = rvx * nx + rvz * nz;
      if (vn > 0) {
        const j = vn * 0.75;
        v.vx -= nx * j; v.vz -= nz * j;
        o.vx += nx * j * 0.6; o.vz += nz * j * 0.6;
        if (vn > 3 && this.crashCooldown <= 0) {
          this.audio.play('crash');
          this.crashFx(v.x - nx * v.spec.radius, 0.7, v.z - nz * v.spec.radius, nx, nz, Math.min(1, (vn - 2) / 12));
          this.crashCooldown = 0.5;
          if (o.tag === 'traffic' || o.tag === 'police') {
            this.addHeat(o.tag === 'police' ? 1.3 : 0.8);
            this.hud.toast(o.tag === 'police' ? 'Assaulting police! Wanted level rising…' : 'Hit a civilian vehicle! Wanted level rising…', 2000);
          }
        }
      }
    }
  }

  private emitSkidAndSmoke(v: Vehicle, dt: number): void {
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
    const rx = Math.cos(v.yaw), rz = -Math.sin(v.yaw);
    const rear = v.spec.wheelbase * 0.5;
    const half = v.spec.radius * 0.5;
    const lx = v.x - fx * rear - rx * half, lz = v.z - fz * rear - rz * half;
    const rxp = v.x - fx * rear + rx * half, rzp = v.z - fz * rear + rz * half;
    if (v.skid > 0.22 && !v.airborne) {
      if (this.skidPrevValid) {
        this.effects.addSkid(this.skidLX, this.skidLZ, lx, lz, 0.26);
        this.effects.addSkid(this.skidRX, this.skidRZ, rxp, rzp, 0.26);
      }
      this.skidLX = lx; this.skidLZ = lz; this.skidRX = rxp; this.skidRZ = rzp;
      this.skidPrevValid = true;
      this.smokeT += dt;
      if (this.smokeT > 0.04) {
        this.smokeT = 0;
        this.effects.addSmoke(lx + (Math.random() - 0.5) * 0.4, 0.25, lz + (Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 1.6 - v.vx * 0.08, 1.0 + Math.random(), (Math.random() - 0.5) * 1.6 - v.vz * 0.08);
        this.effects.addSmoke(rxp + (Math.random() - 0.5) * 0.4, 0.25, rzp + (Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 1.6 - v.vx * 0.08, 1.0 + Math.random(), (Math.random() - 0.5) * 1.6 - v.vz * 0.08);
      }
    } else {
      this.skidPrevValid = false;
    }
  }

  // ---------------------------------------------------------------------
  // Frame
  // ---------------------------------------------------------------------
  private frame(now: number): void {
    requestAnimationFrame((t) => this.frame(t));
    const rawDt = Math.min(0.05, Math.max(0.0005, (now - this.last) / 1000));
    this.last = now;
    this.input.pollGamepad(rawDt);

    // quality auto-scaler
    if (this.quality.update(rawDt, now)) {
      this.applyQuality();
      if (this.running) this.hud.toast(`Graphics quality → ${this.quality.tier} (${this.quality.mode})`, 1800);
    }
    if (!this.running) {
      // idle render behind the loading / play screen
      this.postfx.render(rawDt);
      this.input.endFrame();
      return;
    }

    // ---- discrete keys ----
    if (this.hud.isSearchOpen()) {
      // Hud handles typing; allow Esc to close even when focus was lost
      if (this.input.wasPressed('Escape')) this.hud.closeSearch();
    } else if (this.hud.isHelpOpen()) {
      if (this.input.wasPressed('Escape') || this.input.wasPressed('F1') || this.input.wasPressed('Slash')) this.hud.closeHelp();
    } else if (this.worldMap.isOpen) {
      if (this.input.wasPressed('Escape') || this.input.wasPressed('KeyM')) this.worldMap.close();
    } else if (this.input.wasPressed('Escape')) {
      this.setPaused(!this.paused);
    } else if (this.input.wasPressed('KeyM')) {
      this.toggleMap();
    }
    const uiModal = this.paused || this.hud.isHelpOpen() || this.worldMap.isOpen;
    if (!uiModal) {
      this.handleActionKeys();
    }

    // ---- simulation (fixed 1/60 s, max 3 steps per frame) ----
    if (!uiModal) {
      this.acc += rawDt;
      let steps = 0;
      while (this.acc >= STEP && steps < 3) {
        this.simulate(STEP);
        this.acc -= STEP;
        steps++;
      }
      if (steps === 3) this.acc = 0;
    }

    // ---- per-frame visuals & streaming ----
    this.updateFrame(rawDt, now);

    // ---- render ----
    this.postfx.render(rawDt);

    // ---- debug overlay + HUD readouts after render ----
    this.updateHud(rawDt, now);
    this.input.endFrame();
  }

  private handleActionKeys(): void {
    const inp = this.input;
    if (inp.wasPressed('KeyV')) {
      const m = this.rig.cycle();
      this.hud.setCam(m);
      this.audio.play('click');
    }
    if (inp.wasPressed('KeyT')) this.cycleTime();
    if (inp.wasPressed('KeyG')) {
      if (this.hud.isSearchOpen()) this.hud.closeSearch();
      else this.hud.openSearch(this.searchEntries);
    }
    if (inp.wasPressed('KeyP')) {
      this.debugOn = !this.debugOn;
      if (!this.debugOn) this.hud.debug(false, '');
    }
    if (inp.wasPressed('KeyF') || inp.wasPressed('KeyE')) this.toggleVehicle();
    if (inp.wasPressed('KeyR')) this.unstuck();
    if (inp.wasPressed('KeyY')) { this.raining = !this.raining; this.effects.setRain(this.raining); this.hud.toast(this.raining ? 'Rain on' : 'Rain off', 1200); }
    if (inp.wasPressed('KeyC')) {
      this.correction.toggle();
      this.audio.play('click');
    }
    if (inp.wasPressed('F1') || inp.wasPressed('Slash')) {
      this.hud.openHelp();
      this.audio.play('click');
    }
  }

  private updateFrame(dt: number, now: number): void {
    const v = this.driving;
    const px = v ? v.x : this.player.x;
    const pz = v ? v.z : this.player.z;

    // streaming (budgeted per frame: expensive chunk builds stop for this frame)
    this.mgr.update(px, pz, 7.0);
    // the station platform + parked train are built as soon as the real rail chunks are active
    if (!this.landmarks.trainBuilt) this.landmarks.placeStationAndTrain(this.mgr);

    // camera
    const target: CameraTarget = v
      ? { x: v.x, y: v.y, z: v.z, yaw: v.yaw, speed: v.speed, inVehicle: true, hood: v.spec.hood }
      : { x: this.player.x, y: this.player.y, z: this.player.z, yaw: this.player.yaw, speed: this.player.speed, inVehicle: false, hood: { x: 0, y: 0, z: 0 } };
    if (this.paused) {
      // frozen camera
    } else {
      this.rig.update(dt, target, this.input.dragX, this.input.dragY, now);
    }
    // remember where the camera looks for camera-relative walking
    const look = this.rigLookDir;
    this.rigLookX = this.rig.camera.position.x + look.x * 10;
    this.rigLookZ = this.rig.camera.position.z + look.z * 10;
    this.input.consumeDrag();

    // cascades follow the camera so near shadows stay razor sharp
    this.rig.camera.updateMatrixWorld();
    this.csm.update();

    // entity visuals
    for (const d of this.drivables) d.updateVisual(dt, this.dayNight.isNight);
    for (const c of this.traffic.cars) if (c.active) c.v.updateVisual(dt, this.dayNight.isNight);
    for (const u of this.police.units) if (u.active) u.v.updateVisual(dt, this.dayNight.isNight);

    // headlights
    const night = this.dayNight.isNight;
    if (night && v) {
      const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
      this.headSpot.position.set(v.x + fx * 1.9, v.y + 1.1, v.z + fz * 1.9);
      this.headSpot.target.position.set(v.x + fx * 22, v.y - 0.4, v.z + fz * 22);
      this.headSpot.target.updateMatrixWorld();
      this.headSpot.intensity = 520;
    } else {
      this.headSpot.intensity = 0;
    }

    // audio: engine + horn
    if (v && !this.paused) {
      const kmh = v.kmh;
      const bounds = [0, 22, 45, 74, 108, 170];
      let g = 0;
      while (g < 4 && kmh > bounds[g + 1]) g++;
      const lo = bounds[g], hi = bounds[g + 1];
      const rpm = 0.18 + 0.82 * Math.max(0, Math.min(1, (kmh - lo) / (hi - lo)));
      const load = Math.min(1, Math.abs(v.speed) / v.spec.maxSpeed + (v.nitroActive ? 0.4 : 0));
      this.audio.setEngine(true, rpm, load, v.skid, v.nitroActive);
    } else {
      this.audio.setEngine(false, 0, 0, 0, false);
    }
    this.audio.setHorn(!this.paused && this.input.isDown('KeyH'), v?.type === 'police');

    // sky, fog, shadows, water
    const cam = this.rig.camera.position;
    this.dayNight.update(dt, cam.x, cam.y, cam.z, px, pz, this.quality.settings.fogDensity * (this.raining ? 1.5 : 1));
    // the cascade lights take over the sun colour / direction
    this.csm.syncSun(this.dayNight.sunColor, this.dayNight.sunIntensity, this.dayNight.sunDirection);
    this.updatePostFX(v);
    this.gps.update(dt);
    this.effects.update(dt);
    this.effects.updateRain(dt, px, pz);
    this.saveTimer += dt;
    if (this.saveTimer > 15) { this.saveTimer = 0; this.saveGame(px, pz, (this.driving ? this.driving.yaw : this.player.yaw)); }

    // HUD timers
    this.hud.tick(dt);
    this.streetT -= dt;
  }

  private get rigLookDir(): THREE.Vector3 {
    return this.rig.camera.getWorldDirection(this._lookTmp);
  }
  private _lookTmp = new THREE.Vector3();
  private _sunNdc = new THREE.Vector3();

  /**
   * Feeds the post-processing chain: the sun position in screen space (god
   * rays / volumetric haze) and the velocity blur strength (nitro).
   */
  private updatePostFX(v: Vehicle | null): void {
    const q = this.quality.settings;
    const cam = this.rig.camera;

    // god rays need the sun in normalised screen space
    const sunDir = this.dayNight.sunDirection;
    const facing = sunDir.dot(this.rigLookDir);
    this._sunNdc.copy(cam.position).addScaledVector(sunDir, 3000).project(cam);
    const onScreen =
      facing > 0 && this._sunNdc.z < 1 && Math.abs(this._sunNdc.x) < 1.8 && Math.abs(this._sunNdc.y) < 1.8;
    this.postfx.setSunScreenPosition(this._sunNdc.x * 0.5 + 0.5, this._sunNdc.y * 0.5 + 0.5, onScreen);

    // velocity blur grows with speed and peaks while nitro is burning
    let blur = 0;
    if (v && q.motionBlur) {
      const fast = Math.min(1, Math.max(0, (Math.abs(v.speed) / Math.max(1, v.spec.maxSpeed) - 0.5) / 0.5));
      blur = fast * (v.nitroActive ? 1 : 0.28);
    }
    this.postfx.setMotionStrength(blur);
    this.postfx.setCameraRotation(cam.rotation.y, cam.rotation.x);
  }

  private updateHud(_dt: number, _now: number): void {
    const v = this.driving;
    const px = v ? v.x : this.player.x;
    const pz = v ? v.z : this.player.z;

    // street name + zone toast (4x per second)
    if (this.streetT <= 0) {
      this.streetT = 0.25;
      const hit = this.mgr.streetAt(px, pz, 26);
      let name = 'Off-road';
      let sub = 'UP-33 · RAEBARELI 1:1';
      if (hit) {
        name = hit.name || highwayLabel(hit.h);
        if (hit.hi && hit.name) sub = `${hit.hi} · UP-33`;
      } else {
        // fallback: nearest named street on the graph
        const nn = this.nav.nearest(px, pz, 4);
        if (nn >= 0) {
          const deg = this.nav.outCount(nn);
          for (let k = 0; k < deg; k++) {
            const sn = this.nav.outName(nn, k);
            if (sn) { name = sn; break; }
          }
        }
      }
      // standing at (or next to) Prabhanshu Shukla's house shows its name
      const home = this.manifest.landmarks.home;
      if (home && Math.hypot(px - home.x, pz - home.gateZ) < 32) {
        name = 'Shukla Nivas';
        sub = "PRABHANSHU SHUKLA'S HOUSE · CIVIL LINES";
      }
      this.hud.setStreet(name, sub);
      // zone toast on entering a new area
      let area = name;
      for (const z of this.manifest.zones) {
        if (z.k === 'city' || z.k === 'town' || z.k === 'suburb' || z.k === 'neighbourhood' || z.k === 'quarter' || z.k === 'village') {
          if (Math.hypot(px - z.x, pz - z.z) < 2600) { area = z.n; break; }
        }
      }
      if (area !== this.lastArea) {
        if (this.lastArea !== '') this.hud.zoneToast(`Entering ${area}`);
        this.lastArea = area;
      }
    }

    // speedometer
    let kmh = this.player.speed * 3.6;
    let gear = this.player.speed > 0.4 ? 'W' : 'P';
    if (v) {
      kmh = v.kmh;
      if (v.speed < -0.4) gear = 'R';
      else if (kmh < 1) gear = 'N';
      else if (kmh < 24) gear = '1';
      else if (kmh < 46) gear = '2';
      else if (kmh < 74) gear = '3';
      else if (kmh < 110) gear = '4';
      else gear = '5';
    } else if (this.player.speed > 5.4) gear = 'RUN';
    this.hud.setSpeed(kmh, gear, v ? v.spec.name : 'On foot', v ? v.nitro : 0, !!v && v.nitroActive, !!v);
    this.touch.setMode(!!v);

    // floating prompt (key name matches the control: keyboard F or the touch buttons ENTER / EXIT)
    const touchUi = this.touch.isTouchDevice;
    const tap = touchUi ? 'ENTER' : 'F';
    if (v) {
      this.hud.setPrompt(touchUi ? '<b>EXIT</b> Leave vehicle' : '<b>F</b> Exit vehicle');
    } else {
      let near: Vehicle | null = null, bestD = 4.2;
      for (const d of this.drivables) {
        const dd = Math.hypot(d.x - this.player.x, d.z - this.player.z);
        if (dd < bestD) { bestD = dd; near = d; }
      }
      this.hud.setPrompt(near ? `<b>${tap}</b> Drive ${near.spec.name}` : null);
    }

    // mission card
    const def = this.missions.currentDef;
    if (def) {
      const running = this.missions.state === 'running';
      const obj = this.missions.currentObjective;
      this.hud.setMission(def.title, `+₹${this.missions.rewardNow.toLocaleString('en-IN')}`, obj ? obj.label : '—', this.missions.timeLeft, running);
    }

    // minimap
    const policeList: Vehicle[] = [];
    for (const u of this.police.units) if (u.active) policeList.push(u.v);
    const trafficList: Vehicle[] = [];
    for (const c of this.traffic.cars) if (c.active) trafficList.push(c.v);
    const mobj = this.missions.state === 'running' ? this.missions.currentObjective : null;
    this.minimap.draw(this.mgr, {
      px, pz,
      yaw: v ? v.yaw : this.player.yaw,
      gps: this.gps.points,
      mission: mobj ? { x: mobj.x, z: mobj.z } : (this.gpsTarget ? { x: this.gpsTarget.x, z: this.gpsTarget.z } : null),
      police: policeList,
      traffic: trafficList,
      viewRadius: 150,
    }, _now / 1000);
    if (this.worldMap.isOpen) this.worldMap.render(this.mapState());

    // debug overlay
    if (this.debugOn) {
      const info = this.renderer.info.render;
      const q = this.quality.settings;
      const lines = [
        `FPS ${this.quality.fps.toFixed(1)}  frame ${this.quality.frameMs.toFixed(2)} ms  mode ${this.quality.mode}`,
        `draw calls ${info.calls}  triangles ${info.triangles.toLocaleString('en-IN')}  tier ${q.tier}`,
        `chunks ${this.mgr.active.size}/${this.mgr.wantedCount} loaded  queue ${this.mgr.pendingCount}  built ${this.mgr.builtChunks}`,
        `police ${this.police.activeCount}  cars ${trafficList.length}  lights ${this.mgr.props.lightCount}  trees ${this.mgr.props.treeCount}`,
        `lat/lon ${formatLatLon(px, pz)}  x ${px.toFixed(1)} z ${pz.toFixed(1)}`,
        `speed ${kmh.toFixed(0)} km/h  heat ${this.heat.toFixed(2)}  cash ₹${this.cash}  time ${this.dayNight.preset.name}`,
      ];
      this.hud.debug(true, lines.join('\n'));
    }
  }
}

const game = new Game();
// debug handle for the browser console / automated checks
(window as unknown as { __up33?: Game }).__up33 = game;
game.boot().catch((err) => {
  console.error(err);
  const status = document.getElementById('load-status');
  if (status) status.textContent = `Failed to start: ${err instanceof Error ? err.message : String(err)}`;
});
