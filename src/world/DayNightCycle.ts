/**
 * DayNightCycle.ts
 * Dynamic sky dome shader (Morning Mist / Noon / Golden Hour / Night with moon,
 * stars and clouds), matching FogExp2, sun + hemisphere lights, a tight
 * player-following shadow camera and PMREM sky reflections for PBR materials.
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
}

export const TIME_PRESETS: TimePreset[] = [
  {
    name: 'Morning Mist', sunElev: 15, sunAzim: 96,
    skyTop: 0x7f9cbc, skyHorizon: 0xeadfce, cloud: 0xf2ece2, cloudAmt: 0.55, fog: 0xd8d2c6, fogMul: 1.7,
    sunColor: 0xffe2b8, sunIntensity: 1.75, hemiSky: 0xbccbdb, hemiGround: 0x8b8374, hemiIntensity: 0.85,
    night: 0, exposure: 0.98, sunDisc: 0.85, mist: 1.0, envIntensity: 0.55,
  },
  {
    name: 'Noon', sunElev: 68, sunAzim: 168,
    skyTop: 0x2c74c9, skyHorizon: 0xb9d8f2, cloud: 0xffffff, cloudAmt: 0.42, fog: 0xc4dcf1, fogMul: 0.85,
    sunColor: 0xfff5e4, sunIntensity: 3.0, hemiSky: 0xa9c9ef, hemiGround: 0x918b7c, hemiIntensity: 0.95,
    night: 0, exposure: 1.0, sunDisc: 1.15, mist: 0.15, envIntensity: 0.6,
  },
  {
    name: 'Golden Hour', sunElev: 13, sunAzim: 256,
    skyTop: 0x3a5f9a, skyHorizon: 0xffb16a, cloud: 0xffc48f, cloudAmt: 0.5, fog: 0xefb27c, fogMul: 1.15,
    sunColor: 0xffae55, sunIntensity: 2.55, hemiSky: 0xffc79a, hemiGround: 0x6e5849, hemiIntensity: 0.78,
    night: 0.06, exposure: 1.03, sunDisc: 1.25, mist: 0.4, envIntensity: 0.55,
  },
  {
    name: 'Night', sunElev: 40, sunAzim: 140,
    skyTop: 0x050a18, skyHorizon: 0x15233e, cloud: 0x2a3a5c, cloudAmt: 0.3, fog: 0x0d1628, fogMul: 1.0,
    sunColor: 0x9cb4ea, sunIntensity: 0.5, hemiSky: 0x40558a, hemiGround: 0x14161e, hemiIntensity: 0.5,
    night: 1, exposure: 1.18, sunDisc: 0.0, mist: 0.3, envIntensity: 0.32,
  },
];

export class DayNightCycle {
  index = 2;
  readonly presets = TIME_PRESETS;
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  readonly fog: THREE.FogExp2;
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
        varying vec3 vDir;

        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          float t = pow(clamp(h, 0.0, 1.0), 0.46);
          vec3 col = mix(uHorizon, uTop, t);
          if (h < 0.0) col = mix(uHorizon, uHorizon * 0.5, clamp(-h * 5.0, 0.0, 1.0));
          // horizon haze
          col += uHorizon * 0.22 * exp(-abs(h) * 9.0) * uMist;

          // sun disc + glow
          float sd = max(dot(d, normalize(uSunDir)), 0.0);
          float dayVis = 1.0 - uNight;
          col += uSunColor * (pow(sd, 1400.0) * uSunDisc * 7.0 + pow(sd, 40.0) * 0.38 + pow(sd, 6.0) * 0.12) * dayVis;

          // moon + glow
          float md = max(dot(d, normalize(uMoonDir)), 0.0);
          float moonDisc = smoothstep(0.99925, 0.99955, md);
          col = mix(col, vec3(0.88, 0.92, 1.0), moonDisc * uNight * 0.95);
          col += vec3(0.42, 0.52, 0.85) * pow(md, 220.0) * 0.7 * uNight + vec3(0.16, 0.24, 0.5) * pow(md, 14.0) * 0.3 * uNight;

          // stars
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

          // soft cloud band near the horizon
          float cl = sin(d.x * 3.4 + uTime * 0.012) * sin(d.z * 2.9 - 0.6) + sin((d.x + d.z) * 5.7 + uTime * 0.008) * 0.42;
          cl = smoothstep(0.34, 0.95, cl + 0.36) * smoothstep(0.0, 0.07, h) * (1.0 - smoothstep(0.2, 0.52, h));
          col = mix(col, uCloudColor, cl * uCloudAmt);

          gl_FragColor = vec4(col, 1.0);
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

  setPreset(i: number): void {
    this.index = ((i % this.presets.length) + this.presets.length) % this.presets.length;
    this.applyPreset();
  }
  cycle(): TimePreset {
    this.setPreset(this.index + 1);
    return this.preset;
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
    (u.uSunDir.value as THREE.Vector3).copy(p.night > 0.5 ? this.moonDir : this.sunDir);
    (u.uMoonDir.value as THREE.Vector3).copy(this.moonDir);
    u.uNight.value = p.night;
    u.uSunDisc.value = p.sunDisc;
    u.uMist.value = p.mist;

    this.fog.color.set(p.fog);
    this.sun.color.set(p.sunColor);
    this.sun.intensity = p.sunIntensity;
    this.hemi.color.set(p.hemiSky);
    this.hemi.groundColor.set(p.hemiGround);
    this.hemi.intensity = p.hemiIntensity;
    this.renderer.toneMappingExposure = p.exposure;

    // water shader mirrors the sky
    const wu = this.water.uniforms;
    (wu.uSky.value as THREE.Color).set(p.skyHorizon).lerp(this.tmpColor.set(p.skyTop), 0.35);
    (wu.uSunDir.value as THREE.Vector3).copy(p.night > 0.5 ? this.moonDir : this.sunDir);
    (wu.uSunColor.value as THREE.Color).set(p.sunColor);
    (wu.uNight.value as number) = p.night;
    (wu.uFogColor.value as THREE.Color).set(p.fog);

    // emissive windows / signs at night
    this.detail.emissiveIntensity = p.night > 0.5 ? 1.15 : p.night > 0.2 ? 0.25 : 0.0;

    this.scene.environmentIntensity = p.envIntensity;
    this.envDirty = true;
  }

  /** Call whenever shadows/window changed. */
  configureShadow(enabled: boolean, mapSize: number, halfExtent: number): void {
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
    const dir = p.night > 0.5 ? this.moonDir : this.sunDir;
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
