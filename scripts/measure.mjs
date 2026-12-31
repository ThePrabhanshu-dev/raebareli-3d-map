/**
 * scripts/measure.mjs
 * Phase 0 / Phase 8 baseline: drives the real game in headless Chromium,
 * teleports to four real places on the High and Low tiers, and records FPS,
 * draw calls, triangles, loaded chunks, streaming time and memory. Saves PNG
 * screenshots.
 *
 * Usage: node scripts/measure.mjs [url] [outDir]
 *   url    default http://127.0.0.1:5173/
 *   outDir default docs/baseline
 * Note: FPS in headless Chromium uses the software/ANGLE renderer of this
 * machine, so treat it as a relative number, not a phone/desktop guarantee.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const URL = process.argv[2] ?? 'http://127.0.0.1:5173/';
const OUT = process.argv[3] ?? 'docs/baseline';
const SETTLE_MS = Number(process.env.SETTLE_MS || 10000);
fs.mkdirSync(OUT, { recursive: true });

function findChrome() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const base = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');
  if (fs.existsSync(base)) {
    for (const d of fs.readdirSync(base).sort().reverse()) {
      if (!d.startsWith('chromium-')) continue;
      for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-linux/chrome', 'chrome-linux64/chrome']) {
        const p = path.join(base, d, rel);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  for (const p of [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ]) if (fs.existsSync(p)) return p;
  return undefined;
}

const exe = findChrome();
if (!exe) { console.error('No Chromium/Chrome found. Set CHROME_PATH.'); process.exit(1); }

const browser = await chromium.launch({
  executablePath: exe,
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#play-btn:not([disabled])', { timeout: 90000 });
await page.screenshot({ path: path.join(OUT, '00-start-screen.png') });
await page.click('#play-btn');
await page.waitForTimeout(1500);

const places = await page.evaluate(() => {
  const g = window.__up33;
  const m = g.manifest;
  const c = m.landmarks.chaurahas[0];
  return [
    { id: 'home', label: "Prabhanshu Shukla's house (Civil Lines)", x: m.landmarks.home?.x ?? m.spawn.x, z: m.landmarks.home?.z ?? m.spawn.z, yaw: m.spawn.yaw },
    { id: 'station', label: 'Rae Bareli Junction', x: m.landmarks.station.x, z: m.landmarks.station.z, yaw: 0 },
    { id: 'chauraha', label: `${c.deg}-way chauraha`, x: c.x, z: c.z, yaw: 0 },
    // Sai River bridge where the trunk road crosses the river (OSM bridge=yes next to the Sai waterway)
    { id: 'bridge', label: 'Sai River bridge (trunk road)', x: -2220, z: -473, yaw: 0.6 },
  ];
});

const results = [];
for (const tier of ['High', 'Low']) {
  for (const place of places) {
    // Teleport to the nearest road node so we never stand inside a building.
    // Then watch the whole settle window frame by frame: streaming hitches
    // (long frames), time until every wanted chunk is loaded, and the CPU time
    // the chunk builder spent synchronously on the main thread.
    const stream = await page.evaluate(async ({ place, tier, settleMs }) => {
      const g = window.__up33;
      g.quality.setMode(tier);
      g.applyQuality();
      const node = g.nav.nearest(place.x, place.z, 14);
      let tx = place.x, tz = place.z, yaw = place.yaw;
      if (node >= 0) {
        tx = g.nav.xs[node]; tz = g.nav.zs[node];
        // face the place (so the bridge shot looks across the river)
        const deg = g.nav.outCount(node);
        if (place.id === 'bridge' && deg > 0) {
          const to = g.nav.outTo(node, 0);
          yaw = Math.atan2(g.nav.xs[to] - tx, g.nav.zs[to] - tz);
        }
      }
      g.player.teleport(tx, tz, yaw);
      g.rig.snap();
      if (typeof g.rig.resetUserLook === 'function') g.rig.resetUserLook();
      g.mgr.resetBuildStats();
      const dts = [];
      // streaming is settled when no fetch is pending and every ready chunk is built
      let msToSettled = -1;
      let loadedAtAll = 0;
      let wantedAtAll = 0;
      const t0 = performance.now();
      let last = t0;
      await new Promise((resolve) => {
        const loop = (t) => {
          const dt = t - last;
          last = t;
          if (dt > 0 && dt < 2000) dts.push(dt);
          const el = t - t0;
          if (msToSettled < 0 && g.mgr.pendingCount === 0 && g.mgr.wantedCount > 0) {
            msToSettled = Math.round(el);
            loadedAtAll = g.mgr.active.size;
            wantedAtAll = g.mgr.wantedCount;
          }
          if (el >= settleMs) resolve(); else requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
      });
      const sorted = dts.slice().sort((a, b) => a - b);
      const pct = (p) => (sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))].toFixed(1) : 0);
      return {
        settleMs,
        streamFrames: dts.length,
        streamP95FrameMs: pct(0.95),
        streamMaxFrameMs: sorted.length ? +sorted[sorted.length - 1].toFixed(1) : 0,
        streamLongFrames: dts.filter((d) => d > 100).length,
        msToStreamSettled: msToSettled,
        chunksLoadedAtSettled: loadedAtAll,
        chunksWantedAtSettled: wantedAtAll,
        chunksLoadedAfterSettle: g.mgr.active.size,
        pendingAfterSettle: g.mgr.pendingCount,
        chunkBuildCpuMsTotal: +g.mgr.buildMsTotal.toFixed(1),
        chunkBuildCpuMsMax: +g.mgr.buildMsMax.toFixed(1),
        chunkBuildCount: g.mgr.buildMsCount,
      };
    }, { place, tier, settleMs: SETTLE_MS });
    const stats = await page.evaluate(async () => {
      const g = window.__up33;
      const info = g.renderer.info;
      info.autoReset = false;
      info.reset();
      let frames = 0;
      const t0 = performance.now();
      await new Promise((resolve) => {
        const loop = () => {
          frames++;
          if (performance.now() - t0 >= 3000) resolve(); else requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
      });
      const ms = performance.now() - t0;
      const calls = info.render.calls, tris = info.render.triangles, points = info.render.points, lines = info.render.lines;
      info.autoReset = true;
      const q = g.quality;
      // triangle split by chunk mesh type (walls, detail, roof props, terrain, roads ...)
      // and how many of those triangles are actually visible in the current LOD set.
      const trisByMesh = {};
      const visibleTrisByMesh = {};
      for (const ch of g.mgr.active.values()) {
        for (const o of ch.group.children) {
          if (!o.geometry) continue;
          const k = String(o.name).replace(/_[-0-9]+\\|[-0-9]+$/, '');
          const g2 = o.geometry;
          const n = g2.index ? g2.index.count / 3 : (g2.attributes.position ? g2.attributes.position.count / 3 : 0);
          const total = Math.round(n * (o.isInstancedMesh ? o.count : 1));
          trisByMesh[k] = (trisByMesh[k] || 0) + total;
          if (o.visible) visibleTrisByMesh[k] = (visibleTrisByMesh[k] || 0) + total;
        }
      }
      return {
        trisByMesh,
        visibleTrisByMesh,
        fps: +(frames / (ms / 1000)).toFixed(1),
        frameMs: +(ms / frames).toFixed(2),
        drawCallsPerFrame: Math.round(calls / frames),
        trianglesPerFrame: Math.round(tris / frames),
        pointsPerFrame: Math.round(points / frames),
        linesPerFrame: Math.round(lines / frames),
        tier: q.tier,
        smoothedFps: +q.fps.toFixed(1),
        chunksLoaded: g.mgr.active.size,
        chunksWanted: g.mgr.wantedCount,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        px: +g.player.x.toFixed(1), pz: +g.player.z.toFixed(1),
      };
    });
    const name = `${tier.toLowerCase()}-${place.id}.png`;
    await page.screenshot({ path: path.join(OUT, name) });
    const row = { tier, place: place.id, label: place.label, screenshot: path.join(OUT, name).replace(/\\/g, '/'), ...stream, ...stats };
    results.push(row);
    console.log(JSON.stringify(row));
  }
}

// renderer info for the report (not a real-GPU guarantee)
const gpu = await page.evaluate(() => {
  try {
    const g = window.__up33;
    const gl = g.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  } catch (e) { return String(e); }
});
fs.writeFileSync(path.join(OUT, 'phase0.json'), JSON.stringify({ url: URL, at: new Date().toISOString(), gpu, errors, results }, null, 2));
console.log('GPU:', gpu, 'errors:', errors.length);
if (errors.length) console.log(errors.slice(0, 5).join('\n'));
await browser.close();
