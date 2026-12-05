#!/usr/bin/env node
// Builds the basemap shell in public/base from Natural Earth (public domain).
//
//   npm run basemap                      neutral de-facto build (default)
//   npm run basemap -- --worldview=cn    boundaries/labels as Natural Earth's FCLASS_CN columns say
//
// Other flags: --out=<dir> (write elsewhere and leave the manifest alone),
// --generated-at=<iso> (stamp meta.json; omitted by default so the build is
// byte-for-byte reproducible), --no-manifest, --verbose (print label tables).
//
// Pure Node, no dependencies: raw GeoJSON is cached in .cache/natural-earth/,
// simplified and quantised here, and written as plain GeoJSON that MapLibre
// loads straight from our own origin.
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, '.cache', 'natural-earth');
const DEFAULT_OUT = join(ROOT, 'public', 'base');
const MANIFEST = join(ROOT, 'src', 'globe', 'base-manifest.json');
const SOURCE_URL = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/';

// `master` moves, and nothing in the cached files names the release they came
// from, so the inputs are pinned by content instead: a download or a cache file
// that does not hash to the value below is refused. After a deliberate Natural
// Earth refresh, review the output and update these (the error prints the new hash).
const SOURCE_SHA256 = {
  ne_10m_admin_0_boundary_lines_disputed_areas: '69f19da764e6982b43aebae4b1a356ffe74c33f2a3cdb462637c0ba8e969c30b',
  ne_10m_admin_0_boundary_lines_land: '74d9c16229c095fde65943a9919e337682f044bcebccb120764f38edf3b70f4a',
  ne_10m_lakes: '2d036f53dedec578001c5c30c2959ee7d4eebc1306900fa4367c49929ec8f2d9',
  ne_10m_land: '1ac90796408bc6ad6911d69448485d3c4dbf2190370080368a09976e1c9f7416',
  ne_10m_populated_places: '9b8e3de09048ef00dfc70357dbb9fa324493f214b5e0ae4daf1aa79a8d10116b',
  ne_50m_admin_0_countries: '3e458fc036ad0a66411f2c1e6cac49c5d7bfb81cb1123bc513b22511a2b7fdeb',
  ne_50m_lakes: 'd350b75978b26fe839b797c2c529b2fb8f47fb3983c03f4964e36d5df9378a52',
  ne_50m_land: 'e874b27a51d146452be360cafb3cc50c86001074a67d534113e6534682f9826b',
};

// ---------------------------------------------------------------- options

const FLAGS = ['worldview', 'out', 'generated-at', 'no-manifest', 'verbose'];
const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(arg);
    if (!m || !FLAGS.includes(m[1])) {
      console.error(`Unknown argument: ${arg}\nFlags: ${FLAGS.map((f) => `--${f}`).join(' ')}`);
      process.exit(2);
    }
    return [m[1], m[2] ?? true];
  }),
);
const WORLDVIEW = typeof args.worldview === 'string' && args.worldview !== 'default' ? args.worldview.toUpperCase() : null;
const OUT = typeof args.out === 'string' ? resolve(args.out) : DEFAULT_OUT;
const VERBOSE = Boolean(args.verbose);

// ---------------------------------------------------------------- tuning

/** Web-mercator latitude limit: geojson-vt clamps everything beyond it onto this parallel. */
const MERCATOR_MAX_LAT = 85.0511;
const EARTH_RADIUS_M = 6371008.8;

const TIERS = {
  // World shell, shown below zoom 4.5 (one pixel is > 3 km there): Natural
  // Earth 1:50m land and lakes as they come, snapped to a 0.01 deg grid.
  // Boundaries are NOT taken from 1:50m: both tiers are cut from the same
  // classified 1:10m lines (see buildBorders), this one with a ~1 px tolerance.
  lo: {
    suffix: '',
    scale: '50m',
    quantum: 0.01,
    toleranceM: 0,
    lakeToleranceM: 0,
    borderToleranceM: 3000,
    minLandKm2: 0,
    minLakeKm2: 0,
    lakeMaxScalerank: 1,
  },
  // Detail shell for zoom 4.5 – 8.5, from 1:10m. Its vertices are ~1 km apart,
  // i.e. 5 – 10 px at zoom 8.5 (216 m x cos(lat) per pixel), so the source is
  // already "low-poly" there and how it reads is set by Natural Earth, not by
  // us. Checked on rendered samples: a Douglas-Peucker tolerance of
  // 800 m x cos(lat) moves the line by at most ~3.7 px at zoom 8.5 (under
  // 1 px at zoom 6.5 and below) without changing its character, and halves the
  // file. Lakes are fill-only, so they take a looser tolerance.
  hi: {
    suffix: '10',
    scale: '10m',
    quantum: 0.002,
    toleranceM: 800,
    lakeToleranceM: 1200,
    borderToleranceM: 800,
    minLandKm2: 0.3,
    minLakeKm2: 10,
    lakeMaxScalerank: 99,
  },
};
/**
 * Mercator stretches high latitudes, so the tolerance shrinks with cos(lat);
 * below cos(60 deg) it stops shrinking, or the polar archipelagos (most of
 * Natural Earth's vertices) would dominate the file.
 */
const TOLERANCE_COS_FLOOR = Math.cos((60 * Math.PI) / 180);

/** Deepest city rank kept. */
const CITY_MAX_RANK = 10;

/** Natural Earth POP_MAX values that are plainly wrong, by NE_ID (they would otherwise set the rank). */
const CITY_POP_FIX = {
  1730025037: 100_000, // Amaravati: 5.8 M is the planned capital region, the town is a fraction of that
};

/**
 * City label rank, 0 (the world's first cities) – 10. The style shows
 * r <= 0 from zoom 3, 1 from 4, 2 from 5, 3 from 6, 5 from 7, 8 from 8 and
 * everything from 9; ranks inside a step only order the labels.
 *
 * Natural Earth's SCALERANK alone is a poor label rank: it was drawn for
 * 1:10m – 1:110m paper maps, so a town in an empty region outranks a city of
 * millions in a crowded one (嘉峪关 before 石家庄), and 85 % of the places sit in
 * ranks 6 – 8. So:
 *   - ranks 0 – 4 are SCALERANK, improved by a population band (a city of
 *     1.5 M is never below rank 3, one of 1 M never below 4), with a one-band
 *     bonus for first-order capitals of 1 M and more (省会 at rank 3). All
 *     2,259 first-order capitals at rank 3 would bury zoom 6, hence the 1 M;
 *   - a place under 300 k that is no capital of anything leaves ranks 0 – 3;
 *   - the tail (SCALERANK 5+) is ranked by population, one step better where
 *     Natural Earth itself picked the place early (SCALERANK <= 6), which
 *     keeps sparse regions from going empty;
 *   - national and territory capitals are at most rank 4, and a national
 *     capital never ranks worse than its SCALERANK.
 * The bands were tuned on the world-wide label count per zoom step (see the
 * build log: "cities per rank").
 */
function cityRank(p) {
  const scalerank = p.SCALERANK;
  const pop = CITY_POP_FIX[p.NE_ID] ?? p.POP_MAX ?? 0;
  const admin0 = p.ADM0CAP === 1 || p.FEATURECLA === 'Admin-0 capital' || p.FEATURECLA === 'Admin-0 region capital';
  const admin1 = p.FEATURECLA === 'Admin-1 capital' || p.FEATURECLA === 'Admin-1 region capital';
  let band;
  if (pop >= 5e6) band = 2;
  else if (pop >= 1.5e6) band = 3;
  else if (pop >= 1e6) band = admin0 || admin1 ? 3 : 4;
  else if (pop >= 5e5) band = 5;
  else if (pop >= 2e5) band = 6;
  else if (pop >= 1e5) band = 7;
  else if (pop >= 5e4) band = 8;
  else if (pop >= 2e4) band = 9;
  else band = 10;

  let r;
  if (scalerank <= 4) {
    r = Math.min(scalerank, band);
    if (r <= 3 && pop < 3e5 && !admin0 && !admin1) r = 4;
  } else if (band <= 4) {
    // A place of millions that Natural Earth still ranks this low is a suburb
    // or satellite of a bigger city (Irvine, Kalyan, Giza), or its figure is a
    // whole prefecture (河池, 沭阳): only a capital is taken at its word.
    r = admin0 || admin1 ? band : 4;
  } else {
    r = Math.max(5, band - (scalerank <= 6 ? 1 : 0));
  }
  if (admin0) r = Math.min(r, 4);
  if (p.ADM0CAP === 1) r = Math.min(r, scalerank);
  return r;
}

/**
 * gzip budgets in bytes; the build fails (and leaves the manifest alone) when
 * one is exceeded. The 10m tier aims at 2.5 MB; the limit has a little headroom
 * so a Natural Earth refresh does not fail the build over a few kilobytes.
 */
const BUDGET = {hiresTierGzip: 2_600_000, citiesGzip: 250_000, loTierGzip: 750_000};

// ---------------------------------------------------------------- worldview: boundaries

// How each Natural Earth boundary class is drawn. `solid` -> k=0, `dashed` -> k=1.
const BOUNDARY_STYLE = {
  'International boundary (verify)': 'solid',
  'Disputed (please verify)': 'dashed',
  'Indefinite (please verify)': 'dashed',
  'Indeterminant frontier': 'dashed',
  'Line of control (please verify)': 'dashed',
  'Claim boundary': 'dashed',
  'Breakaway': 'dashed',
  'Elusive frontier': 'dashed',
  // A special-region boundary (Hong Kong, Macao): real on the ground, not international.
  'Map unit boundary': 'dashed',
  // Not boundaries between countries: internal lines, lease areas (Guantanamo,
  // Baikonur), buffer-zone outlines (Korean DMZ, UNDOF, Cyprus) and construction lines.
  'Admin-1 boundary': 'hidden',
  'Lease limit': 'hidden',
  'Overlay limit': 'hidden',
  'Reference line': 'hidden',
  Unrecognized: 'hidden',
};
const INTERNAL_CLASSES = new Set(['Map unit boundary', 'Admin-1 boundary']);

function classStyle(cls) {
  const style = BOUNDARY_STYLE[cls];
  if (!style) {
    console.warn(`  ! unknown boundary class "${cls}", drawing it dashed`);
    return 'dashed';
  }
  return style;
}

/**
 * solid | dashed | hidden for one boundary feature.
 * `kind` is 'land' (the regular boundary file) or 'claims' (lines that only
 * exist for some points of view).
 */
function boundaryStyle(props, kind) {
  if (WORLDVIEW) {
    const pov = props[`FCLASS_${WORLDVIEW}`];
    if (pov != null) return classStyle(pov);
    // Column empty or absent: this point of view has no opinion, use the neutral rule.
  }
  if (kind === 'claims') {
    // Claim lines are not de-facto boundaries. The neutral build only keeps the
    // ones Natural Earth's ISO view draws (e.g. the northern limit of Western
    // Sahara), and never as a settled line.
    const iso = props.FCLASS_ISO;
    return iso != null && classStyle(iso) !== 'hidden' ? 'dashed' : 'hidden';
  }
  const style = classStyle(props.FEATURECLA);
  if (style !== 'solid') return style;
  // A line Natural Earth draws as plain by default is still not "settled" when
  // its ISO view rejects it (Serbia–Kosovo), nor "international" when some
  // view files it as an internal boundary (Hong Kong, Macao).
  const iso = props.FCLASS_ISO;
  if (iso != null && classStyle(iso) !== 'solid') return 'dashed';
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('FCLASS_') && INTERNAL_CLASSES.has(value)) return 'dashed';
  }
  return 'solid';
}

// ---------------------------------------------------------------- worldview: labels

// Chinese atlas names. Natural Earth's NAME_ZH is often the formal long name;
// every label longer than four characters was reviewed and either listed here
// or left as the name atlases print (乌兹别克斯坦, 沙特阿拉伯, 印度尼西亚 …).
const ZH_SHORT = {
  CHN: '中国',
  USA: '美国',
  GBR: '英国',
  KOR: '韩国',
  PRK: '朝鲜',
  MNG: '蒙古',
  ARE: '阿联酋',
  COD: '刚果(金)',
  COG: '刚果(布)',
  CAF: '中非',
  PNG: '巴新',
  BIH: '波黑',
  TTO: '特多',
  STP: '圣普',
  ATG: '安巴',
  KNA: '圣基茨',
  VCT: '圣文森特',
  FSM: '密克罗尼西亚',
  DOM: '多米尼加',
  TWN: '台湾',
  HKG: '香港',
  MAC: '澳门',
};

const EN_SHORT = {
  CHN: 'China',
  USA: 'United States',
  COD: 'DR Congo',
  COG: 'Congo',
  TWN: 'Taiwan',
  HKG: 'Hong Kong',
  MAC: 'Macao',
};

// Non-sovereign places people navigate by: shown as place names at a fixed,
// lower rank (never ahead of province-sized features). Everything else that is
// not a plain sovereign state gets no label.
const PLACE_RANK = {
  GRL: 3, // Greenland: huge and empty, a label there costs nothing
  ATA: 4, // Antarctica
  TWN: 4,
  HKG: 5,
  SAH: 5, // Western Sahara
  MAC: 6,
  PSX: 6, // Palestine
  PRI: 6, // Puerto Rico
  NCL: 6, // New Caledonia
  GUM: 7,
  // Partially recognised and de-facto separate: a low-rank place name in the
  // neutral build; hidden where a worldview's column says "Unrecognized".
  KOS: 7,
};

// Self-declared states with (next to) no recognition: never labelled.
const NEVER_LABEL = new Set(['CYN', 'SOL', 'KAS']);

/** 'state' | 'place' | null for one Natural Earth admin-0 feature. */
function labelKind(p) {
  const a3 = p.ADM0_A3;
  if (NEVER_LABEL.has(a3)) return null;
  if (WORLDVIEW) {
    const pov = p[`FCLASS_${WORLDVIEW}`];
    if (pov === 'Unrecognized') return null;
    if (pov != null && pov !== 'Admin-0 country') return a3 in PLACE_RANK ? 'place' : null;
  }
  if (a3 in PLACE_RANK) return 'place';
  // "Country" covers both the home part of a realm (France, China, Denmark)
  // and its constituent countries (Aruba, Jersey); HOMEPART tells them apart.
  const sovereign =
    p.TYPE === 'Sovereign country' || p.TYPE === 'Sovereignty' || (p.TYPE === 'Country' && p.HOMEPART === 1) || a3 === 'ISR';
  return sovereign ? 'state' : null;
}

/** Label rank of a state: big or weighty countries first, so the world view stays sparse. */
function stateRank(areaKm2, pop, gdpMd) {
  if (areaKm2 >= 2.5e6 || pop >= 2e8 || gdpMd >= 2.5e6) return 1;
  if (areaKm2 >= 1.2e6 || pop >= 8e7 || gdpMd >= 1e6) return 2;
  if (areaKm2 >= 4e5 || pop >= 3e7 || gdpMd >= 4e5) return 3;
  if (areaKm2 >= 1.5e5 || pop >= 1e7 || gdpMd >= 2e5) return 4;
  if (areaKm2 >= 4e4 || pop >= 4e6) return 5;
  if (areaKm2 >= 5e3 || pop >= 1e6) return 6;
  return 7;
}

// Natural Earth's Chinese names come from Wikidata and mix traditional forms
// into simplified text. Unambiguous traditional -> simplified pairs only.
const T2S = new Map(
  [
    '達达賴赖內内羅罗寧宁溫温爾尔亞亚堅坚濟济馬马納纳萬万蘭兰薩萨聖圣奧奥熱热貝贝萊莱謝谢約约茲兹傑杰庫库維维凱凯喬乔烏乌歷历齊齐勞劳錫锡紹绍費费訥讷盧卢侖仑頌颂倫伦',
    '蘇苏圖图瑪玛麗丽賈贾韋韦魯鲁門门豐丰縣县諾诺揚扬龍龙岡冈島岛鎮镇區区誇夸頓顿靈灵歐欧邁迈灘滩鮑鲍遜逊開开緬缅別别澤泽蓋盖車车葉叶連连麥麦邊边錦锦國国滿满紐纽呂吕',
    '農农統统愛爱陽阳櫚榈綠绿龐庞學学劉刘貢贡鄧邓贊赞雙双臘腊舊旧畢毕錢钱孫孙鬆松讓让齋斋禮礼剛刚湯汤鵝鹅長长極极將将軍军關关繆缪鐵铁棟栋懷怀黃黄鹽盐輔辅買买聯联屬属',
    '領领錯错華华賓宾欽钦銀银灣湾壘垒穀谷東东實实帥帅啟启陰阴獨独濱滨權权吳吴後后詩诗賽赛歡欢樂乐總总徹彻瓊琼漢汉順顺轄辖鑾銮樓楼篤笃褔福韃鞑遺遗給给隴陇貴贵節节檳槟',
    '霑沾臨临賀贺團团員员鄔邬闍阇恆恒潟泻艦舰馮冯號号廟庙臺台衛卫覺觉貪贪裡里裏里橫横鈾铀當当謨谟際际晉晋參参額额則则騷骚頗颇磯矶韓韩鮮鲜義义幾几與与時时馴驯騰腾郵邮',
    '來来隕陨結结鹹咸壩坝沒没鎳镍樹树甕瓮雲云廣广興兴業业寶宝慶庆蘆芦橋桥鄉乡莊庄嶺岭鳳凤無无錄录銅铜鋼钢鐘钟鍾钟陳陈陸陆隨随雞鸡離离難难電电飛飞風风養养體体鳥鸟點点',
    '黨党龜龟歲岁氣气漁渔滬沪滄沧瀋沈瀘泸燈灯營营爐炉獅狮瑤瑶環环產产畫画異异發发盤盘礦矿祿禄禪禅穩稳競竞築筑簡简紅红級级細细經经綿绵緣缘縱纵習习聲声聽听肅肃脈脉膠胶',
    '舉举藍蓝藝艺藥药處处蠻蛮補补見见觀观語语調调謙谦譯译護护讀读豬猪貓猫貿贸質质贛赣趙赵軟软輕轻遠远運运過过進进遼辽還还鄭郑鄰邻釣钓鏡镜閣阁閩闽闊阔陝陕陣阵隊队階阶',
    '雜杂霧雾頂顶預预頭头題题顯显類类飯饭館馆駐驻駱骆驛驿魚鱼鴻鸿鶴鹤鷹鹰會会個个們们倉仓僑侨億亿優优兒儿兩两冊册凍冻劍剑動动務务勝胜勢势匯汇協协單单嚴严園园圓圆壓压',
    '壯壮壽寿夢梦婦妇審审寬宽對对導导層层峽峡嶼屿崗岗巒峦幣币廠厂彈弹張张強强彎弯從从徑径憲宪應应戰战戶户據据擁拥擊击斷断書书棗枣條条楊杨榮荣構构槍枪樣样標标機机歸归',
    '殘残決决涼凉淺浅淵渊溝沟滅灭滾滚潔洁潛潜潤润濃浓濕湿煙烟煉炼燒烧爭争牆墙獎奖獲获獻献現现瓏珑療疗監监礎础種种稱称積积紀纪純纯紙纸終终組组絕绝絲丝綜综網网緊紧線线',
    '練练縮缩績绩織织繞绕續续聞闻職职腦脑艙舱蒼苍蓮莲蔣蒋蕭萧蘋苹術术裝装視视親亲計计訓训記记設设許许評评試试話话認认誠诚說说課课請请論论謀谋證证識识議议變变財财貨货',
    '責责資资賣卖賢贤贈赠躍跃軌轨載载輝辉輪轮轉转辦办這这選选遲迟遷迁醫医釋释鈴铃銘铭鋒锋鋪铺鎂镁間间閱阅隱隐靜静韻韵響响頁页項项須须願愿顧顾飄飘饒饶驗验驚惊鳴鸣鴨鸭',
    '鵬鹏龔龚嶽岳崑昆帶带塢坞墾垦堯尧場场塊块塵尘壺壶夾夹尋寻巖岩嶗崂幫帮廬庐廳厅彌弥懸悬戲戏掃扫擔担敵敌數数暉晖曉晓柵栅棲栖楓枫樞枢樺桦櫻樱欄栏殼壳洩泄涇泾渦涡測测',
    '渾浑漣涟滸浒潁颍潯浔瀾澜灤滦煥焕狀状瑋玮瑩莹甌瓯畝亩疊叠磚砖稅税窩窝筆笔範范簾帘籠笼糧粮紋纹紡纺綱纲緞缎繩绳罰罚聰聪脅胁腳脚膽胆莖茎葦苇蔥葱虛虚蝦虾蟲虫覽览訪访',
    '詞词誼谊諸诸譚谭譽誉貞贞軒轩輯辑轟轰邏逻鄒邹鄲郸釀酿鈞钧鉛铅銳锐鍋锅鏈链鑒鉴閃闪閉闭閔闵闌阑闕阙雛雏鞏巩頤颐顏颜飾饰駕驾駿骏騎骑驢驴鯉鲤鯨鲸鱗鳞鴉鸦鶯莺鷗鸥爺爷',
    '壢坜鎊镑濰潍灕漓礫砾窪洼橢椭瑣琐鎖锁齡龄報报壇坛廈厦徠徕戀恋憶忆擴扩撫抚攝摄暢畅枴拐梟枭楨桢櫃柜欖榄氹凼漵溆潑泼澗涧濤涛瀨濑烴烃牽牵瑯琅璣玑碼码礬矾禦御簽签糾纠',
    '繡绣纜缆羈羁蓀荪蕪芜薔蔷藺蔺蘿萝訂订諧谐謠谣豎竖贏赢轅辕遞递鄺邝鉻铬銥铱鋁铝錳锰鎢钨鑽钻閘闸隸隶霽霁頰颊馳驰驍骁鬱郁鯊鲨鰲鳌鵲鹊齒齿讚赞閥阀燦灿濾滤樅枞諫谏紮扎',
    '緯纬鉑铂錶表頸颈驅驱鷺鹭鸚鹦鵡鹉鶉鹑佈布專专巿市鮭鲑儂侬掦扬彥彦玆兹菈拉麼么綏绥',
  ]
    .flatMap((row) => {
      const chars = [...row];
      const pairs = [];
      for (let i = 0; i + 1 < chars.length; i += 2) pairs.push([chars[i], chars[i + 1]]);
      return pairs;
    }),
);

function toSimplified(text) {
  let out = '';
  for (const ch of text) out += T2S.get(ch) ?? ch;
  return out;
}

/** Tidy a Wikidata-derived Chinese place name, or return undefined when it is unusable as a label. */
function cleanZh(raw) {
  if (typeof raw !== 'string') return undefined;
  let s = raw
    .replace(/[（(][^）)]*[）)]/g, '') // disambiguators: 克洛维斯（新墨西哥州）
    .replace(/[－—–─]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, '')
    .trim();
  s = toSimplified(s);
  // Latin letters mean the "Chinese" name is a transliteration stub (科尔查K).
  if (!s || /[A-Za-z]/.test(s)) return undefined;
  return s;
}

// Reviewed Chinese city names, keyed by Natural Earth NE_ID.
//
// Natural Earth's NAME_ZH comes from Wikidata, which mixes mainland and Taiwan
// usage (沙加缅度, 瓜地马拉), full formal names (华盛顿哥伦比亚特区,
// 美因河畔法兰克福) and, inside China, the district or town a point happens to
// fall in (伊州区 for 哈密, 锦溪 for 葫芦岛). Reviewed against mainland
// standard exonyms (《世界地名译名词典》 / Xinhua usage): every national and
// territory capital, every label of rank <= 3, and every label in China;
// ranks 4 – 6 elsewhere were only screened for known Taiwan-usage and
// formal-name patterns. The build fails when an id here no longer exists.
const ZH_CITY = {
  // --- rank 0 – 2
  1159151573: '华盛顿', // Washington, D.C. (华盛顿哥伦比亚特区)
  1159151581: '利雅得', // Riyadh (利雅德)
  1159151703: '奥克兰', // Auckland (奥克兰都会区)
  1159151351: '法兰克福', // Frankfurt (美因河畔法兰克福)
  1159151305: '达累斯萨拉姆', // Dar es Salaam (三兰港)
  1159151401: '圣多明各', // Santo Domingo (圣多明哥)
  1159151433: '艾哈迈达巴德', // Ahmedabad (阿么达巴德)
  1159151349: '亚历山大', // Alexandria (亚历山大港)
  1159151253: '胡志明市', // Ho Chi Minh City (胡志明)
  1159151413: '那格浦尔', // Nagpur (纳格普尔)
  1159151449: '库里蒂巴', // Curitiba (库里奇巴)
  // --- national and territory capitals
  1159150909: '危地马拉城', // Guatemala City (瓜地马拉)
  1159150849: '圣何塞', // San José, Costa Rica (圣荷西)
  1159150855: '金斯敦', // Kingston, Jamaica (京斯敦)
  1159150623: '马那瓜', // Managua (马拿瓜)
  1159151153: '哈博罗内', // Gaborone (嘉柏隆里)
  1159151179: '内比都', // Naypyidaw (奈比多)
  1159151205: '普拉亚', // Praia (培亚)
  1159151109: '贝尔莫潘', // Belmopan (贝尔墨邦)
  1159150965: '阿斯塔纳', // Astana; Natural Earth still has Nur-Sultan (努尔苏丹)
  1159149385: '基加利', // Kigali (吉佳利)
  1159149413: '姆巴巴内', // Mbabane (墨巴本)
  1159149997: '班珠尔', // Banjul (班竹)
  1159149869: '吉布提', // Djibouti (吉布地)
  1159149083: '莫罗尼', // Moroni (莫洛尼)
  1159146061: '瓦杜兹', // Vaduz (瓦都兹)
  1159149079: '塔拉瓦', // Tarawa (南塔拉瓦)
  1159149593: '科特', // Sri Jayawardenepura Kotte (斯里贾亚瓦德纳普拉科特)
  1159151083: '斯里巴加湾市', // Bandar Seri Begawan (斯里巴加湾)
  1159151185: '汉密尔顿', // Hamilton, Bermuda (哈密尔顿)
  1159146057: '奥拉涅斯塔德', // Oranjestad (奥腊涅斯塔德)
  1159146373: '加的夫', // Cardiff (加地夫)
  1159150445: '加沙', // Gaza City (加萨)
  1159121947: '拉马拉', // Ramallah (拉姆安拉)
  // --- rank 3
  1159150481: '萨克拉门托', // Sacramento (沙加缅度)
  1159150499: '俄克拉何马城', // Oklahoma City (奥克拉荷马)
  1159150515: '克利夫兰', // Cleveland (克里夫兰)
  1159150529: '布法罗', // Buffalo (水牛城)
  1159150471: '海伦娜', // Helena (赫勒拿)
  1159150495: '得梅因', // Des Moines (德梅因)
  1159151047: '耶洛奈夫', // Yellowknife (黄刀镇)
  1159151053: '怀特霍斯', // Whitehorse (白马)
  1159151075: '夏洛特敦', // Charlottetown (夏洛特顿)
  1159140545: '杜塞尔多夫', // Düsseldorf (杜塞道夫)
  1159149837: '圣地亚哥', // Santiago de los Caballeros (圣地牙哥)
  1159151137: '奥兰', // Oran (瓦赫兰)
  1159151023: '费拉迪桑塔纳', // Feira de Santana (费拉迪圣安娜)
  1159150765: '图斯特拉古铁雷斯', // Tuxtla Gutiérrez (图斯特拉-古铁雷斯)
  1159130467: '格利扬', // Kalyan (卡延)
  1159150009: '科钦', // Kochi (戈奇)
  1159150463: '科泽科德', // Kozhikode (科兹科德)
  1159150979: '瓦拉纳西', // Varanasi (瓦兰希)
  1159150981: '阿散索尔', // Asansol (阿桑索尔)
  1159150989: '哥印拜陀', // Coimbatore (科伊巴拓雷)
  1159150161: '印多尔', // Indore (因多尔)
  1159150973: '设拉子', // Shiraz (西拉子)
  1159146597: '蔚山', // Ulsan (蔚山广域)
  1159149125: '仁川', // Incheon (仁川广域)
  1159149595: '大田', // Daejeon (大田广域)
  1159149597: '光州', // Gwangju (光州广域)
  1159146825: '南浦', // Nampo (南浦特别)
  1159149765: '乔治市', // George Town, Penang (乔治)
  1159137967: '奎松城', // Quezon City (奎松)
  1159150721: '宿务', // Cebu (宿雾)
  1159150795: '堪察加彼得罗巴甫洛夫斯克', // Petropavlovsk-Kamchatsky (堪察加彼得巴甫洛夫斯克)
  1159150681: '伊丽莎白港', // Port Elizabeth (伊莉莎白港)
  1159146483: '贝诺尼', // Benoni (伯诺尼)
  // --- rank 4 – 6, found by screening for Taiwan-usage and formal-name patterns
  1159146367: '纽卡斯尔', // Newcastle upon Tyne (泰恩河畔纽卡斯尔)
  1159135085: '赫尔', // Kingston upon Hull (赫尔河畔金斯顿)
  1159135323: '斯托克', // Stoke-on-Trent (特伦特河畔斯托克)
  1159128877: '纳贝列日内切尔尼', // Naberezhnyye Chelny (卡马河畔切尔尼)
  1159148899: '维拉韦利亚', // Vila Velha (韦利亚镇)
  1159150223: '维拉韦利亚', // Vila Velha, second point (韦利亚镇)
  1159148391: '任抹', // Jember (任抹县)
  1730025033: '列城', // Leh (莱镇)
  1159147857: '卑谬', // Pyay (卑谬镇)
  1159128317: '谢胡布尔', // Sheikhupura (谢胡布林专区)
  1159147421: '迈尔斯堡', // Fort Myers (麦尔兹堡)
  1159149117: '罗切斯特', // Rochester (罗彻斯特)
  1159149265: '埃尔帕索', // El Paso (艾尔帕索)
  // --- China: the point's district, town or former name -> the city on a mainland map
  1159150881: '哈密', // Hami (伊州区)
  1159149137: '葫芦岛', // Huludao, "Jinxi" in Natural Earth (锦溪)
  1159149783: '百色', // Bose (白城)
  1159146993: '天门', // Tianmen, "Jianmen" in Natural Earth (荆门, which is another point)
  1159139669: '昌平', // Changping, Beijing (常平镇, a town in Dongguan)
  1159147133: '乌兰察布', // Jining, the seat of Ulanqab (平地泉镇)
  1159130209: '汉沽', // Hangu (路南区)
  1159139707: '宁德', // Ningde (蕉城区)
  1159141009: '台州', // Jiaojiang, the seat of Taizhou (椒江区)
  1159130129: '大荔', // Dali, Shaanxi (大理, which is in Yunnan)
  1159130165: '腾冲', // Tengchong (腾越镇)
  1159140787: '郧阳', // Yunxian, now Yunyang (郧县)
  1159140831: '普洱', // Pu'er, "Simao" in Natural Earth (思茅)
  1159141231: '南岔', // Nancha (联合街道)
  1159146877: '玉树', // Yushu / Jyekundo (结古街道)
  1159130293: '武川', // Wuchuan, Inner Mongolia (吴川, which is in Guangdong)
  1159139647: '宜州', // Yizhou, formerly Yishan (峄山镇, which is in Shandong)
  1159141141: '五原', // Wuyuan, Inner Mongolia (婺源, which is in Jiangxi)
  1159141151: '白云鄂博', // Bayan Obo (白云鄂博矿区)
  1159147021: '汉源', // Fulin, the seat of Hanyuan (富林镇)
  1159139621: '瓜州', // Guazhou, formerly Anxi (安溪, which is in Fujian)
  1159141137: '博克图', // Bugt (布格特)
};

/**
 * Wikidata names Chinese points after their administrative unit (莎车县,
 * 海拉尔区, 嫩江镇, 赤壁市); a map prints the bare name. One suffix is dropped
 * when at least two characters remain, so 岷县, 单县, 丰镇 and 津市 stay whole.
 */
const CN_AREAS = new Set(['CHN', 'TWN', 'HKG', 'MAC']);
const CN_SUFFIX = /(街道|镇|县|区|市)$/;
const CN_SUFFIX_KEEP = new Set(['景德镇']);
function bareChineseName(zh) {
  if (CN_SUFFIX_KEEP.has(zh)) return zh;
  const bare = zh.replace(CN_SUFFIX, '');
  return [...bare].length >= 2 ? bare : zh;
}

/**
 * Longest Chinese label allowed among the cities shown first (rank <= 2):
 * 布宜诺斯艾利斯 is correct at seven. Anything longer must be listed here by
 * name, i.e. a person looked at it.
 */
const CITY_TOP_MAX_CHARS = 7;
const CITY_TOP_LONG_OK = new Set([]);
/** Chinese labels in China that really do end in an administrative-looking character (rank <= 6 is checked). */
const CN_SUFFIX_OK = new Set(['景德镇', '平镇']);

const cityInfo = new Map();

// ---------------------------------------------------------------- IO

const sources = [];
const loaded = new Map();

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function download(name, file) {
  const url = `${SOURCE_URL}${name}.geojson`;
  console.log(`  fetching ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const hash = sha256(buf);
  if (hash !== SOURCE_SHA256[name]) {
    throw new Error(
      `${name}.geojson: the download from ${url} has sha256 ${hash}, expected ${SOURCE_SHA256[name]}. ` +
        'Natural Earth has changed upstream; nothing was cached. Review the change, then update SOURCE_SHA256 in scripts/build-basemap.mjs.',
    );
  }
  // Write-then-rename so an interrupted download never poisons the cache.
  await mkdir(CACHE, {recursive: true});
  try {
    await writeFile(`${file}.part`, buf);
    await rename(`${file}.part`, file);
  } catch (error) {
    await rm(`${file}.part`, {force: true});
    throw error;
  }
  return buf;
}

/** A Natural Earth GeoJSON file: verified against its pinned hash, downloaded once into the cache. */
async function load(name) {
  if (loaded.has(name)) return loaded.get(name);
  if (!(name in SOURCE_SHA256)) throw new Error(`${name}: no pinned sha256 for this source (add it to SOURCE_SHA256)`);
  const file = join(CACHE, `${name}.geojson`);
  let buf = existsSync(file) ? await readFile(file) : null;
  if (buf && sha256(buf) !== SOURCE_SHA256[name]) {
    // Truncated, edited, or from another Natural Earth revision: never build from it.
    console.warn(`  ! ${file}: sha256 ${sha256(buf)} does not match the pinned ${SOURCE_SHA256[name]}; discarding it and fetching again`);
    await rm(file, {force: true});
    buf = null;
  }
  buf ??= await download(name, file);
  let data;
  try {
    data = JSON.parse(buf.toString('utf8'));
  } catch (error) {
    throw new Error(`${file}: not valid JSON (${error.message})`);
  }
  if (!Array.isArray(data?.features)) throw new Error(`${file}: not a GeoJSON FeatureCollection`);
  sources.push({name, url: `${SOURCE_URL}${name}.geojson`, bytes: buf.length, sha256: SOURCE_SHA256[name]});
  loaded.set(name, data);
  return data;
}

const outputs = new Map();

/** One feature per line: still compact, and diffs stay readable. */
function stage(name, features) {
  const text = `{"type":"FeatureCollection","features":[\n${features.map((f) => JSON.stringify(f)).join(',\n')}\n]}\n`;
  outputs.set(name, {text, count: features.length, raw: Buffer.byteLength(text), gzip: gzipSync(text, {level: 9}).length, features});
}

// ---------------------------------------------------------------- geometry

const RAD = Math.PI / 180;

function round(value, decimals) {
  const m = 10 ** decimals;
  const r = Math.round(value * m) / m;
  return r === 0 ? 0 : r; // no -0
}

/** Snap to a grid of `quantum` degrees, without float noise in the printed number. */
function snap(value, quantum) {
  return round(Math.round(value / quantum) * quantum, 6);
}

/** Unsigned spherical area of a lng/lat ring in km². */
function ringAreaKm2(ring) {
  let sum = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    sum += (x2 - x1) * RAD * (2 + Math.sin(y1 * RAD) + Math.sin(y2 * RAD));
  }
  return (Math.abs(sum) * (EARTH_RADIUS_M / 1000) ** 2) / 2;
}

/** Signed planar (lng/lat) area; > 0 is counter-clockwise. */
function signedArea(ring) {
  let sum = 0;
  for (let i = 0; i + 1 < ring.length; i++) sum += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return sum / 2;
}

/** Vertex on a cut edge: the antimeridian, or the artificial edge along the south pole. */
const onSeam = ([x, y]) => Math.abs(x) >= 180 - 1e-9 || y <= -90 + 1e-9;

/**
 * Douglas-Peucker on the sphere (distance to the chord in 3D, so it is
 * isotropic at any latitude). The tolerance scales with cos(lat) because the
 * map does. `pinned(point)` vertices always survive. Returns a keep-mask over
 * `points` so callers can put vertices back.
 */
function simplifyMask(points, toleranceM, pinned) {
  const n = points.length;
  const keep = new Uint8Array(n);
  if (!(toleranceM > 0) || n <= 2) return keep.fill(1);
  const X = new Float64Array(n);
  const Y = new Float64Array(n);
  const Z = new Float64Array(n);
  const tol2 = new Float64Array(n);
  const base = toleranceM / EARTH_RADIUS_M;
  for (let i = 0; i < n; i++) {
    const lng = points[i][0] * RAD;
    const lat = points[i][1] * RAD;
    const c = Math.cos(lat);
    X[i] = c * Math.cos(lng);
    Y[i] = c * Math.sin(lng);
    Z[i] = Math.sin(lat);
    const t = base * Math.max(c, TOLERANCE_COS_FLOOR);
    tol2[i] = t * t;
    if (pinned && pinned(points[i])) keep[i] = 1;
  }
  keep[0] = keep[n - 1] = 1;
  const stack = [];
  for (let a = 0, i = 1; i < n; i++) {
    if (keep[i]) {
      stack.push(a, i);
      a = i;
    }
  }
  while (stack.length) {
    const b = stack.pop();
    const a = stack.pop();
    if (b - a < 2) continue;
    const dx = X[b] - X[a];
    const dy = Y[b] - Y[a];
    const dz = Z[b] - Z[a];
    const len2 = dx * dx + dy * dy + dz * dz;
    let worst = 1;
    let index = -1;
    for (let i = a + 1; i < b; i++) {
      let px = X[i] - X[a];
      let py = Y[i] - Y[a];
      let pz = Z[i] - Z[a];
      if (len2 > 0) {
        const t = Math.min(1, Math.max(0, (px * dx + py * dy + pz * dz) / len2));
        px -= t * dx;
        py -= t * dy;
        pz -= t * dz;
      }
      const ratio = (px * px + py * py + pz * pz) / tol2[i];
      if (ratio > worst) {
        worst = ratio;
        index = i;
      }
    }
    if (index >= 0) {
      keep[index] = 1;
      stack.push(a, index, index, b);
    }
  }
  return keep;
}

const pick = (points, keep) => points.filter((_, i) => keep[i]);
const count = (keep) => keep.reduce((sum, k) => sum + k, 0);

/** Snap a path to the grid, dropping the consecutive duplicates that creates. */
function quantise(points, quantum) {
  const out = [];
  for (const [x, y] of points) {
    const qx = snap(x, quantum);
    const qy = snap(y, quantum);
    const last = out[out.length - 1];
    if (!last || last[0] !== qx || last[1] !== qy) out.push([qx, qy]);
  }
  return out;
}

/** Remove zero-width out-and-back spikes (… P T P …) from a closed ring, in place. */
function despike(ring) {
  ring.pop(); // work on the open ring
  for (let changed = true; changed && ring.length >= 3; ) {
    changed = false;
    for (let i = 0; i < ring.length && ring.length >= 3; i++) {
      const prev = ring[(i + ring.length - 1) % ring.length];
      const next = ring[(i + 1) % ring.length];
      if (prev[0] === next[0] && prev[1] === next[1]) {
        // ring[i] is the tip; drop it and one of the two identical neighbours.
        ring.splice(i, 1);
        ring.splice(i % ring.length, 1);
        changed = true;
        i = Math.max(-1, i - 2);
      }
    }
  }
  if (ring.length) ring.push(ring[0]);
  return ring;
}

/**
 * Proper crossings among the segments of a set of closed rings: a list of
 * [ringA, segmentA, ringB, segmentB], where A and B may be the same ring.
 * Touching (a shared vertex, a vertex lying on a segment, collinear overlap)
 * is not a crossing. `unit` is the grid the coordinates sit on: the test runs
 * on integers, so it is exact.
 */
function ringCrossings(rings, unit) {
  let total = 0;
  for (const ring of rings) total += ring.length - 1;
  const ringOf = new Int32Array(total);
  const segOf = new Int32Array(total);
  const ax = new Float64Array(total);
  const ay = new Float64Array(total);
  const bx = new Float64Array(total);
  const by = new Float64Array(total);
  const minX = new Float64Array(total);
  const maxX = new Float64Array(total);
  let s = 0;
  rings.forEach((ring, r) => {
    for (let i = 0; i + 1 < ring.length; i++, s++) {
      ringOf[s] = r;
      segOf[s] = i;
      ax[s] = Math.round(ring[i][0] / unit);
      ay[s] = Math.round(ring[i][1] / unit);
      bx[s] = Math.round(ring[i + 1][0] / unit);
      by[s] = Math.round(ring[i + 1][1] / unit);
      minX[s] = Math.min(ax[s], bx[s]);
      maxX[s] = Math.max(ax[s], bx[s]);
    }
  });
  const order = Array.from({length: total}, (_, i) => i).sort((i, j) => minX[i] - minX[j] || i - j);
  const side = (x1, y1, x2, y2, x3, y3) => (x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1);
  const hits = [];
  // Sweep along x: only segments whose x-ranges overlap are compared.
  for (let k = 0; k < total; k++) {
    const i = order[k];
    const loY = Math.min(ay[i], by[i]);
    const hiY = Math.max(ay[i], by[i]);
    for (let l = k + 1; l < total && minX[order[l]] <= maxX[i]; l++) {
      const j = order[l];
      if (Math.max(ay[j], by[j]) < loY || Math.min(ay[j], by[j]) > hiY) continue;
      if (ringOf[i] === ringOf[j]) {
        const gap = Math.abs(segOf[i] - segOf[j]);
        if (gap === 1 || gap === rings[ringOf[i]].length - 2) continue; // neighbours share a vertex
      }
      if (
        side(ax[i], ay[i], bx[i], by[i], ax[j], ay[j]) * side(ax[i], ay[i], bx[i], by[i], bx[j], by[j]) < 0 &&
        side(ax[j], ay[j], bx[j], by[j], ax[i], ay[i]) * side(ax[j], ay[j], bx[j], by[j], bx[i], by[i]) < 0
      ) {
        hits.push([ringOf[i], segOf[i], ringOf[j], segOf[j]]);
      }
    }
  }
  return hits;
}

// Order matters in both functions below: snap to the grid first, simplify
// second, so Douglas-Peucker also removes the one-cell stair steps snapping
// creates (they would read as digital noise on a coastline).

/** Quantised + simplified line, or null when it collapses. */
function processLine(points, quantum, toleranceM) {
  const src = quantise(points, quantum);
  const line = pick(src, simplifyMask(src, toleranceM));
  return line.length >= 2 ? line : null;
}

/**
 * Where snapping to the tier grid makes rings cross that do not cross in
 * Natural Earth, the vertices involved move to a finer grid (the tier quantum
 * divided by these, one step at a time). A few hundred vertices per file;
 * the last step is only there for polygons that abut in the source.
 */
const GRID_DIVISORS = [1, 2, 5, 10, 50];
const FINEST = GRID_DIVISORS.length - 1;
const gridUnit = (tier) => tier.quantum / GRID_DIVISORS[FINEST];

/**
 * Working state of one ring: Natural Earth has a few zero-area and
 * self-touching rings, and quantising creates more, so spikes are removed,
 * unclosed rings are closed and empty rings are dropped along the way.
 */
function ringState(ring, toleranceM, tier, ccw, polygon) {
  const first = ring[0];
  const last = ring[ring.length - 1];
  const orig = first[0] !== last[0] || first[1] !== last[1] ? [...ring, first] : ring;
  const state = {
    orig,
    level: new Uint8Array(orig.length), // grid level per source vertex
    forced: new Set(), // source vertices simplification must keep
    toleranceM,
    tier,
    ccw,
    hole: !ccw,
    polygon,
    area: ringAreaKm2(orig),
    src: [],
    keep: null,
    dead: false,
  };
  requantise(state);
  // Snapping alone can fold a narrow strait over itself (toleranceM = 0 included).
  for (let pass = 0; pass < 2 * FINEST && !state.dead; pass++) {
    const hits = ringCrossings([state.src], gridUnit(tier));
    if (!hits.length) break;
    const at = new Set();
    for (const [, i, , j] of hits) for (const k of [i, i + 1, j, j + 1]) at.add(keyOf(state.src[k]));
    if (!refine(state, at)) break; // the ring crosses itself in the source
    requantise(state);
  }
  if (!state.dead) simplifyRing(state);
  return state;
}

const keyOf = (p) => `${p[0]},${p[1]}`;

/**
 * (Re)build `src`, the ring on the grid: each vertex snapped at its own level.
 * Its points are [x, y, index of the source vertex], so decisions about a
 * vertex survive the ring being rebuilt on another grid.
 */
function requantise(state) {
  const {orig, level, tier} = state;
  const pts = [];
  for (let i = 0; i < orig.length; i++) {
    const q = tier.quantum / GRID_DIVISORS[level[i]];
    const x = snap(orig[i][0], q);
    const y = snap(orig[i][1], q);
    const prev = pts[pts.length - 1];
    if (!prev || prev[0] !== x || prev[1] !== y) pts.push([x, y, i]);
  }
  const head = pts[0];
  const tail = pts[pts.length - 1];
  if (head[0] !== tail[0] || head[1] !== tail[1]) pts.push(head); // the two ends were snapped at different levels
  state.src = despike(pts);
  state.keep = null;
  state.dead = state.src.length < 4;
}

/**
 * Move the source vertices that currently snap onto one of `keys` ("x,y"),
 * and their neighbours, one grid level finer. False when none can go finer.
 */
function refine(state, keys) {
  const {orig, level, tier} = state;
  const n = orig.length - 1; // open ring
  const picked = new Set();
  for (let i = 0; i < n; i++) {
    const q = tier.quantum / GRID_DIVISORS[level[i]];
    if (keys.has(`${snap(orig[i][0], q)},${snap(orig[i][1], q)}`)) picked.add((i + n - 1) % n).add(i).add((i + 1) % n);
  }
  let changed = false;
  for (const i of picked) {
    if (level[i] < FINEST) {
      level[i]++;
      changed = true;
    }
  }
  level[n] = level[0];
  return changed;
}

/** Choose which vertices of `src` survive: Douglas-Peucker, then undo what made the ring cross itself. */
function simplifyRing(state) {
  const {src, toleranceM, tier, forced} = state;
  const pinned = (p) => onSeam(p) || forced.has(p[2]);
  let keep = simplifyMask(src, toleranceM, pinned);
  if (toleranceM > 0) {
    // A small island must not simplify away (or down to a sliver): retry with
    // a finer tolerance until it is at least a quadrilateral.
    const need = Math.min(5, src.length);
    for (let t = toleranceM / 2; count(keep) < need && t >= 1; t /= 2) keep = simplifyMask(src, t, pinned);
    if (count(keep) < need) keep.fill(1);
    // Simplifying can make a ring cross itself (a narrow inlet folding over).
    // Where it does, put the original vertices of the offending spans back.
    for (let pass = 0; pass < 8; pass++) {
      const index = keptIndex(keep);
      const hits = ringCrossings([index.map((i) => src[i])], gridUnit(tier));
      let restored = 0;
      for (const [, a, , b] of hits) restored += restoreSpan(state, keep, index, a) + restoreSpan(state, keep, index, b);
      if (!restored) break; // clean, or the crossing is in the source itself
    }
  }
  state.keep = keep;
}

function keptIndex(keep) {
  const index = [];
  for (let i = 0; i < keep.length; i++) if (keep[i]) index.push(i);
  return index;
}

/** Put back (for good) the vertices simplification removed inside kept segment `k`; returns how many. */
function restoreSpan(state, keep, index, k) {
  let restored = 0;
  for (let i = index[k] + 1; i < index[k + 1]; i++) {
    if (!keep[i]) {
      keep[i] = 1;
      state.forced.add(state.src[i][2]);
      restored++;
    }
  }
  return restored;
}

/**
 * Rings are simplified one by one, so afterwards two of them can cross where
 * the source only has them close: an island hole poking through its lake's
 * shore, two islands either side of a narrow channel. All rings of a layer
 * are tested together; where two cross, the vertices simplification removed
 * there go back, then (if the grid itself is what makes them cross) the
 * vertices move to a finer grid, and as a last resort the hole is dropped.
 * Returns the crossings that remain: rings that overlap in Natural Earth itself.
 */
function resolveCrossings(states, tier) {
  const unit = gridUnit(tier);
  const given = new Set(); // "ringA:ringB" pairs nothing more can be done about
  let remaining = [];
  for (let pass = 0; pass < 40; pass++) {
    const live = states.filter((st) => !st.dead);
    const index = live.map((st) => keptIndex(st.keep));
    const hits = ringCrossings(
      live.map((st, r) => index[r].map((i) => st.src[i])),
      unit,
    );
    remaining = hits.map(([a, i, b, j]) => [live[a], live[a].src[index[a][i]], live[b], live[b].src[index[b][j]]]);
    let progress = false;
    const redo = new Set();
    for (const [a, i, b, j] of hits) {
      const A = live[a];
      const B = live[b];
      const pair = `${states.indexOf(A)}:${states.indexOf(B)}`;
      if (A.dead || B.dead || given.has(pair)) continue;
      if (restoreSpan(A, A.keep, index[a], i) + restoreSpan(B, B.keep, index[b], j) > 0) {
        progress = true;
        continue;
      }
      // Nothing left to restore here: the rings cross on the grid itself.
      const keysA = new Set([keyOf(A.src[index[a][i]]), keyOf(A.src[index[a][i + 1]])]);
      const keysB = new Set([keyOf(B.src[index[b][j]]), keyOf(B.src[index[b][j + 1]])]);
      const refinedA = !redo.has(A) && refine(A, keysA);
      const refinedB = !redo.has(B) && refine(B, keysB);
      if (refinedA) redo.add(A);
      if (refinedB) redo.add(B);
      if (refinedA || refinedB || redo.has(A) || redo.has(B)) {
        progress = true;
        continue;
      }
      // Finest grid, nothing simplified, still crossing.
      const holes = [A, B].filter((st) => st.hole);
      if (A !== B && A.polygon === B.polygon && holes.length) {
        holes.sort((x, y) => x.area - y.area)[0].dead = true;
        progress = true;
      } else {
        given.add(pair);
      }
    }
    for (const st of redo) {
      requantise(st);
      if (!st.dead) simplifyRing(st);
    }
    if (!progress) break;
  }
  return remaining.filter(([A, , B]) => !A.dead && !B.dead);
}

/** The finished ring of a state, or null when it degenerated. */
function finishRing(state, {spikes = false} = {}) {
  if (state.dead) return null;
  const picked = pick(state.src, state.keep);
  const pts = (spikes ? picked : despike(picked)).map(([x, y]) => [x, y]);
  if (pts.length < 4) return null;
  const area = signedArea(pts);
  if (area === 0) return null;
  // RFC 7946 winding: exterior counter-clockwise, holes clockwise.
  if (area > 0 !== state.ccw) pts.reverse();
  return pts;
}

const polygonsOf = (geometry) => (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : []);
const linesOf = (geometry) =>
  geometry.type === 'LineString' ? [geometry.coordinates] : geometry.type === 'MultiLineString' ? geometry.coordinates : [];

/**
 * Polygons (arrays of rings) cleaned for one tier; rings below `minKm2` are
 * dropped. Also returns the ring crossings left in the layer (see resolveCrossings).
 */
function processPolygons(polygons, tier, toleranceM, minKm2) {
  const floor = Math.max(minKm2, 1e-9);
  const states = [];
  const grouped = [];
  for (const rings of polygons) {
    if (!rings.length || rings[0].length < 4 || ringAreaKm2(rings[0]) < floor) continue;
    const polygon = grouped.length;
    const exterior = ringState(rings[0], toleranceM, tier, true, polygon);
    if (exterior.dead) continue;
    const group = [exterior];
    for (let i = 1; i < rings.length; i++) {
      if (rings[i].length < 4 || ringAreaKm2(rings[i]) < floor) continue;
      const hole = ringState(rings[i], toleranceM, tier, false, polygon);
      if (!hole.dead) group.push(hole);
    }
    grouped.push(group);
    states.push(...group);
  }
  const left = resolveCrossings(states, tier);
  const out = [];
  const dropped = [];
  for (const group of grouped) {
    const finish = (options) => {
      const exterior = finishRing(group[0], options);
      return exterior ? [exterior, ...group.slice(1).map((ring) => finishRing(ring, options)).filter(Boolean)] : null;
    };
    // `despike` runs after the crossing repair and can fold a ring over itself again, so the
    // final rings are checked once more: without despiking first, then by dropping the polygon.
    let rings = finish();
    if (rings && polygonCrossings(rings) > 0) rings = finish({spikes: true});
    if (rings && polygonCrossings(rings) > 0) {
      dropped.push({at: rings[0][0], km2: Math.round(ringAreaKm2(rings[0]) * 100) / 100});
      continue;
    }
    if (rings) out.push(rings);
  }
  return {
    polygons: out,
    dropped,
    crossings: left.map(([A, at, B]) => ({at: [at[0], at[1]], self: A === B, samePolygon: A.polygon === B.polygon})),
  };
}

/**
 * Proper crossings between the segments of one polygon's rings (exterior and holes together),
 * as the renderer's triangulator would see them. Touching at a shared vertex is not a crossing.
 */
function polygonCrossings(rings) {
  const orient = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const segs = [];
  for (const ring of rings) for (let i = 1; i < ring.length; i++) segs.push([ring[i - 1], ring[i]]);
  if (segs.length < 4) return 0;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [a] of segs) {
    x0 = Math.min(x0, a[0]);
    y0 = Math.min(y0, a[1]);
    x1 = Math.max(x1, a[0]);
    y1 = Math.max(y1, a[1]);
  }
  const n = Math.max(1, Math.ceil(Math.sqrt(segs.length / 4)));
  const cw = (x1 - x0) / n || 1;
  const ch = (y1 - y0) / n || 1;
  const grid = new Map();
  const seen = new Set();
  let found = 0;
  segs.forEach(([a, b], i) => {
    const gx0 = Math.floor((Math.min(a[0], b[0]) - x0) / cw);
    const gx1 = Math.floor((Math.max(a[0], b[0]) - x0) / cw);
    const gy0 = Math.floor((Math.min(a[1], b[1]) - y0) / ch);
    const gy1 = Math.floor((Math.max(a[1], b[1]) - y0) / ch);
    for (let x = gx0; x <= gx1; x++) {
      for (let y = gy0; y <= gy1; y++) {
        const cell = x * 100003 + y;
        let list = grid.get(cell);
        if (!list) grid.set(cell, (list = []));
        for (const j of list) {
          const [c, d] = segs[j];
          const pair = j * segs.length + i;
          if (seen.has(pair)) continue;
          if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) {
            seen.add(pair);
            found++;
          }
        }
        list.push(i);
      }
    }
  });
  return found;
}

const feature = (properties, geometry) => ({type: 'Feature', properties, geometry});
const polygonFeature = (rings) => feature({}, {type: 'Polygon', coordinates: rings});
const lineFeature = (properties, lines) =>
  feature(properties, lines.length === 1 ? {type: 'LineString', coordinates: lines[0]} : {type: 'MultiLineString', coordinates: lines});

/**
 * A segment that must not be stroked as coast: it lies on a cut edge (both
 * ends on the antimeridian, or on the artificial edge at the south pole), or
 * beyond the mercator limit where the tiler would flatten it onto a parallel.
 */
function isSeamSegment(a, b) {
  if (Math.abs(a[0]) >= 179.99 && Math.abs(b[0]) >= 179.99) return true;
  return a[1] < -MERCATOR_MAX_LAT && b[1] < -MERCATOR_MAX_LAT;
}

/** The real coastline of a polygon ring: the ring minus its seam segments, as one or more lines. */
function coastOfRing(ring) {
  const n = ring.length - 1; // segments
  const seam = [];
  let anySeam = false;
  for (let i = 0; i < n; i++) {
    seam[i] = isSeamSegment(ring[i], ring[i + 1]);
    anySeam ||= seam[i];
  }
  if (!anySeam) return [ring];
  const lines = [];
  // Start right after a seam segment so a run never wraps around the ring start.
  const start = seam.indexOf(true) + 1;
  let run = null;
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    if (seam[i]) {
      if (run) lines.push(run);
      run = null;
    } else {
      run ??= [ring[i]];
      run.push(ring[i + 1]);
    }
  }
  if (run) lines.push(run);
  return lines;
}

// ---------------------------------------------------------------- shell tiers

async function buildShell(tier) {
  const {suffix, scale} = tier;

  // Land. The 10m file also carries a "Null island" marker at 0,0, which is not land.
  const landSrc = await load(`ne_${scale}_land`);
  const {polygons: landPolys, crossings: landCrossings, dropped: landDropped} = processPolygons(
    landSrc.features.filter((f) => f.geometry && f.properties.featurecla !== 'Null island').flatMap((f) => polygonsOf(f.geometry)),
    tier,
    tier.toleranceM,
    tier.minLandKm2,
  );
  stage(`land${suffix}`, landPolys.map(polygonFeature));

  // Coast: derived from the very rings that are filled, so stroke and fill
  // can never disagree, minus the cut edges a polygon outline would show.
  const coast = [];
  for (const rings of landPolys) {
    const lines = rings.flatMap(coastOfRing);
    if (lines.length) coast.push(lineFeature({}, lines));
  }
  stage(`coast${suffix}`, coast);

  // Lakes: only ones big enough to read as water at this tier's zooms.
  const lakeSrc = await load(`ne_${scale}_lakes`);
  const {polygons: lakePolys, crossings: lakeCrossings, dropped: lakeDropped} = processPolygons(
    lakeSrc.features.filter((f) => f.geometry && f.properties.scalerank <= tier.lakeMaxScalerank).flatMap((f) => polygonsOf(f.geometry)),
    tier,
    tier.lakeToleranceM,
    tier.minLakeKm2,
  );
  stage(`lakes${suffix}`, lakePolys.map(polygonFeature));
  for (const [name, list] of [[`land${suffix}`, landDropped], [`lakes${suffix}`, lakeDropped]]) {
    if (list.length) console.log(`  ${name}: dropped ${list.length} tiny polygon(s) that still self-cross after simplification: ${list.map((d) => `${d.km2} km² near ${d.at.join(',')}`).join('; ')}`);
  }
  for (const [name, list] of [[`land${suffix}`, landCrossings], [`lakes${suffix}`, lakeCrossings]]) {
    if (list.length) console.log(`  ${name}: ${list.length} ring crossing(s) left alone (the rings overlap in Natural Earth itself)`);
    if (VERBOSE) for (const c of list) console.log(`    ${c.self ? 'self' : c.samePolygon ? 'ring/ring' : 'polygon/polygon'} near ${c.at.join(', ')}`);
  }
}

// ---------------------------------------------------------------- boundaries

const BORDER_SOURCES = [
  ['ne_10m_admin_0_boundary_lines_land', 'land'],
  ['ne_10m_admin_0_boundary_lines_disputed_areas', 'claims'],
];

/**
 * Both boundary tiers, cut from one list of classified 1:10m lines.
 *
 * Natural Earth's 1:50m and 1:10m boundary files are classified independently
 * and disagree (a line settled in one is disputed in the other, some claim
 * lines exist in only one), which showed as lines changing between solid and
 * dashed at the tier hand-over. So every line is classified once and written
 * twice, differing only in grid and simplification tolerance.
 */
async function buildBorders() {
  const tally = {solid: 0, dashed: 0, hidden: 0};
  const classified = [];
  for (const [file, kind] of BORDER_SOURCES) {
    for (const f of (await load(file)).features) {
      if (!f.geometry) continue;
      const style = boundaryStyle(f.properties, kind);
      tally[style]++;
      if (style !== 'hidden') classified.push({k: style === 'dashed' ? 1 : 0, lines: linesOf(f.geometry)});
    }
  }
  for (const tier of [TIERS.lo, TIERS.hi]) {
    const borders = [];
    for (const {k, lines} of classified) {
      const out = lines.map((l) => processLine(l, tier.quantum, tier.borderToleranceM)).filter(Boolean);
      // A line shorter than a grid cell collapses and is dropped from that tier only.
      if (out.length) borders.push(lineFeature({k}, out));
    }
    stage(`borders${tier.suffix}`, borders);
  }
  return tally;
}

// ---------------------------------------------------------------- labels

async function buildLabels() {
  // 1:50m admin-0: unlike 110m it has the small states (Singapore, Bahrain, Luxembourg …).
  const countries = await load('ne_50m_admin_0_countries');
  const states = new Set();
  const known = new Set();
  const labels = [];
  for (const f of countries.features) {
    const p = f.properties;
    const a3 = p.ADM0_A3;
    known.add(a3);
    const kind = labelKind(p);
    if (!kind) continue;
    if (kind === 'state') states.add(a3);
    const zh = ZH_SHORT[a3] ?? cleanZh(p.NAME_ZH);
    const en = EN_SHORT[a3] ?? p.NAME_EN ?? p.NAME_LONG ?? p.NAME;
    const area = polygonsOf(f.geometry).reduce((s, rings) => s + ringAreaKm2(rings[0]), 0);
    const r = kind === 'state' ? stateRank(area, p.POP_EST ?? 0, p.GDP_MD ?? 0) : PLACE_RANK[a3];
    const iso = /^[A-Z]{2}$/.test(p.ISO_A2_EH ?? '') ? p.ISO_A2_EH : /^[A-Z]{2}$/.test(p.ISO_A2 ?? '') ? p.ISO_A2 : a3;
    // t = 1 marks a place name (Taiwan, Hong Kong, Greenland …): the style letters it like a region, not like a state.
    labels.push({a3, kind, props: {iso, ...(zh ? {zh} : {}), en, r, ...(kind === 'place' ? {t: 1} : {})}, point: [p.LABEL_X, p.LABEL_Y]});
  }

  // Cities: 1:10m populated places, deep enough for zoom 6 – 10.
  const places = await load('ne_10m_populated_places');
  const NOT_A_CITY = new Set(['Scientific station', 'Meteorological Station', 'Historic place']);
  const cities = [];
  const overridden = new Set();
  for (const f of places.features) {
    const p = f.properties;
    if (!f.geometry || NOT_A_CITY.has(p.FEATURECLA)) continue;
    const fixed = ZH_CITY[p.NE_ID];
    if (fixed) overridden.add(String(p.NE_ID));
    let zh = fixed ?? cleanZh(p.NAME_ZH);
    if (zh && !fixed && CN_AREAS.has(p.ADM0_A3)) zh = bareChineseName(zh);
    const en = p.NAME || p.NAME_EN || p.NAMEASCII;
    if (!zh && !en) continue;
    // A capital only counts where the build labels its country as a state.
    const cap = p.ADM0CAP === 1 && (states.has(p.ADM0_A3) || !known.has(p.ADM0_A3)) ? 1 : 0;
    const r = cityRank(p);
    if (r > CITY_MAX_RANK) continue;
    const [x, y] = f.geometry.coordinates;
    const city = feature({...(zh ? {zh} : {}), ...(en ? {en} : {}), r, cap}, {type: 'Point', coordinates: [round(x, 3), round(y, 3)]});
    cities.push(city);
    cityInfo.set(city, {id: p.NE_ID, a3: p.ADM0_A3, seat: p.ADM0CAP === 1 || p.FEATURECLA === 'Admin-0 region capital', scalerank: p.SCALERANK});
  }
  // A stale override is a silent wrong label after a Natural Earth refresh.
  const stale = Object.keys(ZH_CITY).filter((id) => !overridden.has(id));
  check(stale.length === 0, `ZH_CITY lists NE_IDs that are not in ne_10m_populated_places: ${stale.join(', ')}`);

  // Label hygiene, where it is cheap to be strict.
  for (const city of cities) {
    const {zh, en, r} = city.properties;
    if (!zh) continue;
    check(
      r > 2 || [...zh].length <= CITY_TOP_MAX_CHARS || CITY_TOP_LONG_OK.has(zh),
      `cities: rank ${r} label "${zh}" (${en}) is longer than ${CITY_TOP_MAX_CHARS} characters; add a short name to ZH_CITY or allow it in CITY_TOP_LONG_OK`,
    );
    check(
      !CN_AREAS.has(cityInfo.get(city).a3) || r > 6 || !/(区|县|镇|旗|街道)$/.test(zh) || CN_SUFFIX_OK.has(zh),
      `cities: "${zh}" (${en}) is an administrative unit, not a city name; add the city name to ZH_CITY or allow it in CN_SUFFIX_OK`,
    );
    for (const ch of zh) check(!T2S.has(ch), `cities: traditional character ${ch} left in "${zh}"`);
  }

  // City-states and the like (新加坡, 香港, 卢森堡 …) would print their name
  // twice a few pixels apart. Put the country label exactly on its namesake
  // capital: the collision test then shows one of them (the country while it
  // is visible, the city once country labels fade out). The capital is found
  // by identity (country code + capital flag), never by a name that merely
  // happens to be equal nearby.
  for (const label of labels) {
    if (!label.props.zh) continue;
    const twin = cities.find((c) => {
      const info = cityInfo.get(c);
      return (
        info.a3 === label.a3 &&
        info.seat &&
        c.properties.zh === label.props.zh &&
        Math.abs(c.geometry.coordinates[0] - label.point[0]) < 1.5 &&
        Math.abs(c.geometry.coordinates[1] - label.point[1]) < 1.5
      );
    });
    if (twin) {
      label.point = twin.geometry.coordinates;
      label.snapped = true;
    }
  }

  stage(
    'countries',
    labels.map((l) => feature(l.props, {type: 'Point', coordinates: [round(l.point[0], 3), round(l.point[1], 3)]})),
  );
  stage('cities', cities);

  const perRank = Array.from({length: CITY_MAX_RANK + 1}, (_, r) => cities.filter((c) => c.properties.r === r).length);
  console.log(`  cities per rank 0..${CITY_MAX_RANK}: ${perRank.join(' ')}`);
  if (VERBOSE) {
    for (let r = 1; r <= 9; r++) {
      const row = labels.filter((l) => l.props.r === r);
      if (row.length) console.log(`  r${r} (${row.length}): ${row.map((l) => `${l.props.zh ?? l.props.en}${l.kind === 'place' ? '*' : ''}${l.snapped ? '^' : ''}`).join(' ')}`);
    }
    console.log(`  not labelled: ${countries.features.filter((f) => !labels.some((l) => l.a3 === f.properties.ADM0_A3)).map((f) => f.properties.NAME).join(', ')}`);
    console.log(`  en: ${labels.map((l) => l.props.en).join(' | ')}`);
  }
  return {states: states.size, places: labels.length - states.size, citiesPerRank: perRank};
}

// ---------------------------------------------------------------- checks

function check(condition, message) {
  if (!condition) throw new Error(`check failed: ${message}`);
}

function eachPosition(geometry, fn) {
  const walk = (c) => (typeof c[0] === 'number' ? fn(c) : c.forEach(walk));
  walk(geometry.coordinates);
}

function validate() {
  for (const [name, out] of outputs) {
    for (const f of out.features) {
      check(f.type === 'Feature' && f.properties && f.geometry, `${name}: malformed feature`);
      eachPosition(f.geometry, ([x, y]) =>
        check(Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 180 && Math.abs(y) <= 90, `${name}: coordinate out of range ${x},${y}`),
      );
    }
  }
  for (const name of ['land', 'land10', 'lakes', 'lakes10']) {
    for (const f of outputs.get(name).features) {
      check(f.geometry.type === 'Polygon', `${name}: expected Polygon`);
      for (const ring of f.geometry.coordinates) {
        const a = ring[0];
        const b = ring[ring.length - 1];
        check(ring.length >= 4 && a[0] === b[0] && a[1] === b[1], `${name}: ring not closed or too short`);
      }
    }
  }
  for (const name of ['coast', 'coast10']) {
    for (const f of outputs.get(name).features) {
      for (const line of linesOf(f.geometry)) {
        check(line.length >= 2, `${name}: degenerate line`);
        for (let i = 0; i + 1 < line.length; i++) {
          const a = line[i];
          const b = line[i + 1];
          check(!(Math.abs(a[0]) >= 179.99 && Math.abs(b[0]) >= 179.99), `${name}: antimeridian seam segment at ${a} – ${b}`);
          check(!(a[1] < -89.9 && b[1] < -89.9), `${name}: polar seam segment at ${a} – ${b}`);
        }
      }
    }
  }
  for (const name of ['borders', 'borders10']) {
    for (const f of outputs.get(name).features) check(f.properties.k === 0 || f.properties.k === 1, `${name}: k must be 0 or 1`);
  }
  for (const f of outputs.get('countries').features) {
    const {zh, en, r, iso} = f.properties;
    check(Boolean(zh || en), 'countries: label without a name');
    check(!zh || [...zh].length <= 6, `countries: zh label too long: ${zh}`);
    check(!zh || !/共和国|王国|联邦|合众国|酋长国/.test(zh), `countries: formal name left in: ${zh}`);
    check(Number.isInteger(r) && r >= 1 && r <= 9, `countries: bad rank for ${iso}`);
  }
  for (const f of outputs.get('cities').features) {
    const {zh, en, r, cap} = f.properties;
    check(Boolean(zh || en), 'cities: label without a name');
    check(Number.isInteger(r) && r >= 0 && r <= CITY_MAX_RANK && (cap === 0 || cap === 1), `cities: bad r/cap for ${zh ?? en}`);
  }
  const gz = (names) => names.reduce((s, n) => s + outputs.get(n).gzip, 0);
  const hi = gz(['land10', 'lakes10', 'coast10', 'borders10']);
  const lo = gz(['land', 'lakes', 'coast', 'borders']);
  check(hi <= BUDGET.hiresTierGzip, `10m tier is ${hi} B gzip, budget ${BUDGET.hiresTierGzip}`);
  check(lo <= BUDGET.loTierGzip, `50m tier is ${lo} B gzip, budget ${BUDGET.loTierGzip}`);
  check(outputs.get('cities').gzip <= BUDGET.citiesGzip, `cities.json is ${outputs.get('cities').gzip} B gzip, budget ${BUDGET.citiesGzip}`);
  return {hi, lo};
}

// ---------------------------------------------------------------- main

async function writeAtomic(file, text) {
  // Rename is atomic: the dev server never serves a half-written file.
  await writeFile(`${file}.tmp`, text);
  await rename(`${file}.tmp`, file);
}

async function main() {
  console.log(`basemap: worldview=${WORLDVIEW ? WORLDVIEW.toLowerCase() : 'default'} -> ${OUT}`);

  if (WORLDVIEW) {
    // A typo must not silently produce the neutral build under another name.
    const columns = new Set();
    for (const name of ['ne_50m_admin_0_boundary_lines_land', 'ne_10m_admin_0_boundary_lines_land', 'ne_50m_admin_0_countries']) {
      for (const key of Object.keys((await load(name)).features[0].properties)) if (key.startsWith('FCLASS_')) columns.add(key);
    }
    if (!columns.has(`FCLASS_${WORLDVIEW}`)) {
      const codes = [...columns].map((c) => c.slice(7).toLowerCase()).sort();
      throw new Error(`Natural Earth has no FCLASS_${WORLDVIEW} column. Available worldviews: ${codes.join(', ')}`);
    }
  }

  await buildShell(TIERS.lo);
  await buildShell(TIERS.hi);
  const boundaries = await buildBorders();
  const labelCounts = await buildLabels();
  const totals = validate();

  const order = ['land', 'coast', 'lakes', 'borders', 'land10', 'coast10', 'lakes10', 'borders10', 'countries', 'cities'];
  const meta = {
    worldview: WORLDVIEW ? WORLDVIEW.toLowerCase() : 'default',
    ...(typeof args['generated-at'] === 'string' ? {generatedAt: args['generated-at']} : {}),
    attribution: 'Made with Natural Earth (public domain).',
    sources: [...new Map(sources.map((s) => [s.name, s])).values()].sort((a, b) => a.name.localeCompare(b.name)),
    params: {
      lo: {scale: TIERS.lo.scale, quantumDeg: TIERS.lo.quantum},
      borders: {
        scale: '10m',
        note: 'both tiers are cut from the same classified lines',
        loToleranceM: TIERS.lo.borderToleranceM,
        hiToleranceM: TIERS.hi.borderToleranceM,
      },
      hi: {
        scale: TIERS.hi.scale,
        quantumDeg: TIERS.hi.quantum,
        simplify: 'douglas-peucker, tolerance x cos(lat)',
        toleranceM: TIERS.hi.toleranceM,
        lakeToleranceM: TIERS.hi.lakeToleranceM,
        minLandKm2: TIERS.hi.minLandKm2,
        minLakeKm2: TIERS.hi.minLakeKm2,
      },
    },
    counts: {
      ...Object.fromEntries(order.map((n) => [n, outputs.get(n).count])),
      boundaries,
      labels: labelCounts,
    },
    sizes: {
      ...Object.fromEntries(order.map((n) => [n, {raw: outputs.get(n).raw, gzip: outputs.get(n).gzip}])),
      loTierGzip: totals.lo,
      hiTierGzip: totals.hi,
    },
  };

  await mkdir(OUT, {recursive: true});
  for (const name of order) {
    const o = outputs.get(name);
    await writeAtomic(join(OUT, `${name}.json`), o.text);
    console.log(`  ${`${name}.json`.padEnd(16)}${String(o.count).padStart(6)} features${String(o.raw).padStart(10)} B${String(o.gzip).padStart(9)} B gzip`);
  }
  await writeAtomic(join(OUT, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  console.log(`  50m tier ${totals.lo} B gzip, 10m tier ${totals.hi} B gzip`);
  console.log(`  boundaries ${JSON.stringify(boundaries)}; labels ${JSON.stringify(labelCounts)}`);

  // The manifest goes last, and only for the real output directory: the
  // running app switches to the new files the moment it changes.
  if (OUT === DEFAULT_OUT && !args['no-manifest']) {
    const next = '{"hires": true, "coast": true}\n';
    const current = existsSync(MANIFEST) ? await readFile(MANIFEST, 'utf8') : '';
    if (current.trim() !== next.trim()) await writeAtomic(MANIFEST, next);
    console.log('  manifest: hires=true coast=true');
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
