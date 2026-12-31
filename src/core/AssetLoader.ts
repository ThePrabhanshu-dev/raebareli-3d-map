/**
 * AssetLoader.ts
 * Single shared GLTF pipeline for the whole game.
 *
 * Exactly ONE GLTFLoader, ONE DRACOLoader, ONE KTX2Loader and ONE Meshopt
 * decoder instance exist for the lifetime of the page. Every model request
 * goes through the promise cache below, so a glTF is fetched and parsed once
 * and then cloned (cheaply) for every spawn.
 *
 * Paths are relative ('./draco/', './basis/') on purpose: the project is built
 * with Vite `base: './'` and deployed to GitHub Pages, so nothing may be
 * resolved against an absolute origin or a CDN.
 *
 * The decoders themselves are copied into `public/` by
 * `scripts/copy_decoders.mjs` (npm run copy:decoders) from the exact
 * `three` version installed in node_modules, which guarantees that the
 * wasm binaries match the loader code.
 */
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as skeletonClone } from 'three/examples/jsm/utils/SkeletonUtils.js';

export interface AssetStats {
  /** number of distinct glTF files parsed */
  cached: number;
  /** number of live clones handed out */
  clones: number;
  /** number of cached entries that failed to load */
  failed: number;
}

interface CacheEntry {
  promise: Promise<GLTF>;
  gltf?: GLTF;
  /** geometries owned by the cached model (shared by every clone) */
  geometries: Set<THREE.BufferGeometry>;
  /** materials owned by the cached model (shared by every clone) */
  materials: Set<THREE.Material>;
}

/** A clone handed out by `spawnClone`, tagged so it can be released safely. */
const CLONE_TAG = Symbol('assetLoaderClone');

interface CloneTag {
  [CLONE_TAG]: true;
  /** geometries owned exclusively by this clone (safe to dispose) */
  ownedGeometries: Set<THREE.BufferGeometry>;
  /** materials owned exclusively by this clone (safe to dispose) */
  ownedMaterials: Set<THREE.Material>;
}

function isCloneTag(o: object): o is CloneTag {
  return (o as Partial<CloneTag>)[CLONE_TAG] === true;
}

export class AssetLoader {
  private static _instance: AssetLoader | null = null;

  /** The process-wide instance. Created lazily, never duplicated. */
  static get instance(): AssetLoader {
    if (!AssetLoader._instance) AssetLoader._instance = new AssetLoader();
    return AssetLoader._instance;
  }

  private gltfLoader: GLTFLoader | null = null;
  private dracoLoader: DRACOLoader | null = null;
  private ktx2Loader: KTX2Loader | null = null;
  private meshopt: typeof MeshoptDecoder | null = null;
  private cache = new Map<string, CacheEntry>();
  private clones = new Set<THREE.Object3D>();
  private failed = 0;
  private initPromise: Promise<void> | null = null;

  // ---------------------------------------------------------------------------
  // Setup
  // ---------------------------------------------------------------------------

  /**
   * Initialise the decoders. `renderer` is required for KTX2 support
   * detection (ETC1S / UASTC transcoding needs the GPU capabilities).
   * Safe to call several times: the work happens only once.
   */
  async init(renderer: THREE.WebGLRenderer): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      const draco = new DRACOLoader();
      draco.setDecoderPath('./draco/');
      this.dracoLoader = draco;

      const ktx2 = new KTX2Loader();
      ktx2.setTranscoderPath('./basis/');
      ktx2.detectSupport(renderer);
      this.ktx2Loader = ktx2;

      const loader = new GLTFLoader();
      loader.setDRACOLoader(draco);
      loader.setKTX2Loader(ktx2);
      loader.setMeshoptDecoder(MeshoptDecoder);
      this.gltfLoader = loader;
      this.meshopt = MeshoptDecoder;

      // The meshopt decoder compiles its WASM lazily; make sure it is ready
      // before the first animated model is parsed.
      if (MeshoptDecoder.ready) await MeshoptDecoder.ready;
    })();
    return this.initPromise;
  }

  /** True once `init()` has completed. */
  get ready(): boolean {
    return this.gltfLoader !== null;
  }

  // ---------------------------------------------------------------------------
  // Loading
  // ---------------------------------------------------------------------------

  private requireLoader(): GLTFLoader {
    if (!this.gltfLoader) throw new Error('AssetLoader.init(renderer) must be called before loading models');
    return this.gltfLoader;
  }

  /**
   * Load (and cache) a glTF. Repeated calls for the same URL return the very
   * same promise, so the file is fetched and parsed exactly once.
   */
  load(url: string): Promise<GLTF> {
    const key = AssetLoader.normalize(url);
    const hit = this.cache.get(key);
    if (hit) return hit.promise;

    const promise = new Promise<GLTF>((resolve, reject) => {
      try {
        this.requireLoader().load(
          key,
          (gltf) => {
            const entry = this.cache.get(key);
            if (entry) {
              entry.gltf = gltf;
              AssetLoader.collectOwned(entry, gltf.scene);
            }
            resolve(gltf);
          },
          undefined,
          (err) => {
            this.failed++;
            this.cache.delete(key);
            reject(err instanceof Error ? err : new Error(String(err)));
          },
        );
      } catch (err) {
        this.failed++;
        this.cache.delete(key);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    // A failed load must not poison the cache.
    promise.catch(() => undefined);
    this.cache.set(key, { promise, geometries: new Set(), materials: new Set() });
    return promise;
  }

  /** Record the geometries / materials owned by a cached model. */
  private static collectOwned(entry: CacheEntry, root: THREE.Object3D): void {
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (mesh.geometry) entry.geometries.add(mesh.geometry);
      const mat = mesh.material as THREE.Material | THREE.Material[];
      if (Array.isArray(mat)) for (const m of mat) entry.materials.add(m);
      else if (mat) entry.materials.add(mat);
    });
  }

  /** True when the URL is already in the cache (loaded or in flight). */
  has(url: string): boolean {
    return this.cache.has(AssetLoader.normalize(url));
  }

  /**
   * Spawn an instance of a cached model.
   *
   * `isSkinned` clones with `SkeletonUtils.clone` so the bone hierarchy and
   * the skinned mesh bindings are rebuilt for the new instance (a plain
   * `Object3D.clone` would share the original skeleton).
   */
  async spawnClone(url: string, isSkinned = false): Promise<THREE.Object3D> {
    const gltf = await this.load(url);
    const source = gltf.scene;
    let clone: THREE.Object3D;

    if (isSkinned) {
      clone = skeletonClone(source);
    } else {
      clone = source.clone(true);
    }

    const tag: CloneTag = { [CLONE_TAG]: true, ownedGeometries: new Set(), ownedMaterials: new Set() };
    (clone as unknown as Record<symbol, CloneTag>)[CLONE_TAG] = tag;

    // The clone shares geometry / material instances with the cached model, so
    // only resources that are NOT part of the cache are owned by this clone.
    const entry = this.cache.get(AssetLoader.normalize(url));

    clone.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;

      if (entry && mesh.geometry && !entry.geometries.has(mesh.geometry)) {
        tag.ownedGeometries.add(mesh.geometry);
      }
      const mat = mesh.material as THREE.Material | THREE.Material[];
      if (Array.isArray(mat)) {
        for (const m of mat) {
          if (entry && !entry.materials.has(m)) tag.ownedMaterials.add(m);
        }
      } else if (mat && entry && !entry.materials.has(mat)) {
        tag.ownedMaterials.add(mat);
      }
    });

    this.clones.add(clone);
    return clone;
  }

  /**
   * Release a clone previously returned by `spawnClone`.
   *
   * The clone is detached from the scene graph and dropped. Shared geometry
   * and textures (owned by the cache) are NOT disposed - they may still be
   * used by other clones. Only per-clone materials/geometry created by the
   * caller are disposed.
   */
  releaseClone(obj: THREE.Object3D | null | undefined): void {
    if (!obj) return;
    this.clones.delete(obj);
    obj.parent?.remove(obj);

    if (!isCloneTag(obj as unknown as object)) return;
    const tag = (obj as unknown as Record<symbol, CloneTag | undefined>)[CLONE_TAG];
    if (!tag) return;

    for (const geo of tag.ownedGeometries) geo.dispose();
    for (const mat of tag.ownedMaterials) mat.dispose();
    tag.ownedGeometries.clear();
    tag.ownedMaterials.clear();
  }

  // ---------------------------------------------------------------------------
  // Teardown
  // ---------------------------------------------------------------------------

  /** Drop every cached model (frees their geometry / textures). */
  clearCache(): void {
    for (const entry of this.cache.values()) {
      const gltf = entry.gltf;
      if (!gltf) continue;
      gltf.scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const geo = mesh.geometry;
        geo?.dispose();
        const mat = mesh.material as THREE.Material | THREE.Material[];
        if (Array.isArray(mat)) {
          for (const m of mat) {
            for (const key of Object.keys(m)) {
              const value = (m as unknown as Record<string, unknown>)[key];
              if (value && (value as THREE.Texture).isTexture) (value as THREE.Texture).dispose();
            }
            m.dispose();
          }
        } else if (mat) {
          for (const key of Object.keys(mat)) {
            const value = (mat as unknown as Record<string, unknown>)[key];
            if (value && (value as THREE.Texture).isTexture) (value as THREE.Texture).dispose();
          }
          mat.dispose();
        }
      });
    }
    this.cache.clear();
  }

  /** Full teardown: cache + clones + decoders. */
  dispose(): void {
    this.releaseAllClones();
    this.clearCache();
    this.dracoLoader?.dispose();
    this.ktx2Loader?.dispose();
    this.dracoLoader = null;
    this.ktx2Loader = null;
    this.gltfLoader = null;
    this.meshopt = null;
    this.initPromise = null;
  }

  /** Detach every live clone without touching the cache. */
  releaseAllClones(): void {
    for (const clone of Array.from(this.clones)) this.releaseClone(clone);
    this.clones.clear();
  }

  stats(): AssetStats {
    return { cached: this.cache.size, clones: this.clones.size, failed: this.failed };
  }

  /** Exposed for diagnostics: the shared meshopt decoder instance. */
  get decoder(): typeof MeshoptDecoder | null {
    return this.meshopt;
  }

  /** Normalise a URL so './x.glb' and 'x.glb' hit the same cache entry. */
  private static normalize(url: string): string {
    let u = url.trim();
    if (u.startsWith('./')) u = u.slice(2);
    return u;
  }
}
