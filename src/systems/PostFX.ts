/**
 * PostFX.ts
 * Post processing pipeline for the open world.
 *
 * three.js r188 ships EffectComposer, RenderPass, UnrealBloomPass and
 * OutputPass, but no ambient occlusion, screen space reflection or motion
 * blur pass, so those are hand written here:
 *
 *   RenderPass -> CompositePass (SSAO + SSR) -> GodRaysPass -> MotionBlurPass
 *              -> UnrealBloomPass -> OutputPass
 *
 * Every expensive pass is gated by the quality tier. When nothing is enabled
 * the composer is bypassed entirely and the game renders straight to the
 * canvas, so the Low tier keeps the original cost.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

export interface PostFXSettings {
  /** screen space ambient occlusion / contact shadows */
  ao: boolean;
  /** thresholded HDR bloom for headlights, light bars and street lamps */
  bloom: boolean;
  /** screen space reflections on water and wet roads */
  reflections: boolean;
  /** camera motion blur (only used while nitro is active) */
  motionBlur: boolean;
  /** volumetric sun shafts */
  volumetrics: boolean;
}

const DEFAULT_SETTINGS: PostFXSettings = {
  ao: false,
  bloom: true,
  reflections: false,
  motionBlur: false,
  volumetrics: false,
};

/** Number of hemisphere samples used by the ambient occlusion pass. */
const AO_SAMPLES = 16;
/** Number of steps used by the screen space reflection ray march. */
const SSR_STEPS = 14;
/** Number of taps used by the god ray radial blur. */
const GODRAY_SAMPLES = 20;

/** Builds a hemisphere shaped kernel for the ambient occlusion pass. */
function buildAoKernel(count: number): THREE.Vector3[] {
  const kernel: THREE.Vector3[] = [];
  for (let i = 0; i < count; i++) {
    const v = new THREE.Vector3(
      Math.random() * 2 - 1,
      Math.random() * 2 - 1,
      Math.random() * 0.9 + 0.1,
    ).normalize();
    const scale = 0.25 + 0.75 * Math.pow(i / count, 2);
    kernel.push(v.multiplyScalar(scale));
  }
  return kernel;
}

const COMPOSITE_SHADER = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    tDepth: { value: null as THREE.Texture | null },
    uProjection: { value: new THREE.Matrix4() },
    uProjectionInverse: { value: new THREE.Matrix4() },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uNear: { value: 0.25 },
    uFar: { value: 7000 },
    uAoStrength: { value: 1.0 },
    uAoRadius: { value: 0.8 },
    uAoBias: { value: 0.03 },
    uSsrStrength: { value: 0.45 },
    uSsrDistance: { value: 22.0 },
    uAoEnabled: { value: 0 },
    uSsrEnabled: { value: 0 },
    uKernel: { value: buildAoKernel(AO_SAMPLES) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;

    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform mat4 uProjection;
    uniform mat4 uProjectionInverse;
    uniform vec2 uResolution;
    uniform float uNear;
    uniform float uFar;
    uniform float uAoStrength;
    uniform float uAoRadius;
    uniform float uAoBias;
    uniform float uSsrStrength;
    uniform float uSsrDistance;
    uniform float uAoEnabled;
    uniform float uSsrEnabled;
    uniform vec3 uKernel[ ${AO_SAMPLES} ];

    varying vec2 vUv;

    float readDepth( vec2 uv ) {
      return texture2D( tDepth, clamp( uv, vec2( 0.0 ), vec2( 1.0 ) ) ).x;
    }

    // Reconstructs the view space position of a fragment from the depth buffer.
    vec3 viewPositionAt( vec2 uv ) {
      float depth = readDepth( uv );
      vec4 ndc = vec4( uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0 );
      vec4 view = uProjectionInverse * ndc;
      view /= view.w;
      return view.xyz;
    }

    float readViewZ( vec2 uv ) {
      return viewPositionAt( uv ).z;
    }

    vec3 surfaceNormal( vec3 p, vec2 uv ) {
      vec2 texel = 1.0 / uResolution;
      vec3 px = viewPositionAt( uv + vec2( texel.x, 0.0 ) ) - viewPositionAt( uv - vec2( texel.x, 0.0 ) );
      vec3 py = viewPositionAt( uv + vec2( 0.0, texel.y ) ) - viewPositionAt( uv - vec2( 0.0, texel.y ) );
      vec3 n = cross( px, py );
      float len = length( n );
      if ( len < 1e-6 ) return vec3( 0.0, 0.0, 1.0 );
      n /= len;
      if ( dot( n, -p ) < 0.0 ) n = -n;
      return n;
    }

    float hash12( vec2 p ) {
      vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
      p3 += dot( p3, p3.yzx + 33.33 );
      return fract( ( p3.x + p3.y ) * p3.z );
    }

    float ambientOcclusion( vec3 p, vec3 n ) {
      float occ = 0.0;
      float angle = hash12( gl_FragCoord.xy ) * 6.2831853;
      float ca = cos( angle );
      float sa = sin( angle );
      vec3 up = abs( n.z ) < 0.95 ? vec3( 0.0, 0.0, 1.0 ) : vec3( 1.0, 0.0, 0.0 );
      vec3 tangent = normalize( cross( n, up ) );
      vec3 bitangent = cross( n, tangent );
      mat3 basis = mat3(
        ca * tangent.x + sa * bitangent.x,
        ca * tangent.y + sa * bitangent.y,
        ca * tangent.z + sa * bitangent.z,
        -sa * tangent.x + ca * bitangent.x,
        -sa * tangent.y + ca * bitangent.y,
        -sa * tangent.z + ca * bitangent.z,
        n.x, n.y, n.z
      );

      for ( int i = 0; i < ${AO_SAMPLES}; i ++ ) {
        vec3 samplePos = p + basis * uKernel[ i ] * uAoRadius;
        vec4 clip = uProjection * vec4( samplePos, 1.0 );
        vec2 suv = ( clip.xy / clip.w ) * 0.5 + 0.5;
        if ( suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0 ) continue;
        float sceneZ = readViewZ( suv );
        float rangeCheck = smoothstep( 0.0, 1.0, uAoRadius / max( abs( p.z - sceneZ ), 1e-4 ) );
        occ += ( sceneZ >= samplePos.z + uAoBias ? 1.0 : 0.0 ) * rangeCheck;
      }

      occ = occ / float( ${AO_SAMPLES} );
      return clamp( 1.0 - occ * uAoStrength, 0.0, 1.0 );
    }

    vec3 screenSpaceReflection( vec3 p, vec3 n ) {
      vec3 viewDir = normalize( p );
      vec3 dir = reflect( viewDir, n );
      if ( dir.z > 0.0 ) return vec3( 0.0 );

      float stepSize = uSsrDistance / float( ${SSR_STEPS} );
      vec3 pos = p + dir * stepSize;

      for ( int i = 0; i < ${SSR_STEPS}; i ++ ) {
        vec4 clip = uProjection * vec4( pos, 1.0 );
        vec2 suv = ( clip.xy / clip.w ) * 0.5 + 0.5;
        if ( suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0 ) break;
        float sceneZ = readViewZ( suv );
        float delta = sceneZ - pos.z;
        if ( delta > 0.0 && delta < stepSize * 2.5 ) {
          vec3 hit = texture2D( tDiffuse, suv ).rgb;
          float fresnel = pow( 1.0 - clamp( dot( -viewDir, n ), 0.0, 1.0 ), 4.0 );
          float fade = 1.0 - float( i ) / float( ${SSR_STEPS} );
          return hit * clamp( fresnel * uSsrStrength * fade, 0.0, 1.0 );
        }
        pos += dir * stepSize;
      }

      return vec3( 0.0 );
    }

    void main() {
      vec4 base = texture2D( tDiffuse, vUv );
      vec3 color = base.rgb;

      if ( uAoEnabled > 0.5 || uSsrEnabled > 0.5 ) {
        vec3 p = viewPositionAt( vUv );
        vec3 n = surfaceNormal( p, vUv );
        if ( uAoEnabled > 0.5 ) {
          color *= ambientOcclusion( p, n );
        }
        if ( uSsrEnabled > 0.5 ) {
          color += screenSpaceReflection( p, n );
        }
      }

      gl_FragColor = vec4( color, base.a );
    }
  `,
};

const GODRAY_SHADER = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uSunPos: { value: new THREE.Vector2(0.5, 0.5) },
    uSunVisible: { value: 0 },
    uStrength: { value: 0.55 },
    uDensity: { value: 0.85 },
    uDecay: { value: 0.95 },
    uWeight: { value: 0.08 },
    uThreshold: { value: 0.9 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform vec2 uSunPos;
    uniform float uSunVisible;
    uniform float uStrength;
    uniform float uDensity;
    uniform float uDecay;
    uniform float uWeight;
    uniform float uThreshold;
    varying vec2 vUv;

    void main() {
      vec4 base = texture2D( tDiffuse, vUv );
      if ( uSunVisible < 0.5 ) {
        gl_FragColor = base;
        return;
      }
      vec2 delta = ( vUv - uSunPos ) * ( uDensity / float( ${GODRAY_SAMPLES} ) );
      vec2 coord = vUv;
      float illumination = 1.0;
      vec3 shafts = vec3( 0.0 );
      for ( int i = 0; i < ${GODRAY_SAMPLES}; i ++ ) {
        coord -= delta;
        vec3 s = texture2D( tDiffuse, clamp( coord, vec2( 0.0 ), vec2( 1.0 ) ) ).rgb;
        s = max( s - uThreshold, vec3( 0.0 ) );
        shafts += s * illumination * uWeight;
        illumination *= uDecay;
      }
      gl_FragColor = vec4( base.rgb + shafts * uStrength, base.a );
    }
  `,
};

const MOTIONBLUR_SHADER = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uRotation: { value: new THREE.Vector2(0, 0) },
    uStrength: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform vec2 uRotation;
    uniform float uStrength;
    varying vec2 vUv;

    void main() {
      vec4 base = texture2D( tDiffuse, vUv );
      if ( uStrength < 0.001 ) {
        gl_FragColor = base;
        return;
      }
      vec2 dir = ( vUv - 0.5 ) * uRotation * uStrength;
      vec3 sum = base.rgb;
      float total = 1.0;
      for ( int i = 1; i < 8; i ++ ) {
        float t = float( i ) / 7.0;
        vec3 c = texture2D( tDiffuse, clamp( vUv + dir * ( t - 0.5 ), vec2( 0.0 ), vec2( 1.0 ) ) ).rgb;
        float w = 1.0 - t;
        sum += c * w;
        total += w;
      }
      gl_FragColor = vec4( sum / total, base.a );
    }
  `,
};

/**
 * Composite pass: ambient occlusion and screen space reflections in a single
 * full screen pass. Both read the depth buffer of the pass they follow, which
 * is why this cannot be a plain ShaderPass - it needs the read buffer.
 */
class CompositePass extends Pass {
  readonly uniforms: Record<string, { value: unknown }>;
  private readonly material: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;

  constructor() {
    super();
    this.uniforms = COMPOSITE_SHADER.uniforms as unknown as Record<string, { value: unknown }>;
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms as unknown as Record<string, THREE.IUniform>,
      vertexShader: COMPOSITE_SHADER.vertexShader,
      fragmentShader: COMPOSITE_SHADER.fragmentShader,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  setCamera(camera: THREE.PerspectiveCamera): void {
    (this.uniforms.uProjection.value as THREE.Matrix4).copy(camera.projectionMatrix);
    (this.uniforms.uProjectionInverse.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
    this.uniforms.uNear.value = camera.near;
    this.uniforms.uFar.value = camera.far;
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    this.uniforms.tDiffuse.value = readBuffer.texture;
    this.uniforms.tDepth.value = readBuffer.depthTexture;
    (this.uniforms.uResolution.value as THREE.Vector2).set(readBuffer.width, readBuffer.height);
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.renderToScreen) renderer.clear();
    this.quad.render(renderer);
  }

  override dispose(): void {
    this.material.dispose();
    this.quad.dispose();
  }
}

export class PostFX {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly composer: EffectComposer;
  private readonly renderPass: RenderPass;
  private readonly compositePass: CompositePass;
  private readonly godRayPass: ShaderPass;
  private readonly motionBlurPass: ShaderPass;
  private readonly bloomPass: UnrealBloomPass;
  private readonly outputPass: OutputPass;
  private settings: PostFXSettings = { ...DEFAULT_SETTINGS };
  private width = 1;
  private height = 1;
  private lastYaw = 0;
  private lastPitch = 0;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    const size = renderer.getSize(new THREE.Vector2());
    const pr = renderer.getPixelRatio();
    this.width = Math.max(1, Math.floor(size.x));
    this.height = Math.max(1, Math.floor(size.y));

    const target = new THREE.WebGLRenderTarget(
      Math.max(1, Math.floor(this.width * pr)),
      Math.max(1, Math.floor(this.height * pr)),
      { type: THREE.HalfFloatType, depthBuffer: true, stencilBuffer: false },
    );
    target.depthTexture = new THREE.DepthTexture(
      Math.max(1, Math.floor(this.width * pr)),
      Math.max(1, Math.floor(this.height * pr)),
      THREE.UnsignedIntType,
    );
    target.depthTexture.format = THREE.DepthFormat;
    target.depthTexture.minFilter = THREE.NearestFilter;
    target.depthTexture.magFilter = THREE.NearestFilter;

    this.composer = new EffectComposer(renderer, target);
    // EffectComposer clones the target for the second buffer. The clone gets
    // its own depth texture, but make sure of it: reading the depth of one
    // buffer while writing to the other must not alias.
    if (this.composer.renderTarget2.depthTexture === target.depthTexture) {
      const depth = new THREE.DepthTexture(
        Math.max(1, Math.floor(this.width * pr)),
        Math.max(1, Math.floor(this.height * pr)),
        THREE.UnsignedIntType,
      );
      depth.format = THREE.DepthFormat;
      depth.minFilter = THREE.NearestFilter;
      depth.magFilter = THREE.NearestFilter;
      this.composer.renderTarget2.depthTexture = depth;
    }

    this.renderPass = new RenderPass(scene, camera);
    this.compositePass = new CompositePass();
    this.godRayPass = new ShaderPass(GODRAY_SHADER);
    this.motionBlurPass = new ShaderPass(MOTIONBLUR_SHADER);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(this.width * pr, this.height * pr),
      0.45,
      0.6,
      0.92,
    );
    this.outputPass = new OutputPass();

    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.compositePass);
    this.composer.addPass(this.godRayPass);
    this.composer.addPass(this.motionBlurPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);

    this.setSettings(this.settings);
  }

  /** True when at least one effect is active and the composer should be used. */
  get enabled(): boolean {
    return (
      this.settings.ao ||
      this.settings.bloom ||
      this.settings.reflections ||
      this.settings.motionBlur ||
      this.settings.volumetrics
    );
  }

  setSettings(settings: PostFXSettings): void {
    this.settings = { ...settings };
    this.compositePass.uniforms.uAoEnabled.value = this.settings.ao ? 1 : 0;
    this.compositePass.uniforms.uSsrEnabled.value = this.settings.reflections ? 1 : 0;
    this.compositePass.enabled = this.settings.ao || this.settings.reflections;
    this.godRayPass.enabled = this.settings.volumetrics;
    this.motionBlurPass.enabled = this.settings.motionBlur;
    this.bloomPass.enabled = this.settings.bloom;
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(this.width, this.height);
    this.bloomPass.setSize(this.width * pixelRatio, this.height * pixelRatio);
  }

  /** Position of the sun in normalised screen space, used for the god rays. */
  setSunScreenPosition(x: number, y: number, visible: boolean): void {
    (this.godRayPass.uniforms.uSunPos.value as THREE.Vector2).set(x, y);
    this.godRayPass.uniforms.uSunVisible.value = visible ? 1 : 0;
  }

  /** 0 = no blur, 1 = full nitro blur. */
  setMotionStrength(strength: number): void {
    this.motionBlurPass.uniforms.uStrength.value = strength;
  }

  /** Camera rotation in radians, used to steer the motion blur. */
  setCameraRotation(yaw: number, pitch: number): void {
    const dy = yaw - this.lastYaw;
    const dp = pitch - this.lastPitch;
    this.lastYaw = yaw;
    this.lastPitch = pitch;
    (this.motionBlurPass.uniforms.uRotation.value as THREE.Vector2).set(dy, dp);
  }

  /** Renders the frame, either through the composer or straight to screen. */
  render(dt: number): void {
    if (!this.enabled) {
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.compositePass.setCamera(this.camera);
    this.composer.render(dt);
  }

  dispose(): void {
    this.compositePass.dispose();
    this.godRayPass.dispose();
    this.motionBlurPass.dispose();
    this.bloomPass.dispose();
    this.outputPass.dispose();
    this.composer.dispose();
  }
}
