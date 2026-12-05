/**
 * Small pure formatters for the detail panel. No Intl, no Date maths on the
 * happy path: output is identical in every browser, locale and time zone.
 * (The one exception, free-text dates, is explained at `formatDate`.)
 */

const EMPTY = '—';

/** Chinese counting units, smallest first. */
const UNITS: readonly (readonly [number, string])[] = [
  [1e4, '万'],
  [1e8, '亿'],
  [1e12, '万亿'],
];

/** 2 decimals below 10, 1 below 100, none above: about three significant digits. */
function roundAdaptive(x: number): number {
  return Number(x.toFixed(x < 10 ? 2 : x < 100 ? 1 : 0));
}

function group(n: number): string {
  const [int, frac] = String(n).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac ? `${grouped}.${frac}` : grouped;
}

/**
 * USD amount in Chinese units: 120000000 → "1.2 亿美元", 35000000 → "3,500 万美元".
 * Missing or non-finite input gives "—".
 */
export function formatMoney(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return EMPTY;
  const sign = usd < 0 ? '-' : '';
  const v = Math.abs(usd);

  let u = v >= 1e12 ? 2 : v >= 1e8 ? 1 : v >= 1e4 ? 0 : -1;
  if (u < 0) {
    const whole = Math.round(v);
    if (whole < 1e4) return `${sign}${group(whole)} 美元`;
    u = 0;
  }
  let n = roundAdaptive(v / UNITS[u][0]);
  // Rounding can carry into the next unit (99,996,000 must not print as "10,000 万美元").
  if (n >= 1e4 && u < UNITS.length - 1) {
    u++;
    n = roundAdaptive(v / UNITS[u][0]);
  }
  return `${sign}${group(n)} ${UNITS[u][1]}美元`;
}

const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n));

/** "2026-03-18" when that is a day of the real calendar, otherwise "—" (month 13, 30 February). */
function calendarDate(y: number, m: number, d: number): string {
  if (!(m >= 1 && m <= 12 && d >= 1)) return EMPTY;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = m === 2 ? (leap ? 29 : 28) : m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
  return d <= days ? `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}` : EMPTY;
}

/** Year first, then month and day, with the separators people and exports use: 2026-03-18, 2026/3/18, 2026.03.18, 2026年3月18日. */
const NUMERIC_DATE = /^\s*(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?!\d)/;
/** ISO 8601 basic format: 20260318 or 20260318T090000Z. */
const BASIC_DATE = /^\s*(\d{4})(\d{2})(\d{2})(?=T|\s|$)/;
/** A numeric UTC offset after a clock time or after UTC/GMT: "09:30 +08:00", "09:30:00-0500", "GMT+0800", "UTC+8". */
const UTC_OFFSET = /(?:\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[ap]m)?\s*|\b(?:utc|gmt)\s*)([+-])(\d{1,2}):?(\d{2})?(?!\d)/i;
/** "Z" right after a digit, or the words UTC / GMT / Z on their own. */
const UTC_DESIGNATOR = /\dz\b|\b(?:utc|gmt|z)\b/i;
/** The North American abbreviations `Date.parse` understands, as minutes east of UTC. */
const ZONE_ABBREVIATION = /\b([ecmp])([sd])t\b/i;
const ZONE_BASE_MINUTES: Readonly<Record<string, number>> = {e: -300, c: -360, m: -420, p: -480};

/**
 * Timestamp → "2026-03-18".
 *
 * The calendar date is taken as written in the string, never shifted into the
 * viewer's time zone: a project updated on the 18th reads "18" for everyone.
 *  - Numeric dates (ISO 8601 and its everyday variants) are read off the string;
 *    no Date object is involved, so there is nothing to shift.
 *  - Anything else ("18 March 2026 12:00") goes through `Date.parse`, and the
 *    date is then read back in the zone the string itself names — or in local
 *    time when it names none, because that is how `Date.parse` understood it.
 *    Reading it back in UTC regardless moved such dates a day back for every
 *    viewer east of Greenwich.
 * A date that does not exist (month 13, 30 February) prints "—" instead of
 * being echoed or silently rolled over into the next month.
 */
export function formatDate(iso: string | null | undefined): string {
  if (typeof iso !== 'string' || iso === '') return EMPTY;
  const m = NUMERIC_DATE.exec(iso) ?? BASIC_DATE.exec(iso);
  if (m) return calendarDate(Number(m[1]), Number(m[2]), Number(m[3]));

  const t = Date.parse(iso);
  if (Number.isNaN(t)) return EMPTY;
  let y: number;
  let mo: number;
  let d: number;
  const offset = UTC_OFFSET.exec(iso);
  const abbreviation = offset ? null : ZONE_ABBREVIATION.exec(iso);
  if (offset || abbreviation || UTC_DESIGNATOR.test(iso)) {
    // Shift the instant by the offset the string names, then read it as UTC: wall-clock time over there.
    let minutes = 0;
    if (offset) minutes = (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3] ?? 0));
    else if (abbreviation) minutes = ZONE_BASE_MINUTES[abbreviation[1].toLowerCase()] + (abbreviation[2].toLowerCase() === 'd' ? 60 : 0);
    const date = new Date(t + minutes * 60_000);
    y = date.getUTCFullYear();
    mo = date.getUTCMonth() + 1;
    d = date.getUTCDate();
  } else {
    const date = new Date(t);
    y = date.getFullYear();
    mo = date.getMonth() + 1;
    d = date.getDate();
  }
  // Engines roll impossible days over ("30 February" becomes 2 March) and invent a day
  // for strings that have none ("March 2026"). The day printed must be one that was written.
  if (!new RegExp(`(?:^|\\D)0?${d}(?!\\d)`).test(iso)) return EMPTY;
  return calendarDate(y, mo, d);
}

/**
 * [lng, lat] → "31.2304°N, 121.4737°E" (latitude first, the way people read coordinates).
 */
export function formatCoord(position: readonly [number, number] | null | undefined, digits = 4): string {
  if (!position || !Number.isFinite(position[0]) || !Number.isFinite(position[1])) return EMPTY;
  const [lng, lat] = position;
  const la = Math.abs(lat).toFixed(digits);
  const lo = Math.abs(lng).toFixed(digits);
  // A value that rounds to zero has no hemisphere: never print "0.0000°S".
  const ns = lat < 0 && Number(la) !== 0 ? 'S' : 'N';
  const ew = lng < 0 && Number(lo) !== 0 ? 'W' : 'E';
  return `${la}°${ns}, ${lo}°${ew}`;
}
