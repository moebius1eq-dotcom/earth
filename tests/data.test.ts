import {afterEach, describe, expect, it, vi} from 'vitest';
import {COUNTRY_NAMES_ZH, countryNameZh} from '../src/data/countries';
import {formatCoord, formatDate, formatMoney} from '../src/data/format';
import {countByStatus, groupByCountry, UNKNOWN_COUNTRY_KEY} from '../src/data/grouping';
import {hasLocation, isValidPosition, PROJECT_STATUSES, toFeatureCollection, type Project} from '../src/data/project';
import {SAMPLE_PROJECTS} from '../src/data/sample-projects';
import {createProjectSource, MAX_STRESS_COUNT, normalizeProjects, parseStressCount, sampleSource} from '../src/data/source';
import {SYNTH_CAPPED_CITIES, SYNTH_CITY_COUNT, synthProjects} from '../src/data/synth';
import {distanceKm} from '../src/globe/camera';

// The date tests are about viewers east of Greenwich, where reading a local date back
// in UTC lands on the previous day. Node honours a TZ set at run time (vi.stubEnv writes
// process.env; the project has no Node typings to do that directly). The tests that depend
// on it assert the offset, so a runner that ignores this cannot pass by accident.
const HOME_TZ = 'Asia/Shanghai';
vi.stubEnv('TZ', HOME_TZ);

const project = (over: Partial<Project> & {id: string}): Project => ({
  name: {zh: over.id},
  position: [0, 0],
  status: 'active',
  ...over,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SAMPLE_PROJECTS', () => {
  it('has 60–80 projects', () => {
    expect(SAMPLE_PROJECTS.length).toBeGreaterThanOrEqual(60);
    expect(SAMPLE_PROJECTS.length).toBeLessThanOrEqual(80);
  });

  it('has unique ids and unique Chinese names', () => {
    expect(new Set(SAMPLE_PROJECTS.map((p) => p.id)).size).toBe(SAMPLE_PROJECTS.length);
    expect(new Set(SAMPLE_PROJECTS.map((p) => p.name.zh)).size).toBe(SAMPLE_PROJECTS.length);
  });

  it('gives every project a complete, well-formed record', () => {
    for (const p of SAMPLE_PROJECTS) {
      const where = `project ${p.id}`;
      expect(p.id, where).toMatch(/^[a-z0-9-]+$/);
      expect(isValidPosition(p.position), where).toBe(true);
      expect(p.name.zh, where).toMatch(/[一-鿿]/);
      expect(p.name.en?.trim(), where).toBeTruthy();
      expect(PROJECT_STATUSES, where).toContain(p.status);
      expect(p.category, where).toMatch(/^[一-鿿]{2}$/);
      expect(p.country, where).toMatch(/^[A-Z]{2}$/);
      expect(p.countryName, where).toBe(countryNameZh(p.country));
      expect(p.city, where).toMatch(/[一-鿿]/);
      // the English city name is what makes "shanghai" or "sao paulo" findable
      expect(p.cityEn, where).toMatch(/^[A-Z][\p{Script=Latin} '-]+$/u);
      // capital in whole US dollars
      expect(p.weight, where).toBeGreaterThan(0);
      expect(Number.isInteger(p.weight), where).toBe(true);
      expect(p.summary, where).toMatch(/[一-鿿].*。$/);
      expect(p.summary!.length, where).toBeGreaterThanOrEqual(15);
    }
  });

  it('dates every update inside 2026 and not in the future of the dataset', () => {
    for (const p of SAMPLE_PROJECTS) {
      expect(p.updatedAt, p.id).toMatch(/^2026-\d{2}-\d{2}T/);
      const t = Date.parse(p.updatedAt!);
      expect(Number.isNaN(t), p.id).toBe(false);
      expect(t, p.id).toBeLessThan(Date.parse('2026-12-05T00:00:00+08:00'));
    }
  });

  it('carries 4–6 non-empty meta fields per project, including the owner and the stage', () => {
    for (const p of SAMPLE_PROJECTS) {
      const entries = Object.entries(p.meta ?? {});
      expect(entries.length, p.id).toBeGreaterThanOrEqual(4);
      expect(entries.length, p.id).toBeLessThanOrEqual(6);
      for (const [key, value] of entries) {
        expect(key, p.id).toMatch(/[一-鿿]/);
        expect(String(value).trim(), `${p.id}.${key}`).not.toBe('');
      }
      expect(p.meta!['负责人'], p.id).toBeTruthy();
      expect(p.meta!['阶段'], p.id).toBeTruthy();
      // the amount lives in `weight` only, so the panel never shows it twice
      expect(Object.keys(p.meta!), p.id).not.toContain('投资额');
    }
  });

  it('is mostly active, with every other status represented', () => {
    const counts = countByStatus(SAMPLE_PROJECTS);
    expect(counts.active).toBeGreaterThan(SAMPLE_PROJECTS.length / 2);
    expect(counts.planning).toBeGreaterThanOrEqual(5);
    expect(counts.paused).toBeGreaterThanOrEqual(3);
    expect(counts.done).toBeGreaterThanOrEqual(3);
    expect(counts.risk).toBeGreaterThanOrEqual(3);
    expect(counts.risk).toBeLessThan(counts.active / 4);
  });

  it('covers many sectors and a wide range of capital', () => {
    const categories = new Set(SAMPLE_PROJECTS.map((p) => p.category));
    for (const c of ['能源', '地产', '科技', '基建', '物流', '制造', '金融', '医疗', '文旅', '农业']) {
      expect(categories, c).toContain(c);
    }
    const weights = SAMPLE_PROJECTS.map((p) => p.weight!);
    expect(Math.max(...weights) / Math.min(...weights)).toBeGreaterThan(100);
  });

  it('reaches every inhabited continent', () => {
    // one country per continent is enough to prove coverage
    const countries = new Set(SAMPLE_PROJECTS.map((p) => p.country));
    for (const code of ['CN', 'GB', 'NG', 'US', 'BR', 'AU']) expect(countries, code).toContain(code);
    expect(countries.size).toBeGreaterThanOrEqual(25);
  });

  it('is clumped like a real portfolio: several projects per metro', () => {
    const metros: [string, [number, number]][] = [
      ['Shanghai', [121.47, 31.23]],
      ['Shenzhen', [114.06, 22.54]],
      ['Singapore', [103.82, 1.35]],
      ['Dubai', [55.27, 25.2]],
      ['London', [-0.13, 51.51]],
      ['New York', [-74.01, 40.71]],
      ['São Paulo', [-46.63, -23.55]],
      ['Lagos', [3.38, 6.52]],
      ['Sydney', [151.21, -33.87]],
    ];
    for (const [name, centre] of metros) {
      const near = SAMPLE_PROJECTS.filter((p) => distanceKm(p.position, centre) < 80);
      expect(near.length, name).toBeGreaterThanOrEqual(3);
    }
  });

  it('is not a list of city centroids: projects of one metro sit at different sites', () => {
    const shanghai = SAMPLE_PROJECTS.filter((p) => p.city === '上海');
    const sites = new Set(shanghai.map((p) => p.position.join(',')));
    expect(sites.size).toBeGreaterThanOrEqual(4);
  });

  it('spells the English name of a city one way only', () => {
    const byCity = new Map<string, Set<string>>();
    for (const p of SAMPLE_PROJECTS) byCity.set(p.city!, (byCity.get(p.city!) ?? new Set()).add(p.cityEn!));
    for (const [city, names] of byCity) expect([...names], city).toHaveLength(1);
    const at = (id: string) => SAMPLE_PROJECTS.find((p) => p.id === id)!;
    expect(at('sh-lujiazui-riverside').cityEn).toBe('Shanghai');
    expect(at('br-farialima-hq').cityEn).toBe('São Paulo');
    expect(at('us-hudsonyards-hq').cityEn).toBe('New York');
    expect(at('hk-central-family-office').cityEn).toBe('Hong Kong');
  });

  it('includes a few pairs at exactly the same position (co-located case)', () => {
    const byPosition = new Map<string, Project[]>();
    for (const p of SAMPLE_PROJECTS) {
      const key = p.position.join(',');
      byPosition.set(key, [...(byPosition.get(key) ?? []), p]);
    }
    const shared = [...byPosition.values()].filter((list) => list.length > 1);
    expect(shared.length).toBeGreaterThanOrEqual(3);
    for (const list of shared) {
      // co-located projects are still in the same city
      expect(new Set(list.map((p) => p.city)).size).toBe(1);
    }
  });

  it('places projects inside a loose bounding box of their stated country', () => {
    // [west, south, east, north], generous by ~0.5° and including territorial waters.
    const boxes: Record<string, [number, number, number, number][]> = {
      CN: [[73.4, 18.0, 135.2, 53.7]],
      HK: [[113.8, 22.1, 114.5, 22.6]],
      SG: [[103.59, 1.15, 104.1, 1.48]],
      JP: [[128.0, 30.0, 146.0, 45.7]],
      KR: [[125.0, 33.0, 131.0, 38.7]],
      ID: [[95.0, -11.1, 141.1, 6.1]],
      MY: [[99.6, 0.8, 119.3, 7.4]],
      VN: [[102.1, 8.3, 109.6, 23.4]],
      IN: [[68.1, 6.7, 97.5, 35.6]],
      AE: [[51.5, 22.6, 56.5, 26.1]],
      SA: [[34.5, 16.3, 55.7, 32.2]],
      TR: [[25.6, 35.8, 44.9, 42.2]],
      GB: [[-8.7, 49.8, 2.2, 60.9]],
      DE: [[5.8, 47.2, 15.1, 55.1]],
      FR: [[-5.2, 41.3, 9.6, 51.2]],
      NL: [[3.3, 50.7, 7.3, 53.6]],
      HU: [[16.1, 45.7, 22.9, 48.6]],
      IS: [[-24.6, 63.2, -13.4, 66.6]],
      NG: [[2.6, 4.2, 14.7, 13.9]],
      KE: [[33.9, -4.8, 41.9, 5.1]],
      ZA: [[16.4, -34.9, 32.9, -22.1]],
      EG: [[24.7, 21.9, 36.9, 31.7]],
      CD: [[12.2, -13.5, 31.4, 5.4]],
      // contiguous states, then Hawaii
      US: [
        [-125.0, 24.4, -66.9, 49.4],
        [-160.3, 18.9, -154.8, 22.3],
      ],
      CA: [[-141.0, 41.6, -52.6, 70.0]],
      MX: [[-118.5, 14.5, -86.7, 32.8]],
      BR: [[-74.0, -33.8, -34.7, 5.3]],
      AR: [[-73.6, -55.1, -53.6, -21.7]],
      CL: [[-75.7, -56.0, -66.4, -17.5]],
      PE: [[-81.4, -18.4, -68.6, 0.0]],
      AU: [[112.9, -43.7, 153.7, -10.6]],
      NZ: [[166.4, -47.3, 178.6, -34.3]],
      FJ: [[176.8, -19.3, 180.0, -16.0]],
      KZ: [[46.4, 40.5, 87.4, 55.5]],
    };
    let checked = 0;
    for (const p of SAMPLE_PROJECTS) {
      const list = boxes[p.country!];
      if (!list) continue;
      checked++;
      const [lng, lat] = p.position;
      const inside = list.some(([w, s, e, n]) => lng >= w && lng <= e && lat >= s && lat <= n);
      expect(inside, `${p.id} at ${p.position} is outside ${p.country}`).toBe(true);
    }
    // every sample project is covered by a box today; keep it that way when adding countries
    expect(checked).toBe(SAMPLE_PROJECTS.length);
  });

  it('keeps hemispheres straight for a few hand-checked sites', () => {
    const at = (id: string) => SAMPLE_PROJECTS.find((p) => p.id === id)!.position;
    // Lujiazui, Shanghai: 31.24°N 121.51°E
    expect(distanceKm(at('sh-lujiazui-riverside'), [121.5068, 31.2412])).toBeLessThan(1);
    // Canary Wharf is just WEST of Greenwich
    expect(at('gb-canarywharf-hq')[0]).toBeLessThan(0);
    expect(distanceKm(at('gb-canarywharf-hq'), [-0.0235, 51.5054])).toBeLessThan(2);
    // Marina Bay, Singapore: just north of the equator
    expect(at('sg-marina-hq')[1]).toBeGreaterThan(0);
    expect(distanceKm(at('sg-marina-hq'), [103.8545, 1.2816])).toBeLessThan(2);
    // Hudson Yards, Manhattan
    expect(distanceKm(at('us-hudsonyards-hq'), [-74.0018, 40.7538])).toBeLessThan(1);
    // Barangaroo, Sydney: southern and eastern hemisphere
    expect(distanceKm(at('au-barangaroo-hq'), [151.2017, -33.8635])).toBeLessThan(1);
    // Faria Lima, São Paulo: southern and western hemisphere
    expect(distanceKm(at('br-farialima-hq'), [-46.6876, -23.5868])).toBeLessThan(2);
    // Fiji and Hawaii sit on opposite sides of the antimeridian
    expect(at('fj-denarau-resort')[0]).toBeGreaterThan(170);
    expect(at('us-oahu-resort')[0]).toBeLessThan(-150);
  });
});

describe('toFeatureCollection', () => {
  it('uses the array index as feature id', () => {
    const fc = toFeatureCollection(SAMPLE_PROJECTS);
    expect(fc.type).toBe('FeatureCollection');
    expect(fc.features).toHaveLength(SAMPLE_PROJECTS.length);
    fc.features.forEach((f, i) => {
      expect(f.id).toBe(i);
      expect(f.properties.pid).toBe(SAMPLE_PROJECTS[i].id);
      expect(f.properties.status).toBe(SAMPLE_PROJECTS[i].status);
      expect(f.geometry.coordinates).toEqual(SAMPLE_PROJECTS[i].position);
    });
  });

  it('keeps index ids stable under a filter', () => {
    const fc = toFeatureCollection(SAMPLE_PROJECTS, (p) => p.status === 'risk');
    const expected = SAMPLE_PROJECTS.map((p, i) => (p.status === 'risk' ? i : -1)).filter((i) => i >= 0);
    expect(expected.length).toBeGreaterThan(0);
    expect(fc.features.map((f) => f.id)).toEqual(expected);
    for (const f of fc.features) {
      expect(SAMPLE_PROJECTS[f.id as number].id).toBe(f.properties.pid);
      expect(f.properties.status).toBe('risk');
    }
  });

  it('skips invalid positions but still reserves their index', () => {
    const list = [
      project({id: 'a', position: [10, 10]}),
      project({id: 'bad-nan', position: [Number.NaN, 0]}),
      project({id: 'bad-range', position: [181, 0]}),
      project({id: 'b', position: [-20, -30]}),
    ];
    const fc = toFeatureCollection(list);
    expect(fc.features.map((f) => f.id)).toEqual([0, 3]);
    expect(fc.features.map((f) => f.properties.pid)).toEqual(['a', 'b']);
  });

  it('leaves projects without a location off the map, and says so through hasLocation', () => {
    const list = [project({id: 'a', position: [10, 10]}), project({id: 'nowhere', position: [Number.NaN, Number.NaN]})];
    expect(list.map(hasLocation)).toEqual([true, false]);
    expect(hasLocation(project({id: 'pole', position: [0, 90]}))).toBe(true);
    expect(hasLocation(project({id: 'off', position: [0, 90.1]}))).toBe(false);
    expect(hasLocation(project({id: 'alt', position: [1, 2, 3] as unknown as [number, number]}))).toBe(false);
    expect(toFeatureCollection(list).features.map((f) => f.properties.pid)).toEqual(['a']);
    expect(formatCoord(list[1].position)).toBe('—');
  });

  it('scales marker weight to 0..1, relative to the whole list even when filtered', () => {
    const fc = toFeatureCollection(SAMPLE_PROJECTS);
    for (const f of fc.features) {
      expect(f.properties.w).toBeGreaterThanOrEqual(0);
      expect(f.properties.w).toBeLessThanOrEqual(1);
    }
    expect(Math.max(...fc.features.map((f) => f.properties.w))).toBe(1);

    const full = new Map(fc.features.map((f) => [f.properties.pid, f.properties.w]));
    for (const f of toFeatureCollection(SAMPLE_PROJECTS, (p) => p.category === '科技').features) {
      expect(f.properties.w).toBe(full.get(f.properties.pid));
    }
  });

  it('returns an empty collection for no projects', () => {
    expect(toFeatureCollection([]).features).toEqual([]);
  });
});

describe('synthProjects', () => {
  it('is deterministic for the same count and seed', () => {
    expect(synthProjects(500, 42)).toEqual(synthProjects(500, 42));
    expect(synthProjects(500)).toEqual(synthProjects(500, 1));
  });

  it('gives a different portfolio for a different seed', () => {
    const a = synthProjects(200, 1);
    const b = synthProjects(200, 2);
    expect(a.map((p) => p.position)).not.toEqual(b.map((p) => p.position));
  });

  it('makes a shorter run a prefix of a longer one', () => {
    expect(synthProjects(1000, 7).slice(0, 300)).toEqual(synthProjects(300, 7));
  });

  it('never calls Math.random', () => {
    const spy = vi.spyOn(Math, 'random');
    synthProjects(2000, 3);
    expect(spy).not.toHaveBeenCalled();
  });

  it('returns exactly the requested count and tolerates silly input', () => {
    expect(synthProjects(0)).toEqual([]);
    expect(synthProjects(-5)).toEqual([]);
    expect(synthProjects(Number.NaN)).toEqual([]);
    expect(synthProjects(12.9)).toHaveLength(12);
  });

  it('produces valid, complete projects with unique ids that do not collide with the sample', () => {
    const list = synthProjects(5000, 11);
    const ids = new Set(list.map((p) => p.id));
    expect(ids.size).toBe(list.length);
    for (const p of SAMPLE_PROJECTS) expect(ids.has(p.id)).toBe(false);
    for (const p of list) {
      expect(isValidPosition(p.position), p.id).toBe(true);
      expect(PROJECT_STATUSES).toContain(p.status);
      expect(p.name.zh).toBeTruthy();
      expect(p.name.en).toBeTruthy();
      expect(p.city).toBeTruthy();
      expect(p.cityEn).toMatch(/^[A-Z]/);
      expect(p.name.en!.startsWith(`${p.cityEn} `), p.id).toBe(true);
      expect(p.countryName).toBe(countryNameZh(p.country));
      expect(p.weight).toBeGreaterThan(0);
      expect(Number.isInteger(p.weight), p.id).toBe(true);
      expect(p.updatedAt).toMatch(/^2026-\d{2}-\d{2}T/);
    }
  });

  it('keeps city-states and enclaves inside their territory', () => {
    // [west, south, east, north], the same loose boxes the sample dataset is held to.
    const territory: Record<string, [number, number, number, number]> = {
      新加坡: [103.59, 1.15, 104.1, 1.48],
      香港: [113.8, 22.1, 114.5, 22.6],
      澳门: [113.52, 22.1, 113.61, 22.22],
      卢森堡: [5.73, 49.44, 6.54, 50.19],
    };
    const list = synthProjects(60_000, 13);
    for (const [city, [w, s, e, n]] of Object.entries(territory)) {
      const here = list.filter((p) => p.city === city);
      expect(here.length, city).toBeGreaterThan(100);
      const outside = here.filter(({position: [lng, lat]}) => lng < w || lng > e || lat < s || lat > n);
      // before the cap roughly a quarter of "Singapore" was in Johor, Batam or open sea
      expect(outside.map((p) => p.position), city).toEqual([]);
    }
  });

  it('resamples beyond the cap instead of clamping onto it', () => {
    expect(SYNTH_CAPPED_CITIES.map((c) => c.city)).toEqual(expect.arrayContaining(['新加坡', '香港', '澳门']));
    const list = synthProjects(60_000, 13);
    for (const {city, center, maxKm} of SYNTH_CAPPED_CITIES) {
      const d = list.filter((p) => p.city === city).map((p) => distanceKm(p.position, center));
      expect(d.length, city).toBeGreaterThan(30);
      // nothing beyond the cap (1% slack: the generator works on a plane, the check on a sphere)
      expect(Math.max(...d), city).toBeLessThanOrEqual(maxKm * 1.01);
      // clamping would park every rejected draw (a third or more of the city) on the rim;
      // a resampled bell thins out towards it instead
      const rim = d.filter((x) => x > maxKm * 0.95).length / d.length;
      expect(rim, city).toBeLessThan(0.08);
      const core = d.filter((x) => x < maxKm * 0.5).length / d.length;
      expect(core, city).toBeGreaterThan(0.3);
      // and the cap is used: this is a filled disc, not a dot on the centre
      expect(d.filter((x) => x > maxKm * 0.6).length, city).toBeGreaterThan(0);
    }
  });

  it('does not cap cities that have a hinterland', () => {
    const capped = new Set(SYNTH_CAPPED_CITIES.map((c) => c.city));
    expect(capped.has('上海')).toBe(false);
    const d = synthProjects(20_000, 5)
      .filter((p) => p.city === '上海')
      .map((p) => distanceKm(p.position, [121.47, 31.23]));
    // the outskirts ring is still there
    expect(d.filter((x) => x > 40).length).toBeGreaterThan(10);
  });

  it('clumps around real cities, weighted by importance', () => {
    const list = synthProjects(20_000, 5);
    const perCity = new Map<string, Project[]>();
    for (const p of list) perCity.set(p.city!, [...(perCity.get(p.city!) ?? []), p]);

    expect(SYNTH_CITY_COUNT).toBeGreaterThanOrEqual(140);
    expect(perCity.size).toBeLessThanOrEqual(SYNTH_CITY_COUNT);
    expect(perCity.size).toBeGreaterThan(SYNTH_CITY_COUNT * 0.9);

    // weighted, not uniform: the biggest metro has many times the share of the smallest
    const sizes = [...perCity.values()].map((v) => v.length).sort((a, b) => b - a);
    expect(sizes[0]).toBeGreaterThan(8 * sizes[sizes.length - 1]);
    expect(perCity.get('上海')!.length).toBeGreaterThan(perCity.get('雷克雅未克')!.length * 5);

    // gaussian scatter: most of a city's projects within tens of km, nearly all within 200 km
    const shanghai = perCity.get('上海')!;
    const d = shanghai.map((p) => distanceKm(p.position, [121.47, 31.23])).sort((a, b) => a - b);
    expect(d[Math.floor(d.length * 0.5)]).toBeLessThan(25);
    expect(d[Math.floor(d.length * 0.5)]).toBeGreaterThan(3);
    expect(d[Math.floor(d.length * 0.99)]).toBeLessThan(200);
  });

  it('puts some projects on exactly the same position', () => {
    const list = synthProjects(20_000, 5);
    const distinct = new Set(list.map((p) => p.position.join(','))).size;
    const shared = list.length - distinct;
    expect(shared).toBeGreaterThan(list.length * 0.03);
    expect(shared).toBeLessThan(list.length * 0.2);
  });

  it('never shares a position tuple between two projects', () => {
    const list = synthProjects(3000, 5);
    expect(new Set(list.map((p) => p.position)).size).toBe(list.length);
  });

  it('follows the intended status mix', () => {
    const counts = countByStatus(synthProjects(20_000, 9));
    expect(counts.active / 20_000).toBeGreaterThan(0.5);
    for (const s of PROJECT_STATUSES) expect(counts[s]).toBeGreaterThan(500);
  });

  it('generates 100k projects in well under a second', () => {
    synthProjects(2000); // warm up the JIT so the guard measures the generator, not compilation
    const t = performance.now();
    const list = synthProjects(100_000);
    const ms = performance.now() - t;
    expect(list).toHaveLength(100_000);
    // typically ~50 ms; the bound leaves room for a loaded CI machine
    expect(ms).toBeLessThan(500);
  });
});

describe('project source', () => {
  it('parses ?stress= in its various spellings', () => {
    expect(parseStressCount('')).toBe(0);
    expect(parseStressCount('?foo=1')).toBe(0);
    expect(parseStressCount('?stress=20000')).toBe(20_000);
    expect(parseStressCount('stress=500')).toBe(500);
    expect(parseStressCount('?a=b&stress=100k')).toBe(100_000);
    expect(parseStressCount('?stress=1.5K')).toBe(1500);
    expect(parseStressCount('?stress=1m')).toBe(1_000_000);
    expect(parseStressCount('?stress=abc')).toBe(0);
    expect(parseStressCount('?stress=-10')).toBe(0);
    expect(parseStressCount('?stress=')).toBe(0);
    expect(parseStressCount('?stress=999999999999')).toBe(MAX_STRESS_COUNT);
  });

  it('serves the sample dataset by default', async () => {
    expect(await sampleSource.load()).toEqual(SAMPLE_PROJECTS);
    expect(await createProjectSource('').load()).toEqual(SAMPLE_PROJECTS);
    expect(await createProjectSource('?theme=dark').load()).toEqual(SAMPLE_PROJECTS);
    expect(await createProjectSource('?stress=nope').load()).toEqual(SAMPLE_PROJECTS);
  });

  it('works without a browser when no search string is passed', async () => {
    expect(typeof location).toBe('undefined');
    expect(await createProjectSource().load()).toEqual(SAMPLE_PROJECTS);
  });

  it('reads the page query string by default when there is one', async () => {
    vi.stubGlobal('location', {search: '?stress=300'});
    try {
      expect(await createProjectSource().load()).toHaveLength(300);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('hands out a fresh array each time, so callers cannot corrupt the dataset', async () => {
    const a = await sampleSource.load();
    a.length = 0;
    expect(await sampleSource.load()).toHaveLength(SAMPLE_PROJECTS.length);

    const source = createProjectSource('?stress=200');
    const b = await source.load();
    const first = b[0];
    b.reverse();
    const c = await source.load();
    expect(c).not.toBe(b);
    // the same project objects on every load (so selection by identity survives a reload) …
    expect(c[0]).toBe(first);
    // … and they are the normalised copies, never the bundled constants themselves
    expect(c[0]).toEqual(SAMPLE_PROJECTS[0]);
    expect(c[0]).not.toBe(SAMPLE_PROJECTS[0]);
  });

  it('returns projects that have been through the contract gate', async () => {
    for (const search of ['', '?stress=3000']) {
      const list = await createProjectSource(search).load();
      // normalising again changes nothing and rejects nothing: the gate is idempotent on its own output
      const again = normalizeProjects(list);
      expect(again.report).toEqual({accepted: list.length, rejected: 0, unlocated: 0, duplicates: 0, samples: []});
      expect(again.projects).toEqual(list);
      // no two projects share a position tuple, not even the co-located ones
      expect(new Set(list.map((p) => p.position)).size).toBe(list.length);
      expect(list.every(hasLocation)).toBe(true);
    }
  });

  it('does not warn about the bundled datasets', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await createProjectSource('?stress=1500').load();
    expect(warn).not.toHaveBeenCalled();
  });

  it('pads the sample with synthetic projects up to ?stress=n in total', async () => {
    const list = await createProjectSource('?stress=5000').load();
    expect(list).toHaveLength(5000);
    expect(list.slice(0, SAMPLE_PROJECTS.length)).toEqual(SAMPLE_PROJECTS);
    expect(new Set(list.map((p) => p.id)).size).toBe(5000);
    expect(list.every((p) => isValidPosition(p.position))).toBe(true);
    // deterministic across loads and across sources
    expect(await createProjectSource('?stress=5000').load()).toEqual(list);
  });

  it('never drops sample projects when n is smaller than the sample', async () => {
    expect(await createProjectSource('?stress=10').load()).toEqual(SAMPLE_PROJECTS);
    expect(await createProjectSource('?stress=0').load()).toEqual(SAMPLE_PROJECTS);
  });
});

describe('groupByCountry', () => {
  const list = [
    project({id: '1', name: {zh: '乙项目'}, country: 'CN', countryName: '中国', city: '上海'}),
    project({id: '2', name: {zh: '甲项目'}, country: 'CN', countryName: '中国', city: '上海'}),
    project({id: '3', name: {zh: '丙项目'}, country: 'CN', countryName: '中国', city: '北京'}),
    project({id: '4', name: {zh: '无城市'}, country: 'CN', countryName: '中国'}),
    project({id: '5', name: {zh: '伦敦一号'}, country: 'GB', countryName: '英国', city: '伦敦'}),
    project({id: '6', name: {zh: '伦敦二号'}, country: 'gb', city: '伦敦'}),
    project({id: '7', name: {zh: '迪拜项目'}, country: 'AE', countryName: '阿联酋', city: '迪拜'}),
    project({id: '8', name: {zh: '纽约项目'}, country: 'US', countryName: '美国', city: '纽约'}),
    project({id: '9', name: {zh: '来源不明'}}),
    project({id: '10', name: {zh: '只有国名'}, countryName: '巴西', city: '圣保罗'}),
  ];

  it('sorts groups by size, then by label', () => {
    const groups = groupByCountry(list);
    expect(groups.map((g) => [g.key, g.count])).toEqual([
      ['CN', 4],
      ['GB', 2],
      // single-project groups in pinyin order: 阿联酋 a, 巴西 b, 美国 m, 未标注 w
      ['AE', 1],
      // only the name was given; the bundled table knows its code
      ['BR', 1],
      ['US', 1],
      [UNKNOWN_COUNTRY_KEY, 1],
    ]);
    for (const g of groups) expect(g.count).toBe(g.projects.length);
  });

  it('labels groups with the Chinese country name, falling back to the code', () => {
    const labels = Object.fromEntries(groupByCountry(list).map((g) => [g.key, g.label]));
    expect(labels).toEqual({CN: '中国', GB: '英国', AE: '阿联酋', US: '美国', BR: '巴西', [UNKNOWN_COUNTRY_KEY]: '未标注'});
    expect(groupByCountry([project({id: 'x', country: 'ZZ'})])[0].label).toBe('ZZ');
    // a known code that nobody named still reads as a country, not as two letters
    expect(groupByCountry([project({id: 'x', country: 'gb'})])[0]).toMatchObject({key: 'GB', label: '英国'});
  });

  it('keeps a country in one group when some records carry the code and others only the name', () => {
    const both = project({id: 'both', country: 'CN', countryName: '中国', city: '上海'});
    const nameOnly = project({id: 'name-only', countryName: '中国', city: '北京'});
    const codeOnly = project({id: 'code-only', country: 'cn', city: '成都'});
    const orders = [
      [both, nameOnly, codeOnly],
      [nameOnly, both, codeOnly],
      [nameOnly, codeOnly, both],
      [codeOnly, nameOnly, both],
      [nameOnly, codeOnly],
      [codeOnly, nameOnly],
      [nameOnly],
    ];
    for (const order of orders) {
      const groups = groupByCountry(order);
      const where = order.map((p) => p.id).join(' → ');
      expect(groups, where).toHaveLength(1);
      expect(groups[0], where).toMatchObject({key: 'CN', label: '中国', count: order.length});
    }
  });

  it('learns a name from the data when the bundled table does not know it', () => {
    // 瓦努阿图 (VU) is not in the bundled country table; one record pairing it with its code is enough
    const paired = project({id: 'paired', country: 'VU', countryName: '瓦努阿图'});
    const nameOnly = project({id: 'name-only', countryName: '瓦努阿图'});
    for (const order of [
      [paired, nameOnly],
      [nameOnly, paired],
    ]) {
      const groups = groupByCountry(order);
      expect(groups).toHaveLength(1);
      expect(groups[0]).toMatchObject({key: 'VU', label: '瓦努阿图', count: 2});
    }
    // with no record to learn from, the name is its own group
    expect(groupByCountry([nameOnly])[0]).toMatchObject({key: '瓦努阿图', label: '瓦努阿图', count: 1});
  });

  it('never throws on records that slipped past the contract', () => {
    const odd = [
      {id: 1, name: 'plain', country: 86, countryName: null, city: 7},
      {id: 'b', name: {zh: 12}, country: 'CN', city: ['x']},
      {id: 'c', country: 'CN', countryName: '中国'},
      {id: 2, name: null, country: 'CN', city: 7},
    ] as unknown as Project[];
    const groups = groupByCountry(odd);
    expect(groups.map((g) => [g.key, g.count])).toEqual([
      ['CN', 3],
      ['86', 1],
    ]);
    expect(countByStatus(odd)).toEqual({active: 0, planning: 0, paused: 0, risk: 0, done: 0});
  });

  it('merges different spellings of one country code and upgrades a code-only label', () => {
    const groups = groupByCountry([
      project({id: 'a', country: 'gb'}),
      project({id: 'b', country: 'GB', countryName: '英国'}),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({key: 'GB', label: '英国', count: 2});
  });

  it('puts projects without any country under 未标注', () => {
    const unknown = groupByCountry(list).find((g) => g.key === UNKNOWN_COUNTRY_KEY)!;
    expect(unknown.label).toBe('未标注');
    expect(unknown.projects.map((p) => p.id)).toEqual(['9']);
  });

  it('sorts projects inside a group by city then name, city-less last', () => {
    const cn = groupByCountry(list)[0];
    // 北京 (b) before 上海 (s); inside 上海: 甲 (jia) before 乙 (yi)
    expect(cn.projects.map((p) => p.id)).toEqual(['3', '2', '1', '4']);
  });

  it('orders numbered names by value, not character by character', () => {
    const groups = groupByCountry([
      project({id: 'a', name: {zh: '风电场 10'}, country: 'CN', city: '上海'}),
      project({id: 'b', name: {zh: '风电场 9'}, country: 'CN', city: '上海'}),
      project({id: 'c', name: {zh: '风电场 100'}, country: 'CN', city: '上海'}),
    ]);
    expect(groups[0].projects.map((p) => p.id)).toEqual(['b', 'a', 'c']);
  });

  it('does not mutate its input and keeps every project exactly once', () => {
    const before = list.map((p) => p.id);
    const groups = groupByCountry(list);
    expect(list.map((p) => p.id)).toEqual(before);
    expect(
      groups
        .flatMap((g) => g.projects.map((p) => p.id))
        .sort((a, b) => Number(a) - Number(b)),
    ).toEqual(before);
  });

  it('returns nothing for nothing', () => {
    expect(groupByCountry([])).toEqual([]);
  });

  it('groups the sample dataset with China first', () => {
    const groups = groupByCountry(SAMPLE_PROJECTS);
    expect(groups[0].label).toBe('中国');
    expect(groups.reduce((n, g) => n + g.count, 0)).toBe(SAMPLE_PROJECTS.length);
    for (let i = 1; i < groups.length; i++) expect(groups[i].count).toBeLessThanOrEqual(groups[i - 1].count);
    expect(groups.every((g) => g.label !== '未标注')).toBe(true);
  });

  it('groups 100k projects fast enough for a filter change', () => {
    const big = SAMPLE_PROJECTS.concat(synthProjects(100_000));
    groupByCountry(big.slice(0, 2000));
    const t = performance.now();
    const groups = groupByCountry(big);
    const ms = performance.now() - t;
    expect(groups.reduce((n, g) => n + g.count, 0)).toBe(big.length);
    // typically ~70 ms
    expect(ms).toBeLessThan(700);
  });
});

describe('countByStatus', () => {
  it('counts every status and reports zero for absent ones', () => {
    expect(countByStatus([])).toEqual({active: 0, planning: 0, paused: 0, risk: 0, done: 0});
    expect(
      countByStatus([
        project({id: 'a', status: 'active'}),
        project({id: 'b', status: 'active'}),
        project({id: 'c', status: 'risk'}),
      ]),
    ).toEqual({active: 2, planning: 0, paused: 0, risk: 1, done: 0});
  });

  it('adds up to the dataset size', () => {
    const counts = countByStatus(SAMPLE_PROJECTS);
    expect(Object.keys(counts).sort()).toEqual([...PROJECT_STATUSES].sort());
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(SAMPLE_PROJECTS.length);
  });

  it('ignores a status outside the contract instead of producing NaN', () => {
    const counts = countByStatus([project({id: 'a', status: 'archived' as never})]);
    expect(counts).toEqual({active: 0, planning: 0, paused: 0, risk: 0, done: 0});
    // names every object inherits must not count as statuses either
    const inherited = countByStatus([project({id: 'b', status: 'constructor' as never}), project({id: 'c', status: 'toString' as never})]);
    expect(inherited).toEqual({active: 0, planning: 0, paused: 0, risk: 0, done: 0});
    expect(Object.keys(inherited).sort()).toEqual([...PROJECT_STATUSES].sort());
  });
});

describe('formatMoney', () => {
  it('uses 亿 from one hundred million up', () => {
    expect(formatMoney(120_000_000)).toBe('1.2 亿美元');
    expect(formatMoney(100_000_000)).toBe('1 亿美元');
    expect(formatMoney(125_000_000)).toBe('1.25 亿美元');
    expect(formatMoney(1_250_000_000)).toBe('12.5 亿美元');
    expect(formatMoney(4_500_000_000)).toBe('45 亿美元');
    expect(formatMoney(32_000_000_000)).toBe('320 亿美元');
    expect(formatMoney(250_000_000_000)).toBe('2,500 亿美元');
  });

  it('uses 万 with thousands separators below that', () => {
    expect(formatMoney(35_000_000)).toBe('3,500 万美元');
    expect(formatMoney(12_000_000)).toBe('1,200 万美元');
    expect(formatMoney(8_500_000)).toBe('850 万美元');
    expect(formatMoney(855_000)).toBe('85.5 万美元');
    expect(formatMoney(52_500)).toBe('5.25 万美元');
    expect(formatMoney(10_000)).toBe('1 万美元');
  });

  it('prints small amounts in plain dollars', () => {
    expect(formatMoney(8500)).toBe('8,500 美元');
    expect(formatMoney(999)).toBe('999 美元');
    expect(formatMoney(0)).toBe('0 美元');
    expect(formatMoney(12.4)).toBe('12 美元');
  });

  it('switches to 万亿 for trillions', () => {
    expect(formatMoney(1_200_000_000_000)).toBe('1.2 万亿美元');
  });

  it('carries into the next unit instead of printing 10,000 of the smaller one', () => {
    expect(formatMoney(99_996_000)).toBe('1 亿美元');
    expect(formatMoney(99_940_000)).toBe('9,994 万美元');
    expect(formatMoney(9_999.6)).toBe('1 万美元');
    expect(formatMoney(999_960_000_000)).toBe('1 万亿美元');
  });

  it('keeps the sign of negative amounts', () => {
    expect(formatMoney(-35_000_000)).toBe('-3,500 万美元');
  });

  it('prints a dash for missing or broken values', () => {
    expect(formatMoney(undefined)).toBe('—');
    expect(formatMoney(null)).toBe('—');
    expect(formatMoney(Number.NaN)).toBe('—');
    expect(formatMoney(Number.POSITIVE_INFINITY)).toBe('—');
  });

  it('formats every sample project', () => {
    for (const p of SAMPLE_PROJECTS) expect(formatMoney(p.weight), p.id).toMatch(/^[\d,.]+ (万|亿)美元$/);
  });
});

describe('formatDate', () => {
  it('prints the calendar date of an ISO timestamp', () => {
    expect(formatDate('2026-03-18')).toBe('2026-03-18');
    expect(formatDate('2026-03-18T09:30:00Z')).toBe('2026-03-18');
    expect(formatDate('2026-03-18T09:30:00.123+08:00')).toBe('2026-03-18');
  });

  it('never shifts the date into the viewer time zone', () => {
    // late evening UTC is already the 19th in Shanghai; the record still says the 18th
    expect(formatDate('2026-03-18T23:30:00Z')).toBe('2026-03-18');
    expect(formatDate('2026-03-18T00:30:00+08:00')).toBe('2026-03-18');
  });

  /** Run `check` with the process in another time zone, then come home. */
  const inZone = (tz: string, expectedOffsetMinutes: number, check: () => void) => {
    vi.stubEnv('TZ', tz);
    try {
      // getTimezoneOffset is minutes WEST of UTC; if the runtime ignored TZ this fails loudly
      expect(new Date(2026, 2, 18, 12).getTimezoneOffset() + expectedOffsetMinutes, tz).toBe(0);
      check();
    } finally {
      vi.stubEnv('TZ', HOME_TZ);
    }
  };

  it('runs in a zone east of UTC, where the old fallback moved dates a day back', () => {
    expect(new Date(2026, 2, 18, 12).getTimezoneOffset()).toBe(-480);
  });

  it('reads numeric dates off the string whatever the separators', () => {
    expect(formatDate('2026/3/18')).toBe('2026-03-18');
    expect(formatDate('2026/03/18 09:30')).toBe('2026-03-18');
    expect(formatDate('2026.03.18')).toBe('2026-03-18');
    expect(formatDate('2026-3-8')).toBe('2026-03-08');
    expect(formatDate('2026年3月18日')).toBe('2026-03-18');
    expect(formatDate('2026年12月5日 09:00')).toBe('2026-12-05');
    expect(formatDate('  2026-03-18T00:10:00+08:00')).toBe('2026-03-18');
    // ISO 8601 basic format
    expect(formatDate('20260318T090000Z')).toBe('2026-03-18');
    expect(formatDate('20260318')).toBe('2026-03-18');
  });

  it('falls back to Date parsing for other formats without shifting the day', () => {
    const cases = [
      // no zone in the string: parsed as local time, so it must be read back as local time
      '18 March 2026',
      'March 18, 2026',
      'Mar 18 2026 00:30',
      '18 March 2026 23:30',
      '03/18/2026',
      // the string names its zone: the date is the one written, in that zone
      '18 March 2026 12:00 UTC',
      'Wed, 18 Mar 2026 23:30:00 GMT',
      '18 March 2026 00:30 +08:00',
      '18 March 2026 23:30 -05:00',
      '18 March 2026 00:30 UTC+8',
      '18 March 2026 23:30 PST',
      'Wed Mar 18 2026 00:30:00 GMT+0800 (China Standard Time)',
    ];
    for (const text of cases) expect(formatDate(text), text).toBe('2026-03-18');
    // the same strings read the same for a viewer west of UTC, on UTC, and far east of it
    inZone('America/Los_Angeles', -420, () => {
      for (const text of cases) expect(formatDate(text), `${text} @LA`).toBe('2026-03-18');
    });
    inZone('UTC', 0, () => {
      for (const text of cases) expect(formatDate(text), `${text} @UTC`).toBe('2026-03-18');
    });
    inZone('Pacific/Kiritimati', 840, () => {
      for (const text of cases) expect(formatDate(text), `${text} @Kiritimati`).toBe('2026-03-18');
    });
  });

  it('never prints a date that does not exist', () => {
    expect(formatDate('2026-13-45')).toBe('—');
    expect(formatDate('2026-00-10')).toBe('—');
    expect(formatDate('2026-04-31')).toBe('—');
    expect(formatDate('2026-02-30T09:00:00Z')).toBe('—');
    expect(formatDate('2026/2/29')).toBe('—');
    expect(formatDate('20261340T000000Z')).toBe('—');
    // leap years: divisible by 4, except centuries not divisible by 400
    expect(formatDate('2024-02-29')).toBe('2024-02-29');
    expect(formatDate('2000-02-29')).toBe('2000-02-29');
    expect(formatDate('2100-02-29')).toBe('—');
    // the engine would roll these over into the next month
    expect(formatDate('February 30, 2026')).toBe('—');
    expect(formatDate('31 April 2026')).toBe('—');
    // no day written, no day printed
    expect(formatDate('March 2026')).toBe('—');
    expect(formatDate('2026')).toBe('—');
  });

  it('prints a dash for missing or unparseable input', () => {
    expect(formatDate(undefined)).toBe('—');
    expect(formatDate(null)).toBe('—');
    expect(formatDate('')).toBe('—');
    expect(formatDate('not a date')).toBe('—');
    expect(formatDate(1773800000000 as unknown as string)).toBe('—');
    expect(formatDate({} as unknown as string)).toBe('—');
  });

  it('formats every sample project', () => {
    for (const p of SAMPLE_PROJECTS) expect(formatDate(p.updatedAt), p.id).toMatch(/^2026-\d{2}-\d{2}$/);
  });
});

describe('formatCoord', () => {
  it('prints latitude first with hemisphere letters', () => {
    expect(formatCoord([121.4737, 31.2304])).toBe('31.2304°N, 121.4737°E');
    expect(formatCoord([-74.006, 40.7128])).toBe('40.7128°N, 74.0060°W');
    expect(formatCoord([151.2093, -33.8688])).toBe('33.8688°S, 151.2093°E');
    expect(formatCoord([-46.6333, -23.5505])).toBe('23.5505°S, 46.6333°W');
  });

  it('pads and rounds to four decimals by default, or to the digits asked for', () => {
    expect(formatCoord([103.8, 1.3])).toBe('1.3000°N, 103.8000°E');
    expect(formatCoord([121.47376, 31.23044])).toBe('31.2304°N, 121.4738°E');
    expect(formatCoord([121.4737, 31.2304], 2)).toBe('31.23°N, 121.47°E');
  });

  it('gives zero no southern or western hemisphere', () => {
    expect(formatCoord([0, 0])).toBe('0.0000°N, 0.0000°E');
    expect(formatCoord([-0.00001, -0.00001])).toBe('0.0000°N, 0.0000°E');
  });

  it('prints a dash for missing or broken positions', () => {
    expect(formatCoord(undefined)).toBe('—');
    expect(formatCoord(null)).toBe('—');
    expect(formatCoord([Number.NaN, 10])).toBe('—');
  });
});

describe('country table', () => {
  it('maps ISO codes to Chinese names, case-insensitively', () => {
    expect(countryNameZh('CN')).toBe('中国');
    expect(countryNameZh('gb')).toBe('英国');
    expect(countryNameZh('XX')).toBeUndefined();
    expect(countryNameZh(undefined)).toBeUndefined();
  });

  it('has well-formed codes and distinct names', () => {
    const codes = Object.keys(COUNTRY_NAMES_ZH);
    for (const code of codes) expect(code).toMatch(/^[A-Z]{2}$/);
    expect(new Set(Object.values(COUNTRY_NAMES_ZH)).size).toBe(codes.length);
  });
});
