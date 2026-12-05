import type {Project} from '../data/project';
import {selectProjectMap} from '../state/selectors';
import {useAppStore} from '../state/store';
import {getEngine} from './globeHost';
import {computeLayout, readViewport} from './layout';

/**
 * User intents that touch both the store and the globe. Kept out of the
 * components so search, list, panel and keyboard all behave identically.
 *
 * Selection always goes through the engine; the store mirrors it from the
 * engine's 'select' event (see GlobeView), so there is one source of truth.
 */

/** Fly to a project and open its panel (search result, list row). */
export function goToProject(id: string): void {
  const engine = getEngine();
  const state = useAppStore.getState();
  const viewport = readViewport();

  // A project hidden by the status filter would be flown to but not drawn; let its status through.
  const project = selectProjectMap(state).get(id);
  if (project) state.showStatus(project.status);

  if (viewport.narrow) state.setDrawerOpen(false);
  state.setCluster(null);

  // Without a globe (no WebGL) the list, the search and the detail panel still work.
  if (!engine) {
    state.setSelected(id);
    return;
  }
  // The panel opens as a RESULT of this selection, i.e. after the flight has started with
  // the old padding. Hand its area to the flight so the project lands in the part that stays visible.
  const layout = computeLayout(viewport, {
    sidebarOpen: viewport.narrow ? false : state.sidebarOpen,
    panelOpen: true,
  });
  engine.flyToProject(id, {padding: layout.padding});
}

/** Bring the already selected project back into view. */
export function locateProject(id: string): void {
  getEngine()?.flyToProject(id);
}

/** Select without moving the camera (the project is already under the pointer). */
export function selectInPlace(id: string): void {
  useAppStore.getState().setCluster(null);
  select(id);
}

export function clearSelection(): void {
  select(null);
}

function select(id: string | null): void {
  const engine = getEngine();
  if (engine) engine.select(id);
  else useAppStore.getState().setSelected(id);
}

/** Frame a set of projects on the globe (search results, a country). */
export function fitToProjects(projects: readonly Project[]): void {
  const engine = getEngine();
  if (!engine || projects.length === 0) return;
  const state = useAppStore.getState();
  if (readViewport().narrow) state.setDrawerOpen(false);
  state.setCluster(null);
  engine.fitProjects(projects.map(p => p.id));
}

export function toggleSidebar(): void {
  const state = useAppStore.getState();
  if (readViewport().narrow) state.setDrawerOpen(!state.drawerOpen);
  else state.setSidebarOpen(!state.sidebarOpen);
}

export function toggleTheme(): void {
  const state = useAppStore.getState();
  state.setTheme(state.theme === 'dark' ? 'light' : 'dark');
}
