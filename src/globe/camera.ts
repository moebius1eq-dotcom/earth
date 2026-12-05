/**
 * Pure camera maths for the globe. No MapLibre imports, so it is unit-testable.
 *
 * Two facts about MapLibre's globe drive everything here:
 *
 * 1. The sphere's radius in pixels is `worldSize / (2π · cos(lat))` with
 *    `worldSize = 512 · 2^zoom`, so the same zoom is a bigger planet near the poles.
 * 2. The camera is a perspective camera sitting `1.5 × viewportHeight` away from
 *    the surface point at the centre of the view (vertical field of view
 *    2·atan(1/3) ≈ 36.87°). The disc you actually see is therefore SMALLER than
 *    the sphere's radius suggests: its outline is where sight lines touch the
 *    sphere, not the sphere's widest cross-section.
 *
 * Anything that reasons about "how big is the planet on screen" has to go
 * through these helpers rather than through a raw zoom.
 */

const TILE = 512;
const DEG = Math.PI / 180;
/** Beyond this latitude cos() is clamped so the maths never blows up at the poles. */
const MAX_LAT = 85;
/** Camera distance to the view centre, in viewport heights (MapLibre's default field of view). */
const CAMERA_DISTANCE_IN_VIEWPORTS = 1.5;

const cosLat = (lat: number) => Math.cos(Math.min(MAX_LAT, Math.abs(lat)) * DEG);

/** Radius of the sphere itself in CSS pixels (not what you see; see `planetDiameterPx`). */
export function sphereRadiusPx(zoom: number, lat: number): number {
  return (TILE * 2 ** zoom) / (2 * Math.PI * cosLat(lat));
}

/** Diameter of the planet's visible disc, in CSS pixels, for a viewport of the given height. */
export function planetDiameterPx(zoom: number, lat: number, viewportHeight: number): number {
  const f = CAMERA_DISTANCE_IN_VIEWPORTS * Math.max(1, viewportHeight);
  const R = sphereRadiusPx(zoom, lat);
  // tangent-cone radius of a sphere of radius R whose centre is f + R away, projected at distance f
  return (2 * f * R) / Math.sqrt(f * f + 2 * f * R);
}

/** Inverse of `planetDiameterPx`: the zoom at which the visible disc has the given diameter. */
export function zoomForDiameter(diameterPx: number, lat: number, viewportHeight: number): number {
  const f = CAMERA_DISTANCE_IN_VIEWPORTS * Math.max(1, viewportHeight);
  const r = Math.max(0.5, diameterPx / 2);
  const R = (r * r + r * Math.sqrt(r * r + f * f)) / f;
  return Math.log2((R * 2 * Math.PI * cosLat(lat)) / TILE);
}

/**
 * Zoom that makes the planet fill `fraction` of the shorter side of the
 * available area. `viewportHeight` is the full canvas height (it sets the
 * camera distance); it differs from `height` when UI panels cover part of the canvas.
 */
export function fitZoom(
  width: number,
  height: number,
  lat: number,
  fraction: number,
  viewportHeight: number = height,
): number {
  return zoomForDiameter(Math.min(width, height) * fraction, lat, viewportHeight);
}

/** Great-circle distance in kilometres. */
export function distanceKm(a: readonly [number, number], b: readonly [number, number]): number {
  const dLat = (b[1] - a[1]) * DEG;
  const dLng = (b[0] - a[0]) * DEG;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * DEG) * Math.cos(b[1] * DEG) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * Fly-to timing: short hops are quick, long ones are capped.
 * 600 ms for no travel, up to 1 900 ms from 12 000 km on, plus up to 300 ms for a large zoom change.
 */
export function flyDurationMs(distKm: number, zoomDelta: number): number {
  const travel = Math.min(1, distKm / 12000);
  const zoom = Math.min(1, Math.abs(zoomDelta) / 6);
  return Math.round(600 + 1300 * Math.sqrt(travel) + 300 * zoom);
}

/**
 * Is `point` on the side of the globe the camera can see, for a view centred on `center`?
 * The perspective camera sees less than a hemisphere: the horizon lies where sight lines touch
 * the sphere, `acos(R / (R + d))` of arc away from the centre.
 */
export function isFacingCamera(
  center: readonly [number, number],
  point: readonly [number, number],
  zoom: number,
  viewportHeight: number,
): boolean {
  const R = sphereRadiusPx(zoom, center[1]);
  const d = CAMERA_DISTANCE_IN_VIEWPORTS * Math.max(1, viewportHeight);
  const horizon = Math.acos(R / (R + d));
  return distanceKm(center, point) / 6371 < horizon;
}

/**
 * The direction the bulk of a set of points lies in: [lng, lat] of the mean of their unit
 * vectors. Null when they are spread so evenly round the planet that no side is "the front".
 */
export function meanDirection(points: readonly (readonly [number, number])[]): [number, number] | null {
  if (points.length === 0) return null;
  let x = 0;
  let y = 0;
  let z = 0;
  for (const [lng, lat] of points) {
    const c = Math.cos(lat * DEG);
    x += c * Math.cos(lng * DEG);
    y += c * Math.sin(lng * DEG);
    z += Math.sin(lat * DEG);
  }
  const length = Math.hypot(x, y, z) / points.length;
  if (length < 0.15) return null;
  return [Math.atan2(y, x) / DEG, Math.atan2(z, Math.hypot(x, y)) / DEG];
}

/**
 * The deepest zoom, within [minZoom, maxZoom], at which every point is on the visible side of
 * the globe and inside a `2·halfWidth × 2·halfHeight` rectangle around the view centre (north
 * up, no tilt). Null when the points do not fit even at `minZoom`.
 *
 * MapLibre's own `fitBounds` cannot be used for this on a globe: it frames the box against the
 * whole canvas and ignores the area reserved for UI.
 */
export function fitZoomForPoints(
  center: readonly [number, number],
  points: readonly (readonly [number, number])[],
  halfWidth: number,
  halfHeight: number,
  viewportHeight: number,
  minZoom: number,
  maxZoom: number,
): number | null {
  if (points.length === 0 || !(halfWidth > 0) || !(halfHeight > 0)) return null;
  const f = CAMERA_DISTANCE_IN_VIEWPORTS * Math.max(1, viewportHeight);
  const lat0 = center[1] * DEG;
  const sin0 = Math.sin(lat0);
  const cos0 = Math.cos(lat0);
  // unit vectors in the camera frame: x east, y north, z towards the camera
  const local = points.map(([lng, lat]) => {
    const dLng = (lng - center[0]) * DEG;
    const sin = Math.sin(lat * DEG);
    const cos = Math.cos(lat * DEG);
    return {
      x: cos * Math.sin(dLng),
      y: cos0 * sin - sin0 * cos * Math.cos(dLng),
      z: sin0 * sin + cos0 * cos * Math.cos(dLng),
    };
  });
  const fits = (zoom: number) => {
    const R = sphereRadiusPx(zoom, center[1]);
    const horizon = R / (R + f);
    for (const v of local) {
      if (v.z <= horizon) return false;
      // perspective: a surface point R·(1 - z) further away than the view centre
      const scale = (f * R) / (f + R * (1 - v.z));
      if (Math.abs(scale * v.x) > halfWidth || Math.abs(scale * v.y) > halfHeight) return false;
    }
    return true;
  };
  if (!fits(minZoom)) return null;
  if (maxZoom <= minZoom || fits(maxZoom)) return Math.max(minZoom, maxZoom);
  let lo = minZoom;
  let hi = maxZoom;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

export interface LngLatBox {
  west: number;
  south: number;
  east: number;
  north: number;
  /** longitudinal extent in degrees, 0..360 */
  spanLng: number;
}

/**
 * Smallest lng/lat box around a set of points, antimeridian-aware:
 * the box is anchored at the largest empty gap in longitude, so points on
 * both sides of 180° produce a box with `east > 180` instead of one that
 * wraps the whole planet.
 */
export function boundsOf(points: readonly (readonly [number, number])[]): LngLatBox | null {
  if (points.length === 0) return null;
  let south = 90;
  let north = -90;
  const lngs: number[] = [];
  for (const [lng, lat] of points) {
    if (lat < south) south = lat;
    if (lat > north) north = lat;
    lngs.push(((((lng + 180) % 360) + 360) % 360) - 180);
  }
  lngs.sort((a, b) => a - b);
  // find the widest gap between consecutive longitudes (including the wrap gap)
  let gap = lngs[0] + 360 - lngs[lngs.length - 1];
  let start = 0;
  for (let i = 1; i < lngs.length; i++) {
    const g = lngs[i] - lngs[i - 1];
    if (g > gap) {
      gap = g;
      start = i;
    }
  }
  const west = lngs[start];
  const spanLng = 360 - gap;
  return {west, south, east: west + spanLng, north, spanLng};
}

/**
 * Wheel delta (pixels, as a ctrl+wheel pinch event) that makes MapLibre's
 * scroll-zoom handler scale the map by `ratio`.
 *
 * MapLibre turns a trackpad delta d into the scale `2 / (1 + exp(-|d| / 100))`
 * (inverted when zooming out), so this is that curve solved for d. The ratio
 * is capped at 1.6 per call, far more than one frame of a real pinch.
 */
export function pinchRatioToWheelDelta(ratio: number): number {
  if (!(ratio > 0) || ratio === 1) return 0;
  const zoomIn = ratio > 1;
  const scale = Math.min(1.6, zoomIn ? ratio : 1 / ratio);
  const magnitude = -Math.log(2 / scale - 1) * 100;
  // wheel-up (negative delta) zooms in
  return zoomIn ? -magnitude : magnitude;
}
