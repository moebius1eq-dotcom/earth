import {describe, expect, it, vi} from 'vitest';
import type {Project} from '../src/data/project';
import {SAMPLE_PROJECTS} from '../src/data/sample-projects';
import {buildSearchIndex, searchProjects} from '../src/data/search';
import {synthProjects} from '../src/data/synth';

const project = (over: Partial<Project> & {id: string}): Project => ({
  name: {zh: over.id},
  position: [0, 0],
  status: 'active',
  ...over,
});

const ids = (list: Project[]) => list.map((p) => p.id);

/** Small hand-made dataset where every ranking rule has exactly one witness. */
const FIXTURE: Project[] = [
  project({id: 'p-exact', name: {zh: '风电', en: 'Wind'}, city: '哈密', country: 'CN', countryName: '中国', category: '能源', weight: 10}),
  project({id: 'p-prefix', name: {zh: '风电基地', en: 'Wind Base'}, city: '哈密', country: 'CN', countryName: '中国', category: '能源', weight: 20}),
  project({id: 'p-sub', name: {zh: '海上风电场', en: 'Offshore Windfarm'}, city: '赫尔', country: 'GB', countryName: '英国', category: '能源', weight: 30}),
  project({id: 'p-city', name: {zh: '滨江写字楼', en: 'Riverside Tower'}, city: '上海', country: 'CN', countryName: '中国', category: '地产', weight: 500}),
  project({id: 'p-name-has-city', name: {zh: '上海路仓库', en: 'Shanghai Road Warehouse'}, city: '武汉', country: 'CN', countryName: '中国', category: '物流', weight: 5}),
  project({id: 'p-country', name: {zh: '港口码头', en: 'Harbour Terminal'}, city: '新加坡', country: 'SG', countryName: '新加坡', category: '物流', weight: 80}),
  project({id: 'p-category', name: {zh: '物流大厦', en: 'Logistics House'}, city: '伦敦', country: 'GB', countryName: '英国', category: '地产', weight: 70}),
  project({id: 'p-word', name: {zh: '张江AI算力中心', en: 'Zhangjiang AI Compute Center'}, city: '上海', country: 'CN', countryName: '中国', category: '科技', weight: 60}),
  project({id: 'p-noweight', name: {zh: '风电研究院', en: 'Wind Institute'}, city: '北京', country: 'CN', countryName: '中国', category: '科技'}),
  project({id: 'p-bare'}),
];
const fixture = buildSearchIndex(FIXTURE);
const find = (q: string, limit?: number) => ids(searchProjects(fixture, q, limit));

describe('buildSearchIndex', () => {
  it('reports its size', () => {
    expect(fixture.size).toBe(FIXTURE.length);
    expect(buildSearchIndex([]).size).toBe(0);
    expect(buildSearchIndex(SAMPLE_PROJECTS).size).toBe(SAMPLE_PROJECTS.length);
  });

  it('tolerates projects with only the mandatory fields', () => {
    expect(find('p-bare')).toEqual(['p-bare']);
  });

  it('rejects an object that is not an index', () => {
    expect(() => searchProjects({size: 3}, 'x')).toThrow(TypeError);
  });
});

describe('searchProjects: basics', () => {
  it('returns nothing for an empty or blank query', () => {
    expect(find('')).toEqual([]);
    expect(find('   ')).toEqual([]);
    expect(find('　\t\n')).toEqual([]);
  });

  it('returns nothing when nothing matches, and on an empty index', () => {
    expect(find('不存在的项目')).toEqual([]);
    expect(searchProjects(buildSearchIndex([]), '风电')).toEqual([]);
  });

  it('returns the very project objects that were indexed', () => {
    expect(searchProjects(fixture, 'p-city')[0]).toBe(FIXTURE[3]);
  });

  it('is case-insensitive', () => {
    expect(find('WIND')).toEqual(find('wind'));
    expect(find('Wind')).toEqual(find('wind'));
    expect(find('P-EXACT')).toEqual(['p-exact']);
    expect(find('gb')).toEqual(find('GB'));
  });

  it('matches Chinese names', () => {
    expect(find('写字楼')).toEqual(['p-city']);
    expect(find('算力')).toEqual(['p-word']);
  });

  it('matches English names', () => {
    expect(find('riverside')).toEqual(['p-city']);
    expect(find('warehouse')).toEqual(['p-name-has-city']);
  });

  it('matches the city', () => {
    expect(find('武汉')).toEqual(['p-name-has-city']);
    expect(find('赫尔')).toEqual(['p-sub']);
  });

  it('matches the country by Chinese name and by ISO code', () => {
    expect(find('英国').sort()).toEqual(['p-category', 'p-sub']);
    expect(find('GB').sort()).toEqual(['p-category', 'p-sub']);
    expect(find('sg')).toEqual(['p-country']);
  });

  it('matches the category', () => {
    expect(find('能源').sort()).toEqual(['p-exact', 'p-prefix', 'p-sub']);
  });

  it('matches the id', () => {
    expect(find('p-noweight')).toEqual(['p-noweight']);
    expect(find('noweight')).toEqual(['p-noweight']);
  });

  it('folds full-width input from a Chinese IME onto ASCII', () => {
    expect(find('ＡＩ')).toEqual(find('ai'));
    expect(find('ｗｉｎｄ')).toEqual(find('wind'));
    // ideographic space separates terms like an ASCII space
    expect(find('上海　科技')).toEqual(find('上海 科技'));
  });

  it('finds full-width punctuation stored in the data from either spelling', () => {
    const index = buildSearchIndex([project({id: 'x', name: {zh: '风电场（一期）'}, countryName: '刚果（金）'})]);
    expect(ids(searchProjects(index, '（一期）'))).toEqual(['x']);
    expect(ids(searchProjects(index, '(一期)'))).toEqual(['x']);
    expect(ids(searchProjects(index, '刚果(金)'))).toEqual(['x']);
  });
});

describe('searchProjects: ranking', () => {
  it('ranks exact > prefix > substring within the name', () => {
    expect(find('风电')).toEqual(['p-exact', 'p-prefix', 'p-noweight', 'p-sub']);
    // 'wind': exact, then two prefixes by weight (20 before none), then the word-start match
    expect(find('wind')).toEqual(['p-exact', 'p-prefix', 'p-noweight', 'p-sub']);
  });

  it('ranks a word start above a mid-word substring', () => {
    const index = buildSearchIndex([
      project({id: 'mid', name: {zh: '一', en: 'Fintech Hub'}, weight: 900}),
      project({id: 'word', name: {zh: '二', en: 'Green Tech Park'}, weight: 1}),
      project({id: 'prefix', name: {zh: '三', en: 'Tech Valley'}, weight: 1}),
    ]);
    expect(ids(searchProjects(index, 'tech'))).toEqual(['prefix', 'word', 'mid']);
  });

  it('treats Latin text right after Chinese as a word start', () => {
    // "张江AI算力中心": "ai" begins a word although no space precedes it
    const index = buildSearchIndex([
      project({id: 'mid', name: {zh: '雨水花园', en: 'Rain Garden'}, weight: 900}),
      project({id: 'cjk-then-latin', name: {zh: '张江AI算力中心'}, weight: 1}),
    ]);
    expect(ids(searchProjects(index, 'ai'))).toEqual(['cjk-then-latin', 'mid']);
  });

  it('ranks match quality above field: an exact city beats a name prefix', () => {
    // p-city and p-word are in 上海 (exact city); p-name-has-city merely starts with 上海
    expect(find('上海')).toEqual(['p-city', 'p-word', 'p-name-has-city']);
  });

  it('ranks name > city > country > category at equal match quality', () => {
    const index = buildSearchIndex([
      project({id: 'in-category', name: {zh: '甲'}, category: '物流', weight: 9000}),
      project({id: 'in-country', name: {zh: '乙'}, countryName: '物流', weight: 8000}),
      project({id: 'in-city', name: {zh: '丙'}, city: '物流', weight: 7000}),
      project({id: 'in-name', name: {zh: '物流'}, weight: 1}),
    ]);
    expect(ids(searchProjects(index, '物流'))).toEqual(['in-name', 'in-city', 'in-country', 'in-category']);

    const prefixes = buildSearchIndex([
      project({id: 'in-category', name: {zh: '甲'}, category: '物流业', weight: 9000}),
      project({id: 'in-country', name: {zh: '乙'}, countryName: '物流国', weight: 8000}),
      project({id: 'in-city', name: {zh: '丙'}, city: '物流城', weight: 7000}),
      project({id: 'in-name', name: {zh: '物流园'}, weight: 1}),
    ]);
    expect(ids(searchProjects(prefixes, '物流'))).toEqual(['in-name', 'in-city', 'in-country', 'in-category']);
  });

  it('ranks the category match of "物流" above a name that merely starts with it', () => {
    // exact category (p-country, p-name-has-city) > name prefix (p-category "物流大厦")
    expect(find('物流')).toEqual(['p-country', 'p-name-has-city', 'p-category']);
  });

  it('breaks ties by weight, largest first, missing weight last', () => {
    expect(find('cn')).toEqual(['p-city', 'p-word', 'p-prefix', 'p-exact', 'p-name-has-city', 'p-noweight']);
  });

  it('keeps the original order when score and weight are both equal', () => {
    const index = buildSearchIndex([
      project({id: 'first', city: '成都', weight: 5}),
      project({id: 'second', city: '成都', weight: 5}),
      project({id: 'third', city: '成都', weight: 5}),
    ]);
    expect(ids(searchProjects(index, '成都'))).toEqual(['first', 'second', 'third']);
  });

  it('puts a project whose id was typed in full first', () => {
    const index = buildSearchIndex([
      project({id: 'abc-1', name: {zh: '普通项目'}, weight: 1}),
      project({id: 'abc-10', name: {zh: 'abc-1'}, weight: 999}),
      project({id: 'x', name: {zh: 'abc-1 扩建'}, weight: 999}),
    ]);
    expect(ids(searchProjects(index, 'abc-1'))).toEqual(['abc-1', 'abc-10', 'x']);
  });

  it('uses an id only as a last resort otherwise', () => {
    const index = buildSearchIndex([
      project({id: 'solar-7', name: {zh: '甲'}, weight: 999}),
      project({id: 'x', name: {zh: '乙', en: 'Big Solar Plant'}, weight: 1}),
      project({id: 'y', name: {zh: '丙'}, category: 'solar', weight: 1}),
    ]);
    // category exact > id prefix (same quality as a name prefix, lowest field) > name word start
    expect(ids(searchProjects(index, 'solar'))).toEqual(['y', 'solar-7', 'x']);
  });
});

describe('searchProjects: several terms', () => {
  it('requires every term to match (AND)', () => {
    expect(find('上海 科技')).toEqual(['p-word']);
    expect(find('上海 地产')).toEqual(['p-city']);
    expect(find('上海 能源')).toEqual([]);
    expect(find('英国 能源 offshore')).toEqual(['p-sub']);
  });

  it('lets each term match a different field', () => {
    // country code + category + English name
    expect(find('cn 物流 warehouse')).toEqual(['p-name-has-city']);
    // city + id fragment
    expect(find('哈密 prefix')).toEqual(['p-prefix']);
  });

  it('does not depend on term order, extra whitespace or repeated terms', () => {
    expect(find('科技 上海')).toEqual(find('上海 科技'));
    expect(find('  上海   科技  ')).toEqual(find('上海 科技'));
    expect(find('上海 上海 科技')).toEqual(find('上海 科技'));
  });

  it('adds the term scores: a better match on the second term wins', () => {
    // both are 中国 + something with 风电; exact name beats prefix name
    expect(find('中国 风电')).toEqual(['p-exact', 'p-prefix', 'p-noweight']);
  });

  it('does not match a term across two fields', () => {
    // "哈密风电" is city + name glued together; no single field contains it
    expect(find('哈密风电')).toEqual([]);
    expect(find('windcn')).toEqual([]);
  });
});

describe('searchProjects: limit', () => {
  it('returns at most `limit` results, the best ones, in ranked order', () => {
    const all = find('cn');
    expect(all).toHaveLength(6);
    expect(find('cn', 3)).toEqual(all.slice(0, 3));
    expect(find('cn', 1)).toEqual(all.slice(0, 1));
    expect(find('cn', 100)).toEqual(all);
  });

  it('defaults to 50', () => {
    const many = Array.from({length: 120}, (_, i) => project({id: `n${i}`, city: '成都', weight: i}));
    const result = searchProjects(buildSearchIndex(many), '成都');
    expect(result).toHaveLength(50);
    // the 50 heaviest, heaviest first
    expect(ids(result)).toEqual(Array.from({length: 50}, (_, i) => `n${119 - i}`));
  });

  it('returns nothing for a non-positive limit', () => {
    expect(find('cn', 0)).toEqual([]);
    expect(find('cn', -3)).toEqual([]);
    expect(find('cn', Number.NaN)).toEqual([]);
  });

  it('agrees with a full sort for every limit (bounded heap is exact)', () => {
    const data = synthProjects(3000, 21);
    const index = buildSearchIndex(data);
    for (const q of ['上海', 'center', '能源 中国', 'a', 'syn-1']) {
      const full = ids(searchProjects(index, q, data.length));
      for (const limit of [1, 2, 7, 50, 333]) {
        expect(ids(searchProjects(index, q, limit)), `${q} / ${limit}`).toEqual(full.slice(0, limit));
      }
    }
  });
});

describe('searchProjects: forgiving input', () => {
  const data = [
    project({id: 'br', name: {zh: '圣保罗专科医院网络', en: 'São Paulo Specialty Hospital Network'}, city: '圣保罗', cityEn: 'São Paulo'}),
    project({id: 'co-bog', name: {zh: '波哥大数据中心 3', en: 'Bogotá Data Center 3'}, city: '波哥大', cityEn: 'Bogotá'}),
    project({id: 'co-med', name: {zh: '麦德林产业园 1', en: 'Medellín Business Park 1'}, city: '麦德林', cityEn: 'Medellín'}),
    project({id: 'us-pa', name: {zh: '帕洛阿尔托 AI 实验室', en: 'Palo Alto AI Lab'}}),
    project({id: 'in-bkc', name: {zh: '孟买 BKC 金融科技总部', en: 'Mumbai BKC Fintech Headquarters'}}),
    project({id: 'sh-12', name: {zh: '上海数据中心 12', en: 'Shanghai Data Center 12'}}),
    project({id: 'gb-kx', name: {zh: '国王十字生命科学实验楼', en: "King's Cross Life Science Building"}}),
    project({id: 'ru-sp', name: {zh: '圣彼得堡冷链中心 4', en: 'St Petersburg Cold-Chain Center 4'}, city: '圣彼得堡', cityEn: 'St Petersburg'}),
    project({id: 'cn-xa', name: {zh: '西安研发中心 2', en: "Xi'an R&D Center 2"}, city: '西安', cityEn: "Xi'an"}),
    project({id: 'de-du', name: {zh: '杜伊斯堡中欧班列枢纽', en: 'Duisburg China–Europe Rail Hub'}}),
    project({id: 'no-en', name: {zh: '北方能源园', en: 'North Energy Park'}}),
  ];
  const index = buildSearchIndex(data);
  const f = (query: string) => ids(searchProjects(index, query));

  it('ignores accents, whichever way they are typed or stored', () => {
    expect(f('sao paulo')).toEqual(['br']);
    expect(f('São Paulo')).toEqual(['br']);
    expect(f('SÃO PAULO')).toEqual(['br']);
    // decomposed input: "a" followed by a combining tilde
    expect(f('sa\u0303o paulo')).toEqual(['br']);
    expect(f('bogota')).toEqual(['co-bog']);
    expect(f('Bogotá')).toEqual(['co-bog']);
    expect(f('medellin')).toEqual(['co-med']);
    expect(f('medellín')).toEqual(['co-med']);
  });

  it('keeps scripts whose marks are part of the letter intact', () => {
    const kana = buildSearchIndex([
      project({id: 'garden', name: {zh: 'ガーデン', en: '서울 가든'}}),
      project({id: 'curtain', name: {zh: 'カーテン'}}),
    ]);
    const k = (query: string) => ids(searchProjects(kana, query));
    // voiced kana must not collapse onto the unvoiced one, Hangul must survive recomposition
    expect(k('ガーデン')).toEqual(['garden']);
    expect(k('カーテン')).toEqual(['curtain']);
    expect(k('가든')).toEqual(['garden']);
    expect(k('서울')).toEqual(['garden']);
    // half-width katakana from an old export still folds onto the full-width form
    expect(k('ｶﾞｰﾃﾞﾝ')).toEqual(['garden']);
  });

  it('finds Chinese names typed without the spaces the data puts around Latin letters and digits', () => {
    expect(f('帕洛阿尔托AI实验室')).toEqual(['us-pa']);
    expect(f('帕洛阿尔托ai')).toEqual(['us-pa']);
    expect(f('孟买BKC')).toEqual(['in-bkc']);
    expect(f('BKC金融科技')).toEqual(['in-bkc']);
    expect(f('上海数据中心12')).toEqual(['sh-12']);
    // and the other way round: spaces typed where the data has none
    expect(f('国王十字 生命科学')).toEqual(['gb-kx']);
  });

  it('treats curly apostrophes and typographic dashes like the plain keys', () => {
    expect(f('king’s cross')).toEqual(['gb-kx']);
    expect(f('king‘s cross')).toEqual(['gb-kx']);
    expect(f("king's cross")).toEqual(['gb-kx']);
    // stored with an en dash
    expect(f('china-europe')).toEqual(['de-du']);
    expect(f('china–europe')).toEqual(['de-du']);
    expect(f('china—europe')).toEqual(['de-du']);
    expect(f('china‐europe')).toEqual(['de-du']);
  });

  it('does not care about punctuation the user adds or leaves out', () => {
    expect(f('kings cross')).toEqual(['gb-kx']);
    expect(f('st. petersburg')).toEqual(['ru-sp']);
    expect(f('st petersburg')).toEqual(['ru-sp']);
    expect(f('xian')).toEqual(['cn-xa']);
    expect(f("xi'an")).toEqual(['cn-xa']);
    expect(f('xi’an')).toEqual(['cn-xa']);
    expect(f('cold chain')).toEqual(['ru-sp']);
    expect(f('coldchain')).toEqual(['ru-sp']);
    expect(f('cold-chain')).toEqual(['ru-sp']);
    expect(f('r&d')).toEqual(['cn-xa']);
    expect(f('R&D center')).toEqual(['cn-xa']);
    // a lone dash between real terms is decoration, not a term
    expect(f('孟买 - BKC')).toEqual(['in-bkc']);
  });

  it('separates terms at commas and semicolons, ASCII or Chinese', () => {
    for (const query of ['波哥大,数据中心', '波哥大，数据中心', '波哥大、数据中心', '波哥大；数据中心', 'bogota; data', 'bogota,data,3', ' ,波哥大,, 数据中心, ']) {
      expect(f(query), query).toEqual(['co-bog']);
    }
    expect(f('，、;')).toEqual([]);
  });

  it('does not glue neighbouring words together', () => {
    // "norTH ENergy" contains "then" once the space is gone; that is not a match
    expect(f('then')).toEqual([]);
    expect(f('hen')).toEqual([]);
    // typed without its space, a real name still is
    expect(f('northenergy')).toEqual(['no-en']);
    expect(f('energypark')).toEqual(['no-en']);
  });

  it('prefers a literal match over one that needed spacing ignored', () => {
    const pair = buildSearchIndex([
      project({id: 'spaced', name: {zh: '上海数据中心 12'}, weight: 999}),
      project({id: 'tight', name: {zh: '上海数据中心12'}, weight: 1}),
    ]);
    expect(ids(searchProjects(pair, '上海数据中心12'))).toEqual(['tight', 'spaced']);
    expect(ids(searchProjects(pair, '上海数据中心 12'))).toEqual(['spaced', 'tight']);
  });

  it('never throws on records that slipped past the contract', () => {
    const odd = [
      {id: 42, name: 'plain string name', position: [0, 0], status: 'active', city: 7, country: 'CHINA', weight: '9'},
      null,
      {id: 'no-name'},
      {id: 'num-name', name: {zh: 2026, en: null}, country: 'zz', countryName: 5},
      {id: 'line\nfeed', name: {zh: '第一行\n第二行'}, country: 'X1'},
      undefined,
    ] as unknown as Project[];
    const ix = buildSearchIndex(odd);
    expect(ix.size).toBe(6);
    expect(searchProjects(ix, '42')[0]).toBe(odd[0]);
    expect(searchProjects(ix, 'plain')[0]).toBe(odd[0]);
    expect(searchProjects(ix, '7')[0]).toBe(odd[0]);
    expect(searchProjects(ix, 'china')[0]).toBe(odd[0]);
    expect(searchProjects(ix, 'no-name')[0]).toBe(odd[2]);
    expect(searchProjects(ix, '2026')[0]).toBe(odd[3]);
    expect(searchProjects(ix, '第二行')[0]).toBe(odd[4]);
    // a field boundary is still a boundary: nothing matches across name and id
    expect(searchProjects(ix, '第二行line')).toEqual([]);
    expect(searchProjects(ix, undefined as unknown as string)).toEqual([]);
    expect(searchProjects(ix, 12 as unknown as string)).toEqual([]);
  });
});

describe('searchProjects: whole words and whole names', () => {
  it('ranks a whole word above a name that only begins with the letters', () => {
    const index = buildSearchIndex([
      project({id: 'prefix', name: {zh: '苏赫奈泉工业园', en: 'Ain Sokhna Industrial Park'}, weight: 900}),
      project({id: 'word', name: {zh: '张江算力中心', en: 'Zhangjiang AI Compute Center'}, weight: 1}),
      project({id: 'both', name: {zh: '苏赫奈泉智算园', en: 'Ain Sokhna AI Park'}, weight: 1}),
      project({id: 'cjk', name: {zh: '张江AI算力中心'}, weight: 1}),
      project({id: 'mid', name: {zh: '雨水花园', en: 'Rain Garden'}, weight: 5000}),
    ]);
    // "both" starts with "Ai…" too, but the scan goes on and finds the word further right
    expect(ids(searchProjects(index, 'ai'))).toEqual(['word', 'both', 'cjk', 'prefix', 'mid']);
  });

  it('ranks a whole word at the start of the name above one further in', () => {
    const index = buildSearchIndex([
      project({id: 'inner', name: {zh: '一', en: 'Green Tech Park'}, weight: 9}),
      project({id: 'leading', name: {zh: '二', en: 'Tech Valley'}, weight: 1}),
      project({id: 'prefix', name: {zh: '三', en: 'Technopolis'}, weight: 99}),
    ]);
    expect(ids(searchProjects(index, 'tech'))).toEqual(['leading', 'inner', 'prefix']);
  });

  it('treats a number as a word: "12" is not "120"', () => {
    const index = buildSearchIndex([
      project({id: 'n1280', name: {zh: '风电场 1280'}, weight: 900}),
      project({id: 'n120', name: {zh: '风电场 120'}, weight: 800}),
      project({id: 'n12', name: {zh: '风电场 12'}, weight: 1}),
      project({id: 'n12b', name: {zh: '风电场12号'}, weight: 1}),
    ]);
    expect(ids(searchProjects(index, '12'))).toEqual(['n12', 'n12b', 'n1280', 'n120']);
  });

  it('puts the project whose whole name was typed first, however heavy its longer namesakes', () => {
    const index = buildSearchIndex([
      project({id: 'n1280', name: {zh: '上海数据中心 1280', en: 'Shanghai Data Center 1280'}, city: '上海', weight: 900}),
      project({id: 'n120', name: {zh: '上海数据中心 120', en: 'Shanghai Data Center 120'}, city: '上海', weight: 800}),
      project({id: 'n12', name: {zh: '上海数据中心 12', en: 'Shanghai Data Center 12'}, city: '上海', weight: 1}),
      project({id: 'phase2', name: {zh: '上海数据中心 12 二期', en: 'Shanghai Data Center 12 Phase II'}, city: '上海', weight: 700}),
    ]);
    const first = (query: string) => searchProjects(index, query)[0].id;
    expect(first('上海数据中心 12')).toBe('n12');
    expect(first('  上海数据中心   12 ')).toBe('n12');
    expect(first('上海数据中心12')).toBe('n12');
    expect(first('Shanghai Data Center 12')).toBe('n12');
    expect(first('shanghai data center 12')).toBe('n12');
    expect(first('上海数据中心 120')).toBe('n120');
    expect(first('上海数据中心 12 二期')).toBe('phase2');
    // everything else still follows: all four contain both terms
    expect(searchProjects(index, '上海数据中心 12')).toHaveLength(4);
  });

  it('keeps an exact id above a whole-name match', () => {
    const index = buildSearchIndex([
      project({id: 'named', name: {zh: 'dc 7'}, weight: 999}),
      project({id: 'dc-7', name: {zh: '普通项目'}, weight: 1}),
      project({id: 'x', name: {zh: 'DC-7'}, weight: 999}),
    ]);
    // typed id first; then the project literally named so; then the one named so up to punctuation
    expect(ids(searchProjects(index, 'dc-7'))).toEqual(['dc-7', 'x', 'named']);
  });
});

describe('searchProjects: English place names', () => {
  const data = [
    project({id: 'sh', name: {zh: '陆家嘴写字楼'}, city: '上海', cityEn: 'Shanghai', country: 'CN', countryName: '中国'}),
    project({id: 'hk', name: {zh: '中环办公室'}, city: '香港', cityEn: 'Hong Kong', country: 'HK', countryName: '中国香港'}),
    project({id: 'ny', name: {zh: '曼哈顿基金'}, city: '纽约', cityEn: 'New York', country: 'US', countryName: '美国'}),
    project({id: 'nj', name: {zh: '港口冷链'}, city: '纽瓦克', cityEn: 'Newark', country: 'US', countryName: '美国'}),
    project({id: 'de', name: {zh: '法兰克福园区'}, city: '法兰克福', cityEn: 'Frankfurt', country: 'de'}),
    project({id: 'gb', name: {zh: '金丝雀码头总部'}, city: '伦敦', cityEn: 'London', country: 'GB', countryName: '英国'}),
    project({id: 'ci', name: {zh: '阿比让港'}, city: '阿比让', cityEn: 'Abidjan', country: 'CI', countryName: '科特迪瓦'}),
    project({id: 'odd', name: {zh: '代码不合法'}, country: 'CHINA'}),
    project({id: 'none', name: {zh: '没有国家'}}),
  ];
  const index = buildSearchIndex(data);
  const f = (query: string) => ids(searchProjects(index, query));

  it('matches the English city name', () => {
    expect(f('shanghai')).toEqual(['sh']);
    expect(f('SHANGHAI')).toEqual(['sh']);
    expect(f('hong kong')).toEqual(['hk']);
    expect(f('hongkong')).toEqual(['hk']);
    expect(f('new york')).toEqual(['ny']);
    expect(f('newyork')).toEqual(['ny']);
    expect(f('frankf')).toEqual(['de']);
    // exact city first, then the city that merely starts with the letters
    expect(f('new')).toEqual(['ny', 'nj']);
  });

  it('matches the English country name derived from the ISO code', () => {
    expect(f('germany')).toEqual(['de']);
    expect(f('united states').sort()).toEqual(['nj', 'ny']);
    expect(f('united kingdom')).toEqual(['gb']);
    expect(f('uk')).toEqual(['gb']);
    expect(f('usa').sort()).toEqual(['nj', 'ny']);
    expect(f('ivory coast')).toEqual(['ci']);
    expect(f('cote d’ivoire')).toEqual(['ci']);
    expect(f("cote d'ivoire")).toEqual(['ci']);
    // the country itself outranks a territory whose long name mentions it
    expect(f('china').slice(0, 2)).toEqual(['sh', 'odd']);
    expect(f('china')).toContain('hk');
  });

  it('still matches codes and Chinese names', () => {
    expect(f('de')).toEqual(['de']);
    expect(f('CN')).toEqual(['sh']);
    expect(f('美国').sort()).toEqual(['nj', 'ny']);
    expect(f('中国').sort()).toEqual(['hk', 'sh']);
  });

  it('works where Intl.DisplayNames does not exist, minus the derived names', async () => {
    vi.resetModules();
    vi.stubGlobal('Intl', {...Intl, DisplayNames: undefined, Collator: Intl.Collator});
    try {
      const fresh = await import('../src/data/search');
      const ix = fresh.buildSearchIndex(data);
      const g = (query: string) => ids(fresh.searchProjects(ix, query));
      expect(g('germany')).toEqual([]);
      expect(g('de')).toEqual(['de']);
      expect(g('shanghai')).toEqual(['sh']);
      expect(g('usa').sort()).toEqual(['nj', 'ny']);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});

describe('searchProjects: sample dataset', () => {
  const index = buildSearchIndex(SAMPLE_PROJECTS);
  const q = (query: string, limit?: number) => searchProjects(index, query, limit);

  it('finds every sample project by its full Chinese name, English name and id', () => {
    for (const p of SAMPLE_PROJECTS) {
      expect(q(p.name.zh)[0], p.name.zh).toBe(p);
      expect(q(p.name.en!)[0], p.name.en).toBe(p);
      expect(q(p.id)[0], p.id).toBe(p);
    }
  });

  it('still puts each one first when heavier projects have names that merely start with its name', () => {
    // Every sample project gets three heavier neighbours whose names extend its own, the way
    // "… 12" has "… 120" and "… 1280" in a numbered portfolio. A ranking that only adds up
    // per-word scores cannot tell them apart and falls back to weight, i.e. picks a decoy.
    const decoys = SAMPLE_PROJECTS.flatMap((p) => [
      project({...p, id: `${p.id}-2`, name: {zh: `${p.name.zh}二期`, en: `${p.name.en} II`}, weight: p.weight! * 10}),
      project({...p, id: `${p.id}-north`, name: {zh: `${p.name.zh} 北区`, en: `${p.name.en} North`}, weight: p.weight! * 20}),
      project({...p, id: `${p.id}0`, name: {zh: `${p.name.zh}0`, en: `${p.name.en}s`}, weight: p.weight! * 30}),
    ]);
    // decoys first, so the original order cannot help either
    const crowded = buildSearchIndex([...decoys, ...SAMPLE_PROJECTS]);
    for (const p of SAMPLE_PROJECTS) {
      expect(searchProjects(crowded, p.name.zh, 3)[0], p.name.zh).toBe(p);
      expect(searchProjects(crowded, p.name.en!, 3)[0], p.name.en).toBe(p);
      expect(searchProjects(crowded, p.name.en!.toUpperCase(), 3)[0], p.name.en).toBe(p);
      expect(searchProjects(crowded, p.id, 3)[0], p.id).toBe(p);
    }
  });

  it('lists a city by weight', () => {
    const shanghai = q('上海');
    expect(shanghai.length).toBe(SAMPLE_PROJECTS.filter((p) => p.city === '上海').length);
    expect(shanghai.every((p) => p.city === '上海')).toBe(true);
    const weights = shanghai.map((p) => p.weight!);
    expect(weights).toEqual([...weights].sort((a, b) => b - a));
  });

  it('lists a country by ISO code or Chinese name', () => {
    const expected = SAMPLE_PROJECTS.filter((p) => p.country === 'SG').length;
    expect(q('SG').filter((p) => p.country === 'SG')).toHaveLength(expected);
    expect(q('新加坡').filter((p) => p.country === 'SG')).toHaveLength(expected);
    // exact country matches come before incidental substring hits
    expect(q('sg').slice(0, expected).every((p) => p.country === 'SG')).toBe(true);
  });

  it('narrows with several terms', () => {
    const result = q('新加坡 科技');
    expect(result.length).toBeGreaterThan(0);
    expect(result.every((p) => p.country === 'SG' && p.category === '科技')).toBe(true);
    expect(ids(q('伦敦 fintech'))).toEqual(['gb-canarywharf-accelerator']);
    // both Canary Wharf projects contain 金融; the one whose category IS 金融 ranks first
    expect(ids(q('canary GB 金融'))).toEqual(['gb-canarywharf-hq', 'gb-canarywharf-accelerator']);
    // the other Zhangjiang project also qualifies ("ai" is inside its city, Shanghai) but ranks below the whole word
    expect(ids(q('张江 ai'))).toEqual(['sh-zhangjiang-ai', 'sh-zhangjiang-bio']);
    expect(ids(q('张江 算力'))).toEqual(['sh-zhangjiang-ai']);
  });

  it('ranks "AI" as a word above names that merely begin with those letters', () => {
    const result = q('AI');
    const asWord = SAMPLE_PROJECTS.filter((p) => /(^|[^a-z])ai($|[^a-z])/i.test(`${p.name.zh} | ${p.name.en}`));
    expect(asWord.length).toBeGreaterThanOrEqual(3);
    expect(new Set(result.slice(0, asWord.length))).toEqual(new Set(asWord));
    // "Ain Sokhna Industrial Park" starts with the letters but is not about AI
    const ain = result.findIndex((p) => p.id === 'eg-sokhna-park');
    expect(ain).toBeGreaterThanOrEqual(asWord.length);
  });

  it('finds places by their English names', () => {
    const inCity = (city: string) => new Set(SAMPLE_PROJECTS.filter((p) => p.city === city));
    const inCountry = (code: string) => new Set(SAMPLE_PROJECTS.filter((p) => p.country === code));
    expect(new Set(q('shanghai'))).toEqual(inCity('上海'));
    expect(new Set(q('Singapore'))).toEqual(inCity('新加坡'));
    expect(new Set(q('london'))).toEqual(inCity('伦敦'));
    expect(new Set(q('new york'))).toEqual(inCity('纽约'));
    expect(new Set(q('hong kong'))).toEqual(inCity('香港'));
    expect(new Set(q('sao paulo'))).toEqual(inCity('圣保罗'));
    // all four Dubai projects, not just the two with "Dubai" in their name
    expect(new Set(q('dubai'))).toEqual(inCity('迪拜'));
    expect(inCity('迪拜').size).toBe(4);
    for (const set of [inCity('上海'), inCity('新加坡'), inCity('伦敦'), inCity('纽约'), inCity('香港'), inCity('圣保罗')]) {
      expect(set.size).toBeGreaterThan(0);
    }

    // countries: English name derived from the ISO code, plus the short forms and aliases people type
    expect(new Set(q('germany'))).toEqual(inCountry('DE'));
    expect(inCountry('DE').size).toBe(2);
    expect(new Set(q('united kingdom'))).toEqual(inCountry('GB'));
    expect(new Set(q('uk'))).toEqual(inCountry('GB'));
    // the code itself: the country first, incidental substring hits (an id containing "gb") after
    expect(new Set(q('gb').slice(0, inCountry('GB').size))).toEqual(inCountry('GB'));
    expect(new Set(q('united states'))).toEqual(inCountry('US'));
    expect(new Set(q('usa'))).toEqual(inCountry('US'));
    expect(new Set(q('uae'))).toEqual(inCountry('AE'));
    expect(new Set(q('south korea'))).toEqual(inCountry('KR'));
    // a city query combines with other terms like any other field
    expect(ids(q('london fintech'))).toEqual(['gb-canarywharf-accelerator']);
    expect(q('germany 数据中心').map((p) => p.id)).toEqual(['de-frankfurt-dc']);
  });

  it('finds both co-located projects of a campus', () => {
    expect(ids(q('张江')).sort()).toEqual(['sh-zhangjiang-ai', 'sh-zhangjiang-bio']);
    expect(ids(q('canary wharf')).sort()).toEqual(['gb-canarywharf-accelerator', 'gb-canarywharf-hq']);
  });
});

describe('searchProjects: performance on 100k projects', () => {
  const data = SAMPLE_PROJECTS.concat(synthProjects(100_000 - SAMPLE_PROJECTS.length));
  const index = buildSearchIndex(data);

  const median = (query: string): number => {
    const times: number[] = [];
    for (let i = 0; i < 9; i++) {
      const t = performance.now();
      searchProjects(index, query, 20);
      times.push(performance.now() - t);
    }
    return times.sort((a, b) => a - b)[4];
  };

  it('indexes 100k projects quickly', () => {
    const t = performance.now();
    const again = buildSearchIndex(data);
    const ms = performance.now() - t;
    expect(again.size).toBe(100_000);
    // typically ~30 ms
    expect(ms).toBeLessThan(400);
  });

  it('answers typical queries in a few milliseconds, with the right results', () => {
    // Typical medians on a laptop are 2–6 ms. The guard is deliberately loose (CI machines,
    // parallel test files): it exists to catch an accidental O(n·m) or per-row regex, not jitter.
    // Each query also states what it must return: a fast search that finds nothing proves nothing.
    const count = (pred: (p: Project) => boolean) => data.reduce((n, p) => n + (pred(p) ? 1 : 0), 0);
    const nameHas = (p: Project, zh: string) => p.name.zh.includes(zh);
    const cases: [query: string, total: number, top: (p: Project) => boolean][] = [
      ['上海', count((p) => p.city === '上海'), (p) => p.city === '上海'],
      ['shanghai', count((p) => p.city === '上海'), (p) => p.city === '上海'],
      ['数据中心', count((p) => nameHas(p, '数据中心')), (p) => nameHas(p, '数据中心')],
      ['data center', count((p) => /data center/i.test(p.name.en!)), (p) => /data center/i.test(p.name.en!)],
      ['能源', count((p) => p.category === '能源'), (p) => p.category === '能源'],
      ['上海 数据中心', count((p) => p.city === '上海' && nameHas(p, '数据中心')), (p) => p.city === '上海' && nameHas(p, '数据中心')],
      ['london wind farm', count((p) => p.city === '伦敦' && /wind farm/i.test(p.name.en!)), (p) => p.city === '伦敦' && nameHas(p, '风电场')],
      ['sao paulo', count((p) => p.city === '圣保罗'), (p) => p.city === '圣保罗'],
      ['st. petersburg', count((p) => p.city === '圣彼得堡'), (p) => p.city === '圣彼得堡'],
      ['xian', count((p) => p.city === '西安'), (p) => p.city === '西安'],
      ['germany', count((p) => p.country === 'DE'), (p) => p.country === 'DE'],
      ['张江', 2, (p) => nameHas(p, '张江')],
      ['syn-4242', -1, (p) => p.id.startsWith('syn-4242')],
      ['cn', -1, (p) => p.country === 'CN'],
      ['a', -1, () => true],
      ['zzzz', 0, () => false],
    ];
    for (const [query] of cases) searchProjects(index, query, 20); // warm-up
    for (const [query, total, top] of cases) {
      expect(median(query), query).toBeLessThan(40);
      const all = searchProjects(index, query, data.length);
      if (total >= 0) expect(all.length, query).toBe(total);
      else expect(all.length, query).toBeGreaterThan(0);
      const first = searchProjects(index, query, 20);
      expect(first, query).toEqual(all.slice(0, 20));
      expect(first.every(top), query).toBe(true);
    }
    expect(searchProjects(index, 'syn-4242', 1)[0].id).toBe('syn-4242');
  });

  it('puts the project whose name was typed in full first, among 100k', () => {
    // Numbered names collide by construction: "上海数据中心 8" is a prefix of "… 83", "… 812".
    // Take the early projects of the biggest metro, where every short number has longer twins.
    const shanghai = data.filter((p) => p.city === '上海' && p.id.startsWith('syn-'));
    const candidates = shanghai.filter((p) => /\D \d{1,2}$/.test(p.name.zh)).slice(0, 40);
    expect(candidates).toHaveLength(40);
    let collisions = 0;
    for (const p of candidates) {
      const heavierTwin = shanghai.some((o) => o !== p && o.name.zh.startsWith(p.name.zh) && o.weight! > p.weight!);
      if (heavierTwin) collisions++;
      expect(searchProjects(index, p.name.zh, 5)[0], p.name.zh).toBe(p);
      expect(searchProjects(index, p.name.en!, 5)[0], p.name.en).toBe(p);
      // the same name typed without the typographic space before the number
      expect(searchProjects(index, p.name.zh.replace(' ', ''), 5)[0], p.name.zh).toBe(p);
    }
    // the test is only worth something if weight alone would have picked the wrong project
    expect(collisions).toBeGreaterThan(10);
  });

  it('still finds the hand-written projects among 100k', () => {
    expect(ids(searchProjects(index, '张江 算力', 5))).toEqual(['sh-zhangjiang-ai']);
    expect(searchProjects(index, '帕洛阿尔托AI实验室', 5)[0].id).toBe('us-paloalto-ai');
    expect(searchProjects(index, 'king’s cross', 5)[0].id).toBe('gb-kingscross-lifesci');
    expect(searchProjects(index, 'syn-4242', 1)[0].id).toBe('syn-4242');
    expect(searchProjects(index, '上海 数据中心', 20).every((p) => p.city === '上海')).toBe(true);
  });
});
