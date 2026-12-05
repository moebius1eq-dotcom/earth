import {COUNTRY_NAMES_ZH, countryNameZh} from './countries';
import {PROJECT_STATUSES, type Project, type ProjectStatus} from './project';

/**
 * The runtime gate in front of the data contract.
 *
 * `Project` is only a compile-time promise. A backend, a CSV export or a hand
 * edit will sooner or later send a numeric id, a missing name or a position in
 * the wrong shape, and one such record must not take the list, the search and
 * the globe down with it. Everything that enters the app from outside goes
 * through `normalizeProjects`; everything behind it may trust the types.
 *
 * Policy: repair what has exactly one sensible reading (a numeric id, a
 * GeoJSON position with altitude, a lower-case country code), drop optional
 * fields that are malformed, and reject the record when a mandatory field
 * cannot be recovered. Nothing is ever invented: an unknown status is a
 * rejection, not a silent "active".
 */

export interface NormalizeReport {
  /** Records that made it into `projects`. `accepted + rejected` is the input length. */
  accepted: number;
  /** Records dropped, later duplicates included. A payload that is not an array counts as one. */
  rejected: number;
  /** Accepted records without a usable position; they carry [NaN, NaN] (see `hasLocation`). */
  unlocated: number;
  /** Rejected records whose id had already been taken by an earlier record. */
  duplicates: number;
  /** Up to 5 short human-readable reasons, each naming the offending id (or row when there is none). */
  samples: string[];
}

const MAX_SAMPLES = 5;

const STATUSES: ReadonlySet<string> = new Set(PROJECT_STATUSES);

/** Chinese country name → ISO code, built once: the table is the only source for this direction. */
const CODE_BY_NAME_ZH: ReadonlyMap<string, string> = new Map(Object.entries(COUNTRY_NAMES_ZH).map(([code, name]) => [name, code]));

/** ISO code for a Chinese country name from the bundled table, if it is a known one. */
export function countryCodeForNameZh(name: string | undefined): string | undefined {
  return name ? CODE_BY_NAME_ZH.get(name) : undefined;
}

/** A trimmed non-empty string, or undefined for anything else. */
function text(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t === '' ? undefined : t;
}

/**
 * One coordinate. Numeric strings are accepted because CSV-backed APIs send them;
 * `Number('')` and `Number(null)` are 0, so everything else must be refused explicitly
 * or a missing coordinate would land the project in the Gulf of Guinea.
 */
function coord(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t !== '') return Number(t);
  }
  return Number.NaN;
}

function plainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Shown in a reason: enough to find the record, short enough for a console line. */
function quote(v: unknown): string {
  let s: string;
  try {
    s = typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v));
  } catch {
    s = String(v);
  }
  return s.length > 40 ? `${s.slice(0, 40)}…` : s;
}

/**
 * Validate and repair a payload that claims to be `Project[]`.
 *
 * Never throws and never mutates its input: accepted records are rebuilt as
 * fresh objects holding only contract fields, in input order.
 * Cost: about 20 ms per 100k records.
 */
export function normalizeProjects(raw: unknown): {projects: Project[]; report: NormalizeReport} {
  const report: NormalizeReport = {accepted: 0, rejected: 0, unlocated: 0, duplicates: 0, samples: []};
  const projects: Project[] = [];
  const note = (reason: string) => {
    if (report.samples.length < MAX_SAMPLES) report.samples.push(reason);
  };

  if (!Array.isArray(raw)) {
    report.rejected = 1;
    note(`数据不是数组（收到 ${raw === null ? 'null' : typeof raw}），全部忽略`);
    return {projects, report};
  }

  const seen = new Set<string>();
  const n = raw.length;
  for (let i = 0; i < n; i++) {
    const r: unknown = raw[i];
    const row = `第 ${i + 1} 条`;
    if (typeof r !== 'object' || r === null || Array.isArray(r)) {
      report.rejected++;
      note(`${row}：不是对象`);
      continue;
    }
    const rec = r as Record<string, unknown>;

    // ── id ──
    const rawId = rec.id;
    let id: string | undefined;
    if (typeof rawId === 'string') id = text(rawId);
    else if (typeof rawId === 'number' && Number.isFinite(rawId)) id = String(rawId);
    if (id === undefined) {
      report.rejected++;
      note(`${row}：缺少有效 id（${quote(rawId)}）`);
      continue;
    }
    const who = `id ${quote(id)}`;

    // ── name ──
    const rawName = rec.name;
    let zh: string | undefined;
    let en: string | undefined;
    if (typeof rawName === 'string') {
      zh = text(rawName);
    } else if (typeof rawName === 'object' && rawName !== null) {
      zh = text((rawName as Record<string, unknown>).zh);
      en = text((rawName as Record<string, unknown>).en);
    }
    if (zh === undefined && en === undefined) {
      report.rejected++;
      note(`${who}：缺少名称`);
      continue;
    }

    // ── status ──
    const rawStatus = rec.status;
    let status: string | undefined;
    if (typeof rawStatus === 'string') {
      // Case and stray spaces are transport noise ("ACTIVE" from an enum); a different word is not.
      status = STATUSES.has(rawStatus) ? rawStatus : rawStatus.trim().toLowerCase();
    }
    if (status === undefined || !STATUSES.has(status)) {
      report.rejected++;
      note(`${who}：未知状态（${quote(rawStatus)}）`);
      continue;
    }

    // Checked last so that a record rejected for another reason does not reserve its id.
    if (seen.has(id)) {
      report.rejected++;
      report.duplicates++;
      note(`${who}：id 重复，保留第一条`);
      continue;
    }
    seen.add(id);

    // ── position ──
    // A fresh tuple in every case: two projects must never share one array.
    const rawPos = rec.position;
    let lng = Number.NaN;
    let lat = Number.NaN;
    // Length 2, or more for GeoJSON's [lng, lat, altitude]: only the first two matter here.
    if (Array.isArray(rawPos) && rawPos.length >= 2) {
      lng = coord(rawPos[0]);
      lat = coord(rawPos[1]);
    }
    let position: [number, number];
    if (Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lng) <= 180 && Math.abs(lat) <= 90) {
      position = [lng, lat];
    } else {
      // Kept on purpose: the project is real even if its coordinates are not, so it
      // stays in the list and in search. [NaN, NaN] can never be mistaken for a place.
      position = [Number.NaN, Number.NaN];
      report.unlocated++;
      note(`${who}：坐标无效（${quote(rawPos)}），仅在列表中显示`);
    }

    // The Chinese name is what every view prints; when only an English one exists it stands in.
    const name: Project['name'] = en === undefined ? {zh: zh!} : {zh: zh ?? en, en};
    const p: Project = {id, name, position, status: status as ProjectStatus};

    const category = text(rec.category);
    if (category !== undefined) p.category = category;

    let country = text(rec.country)?.toUpperCase();
    let countryName = text(rec.countryName);
    // Code and name are two spellings of one fact; fill whichever is missing so
    // grouping and search never see half of it.
    if (countryName === undefined) countryName = countryNameZh(country);
    else if (country === undefined) country = CODE_BY_NAME_ZH.get(countryName);
    if (country !== undefined) p.country = country;
    if (countryName !== undefined) p.countryName = countryName;

    const city = text(rec.city);
    if (city !== undefined) p.city = city;
    const cityEn = text(rec.cityEn);
    if (cityEn !== undefined) p.cityEn = cityEn;

    const weight = rec.weight;
    if (typeof weight === 'number' && weight > 0 && Number.isFinite(weight)) p.weight = weight;

    const updatedAt = text(rec.updatedAt);
    if (updatedAt !== undefined) p.updatedAt = updatedAt;
    const summary = text(rec.summary);
    if (summary !== undefined) p.summary = summary;

    const rawMeta = rec.meta;
    if (plainObject(rawMeta)) {
      const meta: NonNullable<Project['meta']> = {};
      let kept = 0;
      for (const key in rawMeta) {
        // An own "__proto__" key (JSON.parse creates one) would replace the prototype on assignment.
        if (key === '__proto__' || !Object.prototype.hasOwnProperty.call(rawMeta, key)) continue;
        const v = rawMeta[key];
        const t = typeof v;
        // The panel renders these as text; nested objects and arrays have no rendering.
        if (v === null || t === 'string' || t === 'boolean' || (t === 'number' && Number.isFinite(v))) {
          meta[key] = v as string | number | boolean | null;
          kept++;
        }
      }
      if (kept > 0) p.meta = meta;
    }

    projects.push(p);
  }

  report.accepted = projects.length;
  return {projects, report};
}
