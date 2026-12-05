import {create} from 'zustand';
import type {Project, ProjectStatus} from '../data/project';
import type {ThemeName} from '../globe/theme';
import {readStored, writeStored} from './persist';

export type LoadState = 'loading' | 'ready' | 'error';

/** Projects that share one spot on the globe, listed in a popover. */
export interface ClusterInfo {
  projects: readonly Project[];
  total: number;
  /** Anchor in CSS px relative to the globe container. */
  point: [number, number];
}

export interface AppState {
  projects: readonly Project[];
  loadState: LoadState;
  loadError: string | null;
  /** The globe has rendered its first complete frame. */
  globeReady: boolean;
  /** The globe could not be created at all (no WebGL). */
  globeFailed: boolean;
  /** The globe was created but could not start (base data missing, GL context lost). */
  globeError: string | null;
  /** Mirrors the engine's selection (the engine is the one that changes it). */
  selectedId: string | null;
  /** Statuses to show; empty means "all". */
  statusFilter: ReadonlySet<ProjectStatus>;
  query: string;
  /** Docked sidebar on desktop; remembered across visits. */
  sidebarOpen: boolean;
  /** Slide-over drawer on phones; never remembered, always starts closed. */
  drawerOpen: boolean;
  theme: ThemeName;
  /** Keys of collapsed country groups in the list. */
  collapsed: ReadonlySet<string>;
  cluster: ClusterInfo | null;

  setProjects(projects: readonly Project[]): void;
  applyChanges(changed: readonly Project[], removedIds: readonly string[]): void;
  setLoadState(state: LoadState, error?: string | null): void;
  setGlobeReady(ready: boolean): void;
  setGlobeFailed(failed: boolean): void;
  setGlobeError(message: string | null): void;
  setSelected(id: string | null): void;
  toggleStatus(status: ProjectStatus): void;
  /** Make sure a status passes the filter (no-op when nothing is filtered). */
  showStatus(status: ProjectStatus): void;
  clearStatusFilter(): void;
  setQuery(query: string): void;
  setSidebarOpen(open: boolean): void;
  setDrawerOpen(open: boolean): void;
  setTheme(theme: ThemeName): void;
  toggleGroup(key: string): void;
  setCollapsed(keys: Iterable<string>): void;
  setCluster(cluster: ClusterInfo | null): void;
}

const EMPTY_PROJECTS: readonly Project[] = [];

function initialTheme(): ThemeName {
  // Dark is the designed default; only an explicit earlier choice overrides it.
  return readStored('theme') === 'light' ? 'light' : 'dark';
}

export const useAppStore = create<AppState>()((set, get) => ({
  projects: EMPTY_PROJECTS,
  loadState: 'loading',
  loadError: null,
  globeReady: false,
  globeFailed: false,
  globeError: null,
  selectedId: null,
  statusFilter: new Set<ProjectStatus>(),
  query: '',
  sidebarOpen: readStored('sidebar') !== '0',
  drawerOpen: false,
  theme: initialTheme(),
  collapsed: new Set<string>(),
  cluster: null,

  setProjects: projects => {
    const {selectedId} = get();
    const stillThere = selectedId !== null && projects.some(p => p.id === selectedId);
    set({projects, selectedId: stillThere ? selectedId : null, cluster: null});
  },

  applyChanges: (changed, removedIds) => {
    if (changed.length === 0 && removedIds.length === 0) return;
    const state = get();
    const removed = new Set(removedIds);
    const upserts = new Map<string, Project>();
    for (const p of changed) upserts.set(p.id, p);
    // One pass keeps the existing order, so list positions and map feature ids stay as stable as possible.
    const next: Project[] = [];
    for (const p of state.projects) {
      if (removed.has(p.id)) continue;
      const replacement = upserts.get(p.id);
      if (replacement) {
        next.push(replacement);
        upserts.delete(p.id);
      } else {
        next.push(p);
      }
    }
    for (const p of upserts.values()) if (!removed.has(p.id)) next.push(p);
    const selectedGone = state.selectedId !== null && removed.has(state.selectedId);
    set({projects: next, selectedId: selectedGone ? null : state.selectedId, cluster: null});
  },

  setLoadState: (loadState, error = null) => set({loadState, loadError: error}),
  setGlobeReady: globeReady => set({globeReady}),
  setGlobeFailed: globeFailed => set({globeFailed}),
  setGlobeError: globeError => set({globeError}),
  setSelected: selectedId => {
    if (get().selectedId !== selectedId) set({selectedId});
  },

  toggleStatus: status => {
    const next = new Set(get().statusFilter);
    if (!next.delete(status)) next.add(status);
    set({statusFilter: next});
  },
  showStatus: status => {
    const current = get().statusFilter;
    if (current.size === 0 || current.has(status)) return;
    set({statusFilter: new Set(current).add(status)});
  },
  clearStatusFilter: () => {
    if (get().statusFilter.size > 0) set({statusFilter: new Set<ProjectStatus>()});
  },

  setQuery: query => {
    if (get().query !== query) set({query});
  },

  setSidebarOpen: sidebarOpen => {
    writeStored('sidebar', sidebarOpen ? '1' : '0');
    set({sidebarOpen});
  },
  setDrawerOpen: drawerOpen => {
    if (get().drawerOpen !== drawerOpen) set({drawerOpen});
  },

  setTheme: theme => {
    writeStored('theme', theme);
    set({theme});
  },

  toggleGroup: key => {
    const next = new Set(get().collapsed);
    if (!next.delete(key)) next.add(key);
    set({collapsed: next});
  },
  setCollapsed: keys => set({collapsed: new Set(keys)}),

  setCluster: cluster => {
    if (get().cluster !== cluster) set({cluster});
  },
}));
