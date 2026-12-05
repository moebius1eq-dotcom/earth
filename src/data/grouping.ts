import {countryNameZh} from './countries';
import {countryCodeForNameZh} from './normalize';
import {PROJECT_STATUSES, type Project, type ProjectStatus} from './project';

export interface ProjectGroup {
  key: string;
  label: string;
  count: number;
  projects: Project[];
}

/** Group key for projects that carry neither a country code nor a country name. */
export const UNKNOWN_COUNTRY_KEY = '_unknown';
export const UNKNOWN_COUNTRY_LABEL = '未标注';

/**
 * Pinyin order for Chinese text, alphabetical for Latin, digits by value.
 * Created lazily: constructing a collator costs a few ms and tests of
 * unrelated helpers should not pay for it.
 */
let collator: Intl.Collator | null = null;
function compareText(a: string, b: string): number {
  collator ??= new Intl.Collator('zh-Hans-CN', {numeric: true});
  return collator.compare(a, b);
}

/**
 * A field as trimmed text. Records normally come through `normalizeProjects`;
 * this keeps grouping total when one did not (a numeric city must not throw).
 */
const str = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v)).trim();

/** Sort key of a project inside its city. */
function nameKey(p: Project): string {
  const name: unknown = p.name;
  if (typeof name === 'object' && name !== null) {
    const {zh, en} = name as {zh?: unknown; en?: unknown};
    return str(zh) || str(en) || str(p.id);
  }
  return str(name) || str(p.id);
}

/**
 * Projects grouped by country for the list view.
 * Groups: larger first, then by label. Inside a group: by city, then by name;
 * projects without a city come last.
 *
 * A country is one group however its records spell it: some feeds send the ISO
 * code and the name, some only the name. A name is therefore resolved to its
 * code first — from the records that carry both, then from the bundled table —
 * and only a name nobody can resolve becomes a key of its own. The resolution
 * is a pass of its own so the result does not depend on record order.
 */
export function groupByCountry(projects: readonly Project[]): ProjectGroup[] {
  const codeByName = new Map<string, string>();
  for (const p of projects) {
    const name = str(p?.countryName);
    if (name === '' || codeByName.has(name)) continue;
    const code = str(p.country).toUpperCase();
    if (code !== '') codeByName.set(name, code);
  }

  const groups = new Map<string, ProjectGroup>();
  for (const p of projects) {
    if (p === null || p === undefined) continue;
    const name = str(p.countryName);
    const code = str(p.country).toUpperCase() || (name === '' ? '' : (codeByName.get(name) ?? countryCodeForNameZh(name) ?? ''));
    // Prefer the ISO code as the key so spelling variants of a name still land in one group.
    const key = code || name || UNKNOWN_COUNTRY_KEY;
    let g = groups.get(key);
    if (!g) {
      g = {key, label: name || code || UNKNOWN_COUNTRY_LABEL, count: 0, projects: []};
      groups.set(key, g);
    } else if (g.label === code && name) {
      // An earlier project had only the code; upgrade to the readable name.
      g.label = name;
    }
    g.projects.push(p);
  }

  const out = [...groups.values()];
  for (const g of out) {
    // No record of this country carried a name: fall back to the bundled one before showing a bare code.
    if (g.label === g.key) g.label = countryNameZh(g.key) ?? g.label;
    g.count = g.projects.length;
    sortByCityThenName(g.projects);
  }
  out.sort((a, b) => b.count - a.count || compareText(a.label, b.label) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}

/**
 * City then name, in place. Locale-aware comparison is several times slower
 * than a plain one (measured ~4x), so cities are ranked once per distinct
 * value and names are only compared within their city, instead of running a
 * two-key locale comparison across a 100k-item sort.
 */
function sortByCityThenName(list: Project[]): void {
  if (list.length < 2) return;
  const byCity = new Map<string, Project[]>();
  for (const p of list) {
    const city = str(p.city);
    const bucket = byCity.get(city);
    if (bucket) bucket.push(p);
    else byCity.set(city, [p]);
  }
  const cities = [...byCity.keys()].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : compareText(a, b)));
  let i = 0;
  for (const city of cities) {
    const bucket = byCity.get(city)!;
    if (bucket.length > 1) {
      // Decorate once: reading `name.zh` through two property hops per comparison adds up.
      const keyed = bucket.map((p) => ({p, k: nameKey(p)}));
      keyed.sort((a, b) => compareText(a.k, b.k) || (a.p.id < b.p.id ? -1 : a.p.id > b.p.id ? 1 : 0));
      for (const e of keyed) list[i++] = e.p;
    } else {
      list[i++] = bucket[0];
    }
  }
}

/** Number of projects per status; every status is present, zero included. */
export function countByStatus(projects: readonly Project[]): Record<ProjectStatus, number> {
  const counts = {} as Record<ProjectStatus, number>;
  for (const s of PROJECT_STATUSES) counts[s] = 0;
  for (const p of projects) {
    // Guard against a status outside the contract arriving from a future backend
    // ("constructor" would pass an `in` test and corrupt the counts).
    if (p && Object.prototype.hasOwnProperty.call(counts, p.status)) counts[p.status]++;
  }
  return counts;
}
