import type * as GeoJSON from 'geojson';
import {describe, expect, it} from 'vitest';
import manifest from '../src/globe/base-manifest.json';

/**
 * Checks the generated basemap in public/base (run `npm run basemap` first).
 *
 * The files are pulled in as raw text through Vite, so the test needs neither
 * Node typings nor a path convention: it sees exactly the bytes that ship.
 */
const raw = import.meta.glob<string>('../public/base/*.json', {query: '?raw', import: 'default', eager: true});
const text = (name: string): string | undefined => raw[`../public/base/${name}.json`];
const has = (name: string): boolean => text(name) !== undefined;

const parsed = new Map<string, GeoJSON.FeatureCollection>();
function collection(name: string): GeoJSON.FeatureCollection {
  let fc = parsed.get(name);
  if (!fc) {
    const source = text(name);
    if (source === undefined) throw new Error(`public/base/${name}.json is missing – run \`npm run basemap\``);
    fc = JSON.parse(source) as GeoJSON.FeatureCollection;
    parsed.set(name, fc);
  }
  return fc;
}

type Position = GeoJSON.Position;

function positions(geometry: GeoJSON.Geometry): Position[] {
  const out: Position[] = [];
  const walk = (c: unknown): void => {
    if (!Array.isArray(c)) throw new Error('coordinates must be arrays');
    if (typeof c[0] === 'number') out.push(c as Position);
    else c.forEach(walk);
  };
  if (geometry.type === 'GeometryCollection') throw new Error('GeometryCollection is not expected');
  walk(geometry.coordinates);
  return out;
}

function lines(geometry: GeoJSON.Geometry): Position[][] {
  if (geometry.type === 'LineString') return [geometry.coordinates];
  if (geometry.type === 'MultiLineString') return geometry.coordinates;
  throw new Error(`expected a line geometry, got ${geometry.type}`);
}

const bytes = (s: string): number => new TextEncoder().encode(s).length;

/** gzip size via the platform stream (default level, so a touch larger than the build's level 9). */
async function gzipSize(s: string): Promise<number> {
  const stream = new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'));
  return (await new Response(stream).arrayBuffer()).byteLength;
}

const chars = (s: string): number => [...s].length;

const LO = ['land', 'lakes', 'borders'] as const;
const COAST = ['coast'] as const;
const HI = ['land10', 'lakes10', 'coast10', 'borders10'] as const;
const LABELS = ['countries', 'cities'] as const;

// The shell files the current manifest makes the style load.
const active: string[] = [...LO, ...LABELS, ...(manifest.coast ? COAST : []), ...(manifest.hires ? HI : [])];
const present = (names: readonly string[]): string[] => names.filter(has);
const polygonFiles = present(['land', 'lakes', 'land10', 'lakes10']);
const coastFiles = present(['coast', 'coast10']);
const borderFiles = present(['borders', 'borders10']);
const allFiles = present([...LO, ...COAST, ...HI, ...LABELS]);

describe('basemap: manifest', () => {
  it('only switches on tiers whose files exist', () => {
    for (const name of active) expect(has(name), `${name}.json (required by base-manifest.json)`).toBe(true);
  });

  it('is fully switched on once the pipeline has produced everything', () => {
    if (HI.every(has)) expect(manifest.hires).toBe(true);
    if (has('coast')) expect(manifest.coast).toBe(true);
  });
});

describe('basemap: GeoJSON structure', () => {
  it.each(allFiles)('%s.json is a valid FeatureCollection within lng/lat range', (name) => {
    const fc = collection(name);
    expect(fc.type).toBe('FeatureCollection');
    expect(Array.isArray(fc.features)).toBe(true);
    expect(fc.features.length).toBeGreaterThan(0);
    let bad = 0;
    for (const f of fc.features) {
      if (f.type !== 'Feature' || typeof f.properties !== 'object' || f.properties === null || !f.geometry) {
        bad++;
        continue;
      }
      for (const p of positions(f.geometry)) {
        const [x, y] = p;
        if (p.length !== 2 || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90) bad++;
      }
    }
    expect(bad).toBe(0);
  });

  it.each(polygonFiles)('%s.json holds closed polygon rings and no stray properties', (name) => {
    let bad = 0;
    for (const f of collection(name).features) {
      if (f.geometry.type !== 'Polygon' || Object.keys(f.properties ?? {}).length !== 0) {
        bad++;
        continue;
      }
      for (const ring of f.geometry.coordinates) {
        const a = ring[0];
        const b = ring[ring.length - 1];
        if (ring.length < 4 || a[0] !== b[0] || a[1] !== b[1]) bad++;
      }
    }
    expect(bad).toBe(0);
  });

  it.each([
    ['land', 0.01],
    ['lakes', 0.01],
    ['borders', 0.01],
    ['coast', 0.01],
    ['land10', 0.002],
    ['lakes10', 0.002],
    ['coast10', 0.002],
    ['borders10', 0.002],
  ] as const)('%s.json is quantised to %s degrees', (name, quantum) => {
    if (!has(name)) return;
    // Where snapping to the tier grid would make rings cross, the build moves those few
    // vertices to a grid up to 50 times finer; everything is still on that finest grid,
    // and almost everything on the tier grid itself.
    const finest = quantum / 50;
    let total = 0;
    let offTier = 0;
    let offFinest = 0;
    const on = (v: number, q: number) => Math.abs(v / q - Math.round(v / q)) <= 1e-6;
    for (const f of collection(name).features) {
      for (const [x, y] of positions(f.geometry)) {
        for (const v of [x, y]) {
          total++;
          if (!on(v, quantum)) offTier++;
          if (!on(v, finest)) offFinest++;
        }
      }
    }
    expect(offFinest).toBe(0);
    expect(offTier / total).toBeLessThan(0.005);
  });
});

describe('basemap: coastline', () => {
  it.each(coastFiles)('%s.json has no seam segments', (name) => {
    let antimeridian = 0;
    let pole = 0;
    let degenerate = 0;
    for (const f of collection(name).features) {
      for (const line of lines(f.geometry)) {
        if (line.length < 2) degenerate++;
        for (let i = 0; i + 1 < line.length; i++) {
          const a = line[i];
          const b = line[i + 1];
          if (Math.abs(a[0]) >= 179.99 && Math.abs(b[0]) >= 179.99) antimeridian++;
          if (a[1] < -89.9 && b[1] < -89.9) pole++;
        }
      }
    }
    expect({antimeridian, pole, degenerate}).toEqual({antimeridian: 0, pole: 0, degenerate: 0});
  });

  it.each([
    ['coast', 'land'],
    ['coast10', 'land10'],
  ] as const)('%s.json traces the rings of %s.json, minus the cut edges', (coastName, landName) => {
    if (!has(coastName) || !has(landName)) return;
    const landKeys = new Set<string>();
    let landVertices = 0;
    let seamVertices = 0;
    for (const f of collection(landName).features) {
      for (const p of positions(f.geometry)) {
        landKeys.add(`${p[0]},${p[1]}`);
        landVertices++;
        if (Math.abs(p[0]) === 180 || p[1] === -90) seamVertices++;
      }
    }
    // The polygons really are cut at the antimeridian and the pole …
    expect(seamVertices).toBeGreaterThan(10);
    let coastVertices = 0;
    let foreign = 0;
    for (const f of collection(coastName).features) {
      for (const p of positions(f.geometry)) {
        coastVertices++;
        if (!landKeys.has(`${p[0]},${p[1]}`)) foreign++;
      }
    }
    // … the stroke uses only vertices of the fill, and loses next to nothing.
    expect(foreign).toBe(0);
    expect(coastVertices).toBeGreaterThan(landVertices * 0.98);
    expect(coastVertices).toBeLessThanOrEqual(landVertices);
  });
});

describe('basemap: borders', () => {
  it.each(borderFiles)('%s.json: every line has k = 0 or 1, and both kinds occur', (name) => {
    const seen = new Set<unknown>();
    let bad = 0;
    for (const f of collection(name).features) {
      const k: unknown = f.properties?.k;
      seen.add(k);
      if (k !== 0 && k !== 1) bad++;
      if (Object.keys(f.properties ?? {}).join() !== 'k') bad++;
      for (const line of lines(f.geometry)) if (line.length < 2) bad++;
    }
    expect(bad).toBe(0);
    expect([...seen].sort()).toEqual([0, 1]);
  });
});

describe('basemap: labels', () => {
  const countries = collection('countries').features;
  const cities = collection('cities').features;
  const zhOf = (f: GeoJSON.Feature): string | undefined => f.properties?.zh as string | undefined;
  const country = (zh: string) => countries.find((f) => zhOf(f) === zh);

  it('every country label is a named, ranked point', () => {
    let bad = 0;
    for (const f of countries) {
      const {iso, zh, en, r} = f.properties as {iso?: unknown; zh?: unknown; en?: unknown; r?: unknown};
      const named = (typeof zh === 'string' && zh.trim() !== '') || (typeof en === 'string' && en.trim() !== '');
      if (f.geometry.type !== 'Point' || !named || typeof iso !== 'string' || iso === '') bad++;
      if (typeof r !== 'number' || !Number.isInteger(r) || r < 1 || r > 9) bad++;
    }
    expect(bad).toBe(0);
    expect(countries.length).toBeGreaterThan(190);
  });

  it('country labels read like a Chinese atlas: short names, at most 6 characters', () => {
    const tooLong = countries.map(zhOf).filter((zh): zh is string => typeof zh === 'string' && chars(zh) > 6);
    expect(tooLong).toEqual([]);
    const formal = countries.map(zhOf).filter((zh): zh is string => typeof zh === 'string' && /共和国|王国|联邦|合众国|酋长国/.test(zh));
    expect(formal).toEqual([]);
    for (const zh of ['中国', '美国', '英国', '韩国', '朝鲜', '阿联酋', '刚果(金)', '刚果(布)', '新加坡', '巴林', '卢森堡']) {
      expect(country(zh), zh).toBeDefined();
    }
  });

  it('follows the worldview rules for non-state entities', () => {
    // Taiwan is a place name at province rank, never a state name.
    expect(country('台湾')?.properties?.r).toBeGreaterThanOrEqual(4);
    expect(countries.some((f) => /中华民国/.test(zhOf(f) ?? ''))).toBe(false);
    // Major non-sovereign places are low-rank labels.
    for (const zh of ['香港', '澳门', '格陵兰']) expect(country(zh)?.properties?.r, zh).toBeGreaterThanOrEqual(3);
    // Unrecognised entities are not labelled at all.
    expect(countries.some((f) => /北塞浦路斯|索马里兰/.test(zhOf(f) ?? ''))).toBe(false);
    expect(countries.some((f) => /Northern Cyprus|Somaliland/.test(String(f.properties?.en ?? '')))).toBe(false);
  });

  it('keeps the world view sparse', () => {
    const top = countries.filter((f) => (f.properties?.r as number) <= 2).length;
    expect(top).toBeGreaterThanOrEqual(20);
    expect(top).toBeLessThanOrEqual(45);
    expect(country('中国')?.properties?.r).toBe(1);
  });

  it('every city label is a named, ranked point', () => {
    let bad = 0;
    for (const f of cities) {
      const {zh, en, r, cap} = f.properties as {zh?: unknown; en?: unknown; r?: unknown; cap?: unknown};
      const named = (typeof zh === 'string' && zh.trim() !== '') || (typeof en === 'string' && en.trim() !== '');
      if (f.geometry.type !== 'Point' || !named) bad++;
      if (typeof r !== 'number' || !Number.isInteger(r) || r < 0 || r > 10) bad++;
      if (cap !== 0 && cap !== 1) bad++;
    }
    expect(bad).toBe(0);
  });

  it('has enough cities for deep zooms, and sane capitals', () => {
    expect(cities.length).toBeGreaterThan(3000);
    // Ranks 5 – 8 are what zoom 6 – 8.5 adds on top of the world cities.
    expect(cities.filter((f) => (f.properties?.r as number) >= 5).length).toBeGreaterThan(2000);
    const city = (zh: string) => cities.find((f) => zhOf(f) === zh);
    expect(city('北京')?.properties?.cap).toBe(1);
    expect(city('上海')?.properties?.cap).toBe(0);
    expect(city('台北')?.properties?.cap).toBe(0);
    const capitals = cities.filter((f) => f.properties?.cap === 1).length;
    expect(capitals).toBeGreaterThan(150);
    expect(capitals).toBeLessThan(230);
  });
});

describe('basemap: review fixes', () => {
  const countries = collection('countries').features;
  const cities = collection('cities').features;
  const zh = (f: GeoJSON.Feature): string => String(f.properties?.zh ?? '');
  const country = (name: string) => countries.find((f) => zh(f) === name);
  const city = (name: string) => cities.filter((f) => zh(f) === name);

  it('marks places that are not sovereign states, so the style can letter them as regions', () => {
    for (const name of ['台湾', '香港', '澳门']) expect(country(name)?.properties?.t, name).toBe(1);
    for (const name of ['中国', '朝鲜', '新加坡', '葡萄牙', '美国']) expect(country(name)?.properties?.t, name).toBeUndefined();
  });

  it('draws the same borders with the same dash at both tiers', () => {
    // Every inner vertex of a 1:50m-tier border lies within ~5 km of a 1:10m-tier segment of the same kind.
    type Seg = {a: Position; b: Position; k: unknown};
    const CELL = 0.25;
    const index = new Map<string, Seg[]>();
    for (const f of collection('borders10').features) {
      for (const line of lines(f.geometry)) {
        for (let i = 1; i < line.length; i++) {
          const seg = {a: line[i - 1], b: line[i], k: f.properties?.k};
          for (let x = Math.floor(Math.min(seg.a[0], seg.b[0]) / CELL); x <= Math.floor(Math.max(seg.a[0], seg.b[0]) / CELL); x++) {
            for (let y = Math.floor(Math.min(seg.a[1], seg.b[1]) / CELL); y <= Math.floor(Math.max(seg.a[1], seg.b[1]) / CELL); y++) {
              const key = `${x},${y}`;
              const list = index.get(key) ?? [];
              list.push(seg);
              index.set(key, list);
            }
          }
        }
      }
    }
    const distance = (p: Position, {a, b}: Seg) => {
      const c = Math.cos((p[1] * Math.PI) / 180);
      const ax = (b[0] - a[0]) * c;
      const ay = b[1] - a[1];
      const px = (p[0] - a[0]) * c;
      const py = p[1] - a[1];
      const len = ax * ax + ay * ay;
      const t = len ? Math.max(0, Math.min(1, (px * ax + py * ay) / len)) : 0;
      return Math.hypot(px - t * ax, py - t * ay);
    };
    let checked = 0;
    const disagree: string[] = [];
    for (const f of collection('borders').features) {
      for (const line of lines(f.geometry)) {
        for (let i = 1; i < line.length - 1; i++) {
          const p = line[i];
          let best: Seg | null = null;
          let bestDistance = Infinity;
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              for (const seg of index.get(`${Math.floor(p[0] / CELL) + dx},${Math.floor(p[1] / CELL) + dy}`) ?? []) {
                const d = distance(p, seg);
                if (d < bestDistance) [best, bestDistance] = [seg, d];
              }
            }
          }
          checked++;
          if (!best || bestDistance > 0.05 || best.k !== f.properties?.k) disagree.push(p.join(','));
        }
      }
    }
    expect(checked).toBeGreaterThan(2000);
    expect(disagree.slice(0, 10)).toEqual([]);
  });

  it.each(['land', 'lakes', 'land10', 'lakes10'])('%s.json: no polygon has crossing rings (they would fill wrongly)', (name) => {
    const orient = (a: Position, b: Position, c: Position) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    const bad: string[] = [];
    for (const f of collection(name).features) {
      const polygons = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [];
      for (const rings of polygons) {
        const segs: [Position, Position][] = [];
        for (const ring of rings) for (let i = 1; i < ring.length; i++) segs.push([ring[i - 1], ring[i]]);
        let x0 = Infinity;
        let y0 = Infinity;
        let x1 = -Infinity;
        let y1 = -Infinity;
        for (const [a] of segs) [x0, y0, x1, y1] = [Math.min(x0, a[0]), Math.min(y0, a[1]), Math.max(x1, a[0]), Math.max(y1, a[1])];
        const n = Math.max(1, Math.ceil(Math.sqrt(segs.length / 4)));
        const cw = (x1 - x0) / n || 1;
        const ch = (y1 - y0) / n || 1;
        const grid = new Map<number, number[]>();
        segs.forEach(([a, b], i) => {
          for (let x = Math.floor((Math.min(a[0], b[0]) - x0) / cw); x <= Math.floor((Math.max(a[0], b[0]) - x0) / cw); x++) {
            for (let y = Math.floor((Math.min(a[1], b[1]) - y0) / ch); y <= Math.floor((Math.max(a[1], b[1]) - y0) / ch); y++) {
              const list = grid.get(x * 100003 + y) ?? [];
              for (const j of list) {
                const [c, d] = segs[j];
                if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) bad.push(a.join(','));
              }
              list.push(i);
              grid.set(x * 100003 + y, list);
            }
          }
        });
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });

  it('uses mainland-standard Chinese names for major cities', () => {
    for (const name of ['华盛顿', '利雅得', '哈密', '百色', '葫芦岛', '法兰克福', '达累斯萨拉姆', '内比都']) {
      expect(city(name).length, name).toBeGreaterThan(0);
    }
    for (const name of ['华盛顿哥伦比亚特区', '利雅德', '伊州区', '锦溪', '奥克兰都会区', '美因河畔法兰克福', '三兰港', '奈比多', '黄刀镇']) {
      expect(city(name), name).toEqual([]);
    }
    // Bose is 百色; 白城 is a city in Jilin, far to the north-east.
    expect(city('白城').every((f) => (f.geometry as GeoJSON.Point).coordinates[1] > 40)).toBe(true);
  });

  it('keeps the world-scale city labels short (布宜诺斯艾利斯 is the long one at 7)', () => {
    const long = cities.filter((f) => (f.properties?.r as number) <= 2 && chars(zh(f)) > 7).map(zh);
    expect(long).toEqual([]);
  });

  it('labels Chinese cities by city name, not by a district or county inside them', () => {
    const allowed = new Set(['景德镇', '平镇']);
    const inChina = cities.filter((f) => {
      const [x, y] = (f.geometry as GeoJSON.Point).coordinates;
      return x > 73 && x < 135 && y > 18 && y < 54 && (f.properties?.r as number) <= 6;
    });
    expect(inChina.map(zh).filter((name) => /(区|县|镇|旗|街道)$/.test(name) && !allowed.has(name))).toEqual([]);
  });

  it('ranks Chinese provincial capitals and big ports ahead of small cities', () => {
    const rank = (name: string) => Math.min(...city(name).map((f) => f.properties?.r as number));
    for (const name of ['石家庄', '合肥', '呼和浩特', '青岛', '大连', '厦门', '苏州', '宁波', '海口']) {
      expect(rank(name), name).toBeLessThanOrEqual(3);
    }
    for (const name of ['嘉峪关', '都兰', '北安', '侯马']) expect(rank(name), name).toBeGreaterThanOrEqual(4);
  });
});

describe('basemap: size budgets', () => {
  const gzipTotal = async (names: readonly string[]): Promise<number> => {
    let total = 0;
    for (const name of names) total += await gzipSize(text(name) ?? '');
    return total;
  };

  it('the 1:50m shell stays under 750 KB gzip', async () => {
    expect(await gzipTotal(present([...LO, ...COAST]))).toBeLessThan(750_000);
  });

  it('the 1:10m tier stays under 2.6 MB gzip and each file under 6 MB raw', async () => {
    const files = present(HI);
    expect(await gzipTotal(files)).toBeLessThan(2_600_000);
    // Raw size is what the worker has to JSON.parse and tile in one go.
    for (const name of files) expect(bytes(text(name) ?? ''), name).toBeLessThan(6_000_000);
  });

  it('labels stay small', async () => {
    expect(await gzipSize(text('cities') ?? '')).toBeLessThan(250_000);
    expect(await gzipSize(text('countries') ?? '')).toBeLessThan(20_000);
  });
});

describe('basemap: meta.json', () => {
  interface Meta {
    worldview: string;
    generatedAt?: string;
    sources: {name: string; url: string; bytes: number; sha256: string}[];
    counts: Record<string, unknown>;
    sizes: Record<string, unknown>;
  }

  it('records the worldview, sources, counts and sizes of this very build', () => {
    const source = text('meta');
    if (source === undefined) throw new Error('public/base/meta.json is missing – run `npm run basemap`');
    const meta = JSON.parse(source) as Meta;
    expect(meta.worldview).toMatch(/^[a-z]+$/);
    expect(meta.sources.length).toBeGreaterThan(5);
    for (const s of meta.sources) {
      expect(s.url).toContain(s.name);
      expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    for (const name of allFiles) {
      expect(meta.counts[name], `count of ${name}`).toBe(collection(name).features.length);
      expect(meta.sizes[name], `size of ${name}`).toMatchObject({raw: bytes(text(name) ?? '')});
    }
  });
});
