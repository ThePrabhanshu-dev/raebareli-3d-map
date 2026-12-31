import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyZone, collectMajorSegments, distToMajor, setZoneContext, zoneOfBuilding, zonePalette,
} from '../src/world/Zones';
import type { BuildingItem, ChunkData } from '../src/world/types';

function chunkWithMajorRoad(): ChunkData {
  return {
    roads: [
      { id: 'r1', h: 'trunk', n: 'Test Road', w: 10, ow: false, b: false, p: [0, 0, 200, 0], e: [] },
      { id: 'r2', h: 'residential', w: 4, ow: false, b: false, p: [0, 100, 200, 100], e: [] },
    ],
  } as unknown as ChunkData;
}

test('classifyZone uses the real anchors (home, city radius, major road, kind)', () => {
  setZoneContext({});
  // Prabhanshu Shukla's house (Civil Lines)
  assert.equal(classifyZone(62, -14.55, 0, 30), 'civil');
  // far outside the city radius -> village edge
  assert.equal(classifyZone(5000, 5000, 0, 30), 'village');
  // commercial inside the city -> bazaar
  assert.equal(classifyZone(700, 400, 1, 30), 'bazaar');
  // house fronting a major road inside the city -> bazaar
  assert.equal(classifyZone(700, 400, 0, 10), 'bazaar');
  // house away from major roads inside the city -> mohalla
  assert.equal(classifyZone(700, 400, 0, 30), 'mohalla');
});

test('distToMajor measures distance to the nearest major segment and caps at the limit', () => {
  assert.deepEqual(collectMajorSegments(chunkWithMajorRoad()).length, 1);
  const majors = collectMajorSegments(chunkWithMajorRoad());
  const d = distToMajor(50, 10, majors);
  assert.ok(Math.abs(d - 10) < 1e-6);
  assert.equal(distToMajor(50, 500, majors, 40), 40);
});

test('zoneOfBuilding uses the footprint centroid', () => {
  const majors = collectMajorSegments(chunkWithMajorRoad());
  const near = { p: [700, 395, 704, 395, 704, 402, 700, 402], k: 0 } as unknown as BuildingItem;
  assert.equal(zoneOfBuilding(near, majors), 'mohalla');
});

test('zonePalette returns a colour for every zone and clamps unknown kinds', () => {
  const zones = ['bazaar', 'civil', 'mohalla', 'village'] as const;
  for (const z of zones) {
    for (let k = 0; k <= 4; k++) {
      const cols = zonePalette(z, k);
      assert.ok(cols.length >= 2);
      for (const c of cols) assert.match(c, /^#[0-9a-f]{6}$/i);
    }
    assert.deepEqual(zonePalette(z, 99), zonePalette(z, 4));
    assert.deepEqual(zonePalette(z, -3), zonePalette(z, 0));
  }
});
