import {describe, expect, it} from 'vitest';
import {countByStatus, groupByCountry} from '../src/data/grouping';
import {countryCodeForNameZh, normalizeProjects} from '../src/data/normalize';
import {displayName, hasLocation, toFeatureCollection, type Project} from '../src/data/project';
import {SAMPLE_PROJECTS} from '../src/data/sample-projects';
import {buildSearchIndex, searchProjects} from '../src/data/search';
import * as source from '../src/data/source';
import {synthProjects} from '../src/data/synth';

/** A record a backend might send: complete and correct unless overridden. */
const raw = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'p-1',
  name: {zh: '张江算力中心', en: 'Zhangjiang Compute Center'},
  position: [121.6, 31.2],
  status: 'active',
  ...over,
});

const one = (over: Record<string, unknown>) => normalizeProjects([raw(over)]);
/** The single project a one-record payload normalises to; fails the test if it was rejected. */
const only = (over: Record<string, unknown>): Project => {
  const {projects, report} = one(over);
  expect(report.samples, JSON.stringify(over)).toEqual([]);
  expect(projects).toHaveLength(1);
  return projects[0];
};
const rejected = (over: Record<string, unknown>): string => {
  const {projects, report} = one(over);
  expect(projects, JSON.stringify(over)).toEqual([]);
  expect(report).toMatchObject({accepted: 0, rejected: 1, unlocated: 0, duplicates: 0});
  expect(report.samples).toHaveLength(1);
  return report.samples[0];
};

describe('normalizeProjects: the payload', () => {
  it('rejects anything that is not an array, and says so', () => {
    for (const payload of [null, undefined, {}, {projects: []}, 'p-1', 42, true]) {
      const {projects, report} = normalizeProjects(payload);
      expect(projects).toEqual([]);
      expect(report).toMatchObject({accepted: 0, rejected: 1, unlocated: 0, duplicates: 0});
      expect(report.samples).toHaveLength(1);
      expect(report.samples[0]).toContain('不是数组');
    }
    expect(normalizeProjects(null).report.samples[0]).toContain('null');
    expect(normalizeProjects({}).report.samples[0]).toContain('object');
  });

  it('accepts an empty array', () => {
    expect(normalizeProjects([])).toEqual({projects: [], report: {accepted: 0, rejected: 0, unlocated: 0, duplicates: 0, samples: []}});
  });

  it('rejects entries that are not objects, counting each', () => {
    // eslint-disable-next-line no-sparse-arrays
    const {projects, report} = normalizeProjects([null, undefined, 'p-1', 7, ['p-1'], , raw()]);
    expect(projects.map((p) => p.id)).toEqual(['p-1']);
    expect(report).toMatchObject({accepted: 1, rejected: 6});
    expect(report.samples[0]).toBe('第 1 条：不是对象');
  });

  it('passes a correct record through unchanged, as a fresh object', () => {
    const input = raw({
      category: '科技',
      country: 'CN',
      countryName: '中国',
      city: '上海',
      cityEn: 'Shanghai',
      weight: 120_000_000,
      updatedAt: '2026-03-18T09:00:00+08:00',
      summary: '一段说明。',
      meta: {负责人: '周启明', 团队规模: 12, 已并网: true, 备注: null},
    });
    const frozen = structuredClone(input);
    const {projects, report} = normalizeProjects([input]);
    expect(report).toEqual({accepted: 1, rejected: 0, unlocated: 0, duplicates: 0, samples: []});
    expect(projects[0]).toEqual(input);
    // never the caller's objects: the result can be mutated or frozen without touching the payload
    expect(projects[0]).not.toBe(input);
    expect(projects[0].position).not.toBe(input.position);
    expect(projects[0].meta).not.toBe(input.meta);
    expect(projects[0].name).not.toBe(input.name);
    expect(input).toEqual(frozen);
  });

  it('keeps only contract fields', () => {
    const p = only({internal: 'x', _rev: 3, position: [1, 2], name: {zh: '甲', en: 'A', fr: 'A'}}) as unknown as Record<string, unknown>;
    expect(Object.keys(p).sort()).toEqual(['id', 'name', 'position', 'status']);
    expect(p.name).toEqual({zh: '甲', en: 'A'});
  });

  it('keeps the input order', () => {
    const ids = ['c', 'a', 'b'];
    expect(normalizeProjects(ids.map((id) => raw({id}))).projects.map((p) => p.id)).toEqual(ids);
  });
});

describe('normalizeProjects: id', () => {
  it('turns a finite number into a string', () => {
    expect(only({id: 42}).id).toBe('42');
    expect(only({id: 0}).id).toBe('0');
    expect(only({id: -7.5}).id).toBe('-7.5');
  });

  it('trims a string id', () => {
    expect(only({id: '  p-9 '}).id).toBe('p-9');
  });

  it('rejects a missing, empty or non-scalar id', () => {
    for (const id of [undefined, null, '', '   ', Number.NaN, Number.POSITIVE_INFINITY, true, {}, ['a']]) {
      expect(rejected({id}), String(id)).toMatch(/^第 1 条：缺少有效 id/);
    }
  });
});

describe('normalizeProjects: name', () => {
  it('accepts {zh, en}, {zh} and a plain string', () => {
    expect(only({name: {zh: '甲', en: 'A'}}).name).toEqual({zh: '甲', en: 'A'});
    expect(only({name: {zh: '甲'}}).name).toEqual({zh: '甲'});
    expect(only({name: '甲'}).name).toEqual({zh: '甲'});
    expect(only({name: '  甲 '}).name).toEqual({zh: '甲'});
    expect(only({name: {zh: ' 甲 ', en: ' A '}}).name).toEqual({zh: '甲', en: 'A'});
  });

  it('drops an unusable English name but keeps the project', () => {
    expect(only({name: {zh: '甲', en: ''}}).name).toEqual({zh: '甲'});
    expect(only({name: {zh: '甲', en: 5}}).name).toEqual({zh: '甲'});
  });

  it('lets the English name stand in when there is no Chinese one', () => {
    const p = only({name: {en: 'Alpha'}});
    expect(p.name).toEqual({zh: 'Alpha', en: 'Alpha'});
    expect(displayName(p)).toBe('Alpha');
    expect(only({name: {zh: '  ', en: 'Alpha'}}).name).toEqual({zh: 'Alpha', en: 'Alpha'});
  });

  it('rejects a record without a usable name, naming its id', () => {
    for (const name of [undefined, null, '', '  ', 7, {}, {zh: ''}, {zh: 7}, {zh: null, en: null}, ['甲']]) {
      expect(rejected({id: 'no-name', name}), JSON.stringify(name)).toBe('id no-name：缺少名称');
    }
  });
});

describe('normalizeProjects: status', () => {
  it('accepts every status of the contract', () => {
    for (const status of ['active', 'planning', 'paused', 'done', 'risk']) expect(only({status}).status).toBe(status);
  });

  it('forgives case and stray spaces, nothing else', () => {
    expect(only({status: 'ACTIVE'}).status).toBe('active');
    expect(only({status: ' Paused '}).status).toBe('paused');
  });

  it('rejects an unknown or missing status instead of inventing one', () => {
    expect(rejected({id: 'x', status: 'archived'})).toBe('id x：未知状态（archived）');
    expect(rejected({id: 'x', status: undefined})).toContain('未知状态');
    expect(rejected({id: 'x', status: 1})).toContain('未知状态');
    expect(rejected({id: 'x', status: ''})).toContain('未知状态');
    // inherited property names are not statuses
    expect(rejected({id: 'x', status: 'constructor'})).toContain('未知状态');
  });
});

describe('normalizeProjects: position', () => {
  it('keeps a valid position as a fresh tuple', () => {
    expect(only({position: [121.6, 31.2]}).position).toEqual([121.6, 31.2]);
    expect(only({position: [-180, -90]}).position).toEqual([-180, -90]);
    expect(only({position: [0, 0]}).position).toEqual([0, 0]);
  });

  it('takes longitude and latitude from a GeoJSON position with altitude', () => {
    const p = only({position: [121.6, 31.2, 15]});
    expect(p.position).toEqual([121.6, 31.2]);
    expect(p.position).toHaveLength(2);
    expect(hasLocation(p)).toBe(true);
    expect(only({position: [121.6, 31.2, 15, 'extra']}).position).toEqual([121.6, 31.2]);
  });

  it('accepts numeric strings', () => {
    expect(only({position: ['121.6', '31.2']}).position).toEqual([121.6, 31.2]);
    expect(only({position: [' -74.01 ', 40.71]}).position).toEqual([-74.01, 40.71]);
    expect(only({position: ['1.216e2', '31.2', '8']}).position).toEqual([121.6, 31.2]);
  });

  it('keeps a project whose position is unusable, marked as unlocated', () => {
    const bad: unknown[] = [
      undefined,
      null,
      [],
      [121.6],
      [181, 0],
      [0, 90.5],
      [Number.NaN, 31.2],
      [Number.POSITIVE_INFINITY, 0],
      // none of these may be read as 0: that would put the project in the Gulf of Guinea
      ['', ''],
      [null, null],
      [' ', ' '],
      [false, false],
      [[121.6], [31.2]],
      ['east', 'north'],
      {lng: 121.6, lat: 31.2},
      '121.6,31.2',
      121.6,
    ];
    for (const position of bad) {
      const {projects, report} = one({id: 'lost', position});
      const where = JSON.stringify(position);
      expect(report, where).toMatchObject({accepted: 1, rejected: 0, unlocated: 1});
      expect(report.samples[0], where).toMatch(/^id lost：坐标无效/);
      expect(projects[0].position, where).toEqual([Number.NaN, Number.NaN]);
      expect(hasLocation(projects[0]), where).toBe(false);
    }
  });

  it('never shares a position tuple between two projects', () => {
    const shared = [103.78, 1.29];
    const {projects} = normalizeProjects([raw({id: 'a', position: shared}), raw({id: 'b', position: shared}), raw({id: 'c', position: null}), raw({id: 'd'})]);
    expect(new Set(projects.map((p) => p.position)).size).toBe(4);
  });
});

describe('normalizeProjects: optional fields', () => {
  it('keeps strings, trimmed; drops everything else', () => {
    const p = only({category: ' 科技 ', city: '上海', cityEn: ' Shanghai', summary: '说明。 ', updatedAt: ' 2026-03-18 '});
    expect(p).toMatchObject({category: '科技', city: '上海', cityEn: 'Shanghai', summary: '说明。', updatedAt: '2026-03-18'});

    const q = only({category: 7, city: ['上海'], cityEn: {en: 'x'}, summary: null, updatedAt: 1773800000000, country: 86, countryName: false});
    for (const key of ['category', 'city', 'cityEn', 'summary', 'updatedAt', 'country', 'countryName'] as const) {
      expect(q[key], key).toBeUndefined();
      expect(key in q, key).toBe(false);
    }
    const blank = only({category: '', city: '   ', summary: '\n'});
    expect('category' in blank || 'city' in blank || 'summary' in blank).toBe(false);
  });

  it('upper-cases the country code', () => {
    expect(only({country: 'cn', countryName: '中国'}).country).toBe('CN');
    expect(only({country: ' gb '}).country).toBe('GB');
  });

  it('fills a missing country name from the code, and a missing code from a known name', () => {
    expect(only({country: 'sg'})).toMatchObject({country: 'SG', countryName: '新加坡'});
    expect(only({countryName: '巴西'})).toMatchObject({country: 'BR', countryName: '巴西'});
    expect(only({countryName: ' 中国香港 '})).toMatchObject({country: 'HK', countryName: '中国香港'});
    // what was sent wins over the table
    expect(only({country: 'CN', countryName: '中华人民共和国'})).toMatchObject({country: 'CN', countryName: '中华人民共和国'});
    // nothing is guessed for codes and names the table does not know
    const unknownCode = only({country: 'VU'});
    expect(unknownCode.country).toBe('VU');
    expect(unknownCode.countryName).toBeUndefined();
    const unknownName = only({countryName: '瓦努阿图'});
    expect(unknownName.countryName).toBe('瓦努阿图');
    expect(unknownName.country).toBeUndefined();
  });

  it('inverts the country table completely', () => {
    expect(countryCodeForNameZh('中国')).toBe('CN');
    expect(countryCodeForNameZh('刚果（金）')).toBe('CD');
    expect(countryCodeForNameZh('不存在')).toBeUndefined();
    expect(countryCodeForNameZh(undefined)).toBeUndefined();
    for (const p of SAMPLE_PROJECTS) expect(countryCodeForNameZh(p.countryName), p.id).toBe(p.country);
  });

  it('keeps weight only when it is a positive finite number', () => {
    expect(only({weight: 120_000_000}).weight).toBe(120_000_000);
    expect(only({weight: 0.5}).weight).toBe(0.5);
    for (const weight of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '120000000', null, {}, [5]]) {
      const p = only({weight});
      expect(p.weight, String(weight)).toBeUndefined();
      expect('weight' in p).toBe(false);
    }
  });

  it('keeps meta only when it is a plain object, and only its scalar values', () => {
    const p = only({
      meta: {负责人: '周启明', 团队规模: 12, 已并网: false, 备注: null, 嵌套: {a: 1}, 列表: [1, 2], 函数: () => 1, 未定义: undefined, 非数: Number.NaN, 空串: ''},
    });
    expect(p.meta).toEqual({负责人: '周启明', 团队规模: 12, 已并网: false, 备注: null, 空串: ''});

    for (const meta of [null, 'x', 7, ['a'], new Map([['a', 1]]), new Date(0), {嵌套: {}}, {}]) {
      const q = only({meta});
      expect(q.meta, String(meta)).toBeUndefined();
    }
    // an object without a prototype (Object.create(null), some parsers) is still a plain object
    const bare = Object.assign(Object.create(null) as Record<string, unknown>, {阶段: '运营期'});
    expect(only({meta: bare}).meta).toEqual({阶段: '运营期'});
  });

  it('cannot be tricked into replacing the prototype of meta', () => {
    const p = only({meta: JSON.parse('{"__proto__": null, "阶段": "运营期", "constructor": "x"}')});
    expect(p.meta).toEqual({阶段: '运营期', constructor: 'x'});
    expect(Object.getPrototypeOf(p.meta)).toBe(Object.prototype);
    const inherited = Object.create({继承: '不应出现'}) as Record<string, unknown>;
    inherited['阶段'] = '运营期';
    // not a plain object at all: dropped rather than half-read
    expect(only({meta: inherited}).meta).toBeUndefined();
  });
});

describe('normalizeProjects: duplicates', () => {
  it('keeps the first record of an id and rejects the later ones', () => {
    const {projects, report} = normalizeProjects([
      raw({id: 'a', name: '第一条'}),
      raw({id: 'b'}),
      raw({id: 'a', name: '第二条'}),
      raw({id: ' a ', name: '第三条'}),
    ]);
    expect(projects.map((p) => [p.id, p.name.zh])).toEqual([
      ['a', '第一条'],
      ['b', '张江算力中心'],
    ]);
    expect(report).toMatchObject({accepted: 2, rejected: 2, duplicates: 2});
    expect(report.samples).toEqual(['id a：id 重复，保留第一条', 'id a：id 重复，保留第一条']);
  });

  it('treats the number 7 and the string "7" as the same id', () => {
    const {projects, report} = normalizeProjects([raw({id: 7}), raw({id: '7'})]);
    expect(projects.map((p) => p.id)).toEqual(['7']);
    expect(report.duplicates).toBe(1);
  });

  it('does not let a rejected record reserve its id', () => {
    const {projects, report} = normalizeProjects([raw({id: 'a', status: 'archived'}), raw({id: 'a', name: '有效的那条'})]);
    expect(projects.map((p) => p.name.zh)).toEqual(['有效的那条']);
    expect(report).toMatchObject({accepted: 1, rejected: 1, duplicates: 0});
  });
});

describe('normalizeProjects: report', () => {
  const messy = [
    raw({id: 1}),
    raw({id: 'no-name', name: null}),
    raw({id: 'bad-status', status: 'archived'}),
    raw({id: 'lost', position: 'somewhere'}),
    raw({id: 1}),
    raw({id: 'alt', position: [103.8, 1.3, 20]}),
    null,
    raw({id: null}),
    raw({id: 'lost-too', position: [200, 0]}),
    raw({id: 'fine', city: 12}),
  ];

  it('counts every record exactly once', () => {
    const {projects, report} = normalizeProjects(messy);
    expect(projects.map((p) => p.id)).toEqual(['1', 'lost', 'alt', 'lost-too', 'fine']);
    expect(report.accepted).toBe(5);
    expect(report.rejected).toBe(5);
    expect(report.accepted + report.rejected).toBe(messy.length);
    expect(report.duplicates).toBe(1);
    expect(report.unlocated).toBe(2);
  });

  it('gives at most five short reasons, in input order, each naming the record', () => {
    const {report} = normalizeProjects(messy);
    expect(report.samples).toEqual([
      'id no-name：缺少名称',
      'id bad-status：未知状态（archived）',
      'id lost：坐标无效（somewhere），仅在列表中显示',
      'id 1：id 重复，保留第一条',
      '第 7 条：不是对象',
    ]);
    const flood = normalizeProjects(Array.from({length: 500}, (_, i) => raw({id: `x${i}`, status: 'nope'})));
    expect(flood.report.rejected).toBe(500);
    expect(flood.report.samples).toHaveLength(5);
  });

  it('keeps reasons short even when the offending value is huge', () => {
    const {report} = normalizeProjects([raw({id: 'x'.repeat(5000), status: {deep: 'y'.repeat(5000)}})]);
    expect(report.samples[0].length).toBeLessThan(120);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => normalizeProjects([raw({id: circular}), raw({position: circular}), raw({id: 2, status: circular})])).not.toThrow();
  });
});

describe('normalizeProjects: what it protects', () => {
  // The records a reviewer fed the app with: each of these used to throw somewhere downstream.
  const hostile: unknown[] = [
    raw({id: 101, name: '数字编号项目', city: 12, country: 'cn'}),
    raw({id: 'no-name', name: undefined}),
    raw({id: 'city-object', city: {zh: '上海'}, countryName: 7}),
    raw({id: 'bad-position', position: '121.6,31.2'}),
    raw({id: 'bad-position-2', position: [null, undefined]}),
    raw({id: 101, name: '重复编号'}),
    raw({id: 'status', status: null}),
    raw({id: 'name-number', name: 2026}),
    null,
    'garbage',
  ];

  it('lets search, grouping, counting and the map run on whatever comes out', () => {
    const {projects, report} = normalizeProjects(hostile);
    expect(report).toEqual({
      accepted: 4,
      rejected: 6,
      unlocated: 2,
      duplicates: 1,
      samples: expect.any(Array),
    });
    const index = buildSearchIndex(projects);
    expect(searchProjects(index, '101').map((p) => p.id)).toEqual(['101']);
    expect(searchProjects(index, '数字编号')[0].id).toBe('101');
    expect(searchProjects(index, 'bad-position').map((p) => p.id)).toEqual(['bad-position', 'bad-position-2']);
    const groups = groupByCountry(projects);
    expect(groups.reduce((n, g) => n + g.count, 0)).toBe(4);
    expect(groups.find((g) => g.key === 'CN')).toMatchObject({label: '中国', count: 1});
    expect(countByStatus(projects).active).toBe(4);
    // unlocated projects are listed and searchable but have no marker
    expect(toFeatureCollection(projects).features.map((f) => f.properties.pid)).toEqual(['101', 'city-object']);
    expect(projects.filter((p) => !hasLocation(p)).map((p) => p.id)).toEqual(['bad-position', 'bad-position-2']);
    for (const p of projects) expect(typeof displayName(p)).toBe('string');
  });

  it('is exported from the source module for other sources to use', () => {
    expect(source.normalizeProjects).toBe(normalizeProjects);
  });

  it('accepts the bundled datasets untouched', () => {
    const sample = normalizeProjects(SAMPLE_PROJECTS);
    expect(sample.report).toEqual({accepted: SAMPLE_PROJECTS.length, rejected: 0, unlocated: 0, duplicates: 0, samples: []});
    expect(sample.projects).toEqual(SAMPLE_PROJECTS);

    const synth = synthProjects(4000, 3);
    const generated = normalizeProjects(synth);
    expect(generated.report).toEqual({accepted: 4000, rejected: 0, unlocated: 0, duplicates: 0, samples: []});
    expect(generated.projects).toEqual(synth);
  });

  it('survives a JSON round trip, the way a backend would deliver the data', () => {
    const wire: unknown = JSON.parse(JSON.stringify(SAMPLE_PROJECTS));
    expect(normalizeProjects(wire).projects).toEqual(SAMPLE_PROJECTS);
    // [NaN, NaN] travels as [null, null] and comes back unlocated, not at 0°, 0°
    const lost = normalizeProjects([raw({position: null})]).projects;
    const back = normalizeProjects(JSON.parse(JSON.stringify(lost)));
    expect(back.projects).toEqual(lost);
    expect(back.report.unlocated).toBe(1);
  });

  it('is idempotent', () => {
    const once = normalizeProjects([raw({id: 5, name: 'x', position: ['1', '2', 3], country: 'sg', status: 'DONE', meta: {a: [1], b: 2}})]).projects;
    const twice = normalizeProjects(once);
    expect(twice.projects).toEqual(once);
    expect(twice.report.samples).toEqual([]);
  });
});

describe('normalizeProjects: performance', () => {
  it('normalises 100k records in well under 100 ms', () => {
    const data = (SAMPLE_PROJECTS as unknown[]).concat(synthProjects(100_000 - SAMPLE_PROJECTS.length));
    // a payload fresh off the wire: no shared strings or hidden classes left over from the generator
    const wire: unknown = JSON.parse(JSON.stringify(data));
    normalizeProjects(data.slice(0, 3000)); // warm up the JIT so the guard measures the gate, not compilation
    const times: number[] = [];
    let result = normalizeProjects([]);
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      result = normalizeProjects(wire);
      times.push(performance.now() - t);
    }
    expect(result.projects).toHaveLength(100_000);
    expect(result.report).toEqual({accepted: 100_000, rejected: 0, unlocated: 0, duplicates: 0, samples: []});
    // Typically 25–30 ms. The best of five is compared, so a neighbour test file hogging
    // the CPU for one round does not fail a guard that is about the algorithm.
    expect(Math.min(...times)).toBeLessThan(100);
  });

  it('is no slower on a payload where every record is broken', () => {
    const broken = Array.from({length: 100_000}, (_, i) => ({id: i % 50_000, name: i % 3 ? {zh: `项目 ${i}`} : null, position: [i, 'x'], status: i % 7 ? 'active' : 'gone'}));
    const t = performance.now();
    const {projects, report} = normalizeProjects(broken);
    const ms = performance.now() - t;
    expect(report.accepted + report.rejected).toBe(100_000);
    expect(projects.length).toBe(report.accepted);
    expect(report.samples).toHaveLength(5);
    expect(ms).toBeLessThan(300);
  });
});
