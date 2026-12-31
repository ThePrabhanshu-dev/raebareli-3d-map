/**
 * QualityScaler.ts
 * Auto / High / Medium / Low graphics presets. In Auto mode it lowers the tier
 * when the smoothed FPS stays below 50 and raises it again (with hysteresis)
 * after a long stretch above 58 FPS.
 */
export type QualityTier = 'High' | 'Medium' | 'Low';
export type QualityMode = 'Auto' | QualityTier;

export interface QualitySettings {
  tier: QualityTier;
  /** active window of chunks around the player: 5x5 High, 3x3 Medium, 2x2 Low */
  windowRadius: number;
  pixelRatio: number;
  shadows: boolean;
  shadowSize: number;
  fogDensity: number;
  /** draw distance for entity systems (pedestrians, traffic) in meters */
  entityRange: number;
  antialias: boolean;

  // ---- realism feature gates -------------------------------------------------
  /** cascaded shadow maps instead of a single player-following shadow camera */
  csm: boolean;
  /** number of shadow cascades (1 = plain, 3 = typical, 4 = crisp near field) */
  csmCascades: number;
  /** screen-space ambient occlusion / contact shadows in the post pipeline */
  ao: boolean;
  /** HDR bloom (headlights, lightbars, street lamps) */
  bloom: boolean;
  /** screen-space / planar reflections on water and wet dusk roads */
  reflections: boolean;
  /** velocity based motion blur (only used while nitro is active) */
  motionBlur: boolean;
  /** high fidelity PBR detail: normal/roughness/AO maps, clearcoat vehicles */
  pbrHigh: boolean;
  /** physical ragdoll knockdowns instead of the cheap tilt animation */
  ragdolls: boolean;
  /** maximum simultaneously simulated pedestrians around the player */
  maxActivePedestrians: number;
  /** pedestrians beyond this radius stop animating / thinking */
  pedActiveRadius: number;
  /** pedestrians beyond this radius are recycled */
  pedDespawnRadius: number;
  /** 4-wheel raycast suspension + Pacejka tyre model */
  vehicleSuspension: boolean;
  /** volumetric haze / god rays in the sky shader */
  volumetrics: boolean;
}

const SETTINGS: Record<QualityTier, Omit<QualitySettings, 'tier' | 'pixelRatio' | 'antialias'>> = {
  High: {
    windowRadius: 2, shadows: true, shadowSize: 2048, fogDensity: 0.00085, entityRange: 420,
    csm: true, csmCascades: 4, ao: true, bloom: true, reflections: true, motionBlur: true,
    pbrHigh: true, ragdolls: true, maxActivePedestrians: 48, pedActiveRadius: 120, pedDespawnRadius: 210,
    vehicleSuspension: true, volumetrics: true,
  },
  Medium: {
    windowRadius: 1, shadows: true, shadowSize: 1024, fogDensity: 0.0013, entityRange: 300,
    csm: true, csmCascades: 3, ao: false, bloom: true, reflections: false, motionBlur: true,
    pbrHigh: true, ragdolls: false, maxActivePedestrians: 26, pedActiveRadius: 80, pedDespawnRadius: 150,
    vehicleSuspension: true, volumetrics: true,
  },
  Low: {
    windowRadius: 0, shadows: false, shadowSize: 0, fogDensity: 0.0021, entityRange: 200,
    csm: false, csmCascades: 1, ao: false, bloom: false, reflections: false, motionBlur: false,
    pbrHigh: false, ragdolls: false, maxActivePedestrians: 12, pedActiveRadius: 50, pedDespawnRadius: 95,
    vehicleSuspension: false, volumetrics: false,
  },
};

export class QualityScaler {
  mode: QualityMode = 'Auto';
  tier: QualityTier;
  fps = 60;
  /** rolling history for the debug overlay */
  frameMs = 16.7;
  private lowTime = 0;
  private highTime = 0;
  private lastTierChange = 0;
  readonly isMobile: boolean;

  constructor() {
    this.isMobile =
      typeof matchMedia === 'function' && (matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent));
    // Start tentatively: mobile devices start at Medium, desktops at High.
    this.tier = this.isMobile ? 'Medium' : 'High';
  }

  get settings(): QualitySettings {
    const base = SETTINGS[this.tier];
    const dpr = typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1;
    return {
      tier: this.tier,
      ...base,
      pixelRatio: Math.min(dpr, this.tier === 'High' ? 1.75 : this.tier === 'Medium' ? 1.25 : 1),
      antialias: this.tier !== 'Low',
    };
  }

  setMode(mode: QualityMode): void {
    this.mode = mode;
    this.lowTime = 0;
    this.highTime = 0;
    if (mode !== 'Auto' && mode !== this.tier) {
      this.tier = mode;
      this.lastTierChange = performance.now();
    }
  }

  /** Call once per frame with the raw frame delta (seconds). Returns true when the tier changed. */
  update(dt: number, now: number): boolean {
    const inst = dt > 1e-4 ? 1 / dt : 60;
    this.fps += (Math.min(inst, 240) - this.fps) * Math.min(1, dt * 2.5);
    this.frameMs += (dt * 1000 - this.frameMs) * 0.08;
    if (this.mode !== 'Auto') return false;
    if (now - this.lastTierChange < 4000) return false;

    if (this.fps < 50) {
      this.lowTime += dt;
      this.highTime = 0;
    } else if (this.fps > 58) {
      this.highTime += dt;
      this.lowTime = Math.max(0, this.lowTime - dt);
    } else {
      this.lowTime = Math.max(0, this.lowTime - dt * 0.5);
    }

    if (this.lowTime > 2.2) {
      this.lowTime = 0;
      if (this.tier === 'High') {
        this.tier = 'Medium';
        this.lastTierChange = now;
        return true;
      }
      if (this.tier === 'Medium') {
        this.tier = 'Low';
        this.lastTierChange = now;
        return true;
      }
      this.lastTierChange = now;
    }
    if (this.highTime > 14 && this.tier !== 'High') {
      this.highTime = 0;
      this.tier = this.tier === 'Low' ? 'Medium' : 'High';
      this.lastTierChange = now;
      return true;
    }
    return false;
  }
}
