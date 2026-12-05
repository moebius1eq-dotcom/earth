import {normalizeProjects, type NormalizeReport} from './normalize';
import type {Project, ProjectSource} from './project';
import {SAMPLE_PROJECTS} from './sample-projects';
import {synthProjects} from './synth';

// Every source hands its payload to this before returning it; re-exported here
// so a backend-backed source (and the live-update path) needs a single import.
export {normalizeProjects, type NormalizeReport};

/**
 * Upper bound for `?stress=`: a typo with a few extra zeros must not try to
 * allocate tens of millions of objects and freeze the tab.
 */
export const MAX_STRESS_COUNT = 1_000_000;

/**
 * Total project count requested by `?stress=<n>` (0 when absent or invalid).
 * Accepts plain integers and the shorthands `20k` / `1m`.
 */
export function parseStressCount(search: string): number {
  const raw = new URLSearchParams(search).get('stress');
  if (raw === null) return 0;
  const m = /^\s*(\d+(?:\.\d+)?)\s*([km]?)\s*$/i.exec(raw);
  if (!m) return 0;
  const unit = m[2].toLowerCase();
  const n = Math.floor(Number(m[1]) * (unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : 1));
  return Math.min(MAX_STRESS_COUNT, n);
}

/**
 * Run a payload through the contract gate and say so when it was not clean.
 * The bundled datasets are expected to pass untouched; they go through the
 * gate anyway so that the app is exercised on exactly the path a backend's
 * data will take, and a bad hand edit of the sample shows up in the console
 * instead of as a blank list.
 */
function gate(raw: unknown, origin: string): Project[] {
  const {projects, report} = normalizeProjects(raw);
  if (report.rejected > 0 || report.unlocated > 0) {
    console.warn(`[data] ${origin}: ${report.rejected} rejected, ${report.unlocated} without location`, report.samples);
  }
  return projects;
}

/** Normalised once: the sample never changes, and callers get the same project objects on every load. */
let sample: Project[] | null = null;

/** The hand-written sample portfolio. A fresh array per load, so callers may sort or splice it. */
export const sampleSource: ProjectSource = {
  load: async () => (sample ??= gate(SAMPLE_PROJECTS, 'sample')).slice(),
};

/**
 * The project source for this page load.
 *
 * Default: the sample dataset. With `?stress=<n>` in the query string the
 * sample is padded with deterministic synthetic projects up to `n` in total
 * (the sample always stays in, so known projects remain findable under load).
 * Either way the projects returned have been through `normalizeProjects`.
 *
 * `search` defaults to the page's query string; pass it explicitly in tests
 * or outside a browser.
 */
export function createProjectSource(search?: string): ProjectSource {
  const query = search ?? (typeof location !== 'undefined' ? location.search : '');
  const total = parseStressCount(query);
  const extra = total - SAMPLE_PROJECTS.length;
  if (extra <= 0) return sampleSource;

  // Generated once and shared by later loads: 100k objects are not worth rebuilding.
  let cache: Project[] | null = null;
  return {
    load: async () => {
      // Normalised as one list so an id clash between sample and synthetic data would be caught.
      cache ??= gate((SAMPLE_PROJECTS as unknown[]).concat(synthProjects(extra)), 'sample + synthetic');
      return cache.slice();
    },
  };
}
