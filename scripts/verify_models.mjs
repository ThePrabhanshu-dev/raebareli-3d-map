#!/usr/bin/env node
/**
 * verify_models.mjs
 * -----------------------------------------------------------------------------
 * Verifies every glTF/GLB that ships with the game against the project
 * budgets and runs the official glTF validator on it.
 *
 *   node scripts/verify_models.mjs                 # public/models
 *   node scripts/verify_models.mjs assets_raw/models
 *
 * The same numbers are enforced by `npm run compress:models`, this script is
 * the gate that keeps a hand edited or newly dropped model inside the
 * budget. See docs/ASSET_PIPELINE.md for the full table.
 *
 * Budgets
 *   vehicle_*     <= 25 000 triangles | <= 1.5 MB | <= 5 draw calls
 *   pedestrian_*  <=  8 000 triangles | <= 500 kB  | <= 64 bones
 *   hero_*        <= 60 000 triangles | <= 4 MB
 *   other         <= 100 000 triangles | <= 8 MB
 *
 * Exits with code 1 when a model breaks a budget or fails validation.
 */
import { readdirSync, statSync, existsSync } from 'node:fs';
import { join, extname, relative, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import validatorPkg from 'gltf-validator';

// gltf-validator is a CommonJS module
const { validateBytes } = validatorPkg;

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MB = 1024 * 1024;

/** @type {Record<string, {tris?: number, bytes?: number, drawCalls?: number, bones?: number, label: string}>} */
const BUDGETS = {
  vehicle: { tris: 25000, bytes: 1.5 * MB, drawCalls: 5, label: 'vehicle' },
  pedestrian: { tris: 8000, bytes: 500 * 1024, bones: 64, label: 'pedestrian' },
  hero: { tris: 60000, bytes: 4 * MB, label: 'hero' },
  prop: { tris: 20000, bytes: 1 * MB, label: 'prop' },
  default: { tris: 100000, bytes: 8 * MB, label: 'asset' },
};

/** Picks the budget that applies to a file name. */
function budgetFor(name) {
  const lower = name.toLowerCase();
  for (const key of Object.keys(BUDGETS)) {
    if (key === 'default') continue;
    if (lower.startsWith(`${key}_`) || lower.includes(`_${key}`)) return BUDGETS[key];
  }
  return BUDGETS.default;
}

/** Recursively collects every .glb / .gltf file below `dir`. */
function collect(dir) {
  const out = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (['.glb', '.gltf'].includes(extname(entry.name).toLowerCase())) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

/** Triangle / bone / draw call metrics read from the glTF document. */
async function metrics(io, file) {
  const doc = await io.read(file);
  let tris = 0;
  let drawCalls = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      drawCalls += 1;
      const indices = prim.getIndices();
      const position = prim.getAttribute('POSITION');
      const count = indices ? indices.getCount() : position ? position.getCount() : 0;
      tris += Math.floor(count / 3);
    }
  }
  let bones = 0;
  for (const skin of doc.getRoot().listSkins()) bones = Math.max(bones, skin.listJoints().length);
  return { tris, drawCalls, bones, materials: doc.getRoot().listMaterials().length };
}

const fmtBytes = (n) => (n >= MB ? `${(n / MB).toFixed(2)} MB` : `${Math.round(n / 1024)} kB`);
const pad = (s, n) => String(s).padEnd(n);

async function main() {
  const target = process.argv[2] ? join(ROOT, process.argv[2]) : join(ROOT, 'public', 'models');
  if (!existsSync(target)) {
    console.error(`✖ model directory not found: ${relative(ROOT, target)}`);
    process.exit(1);
  }

  const files = collect(target);
  if (files.length === 0) {
    console.log(`✔ no models in ${relative(ROOT, target)} - nothing to verify.`);
    console.log('  (drop raw GLBs into assets_raw/models and run: npm run compress:models)');
    return;
  }

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  let failures = 0;

  console.log(`Verifying ${files.length} model(s) in ${relative(ROOT, target)}\n`);

  for (const file of files) {
    const name = basename(file);
    const size = statSync(file).size;
    const budget = budgetFor(name);
    const problems = [];

    let m = null;
    try {
      m = await metrics(io, file);
    } catch (err) {
      problems.push(`could not read the document: ${err.message}`);
    }

    // official glTF validation (same engine the CLI uses)
    let report = null;
    try {
      const buffer = new Uint8Array(await readFile(file));
      report = await validateBytes(buffer, {
        uri: name,
        externalResourceFunction: async (uri) => new Uint8Array(await readFile(join(file, '..', uri))),
      });
    } catch (err) {
      problems.push(`validation failed to run: ${err.message}`);
    }

    if (m) {
      if (budget.tris && m.tris > budget.tris) problems.push(`${m.tris} triangles > ${budget.tris}`);
      if (budget.bytes && size > budget.bytes) problems.push(`${fmtBytes(size)} > ${fmtBytes(budget.bytes)}`);
      if (budget.drawCalls && m.drawCalls > budget.drawCalls) problems.push(`${m.drawCalls} draw calls > ${budget.drawCalls}`);
      if (budget.bones && m.bones > budget.bones) problems.push(`${m.bones} bones > ${budget.bones}`);
    }

    const errors = report ? report.issues.numErrors : 0;
    const warnings = report ? report.issues.numWarnings : 0;
    if (errors > 0) problems.push(`${errors} glTF validation error(s)`);

    const status = problems.length ? '✖' : '✔';
    console.log(
      `${status} ${pad(name, 34)} ${pad(budget.label, 10)} ` +
        `${pad(m ? `${m.tris} tris` : 'n/a', 14)} ${pad(fmtBytes(size), 10)} ` +
        `${pad(m ? `${m.drawCalls} draws` : 'n/a', 13)} ${pad(m ? `${m.bones} bones` : 'n/a', 12)}` +
        `${report ? `${errors} err / ${warnings} warn` : 'not validated'}`,
    );
    for (const p of problems) console.log(`    ↳ ${p}`);
    if (problems.length) failures += 1;
  }

  console.log('');
  if (failures > 0) {
    console.error(`✖ ${failures} model(s) violate the budget or failed validation.`);
    process.exit(1);
  }
  console.log('✔ all models are inside the budget and validate cleanly.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
