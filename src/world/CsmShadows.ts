/**
 * CsmShadows.ts
 * Cascaded Shadow Maps for the open world.
 *
 * The renderer supports one shadow map per directional light, so a single
 * player-following shadow camera has to compromise between razor sharp near
 * shadows and shimmering distant ones. CSM splits the view frustum into
 * several cascades, each with its own shadow map and therefore its own texel
 * density: crisp in the near field, smooth and stable in the far field.
 *
 * Why this file does not simply use `three/examples/jsm/csm/CSM.js`
 * ---------------------------------------------------------------
 * That addon patches `ShaderChunk.lights_fragment_begin` globally *and*
 * expects every lit material to opt in through `csm.setupMaterial(material)`.
 * This project creates materials all over the place (per chunk, per vehicle,
 * per pedestrian, per landmark) so opting in per material is fragile: one
 * forgotten material silently loses its shadows, or worse, gets lit twice.
 *
 * Instead we patch the two light chunks exactly once and hand the three extra
 * uniforms to *every* material through `Material.prototype.onBeforeCompile`.
 * The patched fragment chunk resolves the cascade from the fragment depth and
 * applies only that cascade's shadow map, so every material in the game -
 * past, present or future - behaves identically and needs no opt-in.
 */
import * as THREE from 'three';
import { CSM } from 'three/examples/jsm/csm/CSM.js';

/** Hard limit of the `uCsmCascades` uniform array; the High tier uses 4. */
const MAX_CASCADES = 4;

/**
 * The untouched three.js light chunks. Captured at module load, before any
 * CSM instance exists, so the patch can always be rebuilt from the original
 * source (the CSM addon overwrites the chunks when it is constructed).
 */
const ORIG_LIGHTS_PARS = THREE.ShaderChunk.lights_pars_begin;
const ORIG_LIGHTS_FRAG = THREE.ShaderChunk.lights_fragment_begin;

/** The pristine three.js material hook, captured before we patch it. */
const ORIG_ON_BEFORE_COMPILE = THREE.Material.prototype.onBeforeCompile;

/**
 * Uniform objects shared by every material in the game. Because they are
 * shared by reference the cascade ranges only have to be written once per
 * frame instead of once per material.
 */
const CSM_UNIFORMS = {
  cascades: {
    value: [
      new THREE.Vector2(0, 1000),
      new THREE.Vector2(0, 1000),
      new THREE.Vector2(0, 1000),
      new THREE.Vector2(0, 1000),
    ],
  },
  near: { value: 0.25 },
  far: { value: 7000 },
};

/**
 * The directional light block of `lights_fragment_begin`, rewritten so that
 * only the cascade matching the fragment depth contributes light and shadow.
 */
const DIR_LIGHT_BLOCK = `#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )

	DirectionalLight directionalLight;
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	DirectionalLightShadow directionalLightShadow;
	#endif

	float csmDepth = ( vViewPosition.z ) / max( uCsmShadowFar - uCsmCameraNear, 0.0001 );

	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {

		directionalLight = directionalLights[ i ];

		getDirectionalLightInfo( directionalLight, directLight );

		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS ) && ( UNROLLED_LOOP_INDEX < ${MAX_CASCADES} )

			vec2 csmCascade = uCsmCascades[ UNROLLED_LOOP_INDEX ];

			if ( csmDepth >= csmCascade.x && csmDepth < csmCascade.y ) {

				directionalLightShadow = directionalLightShadows[ i ];
				directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;

				RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

			}

		#else

			RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

		#endif

	}
	#pragma unroll_loop_end

#endif

`;

/** Replaces the directional light block of the original chunk with our own. */
function buildFragmentChunk(): string {
  const startMarker = '#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )';
  const endMarker = '#if ( NUM_RECT_AREA_LIGHTS > 0 ) && defined( RE_Direct )';
  const start = ORIG_LIGHTS_FRAG.indexOf(startMarker);
  const end = ORIG_LIGHTS_FRAG.indexOf(endMarker, start);
  if (start < 0 || end < 0) {
    // three.js changed the chunk layout - fall back to the untouched chunk so
    // the game keeps working, just without cascade selection.
    return ORIG_LIGHTS_FRAG;
  }
  return ORIG_LIGHTS_FRAG.slice(0, start) + DIR_LIGHT_BLOCK + ORIG_LIGHTS_FRAG.slice(end);
}

/** Installs the patched chunks and the shared uniform injection. */
function installPatch(): void {
  THREE.ShaderChunk.lights_pars_begin =
    `uniform vec2 uCsmCascades[ ${MAX_CASCADES} ];\n` +
    `uniform float uCsmCameraNear;\n` +
    `uniform float uCsmShadowFar;\n` +
    ORIG_LIGHTS_PARS;
  THREE.ShaderChunk.lights_fragment_begin = buildFragmentChunk();

  const original = ORIG_ON_BEFORE_COMPILE;
  THREE.Material.prototype.onBeforeCompile = function (
    this: THREE.Material,
    shader: { uniforms: Record<string, THREE.IUniform> },
    renderer: THREE.WebGLRenderer,
  ): void {
    original.call(this, shader as never, renderer);
    shader.uniforms.uCsmCascades = CSM_UNIFORMS.cascades as THREE.IUniform;
    shader.uniforms.uCsmCameraNear = CSM_UNIFORMS.near as THREE.IUniform;
    shader.uniforms.uCsmShadowFar = CSM_UNIFORMS.far as THREE.IUniform;
  };
}

installPatch();

export interface CsmSettings {
  /** CSM is only used when this is true and shadows are enabled at all. */
  enabled: boolean;
  /** number of cascades (1 = plain, 3 = typical, 4 = crisp near field) */
  cascades: number;
  /** resolution of a single cascade shadow map */
  shadowSize: number;
  /** distance in meters covered by the last cascade */
  maxFar: number;
}

const DEFAULT_SETTINGS: CsmSettings = {
  enabled: false,
  cascades: 3,
  shadowSize: 2048,
  maxFar: 280,
};

export class CsmShadows {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private csm: CSM | null = null;
  private settings: CsmSettings = { ...DEFAULT_SETTINGS };
  private legacySun: THREE.DirectionalLight | null = null;
  private readonly sunColor = new THREE.Color(0xffffff);
  private sunIntensity = 1;
  private readonly lightDirection = new THREE.Vector3(0, -1, 0);

  constructor(scene: THREE.Scene, camera: THREE.Camera) {
    this.scene = scene;
    this.camera = camera;
  }

  /** True while the cascade lights are in the scene. */
  get enabled(): boolean {
    return this.csm !== null;
  }

  /**
   * The legacy single shadow light. It is hidden while the cascade lights are
   * active: two directional lights would break the index alignment between
   * `directionalLights[]` and the shadow map arrays and double the sunlight.
   */
  setLegacySun(sun: THREE.DirectionalLight | null): void {
    this.legacySun = sun;
    this.updateLegacySun();
  }

  /** Applies a quality tier. Rebuilds the cascades when the setup changes. */
  apply(settings: CsmSettings): void {
    const prev = this.settings;
    this.settings = { ...settings };
    const cascades = Math.max(1, Math.min(MAX_CASCADES, settings.cascades));
    const want = settings.enabled && settings.shadowSize > 0;

    if (want) {
      const changed =
        !this.csm ||
        prev.cascades !== cascades ||
        prev.shadowSize !== settings.shadowSize ||
        prev.maxFar !== settings.maxFar;
      if (changed) this.build(cascades, settings.shadowSize, settings.maxFar);
    } else if (this.csm) {
      this.teardown();
    }
    this.updateLegacySun();
  }

  /** Keeps the cascade lights in sync with the current time of day. */
  syncSun(color: THREE.Color, intensity: number, direction: THREE.Vector3): void {
    this.sunColor.copy(color);
    this.sunIntensity = intensity;
    // `direction` points from the world towards the sun; the light travels
    // the other way, which is what CSM expects.
    this.lightDirection.copy(direction).negate();
    if (!this.csm) return;
    this.csm.lightDirection.copy(this.lightDirection);
    for (const light of this.csm.lights) {
      light.color.copy(color);
      light.intensity = intensity;
    }
  }

  /** Call after the camera matrices have been updated. */
  update(): void {
    const camera = this.camera as THREE.PerspectiveCamera;
    CSM_UNIFORMS.near.value = camera.near;

    if (!this.csm) {
      // Single shadow light: one cascade covering the whole view range.
      CSM_UNIFORMS.far.value = camera.far;
      for (let i = 0; i < MAX_CASCADES; i++) {
        CSM_UNIFORMS.cascades.value[i].set(i === 0 ? 0 : 1e4, i === 0 ? 1e4 : 0);
      }
      return;
    }

    this.csm.update();
    const far = Math.min(camera.far, this.settings.maxFar);
    CSM_UNIFORMS.far.value = far;

    // `breaks` holds the normalised cascade split distances (0..1 relative to
    // the shadow distance). The @types/three declaration of the helper that
    // turns them into ranges does not match the shipped runtime, so the
    // ranges are derived from the public `breaks` array directly.
    const count = this.csm.cascades;
    const breaks = this.csm.breaks;
    for (let i = 0; i < MAX_CASCADES; i++) {
      const target = CSM_UNIFORMS.cascades.value[i];
      if (i < count && breaks.length > i) {
        const from = i === 0 ? 0 : breaks[i - 1];
        // The last cascade reaches beyond the shadow distance so distant
        // geometry keeps its sunlight even though it is no longer shadowed.
        const to = i === count - 1 ? 1e4 : breaks[i];
        target.set(from, to);
      } else {
        target.set(0, 0);
      }
    }
  }

  /** Call whenever the camera frustum changes (resize, FOV change). */
  updateFrustums(): void {
    if (this.csm) this.csm.updateFrustums();
  }

  dispose(): void {
    this.teardown();
    if (this.legacySun) this.legacySun.visible = true;
  }

  private build(cascades: number, shadowSize: number, maxFar: number): void {
    this.teardown();
    const csm = new CSM({
      camera: this.camera,
      parent: this.scene,
      cascades,
      maxFar,
      mode: 'practical',
      shadowMapSize: shadowSize,
      shadowBias: -0.0004,
      lightDirection: this.lightDirection.clone(),
      lightIntensity: this.sunIntensity,
      lightNear: 1,
      lightFar: Math.max(maxFar * 2.5, 400),
      lightMargin: 220,
    });
    for (const light of csm.lights) {
      light.shadow.bias = -0.0004;
      light.shadow.normalBias = 0.45;
      light.shadow.radius = 1.6;
      light.color.copy(this.sunColor);
      light.intensity = this.sunIntensity;
    }
    this.csm = csm;
    csm.updateFrustums();
    // The CSM addon overwrites the light chunks on construction, so our
    // patched versions have to be put back in place afterwards.
    installPatch();
  }

  private teardown(): void {
    if (!this.csm) return;
    this.csm.remove();
    this.csm.dispose();
    this.csm = null;
  }

  private updateLegacySun(): void {
    if (!this.legacySun) return;
    this.legacySun.visible = this.csm === null;
  }
}
