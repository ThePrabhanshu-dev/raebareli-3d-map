/**
 * Projection.ts
 * Equirectangular tangent-plane projection around Raebareli city centre.
 * These constants MUST match scripts/bake_chunks.mjs.
 *   East  = +X, North = -Z, units = meters, R = 6378137 (WGS-84 equatorial radius).
 */
export const ORIGIN = { lat: 26.2236, lon: 81.2403, R: 6378137 } as const;

const DEG = Math.PI / 180;
const M_PER_DEG_LAT = ORIGIN.R * DEG;
const M_PER_DEG_LON = ORIGIN.R * DEG * Math.cos(ORIGIN.lat * DEG);

/** (lat, lon) degrees -> local meters (x east, z south). */
export function project(lat: number, lon: number): [number, number] {
  return [(lon - ORIGIN.lon) * M_PER_DEG_LON, -(lat - ORIGIN.lat) * M_PER_DEG_LAT];
}

/** local meters -> (lat, lon) degrees. */
export function unproject(x: number, z: number): { lat: number; lon: number } {
  return {
    lat: ORIGIN.lat - z / M_PER_DEG_LAT,
    lon: ORIGIN.lon + x / M_PER_DEG_LON,
  };
}

export function formatLatLon(x: number, z: number): string {
  const ll = unproject(x, z);
  return `${ll.lat.toFixed(5)}° N, ${ll.lon.toFixed(5)}° E`;
}
