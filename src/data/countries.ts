/**
 * Chinese display names for the ISO 3166-1 alpha-2 codes the bundled datasets use.
 * One table shared by the sample data and the stress generator, so a code and
 * its display name can never disagree between the two.
 */
export const COUNTRY_NAMES_ZH = {
  // East Asia
  CN: '中国',
  HK: '中国香港',
  MO: '中国澳门',
  JP: '日本',
  KR: '韩国',
  MN: '蒙古',
  // Southeast Asia
  SG: '新加坡',
  ID: '印度尼西亚',
  TH: '泰国',
  MY: '马来西亚',
  VN: '越南',
  PH: '菲律宾',
  KH: '柬埔寨',
  MM: '缅甸',
  LA: '老挝',
  // South & Central Asia
  IN: '印度',
  BD: '孟加拉国',
  PK: '巴基斯坦',
  LK: '斯里兰卡',
  KZ: '哈萨克斯坦',
  UZ: '乌兹别克斯坦',
  RU: '俄罗斯',
  // Middle East
  AE: '阿联酋',
  SA: '沙特阿拉伯',
  QA: '卡塔尔',
  KW: '科威特',
  OM: '阿曼',
  IL: '以色列',
  TR: '土耳其',
  // Europe
  GB: '英国',
  FR: '法国',
  DE: '德国',
  NL: '荷兰',
  BE: '比利时',
  LU: '卢森堡',
  CH: '瑞士',
  IT: '意大利',
  ES: '西班牙',
  PT: '葡萄牙',
  IE: '爱尔兰',
  SE: '瑞典',
  DK: '丹麦',
  NO: '挪威',
  FI: '芬兰',
  IS: '冰岛',
  AT: '奥地利',
  CZ: '捷克',
  PL: '波兰',
  HU: '匈牙利',
  RO: '罗马尼亚',
  RS: '塞尔维亚',
  GR: '希腊',
  // Africa
  NG: '尼日利亚',
  KE: '肯尼亚',
  ZA: '南非',
  EG: '埃及',
  MA: '摩洛哥',
  DZ: '阿尔及利亚',
  ET: '埃塞俄比亚',
  TZ: '坦桑尼亚',
  UG: '乌干达',
  RW: '卢旺达',
  GH: '加纳',
  CI: '科特迪瓦',
  SN: '塞内加尔',
  AO: '安哥拉',
  CD: '刚果（金）',
  ZM: '赞比亚',
  DJ: '吉布提',
  // Americas
  US: '美国',
  CA: '加拿大',
  MX: '墨西哥',
  PA: '巴拿马',
  BR: '巴西',
  AR: '阿根廷',
  CL: '智利',
  PE: '秘鲁',
  CO: '哥伦比亚',
  UY: '乌拉圭',
  // Oceania
  AU: '澳大利亚',
  NZ: '新西兰',
  FJ: '斐济',
} as const;

export type CountryCode = keyof typeof COUNTRY_NAMES_ZH;

/** Chinese name for an ISO code, or undefined when the code is not in the table. */
export function countryNameZh(code: string | undefined): string | undefined {
  if (!code) return undefined;
  return (COUNTRY_NAMES_ZH as Record<string, string>)[code.toUpperCase()];
}
