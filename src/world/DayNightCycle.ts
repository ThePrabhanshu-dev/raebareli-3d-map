/**
 * DayNightCycle.ts
 * Physically based atmospheric sky (Rayleigh + Mie scattering, Preetham style)
 * with volumetric haze, in-sky god rays and a night sky (moon + stars),
 * matching FogExp2, sun + hemisphere lights, a tight player-following shadow
 * camera and PMREM sky reflections for PBR materials.
 */
import * as THREE from 'three';
import type { Materials } from './Textures';

export interface TimePreset {
  name: string;
  /** sun elevation above horizon in degrees */
  sunElev: number;
  /** sun azimuth: 0 = north (-Z), 90 = east (+X), 180 = south, 270 = west */
  sunAzim: number;
  skyTop: number;
  skyHorizon: number;
  cloud: number;
  cloudAmt: number;
  fog: number;
  fogMul: number;
  sunColor: number;
  sunIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  night: number;
  exposure: number;
  sunDisc: number;
  mist: number;
  envIntensity: number;
  /** aerosol load: scales the Mie (haze) scattering term */
  turbidity: number;
  /** multiplier on the wavelength dependent Rayleigh scattering coefficients */
  rayleigh: number;
  /** Mie scattering coefficient (Preetham scale, 0.005 is the classic default) */
  mieCoefficient: number;
  /** Henyey-Greenstein asymmetry parameter of the Mie phase function */
  mieDirectionalG: number;
  /** multiplier on the angular radius of the sun disc */
  sunSize: number;
  /** strength of the in-sky god ray / light shaft approximation */
  godRayStrength: number;
  /** multiplier on the Mie scattering (warm forward scattering near the sun) */
  mieIntensity: number;
}

/** Feature flags that gate the expensive parts of the sky shader. */
export interface SkyQualitySettings {
  /** cascaded shadow maps are used instead of the legacy single shadow camera */
  csm: boolean;
  /** volumetric haze + in-sky god rays (disabled on the Low tier) */
  volumetrics: boolean;
  /** shadow map resolution in pixels */
  shadowSize: number;
  /** high fidelity PBR materials */
  pbrHigh: boolean;
}

export const TIME_PRESETS: TimePreset[] = [
  {
    name: 'Morning Mist', sunElev: 15, sunAzim: 96,
    skyTop: 0x8fa8c8, skyHorizon: 0xf0e4d2, cloud: 0xf5efe6, cloudAmt: 0.5, fog: 0xdcd6c8, fogMul: 1.6,
    sunColor: 0xffe2b8, sunIntensity: 1.75, hemiSky: 0xbccbdb, hemiGround: 0x8b8374, hemiIntensity: 0.85,
    night: 0, exposure: 0.98, sunDisc: 0.85, mist: 1.0, envIntensity: 0.55,
    turbidity: 8.0, rayleigh: 2.2, mieCoefficient: 0.012, mieDirectionalG: 0.76, sunSize: 1.15,
    godRayStrength: 0.35, mieIntensity: 1.0,
  },
  {
    name: 'Noon', sunElev: 68, sunAzim: 168,
    skyTop: 0x1e6bb8, skyHorizon: 0xa8d0f0, cloud: 0xffffff, cloudAmt: 0.4, fog: 0xb8d4ea, fogMul: 0.8,
    sunColor: 0xfff5e4, sunIntensity: 3.0, hemiSky: 0xa9c9ef, hemiGround: 0x918b7c, hemiIntensity: 0.95,
    night: 0, exposure: 1.0, sunDisc: 1.15, mist: 0.15, envIntensity: 0.6,
    turbidity: 2.5, rayleigh: 1.0, mieCoefficient: 0.003, mieDirectionalG: 0.72, sunSize: 0.85,
    godRayStrength: 0.5, mieIntensity: 0.8,
  },
  {
    name: 'Golden Hour', sunElev: 13, sunAzim: 256,
    skyTop: 0x2e4f8a, skyHorizon: 0xff9a5c, cloud: 0xffb87a, cloudAmt: 0.48, fog: 0xe8a86c, fogMul: 1.1,
    sunColor: 0xffae55, sunIntensity: 2.55, hemiSky: 0xffc79a, hemiGround: 0x6e5849, hemiIntensity: 0.78,
    night: 0.06, exposure: 1.03, sunDisc: 1.25, mist: 0.4, envIntensity: 0.55,
    turbidity: 6.0, rayleigh: 1.6, mieCoefficient: 0.008, mieDirectionalG: 0.8, sunSize: 1.25,
    godRayStrength: 1.0, mieIntensity: 1.2,
  },
  {
    name: 'Night', sunElev: 40, sunAzim: 140,
    skyTop: 0x030814, skyHorizon: 0x101a30, cloud: 0x22304e, cloudAmt: 0.28, fog: 0x0a1220, fogMul: 1.0,
    sunColor: 0x9cb4ea, sunIntensity: 0.5, hemiSky: 0x40558a, hemiGround: 0x14161e, hemiIntensity: 0.5,
    night: 1, exposure: 1.18, sunDisc: 0.0, mist: 0.3, envIntensity: 0.32,
    turbidity: 2.0, rayleigh: 1.0, mieCoefficient: 0.003, mieDirectionalG: 0.7, sunSize: 1.0,
    godRayStrength: 0.0, mieIntensity: 0.5,
  },
];

/** Rayleigh scattering coefficients (per metre) for 680 / 550 / 450 nm. */
const BETA_R = [5.8e-6, 13.5e-6, 33.1e-6];
/** Scale height of the troposphere in metres. */
const ATMO_HEIGHT = 8000;
/** Radiometric scale of the sun used by the analytic sky model. */
const SUN_SCALE = 20;
/** Preetham total Mie(turbidity) ~= 3.54e-4 * turbidity (per metre). */
const MIE_SCALE = 3.54e-4;

export class DayNightCycle {
  index = 2;
  readonly presets = TIME_PRESETS;
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly fog: THREE.FogExp2;
  /** current quality feature flags, see configureQuality() */
  quality: SkyQualitySettings = { csm: false, volumetrics: true, shadowSize: 2048, pbrHigh: false };
  private scene: THREE.Scene;
  private renderer: THREE.WebGLRenderer;
  private skyMat: THREE.ShaderMaterial;
  private skyMesh: THREE.Mesh;
  private envScene = new THREE.Scene();
  private envSky: THREE.Mesh;
  private pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private water: THREE.ShaderMaterial;
  private detail: THREE.MeshStandardMaterial;
  private sunDir = new THREE.Vector3(0, 1, 0);
  private moonDir = new THREE.Vector3(0, 1, 0);
  private shadowHalf = 95;
  private shadowMapSize = 2048;
  private shadowsEnabled = true;
  private envDirty = true;
  private tmpColor = new THREE.Color();
  private elapsed = 0;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, mats: Materials) {
    this.scene = scene;
    this.renderer = renderer;
    this.water = mats.water;
    this.detail = mats.detail;
    this.fog = new THREE.FogExp2(0xefb27c, 0.00085);
    scene.fog = this.fog;

    // ---- sky dome ----
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      defines: { VOLUMETRICS: '1' },
      uniforms: {
        uTop: { value: new THREE.Color(0x3a5f9a) },
        uHorizon: { value: new THREE.Color(0xffb16a) },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(0xffae55) },
        uCloudColor: { value: new THREE.Color(0xffc48f) },
        uCloudAmt: { value: 0.5 },
        uNight: { value: 0 },
        uTime: { value: 0 },
        uSunDisc: { value: 1.2 },
        uMist: { value: 0.4 },
        // ---- scattering parameters ----
        uTurbidity: { value: 3 },
        uRayleigh: { value: 1 },
        uMieCoefficient: { value: 0.005 },
        uMieDirectionalG: { value: 0.8 },
        uMieIntensity: { value: 1 },
        uSunSize: { value: 1 },
        uSunLight: { value: 1.35 },
        uGodRayStrength: { value: 0.5 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform vec3 uTop, uHorizon, uSunDir, uMoonDir, uSunColor, uCloudColor;
        uniform float uCloudAmt, uNight, uTime, uSunDisc, uMist;
        uniform float uTurbidity, uRayleigh, uMieCoefficient, uMieDirectionalG, uMieIntensity;
        uniform float uSunSize, uSunLight, uGodRayStrength;
        varying vec3 vDir;

        const float PI = 3.141592653589793;
        // Rayleigh scattering coefficients for 680 / 550 / 450 nm
        const vec3 BETA_R = vec3(5.8e-6, 13.5e-6, 33.1e-6);
        // scale height of the troposphere in metres
        const float H = 8000.0;
        // radiometric scale of the sun in the analytic model
        const float SUN_SCALE = 20.0;
        // Preetham total Mie(turbidity) = 3.54e-4 * turbidity (per metre)
        const float MIE_SCALE = 3.54e-4;
        const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        // Rayleigh phase function
        float phaseR(float c) {
          return 3.0 / (16.0 * PI) * (1.0 + c * c);
        }

        // Henyey-Greenstein phase function for the Mie (aerosol) term
        float phaseM(float c, float g) {
          float g2 = g * g;
          float d = max(1.0 + g2 - 2.0 * g * c, 1e-4);
          return (1.0 - g2) / (4.0 * PI * d * sqrt(d));
        }

        void main() {
          vec3 d = normalize(vDir);
          vec3 s = normalize(uSunDir);
          vec3 m = normalize(uMoonDir);
          float h = d.y;
          float dayVis = 1.0 - uNight;

          // ---- cheap gradient sky (night sky and low quality fallback) ----
          float t = pow(clamp(h, 0.0, 1.0), 0.46);
          vec3 grad = mix(uHorizon, uTop, t);
          if (h < 0.0) grad = mix(uHorizon, uHorizon * 0.55, clamp(-h * 5.0, 0.0, 1.0));
          grad += uHorizon * 0.22 * exp(-abs(h) * 9.0) * uMist;

          float cosT = dot(d, s);
          float sd = max(cosT, 0.0);
          vec3 col = grad;

        #if VOLUMETRICS
          if (uNight < 0.5) {
            // ---- scattering coefficients ----
            vec3 betaR = BETA_R * uRayleigh;
            float mieAmt = MIE_SCALE * uTurbidity * uMieCoefficient * uMieIntensity;
            vec3 betaM = vec3(mieAmt);
            vec3 ext = betaR + betaM;

            // sun transmittance along the sun path (air mass approximation)
            float sunAM = 1.0 / (max(s.y, 0.0) + 0.10);
            vec3 sunE = uSunColor * (SUN_SCALE * uSunLight) * exp(-ext * H * sunAM);

            // air mass of the view ray
            float amView = 1.0 / (max(h, 0.0) + 0.12);
            vec3 tauView = ext * H * amView;

            // single scattering: in-scattered light along the view ray
            vec3 betaS = betaR * phaseR(cosT) + betaM * phaseM(cosT, uMieDirectionalG);
            vec3 inScat = sunE * (betaS / max(ext, vec3(1e-9))) * (1.0 - exp(-tauView));
            inScat = min(inScat, vec3(30.0));

            // keep the identity colour of the preset
            float lum = max(dot(uTop, LUMA), 1e-3);
            vec3 tint = clamp(uTop / lum, vec3(0.0), vec3(2.0));
            inScat *= mix(vec3(1.0), tint, 0.15);
            col = mix(grad, inScat, 0.55);

            // heavy haze / mist washes the sky towards the horizon colour
            float mistF = clamp(uMist * exp(-max(h, 0.0) * 3.2), 0.0, 0.9);
            vec3 mistCol = mix(uHorizon, vec3(1.0), 0.45);
            float ml = dot(col, LUMA);
            col = mix(col, mistCol * (0.45 + 0.9 * ml), mistF * 0.8);

            // horizon haze band
            col += uHorizon * 0.18 * exp(-abs(h) * 6.0) * (0.45 + 0.55 * uMist);

            // below the horizon the dome fades into the ground haze
            if (h < 0.0) col = mix(col, uHorizon * 0.5, clamp(-h * 4.0, 0.0, 1.0));

            // ---- sun disc with a soft limb ----
            float sunR = max(0.0047 * uSunSize, 1e-4);
            // chord length between the view and the sun direction (stable for small angles)
            float ang = length(d - s);
            float disc = 1.0 - smoothstep(sunR * 0.7, sunR * 1.3, ang);
            float limb = sqrt(max(1.0 - pow(clamp(ang / sunR, 0.0, 1.0), 2.0), 0.0));
            col += uSunColor * disc * (0.45 + 0.55 * limb) * 40.0 * uSunDisc * smoothstep(-0.02, 0.02, s.y);

            // ---- in-sky god rays: radial glow modulated by drifting noise ----
            float glow = pow(sd, 6.0) * 0.35 + pow(sd, 48.0) * 0.6;
            if (uGodRayStrength > 0.001) {
              vec3 up = abs(s.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
              vec3 sx = normalize(cross(up, s));
              vec3 sy = cross(s, sx);
              float ang2 = atan(dot(d, sy), dot(d, sx));
              float el2 = dot(d, s);
              float n = vnoise(vec2(cos(ang2), sin(ang2)) * 2.5 + vec2(el2 * 2.0, -uTime * 0.04));
              float shaft = mix(0.35, 1.35, n);
              col += uSunColor * glow * shaft * uGodRayStrength * dayVis;
            }
          }
        #else
          // cheap path: gradient sky with a soft sun glow
          col += uSunColor * (pow(sd, 1400.0) * uSunDisc * 7.0 + pow(sd, 40.0) * 0.38 + pow(sd, 6.0) * 0.12) * dayVis;
          col += uSunColor * pow(sd, 24.0) * 0.25 * uSunDisc * dayVis;
        #endif

          // ---- moon + glow ----
          float md = max(dot(d, m), 0.0);
          float moonDisc = smoothstep(0.99925, 0.99955, md);
          col = mix(col, vec3(0.88, 0.92, 1.0), moonDisc * uNight * 0.95);
          col += vec3(0.42, 0.52, 0.85) * pow(md, 220.0) * 0.7 * uNight + vec3(0.16, 0.24, 0.5) * pow(md, 14.0) * 0.3 * uNight;

          // ---- stars ----
          if (uNight > 0.01 && h > 0.0) {
            vec2 sp = d.xz / (d.y + 0.4) * 46.0;
            vec2 cell = floor(sp);
            vec2 f = fract(sp) - 0.5;
            float rnd = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
            vec2 off = (vec2(fract(rnd * 17.3), fract(rnd * 31.7)) - 0.5) * 0.55;
            float star = smoothstep(0.11, 0.0, length(f - off)) * step(0.82, rnd);
            float tw = 0.6 + 0.4 * sin(uTime * (1.6 + rnd * 3.5) + rnd * 40.0);
            col += vec3(0.88, 0.93, 1.0) * star * tw * uNight * smoothstep(0.03, 0.22, h) * 1.3;
          }

          // ---- soft cloud band near the horizon ----
          float cl = sin(d.x * 3.4 + uTime * 0.012) * sin(d.z * 2.9 - 0.6) + sin((d.x + d.z) * 5.7 + uTime * 0.008) * 0.42;
          cl = smoothstep(0.34, 0.95, cl + 0.36) * smoothstep(0.0, 0.07, h) * (1.0 - smoothstep(0.2, 0.52, h));
          col = mix(col, uCloudColor * (0.55 + 0.45 * dayVis), cl * uCloudAmt);

          gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(5200, 32, 20), this.skyMat);
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -10;
    this.skyMesh.name = 'sky-dome';
    scene.add(this.skyMesh);

    // env scene shares the same shader material (no tone mapping needed for PMREM)
    this.envSky = new THREE.Mesh(new THREE.SphereGeometry(40, 24, 16), this.skyMat);
    this.envScene.add(this.envSky);

    // ---- lights ----
    this.sun = new THREE.DirectionalLight(0xffae55, 2.5);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 460;
    this.sun.shadow.camera.left = -95;
    this.sun.shadow.camera.right = 95;
    this.sun.shadow.camera.top = 95;
    this.sun.shadow.camera.bottom = -95;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.55;
    scene.add(this.sun);
    scene.add(this.sun.target);
    this.hemi = new THREE.HemisphereLight(0xffc79a, 0x6e5849, 0.78);
    scene.add(this.hemi);

    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.applyPreset();
  }

  get preset(): TimePreset {
    return this.presets[this.index];
  }
  get isNight(): boolean {
    return this.preset.night > 0.5;
  }
  get nightMix(): number {
    return this.preset.night;
  }
  /** World space direction from the origin towards the active light (moon at night). */
  get sunDirection(): THREE.Vector3 {
    return this.preset.night > 0.5 ? this.moonDir : this.sunDir;
  }
  /** Live colour of the directional light. */
  get sunColor(): THREE.Color {
    return this.sun.color;
  }
  /** Live intensity of the directional light. */
  get sunIntensity(): number {
    return this.sun.intensity;
  }

  setPreset(i: number): void {
    this.index = ((i % this.presets.length) + this.presets.length) % this.presets.length;
    this.applyPreset();
  }
  cycle(): TimePreset {
    this.setPreset(this.index + 1);
    return this.preset;
  }

  /** Apply the quality feature flags; volumetrics off disables the god ray work. */
  configureQuality(settings: { csm?: boolean; volumetrics?: boolean; shadowSize?: number; pbrHigh?: boolean }): void {
    if (settings.csm !== undefined) this.quality.csm = settings.csm;
    if (settings.pbrHigh !== undefined) this.quality.pbrHigh = settings.pbrHigh;
    if (settings.volumetrics !== undefined) this.setVolumetricsEnabled(settings.volumetrics);
    if (settings.shadowSize !== undefined && settings.shadowSize > 0) {
      this.quality.shadowSize = settings.shadowSize;
      this.configureShadow(this.shadowsEnabled, settings.shadowSize, this.shadowHalf);
    }
  }

  /** Toggle the volumetric haze / god ray term of the sky shader. */
  setVolumetricsEnabled(on: boolean): void {
    this.quality.volumetrics = on;
    this.skyMat.defines.VOLUMETRICS = on ? '1' : '0';
    this.skyMat.needsUpdate = true;
    this.skyMat.uniforms.uGodRayStrength.value = on ? this.preset.godRayStrength : 0;
    this.envDirty = true;
  }

  private applyPreset(): void {
    const p = this.preset;
    const el = THREE.MathUtils.degToRad(p.sunElev), az = THREE.MathUtils.degToRad(p.sunAzim);
    this.sunDir.set(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)).normalize();
    // the moon rides roughly opposite the daytime sun
    const mEl = THREE.MathUtils.degToRad(38), mAz = THREE.MathUtils.degToRad(140);
    this.moonDir.set(Math.cos(mEl) * Math.sin(mAz), Math.sin(mEl), -Math.cos(mEl) * Math.cos(mAz)).normalize();

    const u = this.skyMat.uniforms;
    (u.uTop.value as THREE.Color).set(p.skyTop);
    (u.uHorizon.value as THREE.Color).set(p.skyHorizon);
    (u.uCloudColor.value as THREE.Color).set(p.cloud);
    u.uCloudAmt.value = p.cloudAmt;
    (u.uSunColor.value as THREE.Color).set(p.sunColor);
    (u.uSunDir.value as THREE.Vector3).copy(this.sunDirection);
    (u.uMoonDir.value as THREE.Vector3).copy(this.moonDir);
    u.uNight.value = p.night;
    u.uSunDisc.value = p.sunDisc;
    u.uMist.value = p.mist;
    u.uTurbidity.value = p.turbidity;
    u.uRayleigh.value = p.rayleigh;
    u.uMieCoefficient.value = p.mieCoefficient;
    u.uMieDirectionalG.value = p.mieDirectionalG;
    u.uMieIntensity.value = p.mieIntensity;
    u.uSunSize.value = p.sunSize;
    u.uSunLight.value = p.sunIntensity * 0.45;
    u.uGodRayStrength.value = this.quality.volumetrics ? p.godRayStrength : 0;

    this.fog.color.set(p.fog);
    this.sun.color.set(p.sunColor);
    this.sun.intensity = p.sunIntensity;
    // aerial perspective: blend the computed horizon colour into the scene fog
    this.fog.color.lerp(this.horizonScatterColor(), 0.35);
    this.hemi.color.set(p.hemiSky);
    this.hemi.groundColor.set(p.hemiGround);
    this.hemi.intensity = p.hemiIntensity;
    this.renderer.toneMappingExposure = p.exposure;

    // water shader mirrors the sky
    const wu = this.water.uniforms;
    (wu.uSky.value as THREE.Color).set(p.skyHorizon).lerp(this.tmpColor.set(p.skyTop), 0.35);
    (wu.uSunDir.value as THREE.Vector3).copy(this.sunDirection);
    (wu.uSunColor.value as THREE.Color).set(p.sunColor);
    (wu.uNight.value as number) = p.night;
    (wu.uFogColor.value as THREE.Color).set(p.fog);

    // emissive windows / signs at night
    this.detail.emissiveIntensity = p.night > 0.5 ? 1.15 : p.night > 0.2 ? 0.25 : 0.0;

    this.scene.environmentIntensity = p.envIntensity;
    this.envDirty = true;
  }

  /**
   * CPU side approximation of the sky colour near the horizon in the sun
   * azimuth, used to tint the scene fog (aerial perspective).
   */
  private horizonScatterColor(): THREE.Color {
    const p = this.preset;
    const out = new THREE.Color();
    if (p.night > 0.5) return out.set(p.fog);
    const s = this.sunDir;
    const betaR = BETA_R.map((b) => b * p.rayleigh);
    const mie = MIE_SCALE * p.turbidity * p.mieCoefficient * p.mieIntensity;
    const betaM = [mie, mie, mie];
    const ext = betaR.map((b, i) => b + betaM[i]);
    // view direction ~20 degrees above the horizon, towards the sun azimuth
    const ce = Math.cos(0.35), se = Math.sin(0.35);
    const vx = s.x * ce, vy = se, vz = s.z * ce;
    const vl = Math.hypot(vx, vy, vz);
    const cosT = (vx * s.x + vy * s.y + vz * s.z) / vl;
    const phaseR = (3 / (16 * Math.PI)) * (1 + cosT * cosT);
    const g = p.mieDirectionalG, g2 = g * g;
    const dd = Math.max(1 + g2 - 2 * g * cosT, 1e-4);
    const phaseM = (1 - g2) / (4 * Math.PI * dd * Math.sqrt(dd));
    const sunAM = 1 / (Math.max(s.y, 0) + 0.1);
    const amView = 1 / (Math.max(se, 0) + 0.12);
    const scale = SUN_SCALE * p.sunIntensity * 0.45;
    const sun = this.sun.color;
    const rgb = [sun.r, sun.g, sun.b];
    const res: number[] = [];
    for (let i = 0; i < 3; i++) {
      const e = rgb[i] * scale * Math.exp(-ext[i] * ATMO_HEIGHT * sunAM);
      const betaS = betaR[i] * phaseR + betaM[i] * phaseM;
      const l = e * (betaS / Math.max(ext[i], 1e-9)) * (1 - Math.exp(-ext[i] * ATMO_HEIGHT * amView));
      res.push(Math.min(Math.max(l, 0), 1));
    }
    return out.setRGB(res[0], res[1], res[2], THREE.LinearSRGBColorSpace);
  }

  /** Call whenever shadows/window changed. */
  configureShadow(enabled: boolean, mapSize: number, halfExtent: number): void {
    this.shadowsEnabled = enabled;
    this.sun.castShadow = enabled;
    if (mapSize !== this.shadowMapSize) {
      this.shadowMapSize = mapSize;
      if (enabled && mapSize > 0) {
        this.sun.shadow.mapSize.set(mapSize, mapSize);
        if (this.sun.shadow.map) {
          this.sun.shadow.map.dispose();
          this.sun.shadow.map = null;
        }
      }
    }
    if (halfExtent !== this.shadowHalf) {
      this.shadowHalf = halfExtent;
      const c = this.sun.shadow.camera;
      c.left = -halfExtent; c.right = halfExtent; c.top = halfExtent; c.bottom = -halfExtent;
      c.updateProjectionMatrix();
    }
  }

  /** Per-frame update: camera position, player position, base fog density. */
  update(dt: number, camX: number, camY: number, camZ: number, px: number, pz: number, baseFogDensity: number): void {
    this.elapsed += dt;
    const p = this.preset;
    this.skyMesh.position.set(camX, camY - 40, camZ);
    this.skyMat.uniforms.uTime.value = this.elapsed;
    this.water.uniforms.uTime.value = this.elapsed;
    // snap the sun (and its shadow frustum) to a small texel grid around the player
    const snap = 4;
    const sx = Math.round(px / snap) * snap, sz = Math.round(pz / snap) * snap;
    const dir = this.sunDirection;
    this.sun.target.position.set(sx, 0, sz);
    this.sun.position.set(sx + dir.x * 210, Math.max(30, dir.y * 210), sz + dir.z * 210);
    this.sun.target.updateMatrixWorld();
    const fogD = baseFogDensity * p.fogMul;
    this.fog.density = fogD;
    (this.water.uniforms.uFogDensity.value as number) = fogD;
    (this.water.uniforms.uFogColor.value as THREE.Color).copy(this.fog.color);

    if (this.envDirty) {
      this.envDirty = false;
      this.regenerateEnvironment();
    }
  }

  private regenerateEnvironment(): void {
    const old = this.envRT;
    this.envRT = this.pmrem.fromScene(this.envScene, 0.03, 0.1, 200);
    this.scene.environment = this.envRT.texture;
    if (old) old.dispose();
  }

  dispose(): void {
    if (this.envRT) this.envRT.dispose();
    this.pmrem.dispose();
    this.skyMesh.geometry.dispose();
    this.envSky.geometry.dispose();
    this.skyMat.dispose();
  }
}
