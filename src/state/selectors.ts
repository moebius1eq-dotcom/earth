import {countByStatus, groupByCountry, type ProjectGroup} from '../data/grouping';
import type {Project, ProjectStatus} from '../data/project';
import {buildSearchIndex, type SearchIndex} from '../data/search';
import type {AppState} from './store';

/**
 * Derived data, memoised on input identity.
 *
 * With 100k projects every one of these is at least an O(n) pass, so each is
 * computed once per change of its inputs (the project array or the filter set)
 * and then shared by every component. Nothing here runs per keystroke or per frame.
 */
function memoLast<A extends readonly unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  let lastArgs: A | null = null;
  let lastResult!: R;
  return (...args: A): R => {
    const prev = lastArgs;
    if (prev !== null && prev.length === args.length && args.every((a, i) => Object.is(a, prev[i]))) return lastResult;
    lastResult = fn(...args);
    lastArgs = args;
    return lastResult;
  };
}

/** Grouping (and its locale-aware sorting) of ALL projects: paid once per data change, not per filter click. */
const allGroupsOf = memoLast((projects: readonly Project[]): ProjectGroup[] => groupByCountry(projects));

/**
 * Apply the status filter inside the already sorted groups. Filtering keeps the
 * order within a group, so toggling a chip is a plain O(n) pass with no re-sort.
 */
const filteredGroupsOf = memoLast((groups: ProjectGroup[], filter: ReadonlySet<ProjectStatus>): ProjectGroup[] => {
  if (filter.size === 0) return groups;
  const out: ProjectGroup[] = [];
  for (const group of groups) {
    const projects = group.projects.filter(p => filter.has(p.status));
    if (projects.length > 0) out.push({...group, count: projects.length, projects});
  }
  // Largest first, as in the unfiltered list; the sort is stable, so ties keep their previous order.
  return out.sort((a, b) => b.count - a.count);
});

const countsOf = memoLast((projects: readonly Project[]): Record<ProjectStatus, number> => countByStatus(projects));

const byIdOf = memoLast((projects: readonly Project[]): ReadonlyMap<string, Project> => {
  const map = new Map<string, Project>();
  for (const p of projects) map.set(p.id, p);
  return map;
});

const searchIndexOf = memoLast((projects: readonly Project[]): SearchIndex => buildSearchIndex(projects));

/** Projects that pass the status filter, grouped by country, for the sidebar list. */
export const selectGroups = (s: AppState): ProjectGroup[] => filteredGroupsOf(allGroupsOf(s.projects), s.statusFilter);

/** Per-status totals over ALL projects, so a chip keeps its count while switched off. */
export const selectStatusCounts = (s: AppState): Record<ProjectStatus, number> => countsOf(s.projects);

/** How many projects pass the status filter (from the per-status totals: no pass over the data). */
export const selectVisibleCount = (s: AppState): number => {
  if (s.statusFilter.size === 0) return s.projects.length;
  const counts = countsOf(s.projects);
  let n = 0;
  for (const status of s.statusFilter) n += counts[status] ?? 0;
  return n;
};

export const selectProjectMap = (s: AppState): ReadonlyMap<string, Project> => byIdOf(s.projects);

export const selectSelectedProject = (s: AppState): Project | null =>
  s.selectedId === null ? null : (byIdOf(s.projects).get(s.selectedId) ?? null);

/**
 * The search index for a project array. Built lazily (first query, or the
 * idle pre-warm after loading) and rebuilt only when the array itself changes.
 */
export function getSearchIndex(projects: readonly Project[]): SearchIndex {
  return searchIndexOf(projects);
}
