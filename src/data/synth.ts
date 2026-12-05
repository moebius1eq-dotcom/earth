import {COUNTRY_NAMES_ZH, type CountryCode} from './countries';
import type {Project, ProjectStatus} from './project';

/**
 * Deterministic stress-test generator.
 *
 * A real portfolio is not uniform noise: it piles up in a couple of hundred
 * metros, thins out with distance from each centre, and has several projects
 * on the very same campus. This generator reproduces that shape so clustering,
 * picking and search are exercised the way real data will exercise them.
 */

/**
 * [zh, en, country, lng, lat, importance, maxKm?].
 * Importance is a relative weight, not a population.
 * `maxKm` is for city-states and enclaves, where the territory is smaller than
 * the scatter of a metro: no project is placed further than this from the
 * centre, so "Singapore" projects stay in Singapore instead of spilling into
 * Johor and Batam. Left out for cities with a hinterland of their own country.
 */
type City = readonly [zh: string, en: string, country: CountryCode, lng: number, lat: number, importance: number, maxKm?: number];

const CITIES: readonly City[] = [
  // Greater China
  ['上海', 'Shanghai', 'CN', 121.47, 31.23, 10],
  ['北京', 'Beijing', 'CN', 116.4, 39.9, 9],
  ['深圳', 'Shenzhen', 'CN', 114.06, 22.54, 9],
  ['广州', 'Guangzhou', 'CN', 113.26, 23.13, 7],
  ['杭州', 'Hangzhou', 'CN', 120.16, 30.27, 6],
  ['成都', 'Chengdu', 'CN', 104.07, 30.57, 6],
  ['重庆', 'Chongqing', 'CN', 106.55, 29.56, 5],
  ['武汉', 'Wuhan', 'CN', 114.31, 30.59, 5],
  ['南京', 'Nanjing', 'CN', 118.8, 32.06, 5],
  ['苏州', 'Suzhou', 'CN', 120.59, 31.3, 5],
  ['天津', 'Tianjin', 'CN', 117.2, 39.13, 4],
  ['西安', "Xi'an", 'CN', 108.94, 34.34, 4],
  ['青岛', 'Qingdao', 'CN', 120.38, 36.07, 4],
  ['厦门', 'Xiamen', 'CN', 118.09, 24.48, 3],
  ['宁波', 'Ningbo', 'CN', 121.55, 29.87, 3],
  ['长沙', 'Changsha', 'CN', 112.94, 28.23, 3],
  ['郑州', 'Zhengzhou', 'CN', 113.63, 34.75, 3],
  ['合肥', 'Hefei', 'CN', 117.23, 31.82, 3],
  ['沈阳', 'Shenyang', 'CN', 123.43, 41.8, 2],
  ['大连', 'Dalian', 'CN', 121.61, 38.91, 2],
  ['昆明', 'Kunming', 'CN', 102.83, 24.88, 2],
  ['乌鲁木齐', 'Urumqi', 'CN', 87.62, 43.83, 2],
  ['海口', 'Haikou', 'CN', 110.33, 20.03, 2],
  ['哈尔滨', 'Harbin', 'CN', 126.53, 45.8, 1.5],
  ['贵阳', 'Guiyang', 'CN', 106.63, 26.65, 1.5],
  // Kowloon; 20 km reaches the New Territories but stops short of the Shenzhen boundary.
  ['香港', 'Hong Kong', 'HK', 114.17, 22.3, 7, 20],
  // Centred on Cotai rather than the peninsula: the peninsula touches Zhuhai on two sides,
  // so no circle around it stays inside the 30 km² territory.
  ['澳门', 'Macau', 'MO', 113.57, 22.15, 1, 3],
  // East Asia
  ['东京', 'Tokyo', 'JP', 139.69, 35.69, 7],
  ['大阪', 'Osaka', 'JP', 135.5, 34.69, 4],
  ['名古屋', 'Nagoya', 'JP', 136.91, 35.18, 2],
  ['首尔', 'Seoul', 'KR', 126.98, 37.57, 5],
  ['釜山', 'Busan', 'KR', 129.08, 35.18, 2],
  ['乌兰巴托', 'Ulaanbaatar', 'MN', 106.92, 47.92, 0.8],
  // Southeast Asia
  // The Johor Strait is 12–13 km north of the island's centre.
  ['新加坡', 'Singapore', 'SG', 103.82, 1.35, 9, 12],
  ['雅加达', 'Jakarta', 'ID', 106.85, -6.21, 5],
  ['泗水', 'Surabaya', 'ID', 112.75, -7.26, 1.5],
  ['曼谷', 'Bangkok', 'TH', 100.5, 13.76, 5],
  ['吉隆坡', 'Kuala Lumpur', 'MY', 101.69, 3.14, 4],
  ['槟城', 'Penang', 'MY', 100.33, 5.41, 1.5],
  ['胡志明市', 'Ho Chi Minh City', 'VN', 106.7, 10.78, 4],
  ['河内', 'Hanoi', 'VN', 105.85, 21.03, 3],
  ['马尼拉', 'Manila', 'PH', 120.98, 14.6, 3],
  ['金边', 'Phnom Penh', 'KH', 104.92, 11.56, 1.5],
  ['仰光', 'Yangon', 'MM', 96.16, 16.84, 1],
  ['万象', 'Vientiane', 'LA', 102.63, 17.97, 1],
  // South & Central Asia, Russia
  ['孟买', 'Mumbai', 'IN', 72.88, 19.08, 6],
  ['德里', 'Delhi', 'IN', 77.21, 28.61, 5],
  ['班加罗尔', 'Bengaluru', 'IN', 77.59, 12.97, 5],
  ['海得拉巴', 'Hyderabad', 'IN', 78.49, 17.39, 3],
  ['金奈', 'Chennai', 'IN', 80.27, 13.08, 2.5],
  ['加尔各答', 'Kolkata', 'IN', 88.36, 22.57, 1.5],
  ['达卡', 'Dhaka', 'BD', 90.41, 23.81, 2],
  ['卡拉奇', 'Karachi', 'PK', 67.01, 24.86, 2],
  ['科伦坡', 'Colombo', 'LK', 79.86, 6.93, 1.5],
  ['阿拉木图', 'Almaty', 'KZ', 76.89, 43.24, 2],
  ['阿斯塔纳', 'Astana', 'KZ', 71.43, 51.13, 1],
  ['塔什干', 'Tashkent', 'UZ', 69.24, 41.3, 1.5],
  ['莫斯科', 'Moscow', 'RU', 37.62, 55.75, 3],
  ['圣彼得堡', 'St Petersburg', 'RU', 30.32, 59.94, 1],
  // Middle East
  ['迪拜', 'Dubai', 'AE', 55.27, 25.2, 8],
  ['阿布扎比', 'Abu Dhabi', 'AE', 54.37, 24.45, 5],
  ['利雅得', 'Riyadh', 'SA', 46.68, 24.71, 5],
  ['吉达', 'Jeddah', 'SA', 39.19, 21.49, 2],
  ['多哈', 'Doha', 'QA', 51.53, 25.29, 3],
  ['科威特城', 'Kuwait City', 'KW', 47.98, 29.38, 1],
  ['马斯喀特', 'Muscat', 'OM', 58.41, 23.59, 1],
  ['特拉维夫', 'Tel Aviv', 'IL', 34.78, 32.08, 2],
  ['伊斯坦布尔', 'Istanbul', 'TR', 28.98, 41.01, 4],
  ['安卡拉', 'Ankara', 'TR', 32.86, 39.93, 1],
  // Europe
  ['伦敦', 'London', 'GB', -0.13, 51.51, 9],
  ['曼彻斯特', 'Manchester', 'GB', -2.24, 53.48, 2],
  ['爱丁堡', 'Edinburgh', 'GB', -3.19, 55.95, 1],
  ['巴黎', 'Paris', 'FR', 2.35, 48.86, 6],
  ['里昂', 'Lyon', 'FR', 4.84, 45.76, 1],
  ['法兰克福', 'Frankfurt', 'DE', 8.68, 50.11, 5],
  ['柏林', 'Berlin', 'DE', 13.4, 52.52, 4],
  ['慕尼黑', 'Munich', 'DE', 11.58, 48.14, 4],
  ['汉堡', 'Hamburg', 'DE', 9.99, 53.55, 3],
  ['杜伊斯堡', 'Duisburg', 'DE', 6.76, 51.43, 1.5],
  ['阿姆斯特丹', 'Amsterdam', 'NL', 4.9, 52.37, 4],
  ['鹿特丹', 'Rotterdam', 'NL', 4.48, 51.92, 3],
  ['布鲁塞尔', 'Brussels', 'BE', 4.35, 50.85, 2],
  ['安特卫普', 'Antwerp', 'BE', 4.4, 51.22, 1.5],
  ['卢森堡', 'Luxembourg', 'LU', 6.13, 49.61, 2, 14],
  ['苏黎世', 'Zurich', 'CH', 8.54, 47.38, 3],
  // The canton is an enclave: France is 5–10 km away in most directions.
  ['日内瓦', 'Geneva', 'CH', 6.14, 46.2, 2, 6],
  ['米兰', 'Milan', 'IT', 9.19, 45.46, 3],
  ['罗马', 'Rome', 'IT', 12.5, 41.9, 1.5],
  ['马德里', 'Madrid', 'ES', -3.7, 40.42, 3],
  ['巴塞罗那', 'Barcelona', 'ES', 2.17, 41.39, 2.5],
  ['里斯本', 'Lisbon', 'PT', -9.14, 38.72, 2],
  ['都柏林', 'Dublin', 'IE', -6.26, 53.35, 3],
  ['斯德哥尔摩', 'Stockholm', 'SE', 18.07, 59.33, 2.5],
  ['哥本哈根', 'Copenhagen', 'DK', 12.57, 55.68, 2],
  ['奥斯陆', 'Oslo', 'NO', 10.75, 59.91, 2],
  ['赫尔辛基', 'Helsinki', 'FI', 24.94, 60.17, 1.5],
  ['雷克雅未克', 'Reykjavik', 'IS', -21.94, 64.15, 0.5],
  ['维也纳', 'Vienna', 'AT', 16.37, 48.21, 2],
  ['布拉格', 'Prague', 'CZ', 14.44, 50.08, 1.5],
  ['华沙', 'Warsaw', 'PL', 21.01, 52.23, 2.5],
  ['布达佩斯', 'Budapest', 'HU', 19.04, 47.5, 2],
  ['布加勒斯特', 'Bucharest', 'RO', 26.1, 44.43, 1],
  ['贝尔格莱德', 'Belgrade', 'RS', 20.46, 44.79, 1.5],
  ['雅典', 'Athens', 'GR', 23.73, 37.98, 1.5],
  // Africa
  ['拉各斯', 'Lagos', 'NG', 3.38, 6.52, 5],
  ['阿布贾', 'Abuja', 'NG', 7.49, 9.06, 1.5],
  ['内罗毕', 'Nairobi', 'KE', 36.82, -1.29, 4],
  ['蒙巴萨', 'Mombasa', 'KE', 39.67, -4.04, 1],
  ['约翰内斯堡', 'Johannesburg', 'ZA', 28.05, -26.2, 4],
  ['开普敦', 'Cape Town', 'ZA', 18.42, -33.92, 2.5],
  ['德班', 'Durban', 'ZA', 31.02, -29.86, 1],
  ['开罗', 'Cairo', 'EG', 31.24, 30.04, 4],
  ['亚历山大', 'Alexandria', 'EG', 29.92, 31.2, 1],
  ['卡萨布兰卡', 'Casablanca', 'MA', -7.59, 33.57, 2.5],
  ['丹吉尔', 'Tangier', 'MA', -5.8, 35.76, 1],
  ['阿尔及尔', 'Algiers', 'DZ', 3.06, 36.75, 1],
  ['亚的斯亚贝巴', 'Addis Ababa', 'ET', 38.75, 9.03, 2.5],
  ['达累斯萨拉姆', 'Dar es Salaam', 'TZ', 39.28, -6.79, 2],
  ['坎帕拉', 'Kampala', 'UG', 32.58, 0.35, 1],
  ['基加利', 'Kigali', 'RW', 30.06, -1.95, 1],
  ['阿克拉', 'Accra', 'GH', -0.19, 5.6, 2],
  ['阿比让', 'Abidjan', 'CI', -4.01, 5.36, 1.5],
  ['达喀尔', 'Dakar', 'SN', -17.47, 14.72, 1.5],
  ['罗安达', 'Luanda', 'AO', 13.23, -8.84, 1.5],
  ['金沙萨', 'Kinshasa', 'CD', 15.27, -4.44, 1],
  ['卢萨卡', 'Lusaka', 'ZM', 28.28, -15.39, 1],
  ['吉布提', 'Djibouti', 'DJ', 43.15, 11.59, 0.8, 14],
  // North America
  ['纽约', 'New York', 'US', -74.01, 40.71, 9],
  ['旧金山', 'San Francisco', 'US', -122.42, 37.77, 7],
  ['圣何塞', 'San Jose', 'US', -121.89, 37.34, 5],
  ['洛杉矶', 'Los Angeles', 'US', -118.24, 34.05, 6],
  ['西雅图', 'Seattle', 'US', -122.33, 47.61, 4],
  ['波士顿', 'Boston', 'US', -71.06, 42.36, 4],
  ['芝加哥', 'Chicago', 'US', -87.63, 41.88, 4],
  ['休斯敦', 'Houston', 'US', -95.37, 29.76, 4],
  ['达拉斯', 'Dallas', 'US', -96.8, 32.78, 3],
  ['奥斯汀', 'Austin', 'US', -97.74, 30.27, 3],
  ['华盛顿', 'Washington', 'US', -77.04, 38.91, 3],
  ['亚特兰大', 'Atlanta', 'US', -84.39, 33.75, 2.5],
  ['迈阿密', 'Miami', 'US', -80.19, 25.76, 3],
  ['菲尼克斯', 'Phoenix', 'US', -112.07, 33.45, 2],
  ['丹佛', 'Denver', 'US', -104.99, 39.74, 1.5],
  ['檀香山', 'Honolulu', 'US', -157.86, 21.31, 0.6],
  ['多伦多', 'Toronto', 'CA', -79.38, 43.65, 4],
  ['温哥华', 'Vancouver', 'CA', -123.12, 49.28, 3],
  ['蒙特利尔', 'Montreal', 'CA', -73.57, 45.5, 2],
  ['墨西哥城', 'Mexico City', 'MX', -99.13, 19.43, 3.5],
  ['蒙特雷', 'Monterrey', 'MX', -100.32, 25.69, 2.5],
  ['瓜达拉哈拉', 'Guadalajara', 'MX', -103.35, 20.67, 1.5],
  ['巴拿马城', 'Panama City', 'PA', -79.52, 8.98, 2],
  // South America
  ['圣保罗', 'São Paulo', 'BR', -46.63, -23.55, 6],
  ['里约热内卢', 'Rio de Janeiro', 'BR', -43.17, -22.91, 3],
  ['巴西利亚', 'Brasília', 'BR', -47.88, -15.79, 1],
  ['布宜诺斯艾利斯', 'Buenos Aires', 'AR', -58.38, -34.6, 3],
  ['圣地亚哥', 'Santiago', 'CL', -70.67, -33.45, 3.5],
  ['利马', 'Lima', 'PE', -77.04, -12.05, 2.5],
  ['波哥大', 'Bogotá', 'CO', -74.07, 4.71, 2.5],
  ['麦德林', 'Medellín', 'CO', -75.56, 6.25, 1],
  ['蒙得维的亚', 'Montevideo', 'UY', -56.16, -34.9, 1],
  // Oceania
  ['悉尼', 'Sydney', 'AU', 151.21, -33.87, 6],
  ['墨尔本', 'Melbourne', 'AU', 144.96, -37.81, 5],
  ['布里斯班', 'Brisbane', 'AU', 153.03, -27.47, 2.5],
  ['珀斯', 'Perth', 'AU', 115.86, -31.95, 2.5],
  ['阿德莱德', 'Adelaide', 'AU', 138.6, -34.93, 1],
  ['奥克兰', 'Auckland', 'NZ', 174.76, -36.85, 2.5],
  ['苏瓦', 'Suva', 'FJ', 178.44, -18.14, 0.4],
];

/** Number of metros the generator clumps around. */
export const SYNTH_CITY_COUNT = CITIES.length;

/** Cities whose scatter is capped, with centre and cap, so tests can hold the generator to the territory it claims. */
export const SYNTH_CAPPED_CITIES: readonly {city: string; country: CountryCode; center: [number, number]; maxKm: number}[] = CITIES.flatMap((c) =>
  c[6] === undefined ? [] : [{city: c[0], country: c[2], center: [c[3], c[4]] as [number, number], maxKm: c[6]}],
);

/** [category, zh nouns, en nouns] — the noun pair at the same index names one kind of asset. */
const KINDS: readonly (readonly [string, readonly string[], readonly string[]])[] = [
  ['能源', ['光伏电站', '储能电站', '风电场', '氢能示范站', '充电网络'], ['Solar Plant', 'Storage Plant', 'Wind Farm', 'Hydrogen Station', 'Charging Network']],
  ['地产', ['写字楼', '产业园', '商业综合体', '长租公寓', '城市更新'], ['Office Tower', 'Business Park', 'Mixed-Use Complex', 'Rental Housing', 'Urban Renewal']],
  ['科技', ['数据中心', '研发中心', '智算中心', '芯片封测厂', '云服务节点'], ['Data Center', 'R&D Center', 'AI Compute Center', 'Chip Packaging Plant', 'Cloud Node']],
  ['基建', ['收费公路', '水务厂', '轨道交通', '机场扩建', '海水淡化厂'], ['Toll Road', 'Water Works', 'Rail Transit', 'Airport Expansion', 'Desalination Plant']],
  ['物流', ['物流园', '保税仓', '冷链中心', '集装箱码头', '分拨中心'], ['Logistics Park', 'Bonded Warehouse', 'Cold-Chain Center', 'Container Terminal', 'Distribution Hub']],
  ['制造', ['电池工厂', '汽车零部件厂', '装备制造基地', '电子组装厂'], ['Battery Plant', 'Auto Parts Plant', 'Equipment Works', 'Electronics Plant']],
  ['金融', ['区域总部', '股权基金', '融资租赁平台', '保险科技平台'], ['Regional Office', 'Equity Fund', 'Leasing Platform', 'Insurtech Platform']],
  ['医疗', ['专科医院', '生物药厂', '医学影像中心', '康养社区'], ['Specialty Hospital', 'Biologics Plant', 'Imaging Center', 'Senior Living']],
  ['文旅', ['度假酒店', '主题乐园', '文化街区', '会展中心'], ['Resort Hotel', 'Theme Park', 'Culture Quarter', 'Convention Center']],
  ['农业', ['智慧农场', '粮食仓储', '乳业基地', '水产养殖场'], ['Smart Farm', 'Grain Storage', 'Dairy Base', 'Aquaculture Farm']],
];
/** Cumulative share per category, same order as KINDS (tech, energy and logistics dominate). */
const KIND_CDF = [0.16, 0.3, 0.48, 0.55, 0.69, 0.8, 0.87, 0.92, 0.96, 1];

const STATUS_CDF: readonly (readonly [number, ProjectStatus])[] = [
  [0.58, 'active'],
  [0.74, 'planning'],
  [0.86, 'done'],
  [0.94, 'paused'],
  [1, 'risk'],
];

const STAGES: Record<ProjectStatus, readonly string[]> = {
  active: ['建设期', '运营期', '产能爬坡', '投资期'],
  planning: ['可行性研究', '方案设计', '报批中'],
  done: ['已交付', '持有运营', '已退出'],
  paused: ['暂停', '待复工'],
  risk: ['进度滞后', '合规审查', '融资缺口'],
};

// Fictional owner names: every combination of a surname and a given name below is made up.
const SURNAMES = '周林陈许沈何顾唐宋叶方贺陆苏秦白江孟祁温';
const GIVEN = ['启明', '雨桐', '嘉树', '文博', '知遥', '景行', '南乔', '以宁', '砚秋', '一舟', '云起', '清和'];

const KM_PER_DEG = 111.32;
/** Share of projects that sit exactly on an existing campus of the same city. */
const COLOCATED_SHARE = 0.08;
/** Campuses remembered per city (bounded so memory stays O(cities)). */
const CAMPUSES_PER_CITY = 8;
/** Share of projects in the wide outskirts ring (tens of km) instead of the urban core. */
const OUTSKIRTS_SHARE = 0.12;
/** Redraws allowed for a capped city before falling back; one redraw is needed ~14% of the time. */
const MAX_RESAMPLES = 12;

/** mulberry32: tiny, fast, good enough for layout noise. Returns floats in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every date of 2026 up to early December, so `updatedAt` is never in the future of the build. */
const DATES: readonly string[] = (() => {
  const out: string[] = [];
  const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 4];
  for (let m = 0; m < days.length; m++) {
    for (let d = 1; d <= days[m]; d++) {
      out.push(`2026-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}T08:00:00Z`);
    }
  }
  return out;
})();

/**
 * Generate `count` synthetic projects. Same `(count, seed)` → same output, and
 * a shorter run is a prefix of a longer one with the same seed.
 * Ids are `syn-1 … syn-<count>`; they never collide with the sample dataset.
 */
export function synthProjects(count: number, seed = 1): Project[] {
  const n = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  const rnd = mulberry32(seed);

  // Cumulative importance for weighted city picks (binary search below).
  const cdf = new Float64Array(CITIES.length);
  let total = 0;
  for (let i = 0; i < CITIES.length; i++) {
    total += CITIES[i][5];
    cdf[i] = total;
  }

  const campuses: [number, number][][] = CITIES.map(() => []);
  const perCity = new Uint32Array(CITIES.length);
  const out = new Array<Project>(n);

  for (let i = 0; i < n; i++) {
    // weighted city
    const r = rnd() * total;
    let lo = 0;
    let hi = CITIES.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] > r) hi = mid;
      else lo = mid + 1;
    }
    const city = CITIES[lo];
    const seq = ++perCity[lo];

    // position
    let position: [number, number];
    const known = campuses[lo];
    const u = rnd();
    if (known.length > 0 && u < COLOCATED_SHARE) {
      // Exact duplicate. A fresh tuple, so mutating one project never moves its neighbour.
      const c = known[Math.floor(rnd() * known.length)];
      position = [c[0], c[1]];
    } else {
      // Bigger metros sprawl further: σ ≈ 5 km for a small city, ≈ 13 km for the largest.
      let sigmaKm = 4 + 0.9 * city[5];
      if (rnd() < OUTSKIRTS_SHARE) sigmaKm *= 3.5;
      const maxKm = city[6];
      // A capped city gets a tighter bell (86% of draws already fall inside the cap),
      // so the rejection loop below almost never needs a second round.
      if (maxKm !== undefined && sigmaKm > maxKm / 2) sigmaKm = maxKm / 2;
      // Box–Muller; 1 - rnd() keeps the log argument away from zero.
      let mag = sigmaKm * Math.sqrt(-2 * Math.log(1 - rnd()));
      if (maxKm !== undefined) {
        // Beyond the cap: draw again. Clamping instead would pile those points up on
        // the rim as a visible ring. The loop is bounded so a pathological stream
        // cannot spin; the last resort is a uniform point inside the disc.
        for (let tries = 0; mag > maxKm && tries < MAX_RESAMPLES; tries++) {
          mag = sigmaKm * Math.sqrt(-2 * Math.log(1 - rnd()));
        }
        if (mag > maxKm) mag = maxKm * Math.sqrt(rnd());
      }
      const ang = 2 * Math.PI * rnd();
      const lat = Math.max(-85, Math.min(85, city[4] + (mag * Math.sin(ang)) / KM_PER_DEG));
      let lng = city[3] + (mag * Math.cos(ang)) / (KM_PER_DEG * Math.cos((city[4] * Math.PI) / 180));
      if (lng > 180) lng -= 360;
      else if (lng < -180) lng += 360;
      // 5 decimals ≈ 1 m: plenty, and keeps the GeoJSON small.
      position = [Math.round(lng * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5];
      if (known.length < CAMPUSES_PER_CITY) known.push(position);
    }

    // sector and asset kind
    const k = rnd();
    let ki = 0;
    while (KIND_CDF[ki] < k) ki++;
    const kind = KINDS[ki];
    const ni = Math.floor(rnd() * kind[1].length);

    const s = rnd();
    let si = 0;
    while (STATUS_CDF[si][0] < s) si++;
    const status = STATUS_CDF[si][1];

    // Log-normal capital: median ≈ USD 30 M, a long tail into the billions.
    const g = Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
    const weight = Math.round(Math.min(8e9, Math.max(3e5, 10 ** (7.5 + 0.75 * g))) / 1e4) * 1e4;

    const stages = STAGES[status];
    const lead = SURNAMES[Math.floor(rnd() * SURNAMES.length)] + GIVEN[Math.floor(rnd() * GIVEN.length)];
    const zhNoun = kind[1][ni];

    out[i] = {
      id: `syn-${i + 1}`,
      name: {zh: `${city[0]}${zhNoun} ${seq}`, en: `${city[1]} ${kind[2][ni]} ${seq}`},
      position,
      status,
      category: kind[0],
      country: city[2],
      countryName: COUNTRY_NAMES_ZH[city[2]],
      city: city[0],
      cityEn: city[1],
      weight,
      updatedAt: DATES[Math.floor(rnd() * DATES.length)],
      summary: `${city[0]}的${zhNoun}项目（压力测试用合成数据）。`,
      meta: {
        负责人: lead,
        阶段: stages[Math.floor(rnd() * stages.length)],
        团队规模: `${5 + Math.floor(rnd() * rnd() * 800)} 人`,
        数据来源: '合成',
      },
    };
  }
  return out;
}
