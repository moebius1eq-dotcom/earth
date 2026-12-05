import type * as GeoJSON from 'geojson';

/**
 * Data contract v1.
 * This is the ONLY thing a future backend has to produce: an array of `Project`.
 * Nothing in the globe engine or the UI depends on where the data comes from.
 *
 * The types below are a promise, not a check: whatever arrives from outside the
 * bundle goes through `normalizeProjects` (./normalize) before anything else sees it.
 */
export type ProjectStatus = 'active' | 'planning' | 'paused' | 'done' | 'risk';

export const PROJECT_STATUSES: readonly ProjectStatus[] = ['active', 'planning', 'paused', 'risk', 'done'];

export interface Project {
  /** Stable unique id. */
  id: string;
  /** Chinese-first display name, English optional. */
  name: {zh: string; en?: string};
  /**
   * WGS84 [longitude, latitude] in degrees.
   * A project whose location is unknown carries [NaN, NaN] (see `hasLocation`):
   * it is still listed and searchable, it just has no marker to fly to.
   */
  position: [number, number];
  status: ProjectStatus;
  /** Free-form sector, e.g. "能源", "地产", "科技". */
  category?: string;
  /** ISO 3166-1 alpha-2 country code, e.g. "CN". */
  country?: string;
  /** Display name of the country (Chinese-first). */
  countryName?: string;
  /** City or site locality, Chinese-first display name, e.g. "上海". */
  city?: string;
  /**
   * English name of `city`, e.g. "Shanghai". Never displayed in place of `city`;
   * it exists so that typing "shanghai" or "sao paulo" finds the project.
   */
  cityEn?: string;
  /**
   * Invested capital in whole US dollars (120000000 = USD 120 million).
   * It drives marker size and search tie-breaking, and is shown as 投资规模.
   */
  weight?: number;
  /** ISO 8601 timestamp of the last update. */
  updatedAt?: string;
  /** Short one-paragraph description shown in the detail panel. */
  summary?: string;
  /** Free-form key/value fields rendered in the detail panel. */
  meta?: Record<string, string | number | boolean | null>;
}

/**
 * Where projects come from. The sample dataset implements this today;
 * a real backend implements the same interface later.
 */
export interface ProjectSource {
  load(): Promise<Project[]>;
  /** Optional live updates: `changed` are upserts, `removedIds` are deletions. */
  subscribe?(listener: (changed: Project[], removedIds: string[]) => void): () => void;
}

/** Slim per-feature properties carried on the map; full objects stay in JS. */
export interface ProjectFeatureProps {
  pid: string;
  status: ProjectStatus;
  /** marker scale 0..1 derived from weight */
  w: number;
}

export function isValidPosition(p: unknown): p is [number, number] {
  return (
    Array.isArray(p) &&
    p.length === 2 &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1]) &&
    Math.abs(p[0] as number) <= 180 &&
    Math.abs(p[1] as number) <= 90
  );
}

/**
 * Whether the project can be put on the globe. `normalizeProjects` keeps records
 * with a missing or broken position (as [NaN, NaN]) so they stay listable, which
 * means every consumer that needs coordinates has to ask this first.
 */
export function hasLocation(p: Project): boolean {
  return isValidPosition(p.position);
}

/**
 * Convert projects to the GeoJSON the map consumes.
 * Feature id = index into the array passed in (the engine keeps that array).
 * Projects with an invalid position, or rejected by `include`, are skipped
 * (their index is still reserved, so ids stay stable across filters).
 */
export function toFeatureCollection(
  projects: readonly Project[],
  include?: (p: Project) => boolean,
): GeoJSON.FeatureCollection<GeoJSON.Point, ProjectFeatureProps> {
  // Capital spans orders of magnitude (millions to billions), so marker size follows its
  // logarithm; a linear or square-root scale would leave all but a few giants at minimum size.
  let lo = Infinity;
  let hi = 0;
  for (const p of projects) {
    const v = p.weight;
    if (v === undefined || !(v > 0) || !Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const span = hi > lo ? Math.log(hi / lo) : 0;
  const features: GeoJSON.Feature<GeoJSON.Point, ProjectFeatureProps>[] = [];
  for (let i = 0; i < projects.length; i++) {
    const p = projects[i];
    if (!isValidPosition(p.position)) continue;
    if (include && !include(p)) continue;
    const v = p.weight;
    const w = span > 0 && v !== undefined && v > 0 && Number.isFinite(v) ? Math.log(v / lo) / span : 0;
    features.push({
      type: 'Feature',
      id: i,
      geometry: {type: 'Point', coordinates: p.position},
      properties: {pid: p.id, status: p.status, w: Math.round(w * 100) / 100},
    });
  }
  return {type: 'FeatureCollection', features};
}

export function displayName(p: Project, lang: 'zh' | 'en' = 'zh'): string {
  return lang === 'en' ? (p.name.en ?? p.name.zh) : p.name.zh || p.name.en || p.id;
}
