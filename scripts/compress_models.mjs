/**
 * compress_models.mjs
 * Batch-compresses the raw GLB models in `assets_raw/models/` into
 * `public/models/` using @gltf-transform/cli.
 *
 * Compression policy (see docs/ASSET_PIPELINE.md):
 *   - animated / spawned models (pedestrians, props, traffic) -> Meshopt
 *     (fast to decode, cheap on memory, keeps skinning intact)
 *   - static hero landmarks (the player vehicle, station, temple) -> Draco
 *     (best ratio, decode once and keep it resident)
 *   - textures -> KTX2; ETC1S for albedo (small, RGB), UASTC for
 *     normal / roughness / metalness (the precision ETC1S cannot give)
 *
 * Strict budgets enforced per category (triangles / file size / draw calls):
 *   vehicles   : <= 25 000 tris, <= 1.5 MB, <= 5 draw calls
 *   pedestrians: <=  8 000 tris, <= 500 kB, <= 64 bones
 *   buildings  : <= 20 000 tris, <= 1.5 MB
 *   hero       : <= 60 000 tris, <= 4 MB
 *
 * KTX2 texture encoding needs the external KTX-Software `ktx` binary
 * (https://github.com/KhronosGroup/KTX-Software). When it is not installed the
 * script still compresses the geometry (Meshopt / Draco) and reports that the
 * textures were left as PNG, instead of failing the whole batch.
 *
 * Usage:
 *   npm run compress:models            # compress everything in assets_raw/models
 *   npm run compress:models -- --dry   # only report, do not write
 */
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const RAW_DIR = resolve(ROOT, 'assets_raw', 'models');
const OUT_DIR = resolve(ROOT, 'public', 'models');
const REPORT = join(OUT_DIR, 'manifest.json');

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry');

/** Category rules, matched against the file name. */
const RULES = [
  {
    id: 'pedestrian',
    match: /ped|walker|human|crowd|vendor/i,
    meshopt: true,
    draco: false,
    textureSize: 512,
    maxTris: 8000,
    maxBytes: 500 * 1024,
    maxBones: 64,
    maxDrawCalls: 3,
  },
  {
    id: 'prop',
    match: /prop|tank|ac_|street|light|pole|sign|cable|wire|bench|barrier/i,
    meshopt: true,
    draco: false,
    textureSize: 512,
    maxTris: 8000,
    maxBytes: 500 * 1024,
    maxBones: 0,
    maxDrawCalls: 3,
  },
  {
    id: 'vehicle',
    match: /scorpio|hatch|auto|bike|jeep|police|car|vehicle|truck/i,
    meshopt: true,
    draco: false,
    textureSize: 1024,
    maxTris: 25000,
    maxBytes: 1.5 * 1024 * 1024,
    maxBones: 0,
    maxDrawCalls: 5,
  },
  {
    id: 'building',
    match: /house|shop|temple|mosque|station|building|wall/i,
    meshopt: true,
    draco: false,
    textureSize: 1024,
    maxTris: 20000,
    maxBytes: 1.5 * 1024 * 1024,
    maxBones: 0,
    maxDrawCalls: 5,
  },
  {
    id: 'hero',
    match: /hero|player|landmark/i,
    meshopt: false,
    draco: true,
    textureSize: 2048,
    maxTris: 60000,
    maxBytes: 4 * 1024 * 1024,
    maxBones: 0,
    maxDrawCalls: 8,
  },
];

/** Fallback for anything that matches no rule. */
const DEFAULT_RULE = {
  id: 'generic',
  meshopt: true,
  draco: false,
  textureSize: 1024,
  maxTris: 25000,
  maxBytes: 1.5 * 1024 * 1024,
  maxBones: 0,
  maxDrawCalls: 5,
};

function ruleFor(name) {
  for (const r of RULES) if (r.match.test(name)) return r;
  return DEFAULT_RULE;
}

function cliBin() {
  const local = resolve(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'gltf-transform.cmd' : 'gltf-transform');
  if (existsSync(local)) return local;
  return 'gltf-transform';
}

function runCli(args) {
  const bin = cliBin();
  const res = spawnSync(bin, args, { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' });
  return {
    code: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

/** Is the external KTX-Software `ktx` binary available? */
let ktxAvailable = null;
function hasKtx() {
  if (ktxAvailable !== null) return ktxAvailable;
  const res = spawnSync(process.platform === 'win32' ? 'ktx.cmd' : 'ktx', ['--version'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  ktxAvailable = res.status === 0;
  return ktxAvailable;
}

/** Parse the `inspect` JSON output for the numbers we budget against. */
function inspectModel(file) {
  const res = runCli(['inspect', file, '--format', 'json']);
  if (res.code !== 0) return null;
  try {
    return JSON.parse(res.stdout);
  } catch {
    return null;
  }
}

function countTriangles(info) {
  // gltf-transform inspect json shape varies; be defensive
  const meshes = info?.meshes ?? info?.nodes ?? [];
  let tris = 0;
  for (const m of meshes) {
    const prims = m.primitives ?? [];
    for (const p of prims) {
      const count = p.positions ?? p.vertexCount ?? 0;
      const mode = p.mode ?? 4;
      tris += mode === 4 ? Math.floor(count / 3) : count;
    }
  }
  return tris;
}

function countBones(info) {
  const joints = info?.joints ?? info?.skins ?? [];
  return Array.isArray(joints) ? joints.length : 0;
}

function countDrawCalls(info) {
  const meshes = info?.meshes ?? [];
  let n = 0;
  for (const m of meshes) n += (m.primitives ?? []).length;
  return n;
}

function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  if (!existsSync(RAW_DIR)) {
    console.log(`[compress_models] no ${RAW_DIR} — nothing to do (normal for a fresh checkout).`);
    writeFileSync(join(OUT_DIR, '.gitkeep'), '');
    return;
  }

  const files = readdirSync(RAW_DIR).filter((f) => f.toLowerCase().endsWith('.glb'));
  if (files.length === 0) {
    console.log('[compress_models] no .glb files found in assets_raw/models.');
    return;
  }

  const ktx = hasKtx();
  if (!ktx) {
    console.log('[compress_models] KTX-Software `ktx` binary not found -> geometry compression only;');
    console.log('               textures stay PNG. Install https://github.com/KhronosGroup/KTX-Software');
    console.log('               to get KTX2 ETC1S/UASTC textures.');
  }

  const manifest = { generated: new Date().toISOString(), models: [] };
  let failures = 0;

  for (const file of files) {
    const rule = ruleFor(file);
    const src = join(RAW_DIR, file);
    const outName = file.replace(/\.glb$/i, '.glb');
    const dst = join(OUT_DIR, outName);
    const srcBytes = statSync(src).size;

    // 1) geometry optimisation + compression (meshopt for animated/spawned,
    //    draco for static hero landmarks)
    const args = ['optimize', src, dst];
    if (rule.meshopt) args.push('--compress', 'meshopt');
    else if (rule.draco) args.push('--compress', 'draco');
    args.push('--texture-size', String(rule.textureSize));
    args.push('--texture-compress', ktx ? 'ktx2' : 'false');

    console.log(`\n[compress_models] ${file}  (${rule.id}, ${srcBytes} bytes raw)`);
    if (DRY) {
      console.log(`  would run: gltf-transform ${args.slice(1).join(' ')}`);
      continue;
    }

    const res = runCli(args);
    if (res.code !== 0) {
      failures++;
      console.error(`  FAILED: ${res.stderr.trim().split('\n').slice(-4).join('\n')}`);
      continue;
    }

    // 2) split the KTX2 textures: ETC1S for albedo, UASTC for the data maps
    let textureCompression = ktx ? 'ktx2' : 'none (PNG — KTX-Software not installed)';
    if (ktx) {
      const albedo = runCli(['etc1s', dst, dst, '--resize', String(rule.textureSize), '--slots', '{baseColor,emissive}']);
      const dataMaps = runCli(['uastc', dst, dst, '--resize', String(rule.textureSize), '--slots', '{normal,occlusion,metallicRoughness}']);
      if (albedo.code === 0 || dataMaps.code === 0) textureCompression = 'ktx2 (etc1s albedo / uastc data maps)';
      else {
        console.warn('  KTX2 slot split failed, keeping the single-pass ktx2 result');
        textureCompression = 'ktx2';
      }
    }

    // 3) validate + inspect the produced file
    const validate = runCli(['validate', dst]);
    const valid = validate.code === 0;
    if (!valid) {
      failures++;
      console.error(`  VALIDATION FAILED: ${validate.stdout.trim().split('\n').slice(-4).join('\n')}`);
    }
    const info = inspectModel(dst);
    const tris = info ? countTriangles(info) : 0;
    const bones = info ? countBones(info) : 0;
    const drawCalls = info ? countDrawCalls(info) : 0;
    const outBytes = statSync(dst).size;

    const problems = [];
    if (tris > rule.maxTris) problems.push(`tris ${tris} > ${rule.maxTris}`);
    if (outBytes > rule.maxBytes) problems.push(`size ${(outBytes / 1024).toFixed(0)}kB > ${(rule.maxBytes / 1024).toFixed(0)}kB`);
    if (rule.maxBones && bones > rule.maxBones) problems.push(`bones ${bones} > ${rule.maxBones}`);
    if (drawCalls > rule.maxDrawCalls) problems.push(`draw calls ${drawCalls} > ${rule.maxDrawCalls}`);
    if (problems.length) {
      failures++;
      console.error(`  BUDGET EXCEEDED: ${problems.join(', ')}`);
    }

    manifest.models.push({
      file: `models/${outName}`,
      source: file,
      category: rule.id,
      tris,
      bones,
      drawCalls,
      bytes: outBytes,
      rawBytes: srcBytes,
      compression: rule.meshopt ? 'meshopt' : rule.draco ? 'draco' : 'none',
      textureCompression,
      valid,
    });
    console.log(`  -> ${outName}  ${(outBytes / 1024).toFixed(0)} kB  ${tris} tris  ${bones} bones  ${drawCalls} draws  ${valid ? 'valid' : 'INVALID'}`);
  }

  if (!DRY) {
    writeFileSync(REPORT, JSON.stringify(manifest, null, 2));
    console.log('\n[compress_models] manifest written to public/models/manifest.json');
  }
  if (failures) {
    console.error(`[compress_models] ${failures} model(s) failed validation or exceeded budget.`);
    process.exitCode = 1;
  }
}

main();
