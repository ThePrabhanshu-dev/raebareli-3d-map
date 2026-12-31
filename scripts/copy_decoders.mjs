/**
 * copy_decoders.mjs
 * Copies the EXACT version-matched KTX2 (Basis) and Draco decoder binaries that
 * ship with the installed `three` package into `public/basis/` and
 * `public/draco/`, so the game can decode KTX2 / Draco compressed GLB assets
 * at runtime with zero CDN and zero network dependency.
 *
 * Why this matters for `base: './'`:
 *   - the loaders are pointed at './basis/' and './draco/' (relative URLs),
 *     which resolve correctly on GitHub Pages (https://<user>.github.io/<repo>/)
 *   - the decoder JS/WASM must be the ones matching the three.js version that
 *     produced the compressed assets; copying from node_modules guarantees that
 *
 * Usage:  npm run copy:decoders
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const THREE_LIBS = resolve(ROOT, 'node_modules', 'three', 'examples', 'jsm', 'libs');

/** Files that must exist for each decoder family. */
const FAMILIES = [
  {
    name: 'basis',
    src: join(THREE_LIBS, 'basis'),
    dest: resolve(ROOT, 'public', 'basis'),
    files: ['basis_transcoder.js', 'basis_transcoder.wasm'],
  },
  {
    name: 'draco',
    src: join(THREE_LIBS, 'draco'),
    dest: resolve(ROOT, 'public', 'draco'),
    // the gltf/ sub folder holds the glTF-flavoured decoder (what GLTFLoader wants)
    files: ['draco_decoder.js', 'draco_wasm_wrapper.js', 'draco_decoder.wasm'],
    extra: [{ from: join(THREE_LIBS, 'draco', 'gltf'), to: ['draco_decoder.js', 'draco_wasm_wrapper.js', 'draco_decoder.wasm'], destName: 'gltf' }],
  },
];

function threeVersion() {
  const pkg = resolve(ROOT, 'node_modules', 'three', 'package.json');
  if (!existsSync(pkg)) return null;
  try {
    return JSON.parse(readFileSync(pkg, 'utf8')).version ?? null;
  } catch {
    return null;
  }
}

function copyFile(from, to) {
  cpSync(from, to);
  const bytes = statSync(to).size;
  console.log(`  ${from.split(/[\\/]/).pop().padEnd(26)} -> ${to.replace(ROOT + '\\', '').replace(ROOT + '/', '')}  (${(bytes / 1024).toFixed(1)} kB)`);
}

function main() {
  if (!existsSync(THREE_LIBS)) {
    console.error('[copy_decoders] node_modules/three/examples/jsm/libs is missing — run `npm install` first.');
    process.exitCode = 1;
    return;
  }
  const version = threeVersion();
  console.log(`[copy_decoders] three.js version: ${version ?? 'unknown'}`);

  let copied = 0;
  for (const fam of FAMILIES) {
    if (!existsSync(fam.src)) {
      console.error(`[copy_decoders] missing source folder: ${fam.src}`);
      process.exitCode = 1;
      continue;
    }
    mkdirSync(fam.dest, { recursive: true });
    console.log(`[copy_decoders] ${fam.name} -> ${fam.dest.replace(ROOT + '\\', '').replace(ROOT + '/', '')}`);
    for (const file of fam.files) {
      const from = join(fam.src, file);
      if (!existsSync(from)) {
        console.error(`[copy_decoders]   MISSING ${file}`);
        process.exitCode = 1;
        continue;
      }
      copyFile(from, join(fam.dest, file));
      copied++;
    }
    for (const extra of fam.extra ?? []) {
      const dir = join(fam.dest, extra.destName);
      mkdirSync(dir, { recursive: true });
      for (const file of extra.to) {
        const from = join(extra.from, file);
        if (!existsSync(from)) continue;
        copyFile(from, join(dir, file));
        copied++;
      }
    }
  }

  // record the version so the runtime can assert it matches the build
  writeFileSync(
    resolve(ROOT, 'public', 'decoders.json'),
    JSON.stringify({ three: version, basis: './basis/', draco: './draco/' }, null, 2),
  );
  console.log(`[copy_decoders] done — ${copied} file(s) copied.`);
}

main();
