import {describe, expect, it} from 'vitest';
import {
  boundsOf,
  distanceKm,
  fitZoom,
  fitZoomForPoints,
  flyDurationMs,
  isFacingCamera,
  meanDirection,
  planetDiameterPx,
  sphereRadiusPx,
  zoomForDiameter,
} from '../src/globe/camera';

const SHANGHAI: [number, number] = [121.4737, 31.2304];
const BEIJING: [number, number] = [116.4074, 39.9042];
const LONDON: [number, number] = [-0.1278, 51.5074];
const NEW_YORK: [number, number] = [-74.006, 40.7128];
const SYDNEY: [number, number] = [151.2093, -33.8688];
const SINGAPORE: [number, number] = [103.8198, 1.3521];
const TOKYO: [number, number] = [139.6917, 35.6895];
const SAN_FRANCISCO: [number, number] = [-122.4194, 37.7749];
const DUBAI: [number, number] = [55.2708, 25.2048];

/** Camera distance in viewport heights for MapLibre's default field of view (2·atan(1/3)). */
const CAMERA_DISTANCE = 1.5;
const HEIGHTS = [320, 800, 1440];
const LATS = [0, 30, -33.87, 64.15, 85, 90, -90];

describe('sphereRadiusPx', () => {
  it('is worldSize / 2π at the equator', () => {
    expect(sphereRadiusPx(0, 0)).toBeCloseTo(512 / (2 * Math.PI), 9);
    expect(sphereRadiusPx(3, 0)).toBeCloseTo((512 * 8) / (2 * Math.PI), 9);
  });

  it('doubles with every zoom level', () => {
    for (const lat of [0, 31.2, -45, 70]) {
      expect(sphereRadiusPx(5, lat) / sphereRadiusPx(4, lat)).toBeCloseTo(2, 12);
      expect(sphereRadiusPx(2.5, lat) / sphereRadiusPx(1.5, lat)).toBeCloseTo(2, 12);
    }
  });

  it('grows with latitude by 1 / cos(lat)', () => {
    expect(sphereRadiusPx(2, 60) / sphereRadiusPx(2, 0)).toBeCloseTo(2, 9);
    expect(sphereRadiusPx(2, 45) / sphereRadiusPx(2, 0)).toBeCloseTo(Math.SQRT2, 9);
  });

  it('is symmetric about the equator', () => {
    expect(sphereRadiusPx(3, -37.8)).toBe(sphereRadiusPx(3, 37.8));
  });

  it('clamps latitude at 85° so the poles stay finite', () => {
    expect(sphereRadiusPx(1, 90)).toBe(sphereRadiusPx(1, 85));
    expect(sphereRadiusPx(1, -89.9)).toBe(sphereRadiusPx(1, 85));
    expect(Number.isFinite(sphereRadiusPx(1, 90))).toBe(true);
    expect(sphereRadiusPx(1, 85)).toBeGreaterThan(sphereRadiusPx(1, 84));
  });
});

describe('planetDiameterPx', () => {
  it('matches the tangent-cone geometry computed independently with angles', () => {
    for (const h of HEIGHTS) {
      for (const lat of [0, 40, -70]) {
        for (const zoom of [-1, 0, 1.3, 4, 9]) {
          const f = CAMERA_DISTANCE * h;
          const R = sphereRadiusPx(zoom, lat);
          // sight lines touching a sphere whose centre is f + R away open at asin(R / (f + R))
          const expected = 2 * f * Math.tan(Math.asin(R / (f + R)));
          const got = planetDiameterPx(zoom, lat, h);
          expect(Math.abs(got - expected) / expected).toBeLessThan(1e-9);
        }
      }
    }
  });

  it('is always smaller than the sphere itself (perspective hides the limb)', () => {
    for (const h of HEIGHTS) {
      for (const zoom of [-2, 0, 2, 6, 12]) {
        expect(planetDiameterPx(zoom, 20, h)).toBeLessThan(2 * sphereRadiusPx(zoom, 20));
      }
    }
  });

  it('approaches the full sphere diameter when the planet is tiny on screen', () => {
    const zoom = -6;
    expect(planetDiameterPx(zoom, 0, 1000) / (2 * sphereRadiusPx(zoom, 0))).toBeGreaterThan(0.999);
  });

  it('grows with zoom, but slower than the sphere once the planet fills the view', () => {
    let prev = 0;
    for (let zoom = -2; zoom <= 16; zoom += 0.5) {
      const d = planetDiameterPx(zoom, 30, 800);
      expect(d).toBeGreaterThan(prev);
      prev = d;
    }
    // far zoomed in the visible disc tends to √(2·f·R): one zoom level is ×√2, not ×2
    expect(planetDiameterPx(16, 0, 800) / planetDiameterPx(15, 0, 800)).toBeCloseTo(Math.SQRT2, 2);
    expect(planetDiameterPx(-5, 0, 800) / planetDiameterPx(-6, 0, 800)).toBeCloseTo(2, 1);
  });

  it('shows more of the sphere from a taller viewport (camera further away)', () => {
    expect(planetDiameterPx(2, 0, 1600)).toBeGreaterThan(planetDiameterPx(2, 0, 800));
  });

  it('is symmetric about the equator and clamped at the poles', () => {
    expect(planetDiameterPx(3, -37.8, 800)).toBe(planetDiameterPx(3, 37.8, 800));
    expect(planetDiameterPx(1, 90, 800)).toBe(planetDiameterPx(1, 85, 800));
    expect(Number.isFinite(planetDiameterPx(1, 90, 800))).toBe(true);
  });

  it('treats a collapsed viewport as one pixel tall instead of dividing by zero', () => {
    expect(planetDiameterPx(2, 0, 0)).toBe(planetDiameterPx(2, 0, 1));
    expect(planetDiameterPx(2, 0, -100)).toBe(planetDiameterPx(2, 0, 1));
    expect(Number.isFinite(planetDiameterPx(2, 0, 0))).toBe(true);
  });
});

describe('zoomForDiameter', () => {
  it('inverts planetDiameterPx: zoom → diameter → zoom', () => {
    for (const h of HEIGHTS) {
      for (const lat of LATS) {
        for (const zoom of [-1, 0, 0.75, 2, 5.5, 12, 18]) {
          expect(zoomForDiameter(planetDiameterPx(zoom, lat, h), lat, h)).toBeCloseTo(zoom, 8);
        }
      }
    }
  });

  it('inverts planetDiameterPx: diameter → zoom → diameter', () => {
    for (const h of HEIGHTS) {
      for (const lat of LATS) {
        for (const px of [1, 320, 640, 1024, 50_000]) {
          const back = planetDiameterPx(zoomForDiameter(px, lat, h), lat, h);
          expect(Math.abs(back - px) / px).toBeLessThan(1e-9);
        }
      }
    }
  });

  it('gives a lower zoom at high latitude for the same on-screen size', () => {
    // the sphere radius needed is the same, and radius ∝ 2^zoom / cos(lat): cos 60° = ½ is one level
    expect(zoomForDiameter(640, 60, 800)).toBeCloseTo(zoomForDiameter(640, 0, 800) - 1, 9);
    expect(zoomForDiameter(640, 70, 800)).toBeLessThan(zoomForDiameter(640, 30, 800));
  });

  it('needs a higher zoom for a bigger disc', () => {
    let prev = -Infinity;
    for (const px of [10, 100, 400, 800, 1600, 6400]) {
      const z = zoomForDiameter(px, 30, 800);
      expect(z).toBeGreaterThan(prev);
      prev = z;
    }
  });

  it('treats diameters below one pixel as one pixel', () => {
    expect(zoomForDiameter(0, 0, 800)).toBe(zoomForDiameter(1, 0, 800));
    expect(zoomForDiameter(-50, 20, 800)).toBe(zoomForDiameter(1, 20, 800));
    expect(Number.isFinite(zoomForDiameter(0, 0, 800))).toBe(true);
  });

  it('treats a collapsed viewport as one pixel tall', () => {
    expect(zoomForDiameter(300, 0, 0)).toBe(zoomForDiameter(300, 0, 1));
    expect(Number.isFinite(zoomForDiameter(300, 0, 0))).toBe(true);
  });
});

describe('fitZoom', () => {
  it('makes the planet fill the given fraction of the shorter side', () => {
    for (const [w, h] of [
      [1280, 800],
      [800, 1280],
      [390, 844],
      [2560, 1440],
    ]) {
      for (const lat of [0, 30, -41.3, 64]) {
        for (const fraction of [0.42, 0.8, 1]) {
          const zoom = fitZoom(w, h, lat, fraction);
          const target = Math.min(w, h) * fraction;
          expect(Math.abs(planetDiameterPx(zoom, lat, h) - target) / target).toBeLessThan(1e-9);
        }
      }
    }
  });

  it('uses the available height as the viewport height by default', () => {
    expect(fitZoom(1280, 800, 30, 0.8)).toBe(fitZoom(1280, 800, 30, 0.8, 800));
    expect(fitZoom(1280, 800, 30, 0.8)).toBe(zoomForDiameter(640, 30, 800));
  });

  it('takes the camera distance from the full canvas when panels cover part of it', () => {
    // 600 px of free height inside a 900 px canvas: the disc must still be 0.8 × 600 px wide
    const zoom = fitZoom(1200, 600, 30, 0.8, 900);
    expect(planetDiameterPx(zoom, 30, 900)).toBeCloseTo(480, 6);
    expect(zoom).not.toBe(fitZoom(1200, 600, 30, 0.8));
  });

  it('only depends on the shorter side of the available area', () => {
    expect(fitZoom(1280, 800, 30, 0.8, 1000)).toBe(fitZoom(800, 1280, 30, 0.8, 1000));
    expect(fitZoom(5000, 800, 30, 0.8)).toBe(fitZoom(1280, 800, 30, 0.8));
  });

  it('zooms in for a larger viewport or a larger fraction', () => {
    expect(fitZoom(1600, 1600, 0, 0.8)).toBeGreaterThan(fitZoom(800, 800, 0, 0.8));
    expect(fitZoom(800, 800, 0, 0.9)).toBeGreaterThan(fitZoom(800, 800, 0, 0.5));
  });

  it('stays finite for a collapsed container', () => {
    expect(Number.isFinite(fitZoom(0, 0, 30, 0.8))).toBe(true);
  });
});

describe('distanceKm', () => {
  // Reference great-circle distances; 1 % tolerance covers the spherical-earth approximation.
  const pairs: [string, [number, number], [number, number], number][] = [
    ['Shanghai – Beijing', SHANGHAI, BEIJING, 1068],
    ['London – New York', LONDON, NEW_YORK, 5570],
    ['Sydney – Singapore', SYDNEY, SINGAPORE, 6300],
    ['Tokyo – San Francisco (across the antimeridian)', TOKYO, SAN_FRANCISCO, 8270],
  ];
  for (const [name, a, b, km] of pairs) {
    it(`${name} ≈ ${km} km`, () => {
      const d = distanceKm(a, b);
      expect(Math.abs(d - km) / km).toBeLessThan(0.01);
    });
  }

  it('is zero for identical points and symmetric', () => {
    expect(distanceKm(SHANGHAI, SHANGHAI)).toBe(0);
    expect(distanceKm(LONDON, SYDNEY)).toBeCloseTo(distanceKm(SYDNEY, LONDON), 9);
  });

  it('measures one degree on the equator as ~111.19 km', () => {
    expect(distanceKm([0, 0], [1, 0])).toBeCloseTo((Math.PI * 6371) / 180, 6);
    expect(distanceKm([0, 0], [0, 1])).toBeCloseTo((Math.PI * 6371) / 180, 6);
  });

  it('takes the short way across the antimeridian', () => {
    expect(distanceKm([179, 0], [-179, 0])).toBeCloseTo((2 * Math.PI * 6371) / 180, 6);
    expect(distanceKm([179.9, -17], [-179.9, -17])).toBeLessThan(25);
  });

  it('caps at half the circumference for antipodes', () => {
    const half = Math.PI * 6371;
    expect(distanceKm([0, 0], [180, 0])).toBeCloseTo(half, 6);
    expect(distanceKm([0, 90], [0, -90])).toBeCloseTo(half, 6);
    expect(distanceKm([30, 45], [-150, -45])).toBeCloseTo(half, 6);
  });

  it('ignores longitude at the poles', () => {
    expect(distanceKm([0, 90], [137, 90])).toBeCloseTo(0, 6);
  });
});

describe('flyDurationMs', () => {
  it('has a 600 ms floor', () => {
    expect(flyDurationMs(0, 0)).toBe(600);
  });

  it('has a 2 200 ms ceiling', () => {
    expect(flyDurationMs(20_000, 6)).toBe(2200);
    expect(flyDurationMs(1e9, 1e9)).toBe(2200);
  });

  it('stays within [600, 2200] and returns whole milliseconds', () => {
    for (const d of [0, 1, 50, 500, 3000, 8000, 12_000, 20_015]) {
      for (const dz of [-20, -6, -2.5, 0, 0.3, 4, 6, 15]) {
        const ms = flyDurationMs(d, dz);
        expect(ms).toBeGreaterThanOrEqual(600);
        expect(ms).toBeLessThanOrEqual(2200);
        expect(Number.isInteger(ms)).toBe(true);
      }
    }
  });

  it('never gets shorter as the distance grows', () => {
    let prev = -Infinity;
    for (let d = 0; d <= 20_000; d += 250) {
      const ms = flyDurationMs(d, 2);
      expect(ms).toBeGreaterThanOrEqual(prev);
      prev = ms;
    }
    expect(flyDurationMs(6000, 0)).toBeGreaterThan(flyDurationMs(100, 0));
  });

  it('never gets shorter as the zoom change grows, in either direction', () => {
    let prev = -Infinity;
    for (let dz = 0; dz <= 10; dz += 0.25) {
      const ms = flyDurationMs(1000, dz);
      expect(ms).toBeGreaterThanOrEqual(prev);
      prev = ms;
    }
    expect(flyDurationMs(1000, -3)).toBe(flyDurationMs(1000, 3));
    expect(flyDurationMs(0, 6)).toBe(900);
  });

  it('saturates: beyond 12 000 km or 6 zoom levels nothing changes', () => {
    expect(flyDurationMs(12_000, 0)).toBe(1900);
    expect(flyDurationMs(20_000, 0)).toBe(1900);
    expect(flyDurationMs(500, 6)).toBe(flyDurationMs(500, 12));
  });

  it('makes a short hop clearly quicker than a long haul', () => {
    const hop = flyDurationMs(distanceKm(SHANGHAI, [121.6, 31.2]), 0);
    const haul = flyDurationMs(distanceKm(SHANGHAI, NEW_YORK), 0);
    expect(hop).toBeLessThan(800);
    expect(haul).toBeGreaterThan(1800);
  });
});

describe('boundsOf', () => {
  it('returns null for no points', () => {
    expect(boundsOf([])).toBeNull();
  });

  // Longitudes come back through a wrap-around normalisation, so they can differ from the
  // input in the last bit (121.4737 → 121.47370000000001): compare with a tolerance.
  it('collapses to a zero-size box for a single point', () => {
    const box = boundsOf([SHANGHAI])!;
    expect(box.west).toBeCloseTo(SHANGHAI[0], 9);
    expect(box.east).toBe(box.west);
    expect(box.south).toBe(SHANGHAI[1]);
    expect(box.north).toBe(SHANGHAI[1]);
    expect(box.spanLng).toBe(0);
  });

  it('collapses to a zero-size box for co-located points', () => {
    const box = boundsOf([SINGAPORE, SINGAPORE, SINGAPORE])!;
    expect(box.spanLng).toBe(0);
    expect(box.west).toBeCloseTo(SINGAPORE[0], 9);
    expect(box.east).toBe(box.west);
    expect(box.south).toBe(SINGAPORE[1]);
    expect(box.north).toBe(SINGAPORE[1]);
  });

  it('boxes an ordinary set regardless of input order', () => {
    const expected = {west: -0.1278, east: 121.4737, south: 1.3521, north: 51.5074};
    for (const pts of [
      [LONDON, SINGAPORE, SHANGHAI],
      [SHANGHAI, LONDON, SINGAPORE],
      [SINGAPORE, SHANGHAI, LONDON],
    ]) {
      const box = boundsOf(pts)!;
      expect(box.west).toBeCloseTo(expected.west, 9);
      expect(box.east).toBeCloseTo(expected.east, 9);
      expect(box.south).toBe(expected.south);
      expect(box.north).toBe(expected.north);
      expect(box.spanLng).toBeCloseTo(121.6015, 9);
    }
  });

  it('spans both hemispheres in latitude', () => {
    const box = boundsOf([SYDNEY, TOKYO])!;
    expect(box.south).toBe(SYDNEY[1]);
    expect(box.north).toBe(TOKYO[1]);
  });

  it('crosses the antimeridian with east > 180 instead of wrapping the planet', () => {
    const box = boundsOf([
      [170, 10],
      [-170, -10],
    ])!;
    expect(box.west).toBe(170);
    expect(box.east).toBe(190);
    expect(box.spanLng).toBe(20);
    expect(box.south).toBe(-10);
    expect(box.north).toBe(10);
  });

  it('boxes a Pacific portfolio (Fiji, Auckland, Honolulu) across the date line', () => {
    const fiji: [number, number] = [177.385, -17.77];
    const auckland: [number, number] = [174.757, -36.841];
    const honolulu: [number, number] = [-158.12, 21.335];
    const box = boundsOf([honolulu, fiji, auckland])!;
    expect(box.west).toBeCloseTo(174.757, 9);
    expect(box.east).toBeCloseTo(201.88, 9);
    expect(box.spanLng).toBeCloseTo(27.123, 9);
    expect(box.south).toBe(-36.841);
    expect(box.north).toBe(21.335);
  });

  it('handles points sitting exactly on the antimeridian', () => {
    const box = boundsOf([
      [180, 0],
      [179, 5],
    ])!;
    expect(box.west).toBe(179);
    expect(box.east).toBe(180);
    expect(box.spanLng).toBe(1);

    const same = boundsOf([
      [180, 0],
      [-180, 0],
    ])!;
    expect(same.spanLng).toBe(0);
  });

  it('normalises longitudes given outside [-180, 180)', () => {
    // 190° is -170°, 530° is 170°: the same antimeridian pair as above.
    const box = boundsOf([
      [530, 10],
      [190, -10],
    ])!;
    expect(box.west).toBe(170);
    expect(box.east).toBe(190);
    expect(box.spanLng).toBe(20);
  });

  it('anchors the box at the widest empty gap for a world-wide set', () => {
    // Sorted by longitude the gaps are: San Francisco → New York 48°, → London 74°, → Dubai 55°,
    // → Shanghai 66°, → Sydney 30°, and back across the Pacific to San Francisco 86° (the widest).
    // So the box starts at San Francisco and runs east to Sydney without crossing the date line.
    const box = boundsOf([NEW_YORK, LONDON, SHANGHAI, SYDNEY, SAN_FRANCISCO, DUBAI])!;
    expect(box.west).toBeCloseTo(SAN_FRANCISCO[0], 9);
    expect(box.east).toBeCloseTo(SYDNEY[0], 9);
    expect(box.spanLng).toBeCloseTo(SYDNEY[0] - SAN_FRANCISCO[0], 9);
  });

  it('prefers crossing the date line when the widest gap is over Eurasia', () => {
    // Without Dubai the widest gap is London → Singapore (104°), so the box starts in
    // Singapore, crosses the Pacific and the Americas and ends in London at east > 180.
    const box = boundsOf([NEW_YORK, LONDON, SHANGHAI, SYDNEY, SAN_FRANCISCO, SINGAPORE])!;
    expect(box.west).toBeCloseTo(SINGAPORE[0], 9);
    expect(box.east).toBeCloseTo(360 + LONDON[0], 9);
    expect(box.spanLng).toBeCloseTo(360 + LONDON[0] - SINGAPORE[0], 9);
  });

  it('keeps its invariants on any input', () => {
    const sets: [number, number][][] = [
      [SHANGHAI],
      [LONDON, NEW_YORK],
      [TOKYO, SAN_FRANCISCO],
      [
        [-180, -90],
        [-90, 0],
        [0, 45],
        [90, 90],
      ],
      [
        [0, 0],
        [180, 0],
      ],
      [
        [179.99, 1],
        [-179.99, 2],
        [0, 3],
      ],
    ];
    for (const pts of sets) {
      const box = boundsOf(pts)!;
      expect(box.spanLng).toBeGreaterThanOrEqual(0);
      expect(box.spanLng).toBeLessThan(360);
      expect(box.west).toBeGreaterThanOrEqual(-180);
      expect(box.west).toBeLessThan(180);
      expect(box.east).toBeCloseTo(box.west + box.spanLng, 9);
      expect(box.south).toBeLessThanOrEqual(box.north);
      // every point lies inside the box, once its longitude is unwrapped past `west`
      for (const [lng, lat] of pts) {
        let offset = (((lng - box.west) % 360) + 360) % 360;
        // a point on the west edge may land a rounding error below it and wrap to ~360
        if (offset > 360 - 1e-9) offset -= 360;
        expect(offset).toBeGreaterThanOrEqual(-1e-9);
        expect(offset).toBeLessThanOrEqual(box.spanLng + 1e-9);
        expect(lat).toBeGreaterThanOrEqual(box.south);
        expect(lat).toBeLessThanOrEqual(box.north);
      }
    }
  });

  it('never spans more than half the planet for two points', () => {
    const box = boundsOf([TOKYO, SAN_FRANCISCO])!;
    expect(box.spanLng).toBeLessThan(180);
    expect(box.west).toBeCloseTo(TOKYO[0], 9);
    expect(box.east).toBeCloseTo(360 + SAN_FRANCISCO[0], 9);
  });
});

describe('isFacingCamera', () => {
  // whole-planet view of a 900 px tall window
  const zoom = fitZoom(1440, 900, 30, 0.8);

  it('sees the centre and its surroundings', () => {
    expect(isFacingCamera(SHANGHAI, SHANGHAI, zoom, 900)).toBe(true);
    expect(isFacingCamera(SHANGHAI, BEIJING, zoom, 900)).toBe(true);
    expect(isFacingCamera(SHANGHAI, SINGAPORE, zoom, 900)).toBe(true);
  });

  it('does not see the far side of the planet', () => {
    expect(isFacingCamera(SHANGHAI, NEW_YORK, zoom, 900)).toBe(false);
    expect(isFacingCamera([104, 30], [-76, -30], zoom, 900)).toBe(false);
  });

  it('sees less than a hemisphere: a point 85° of arc away is beyond the horizon', () => {
    expect(isFacingCamera([0, 0], [85, 0], zoom, 900)).toBe(false);
    expect(isFacingCamera([0, 0], [60, 0], zoom, 900)).toBe(true);
  });

  it('narrows the horizon as the camera zooms in', () => {
    // 1 100 km apart: in view from afar, over the horizon at city scale
    expect(isFacingCamera(SHANGHAI, BEIJING, 3, 900)).toBe(true);
    expect(isFacingCamera(SHANGHAI, BEIJING, 10, 900)).toBe(false);
  });
});

describe('meanDirection', () => {
  it('is null for no points', () => {
    expect(meanDirection([])).toBeNull();
  });

  it('returns the point itself for one point', () => {
    const d = meanDirection([SHANGHAI]);
    expect(d?.[0]).toBeCloseTo(SHANGHAI[0], 6);
    expect(d?.[1]).toBeCloseTo(SHANGHAI[1], 6);
  });

  it('faces the Atlantic for a US + Europe set, not East Asia', () => {
    const d = meanDirection([[-118.2, 34], NEW_YORK, LONDON, [37.6, 55.75]]);
    expect(d).not.toBeNull();
    expect(d![0]).toBeGreaterThan(-80);
    expect(d![0]).toBeLessThan(0);
    expect(d![1]).toBeGreaterThan(30);
  });

  it('follows the bulk of the set when there are outliers', () => {
    const d = meanDirection([SHANGHAI, BEIJING, TOKYO, SINGAPORE, [114.16, 22.28], NEW_YORK]);
    expect(d![0]).toBeGreaterThan(100);
    expect(d![0]).toBeLessThan(140);
  });

  it('averages across the antimeridian without flipping to the other side', () => {
    const d = meanDirection([
      [179, 0],
      [-179, 0],
    ]);
    expect(Math.abs(d![0])).toBeCloseTo(180, 6);
    expect(d![1]).toBeCloseTo(0, 6);
  });

  it('is null when the points have no common side', () => {
    expect(
      meanDirection([
        [0, 0],
        [180, 0],
      ]),
    ).toBeNull();
    expect(
      meanDirection([
        [0, 0],
        [90, 0],
        [180, 0],
        [-90, 0],
        [0, 90],
        [0, -90],
      ]),
    ).toBeNull();
  });
});

describe('fitZoomForPoints', () => {
  const H = 900;
  const CHINA: [number, number][] = [BEIJING, SHANGHAI, [93.5, 42.8], [109.5, 18.3], [130.3, 46.8], [104.07, 30.57]];
  const CENTER: [number, number] = [112, 32.5];
  const homeZoom = fitZoom(672, 900, CENTER[1], 0.8, H);

  /** Screen offset of a point for a north-up view centred on `center`, by the same camera model. */
  const offset = (center: [number, number], p: [number, number], zoom: number) => {
    const D = Math.PI / 180;
    const f = 1.5 * H;
    const R = sphereRadiusPx(zoom, center[1]);
    const dLng = (p[0] - center[0]) * D;
    const x = Math.cos(p[1] * D) * Math.sin(dLng);
    const y = Math.cos(center[1] * D) * Math.sin(p[1] * D) - Math.sin(center[1] * D) * Math.cos(p[1] * D) * Math.cos(dLng);
    const z = Math.sin(center[1] * D) * Math.sin(p[1] * D) + Math.cos(center[1] * D) * Math.cos(p[1] * D) * Math.cos(dLng);
    const scale = (f * R) / (f + R * (1 - z));
    return [scale * x, scale * y];
  };

  it('frames a country inside the free rectangle, touching its edge', () => {
    const zoom = fitZoomForPoints(CENTER, CHINA, 260, 370, H, homeZoom, 7);
    expect(zoom).not.toBeNull();
    const offsets = CHINA.map(p => offset(CENTER, p, zoom!));
    const maxX = Math.max(...offsets.map(o => Math.abs(o[0])));
    const maxY = Math.max(...offsets.map(o => Math.abs(o[1])));
    expect(maxX).toBeLessThanOrEqual(260 + 1e-6);
    expect(maxY).toBeLessThanOrEqual(370 + 1e-6);
    // as deep as possible: one side is used up
    expect(Math.max(maxX / 260, maxY / 370)).toBeGreaterThan(0.999);
  });

  it('gives a smaller zoom for a narrower free area', () => {
    const wide = fitZoomForPoints(CENTER, CHINA, 500, 370, H, 0, 7)!;
    const narrow = fitZoomForPoints(CENTER, CHINA, 120, 370, H, 0, 7)!;
    expect(narrow).toBeLessThan(wide);
  });

  it('stops at maxZoom for a tight cluster', () => {
    const close: [number, number][] = [SHANGHAI, [121.5, 31.25]];
    expect(fitZoomForPoints(SHANGHAI, close, 300, 300, H, 1, 7)).toBe(7);
  });

  it('is null when a point is on the far side at the lowest zoom', () => {
    expect(fitZoomForPoints(SHANGHAI, [SHANGHAI, NEW_YORK], 400, 400, H, homeZoom, 7)).toBeNull();
  });

  it('is null when the set is wider than the rectangle at the lowest zoom', () => {
    expect(fitZoomForPoints([60, 30], [LONDON, TOKYO], 60, 60, H, homeZoom, 7)).toBeNull();
  });

  it('is null for no points or an empty rectangle', () => {
    expect(fitZoomForPoints(CENTER, [], 100, 100, H, 1, 7)).toBeNull();
    expect(fitZoomForPoints(CENTER, CHINA, 0, 100, H, 1, 7)).toBeNull();
    expect(fitZoomForPoints(CENTER, CHINA, 100, -5, H, 1, 7)).toBeNull();
  });

  it('agrees with planetDiameterPx at the limb', () => {
    // a point almost on the horizon projects to almost the planet's visible radius
    const zoom = 2;
    const R = sphereRadiusPx(zoom, 0);
    const f = 1.5 * H;
    const limb = (Math.acos(R / (R + f)) * 180) / Math.PI;
    const [x] = offset([0, 0], [limb - 0.01, 0], zoom);
    expect(x).toBeCloseTo(planetDiameterPx(zoom, 0, H) / 2, 0);
  });
});
