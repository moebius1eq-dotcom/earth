import type {Project, ProjectSource} from '../data/project';
import {createProjectSource, normalizeProjects} from '../data/source';
import {getSearchIndex} from './selectors';
import {useAppStore} from './store';

/**
 * Connects a ProjectSource to the store: initial load, retry after a failure,
 * and optional live updates.
 *
 * Lives outside React on purpose: the data feed has the lifetime of the page,
 * not of a component, so StrictMode's double mount never loads the data twice.
 */
export interface ProjectFeed {
  /** Start loading (idempotent). */
  start(): void;
  /** Load again, e.g. after a failure. */
  reload(): void;
  stop(): void;
}

function createFeed(): ProjectFeed {
  let source: ProjectSource | null = null;
  let started = false;
  let stopped = false;
  /** Guards against an older load() resolving after a newer one. */
  let attempt = 0;
  let unsubscribe: (() => void) | null = null;

  // Live updates can arrive in bursts or as a steady stream; they are folded into one store
  // update per interval, because each one rebuilds the list, the grouping, the search index and
  // the map source. A few times a second is live enough for a portfolio and leaves frames free.
  const FLUSH_INTERVAL_MS = 300;
  const upserts = new Map<string, Project>();
  const removals = new Set<string>();
  let flushTimer = 0;

  const flush = () => {
    flushTimer = 0;
    if (stopped || (upserts.size === 0 && removals.size === 0)) return;
    const changed = [...upserts.values()];
    const removed = [...removals];
    upserts.clear();
    removals.clear();
    useAppStore.getState().applyChanges(changed, removed);
  };

  const onChange = (raw: Project[], removedIds: string[]) => {
    // Live messages come from outside just like the first load, so they pass the same gate.
    const {projects: changed, report} = normalizeProjects(raw);
    if (report.rejected > 0) console.warn(`[data] live update: ${report.rejected} rejected`, report.samples);
    // Later messages win: an upsert cancels a pending removal of the same id and vice versa.
    for (const p of changed) {
      removals.delete(p.id);
      upserts.set(p.id, p);
    }
    for (const id of removedIds) {
      upserts.delete(id);
      removals.add(id);
    }
    if (!flushTimer) flushTimer = window.setTimeout(flush, FLUSH_INTERVAL_MS);
  };

  const prewarmSearch = (projects: readonly Project[]) => {
    // Build the index while the user is still looking at the globe, so the first keystroke is instant.
    const run = () => {
      if (!stopped && useAppStore.getState().projects === projects) getSearchIndex(projects);
    };
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, {timeout: 3000});
    else window.setTimeout(run, 600);
  };

  const load = async () => {
    const mine = ++attempt;
    const store = useAppStore.getState();
    store.setLoadState('loading');
    try {
      source ??= createProjectSource(window.location.search);
      const projects = await source.load();
      if (stopped || mine !== attempt) return;
      store.setProjects(projects);
      store.setLoadState('ready');
      prewarmSearch(projects);
      if (!unsubscribe && source.subscribe) unsubscribe = source.subscribe(onChange);
    } catch (error) {
      if (stopped || mine !== attempt) return;
      console.error('[earth] failed to load projects', error);
      store.setLoadState('error', error instanceof Error ? error.message : String(error));
    }
  };

  return {
    start() {
      if (started) return;
      started = true;
      stopped = false;
      void load();
    },
    reload() {
      if (!started || stopped) return;
      void load();
    },
    stop() {
      stopped = true;
      started = false;
      attempt++;
      window.clearTimeout(flushTimer);
      flushTimer = 0;
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}

export const projectFeed: ProjectFeed = createFeed();

// A hot-replaced copy of this module would otherwise leave the old subscription running.
if (import.meta.hot) import.meta.hot.dispose(() => projectFeed.stop());
