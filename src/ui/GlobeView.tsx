import {useEffect, useRef} from 'react';
import type {GlobeEngine, Padding} from '../globe/engine';
import {useAppStore} from '../state/store';
import {attachEngine, getEngine, useEngine} from './globeHost';
import {cameraMoved} from './layout';

interface GlobeViewProps {
  /** Screen area covered by UI; fly-to targets land outside it. */
  padding: Padding;
}

/**
 * Mounts the globe and keeps it in sync with the store:
 * store → engine for projects, filter, theme and padding;
 * engine → store for selection, co-located clusters and readiness.
 */
export function GlobeView({padding}: GlobeViewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const engine = useEngine();
  const projects = useAppStore(s => s.projects);
  const statusFilter = useAppStore(s => s.statusFilter);
  const theme = useAppStore(s => s.theme);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const store = useAppStore;
    let release: () => void;
    try {
      release = attachEngine(host, store.getState().theme);
    } catch (error) {
      console.error('[earth] the globe could not be created', error);
      store.getState().setGlobeFailed(true);
      return;
    }
    const mounted = getEngine();
    if (!mounted) return release;
    // Camera at the moment the cluster popover was anchored; see cameraMoved().
    let clusterCamera = mounted.getCamera();

    const unsubscribe = [
      // The engine owns selection. A click on the globe and an API call both end up here,
      // and neither moves the camera by itself.
      mounted.on('select', ({project}) => store.getState().setSelected(project?.id ?? null)),
      mounted.on('cluster', ({projects: list, total, point}) => {
        clusterCamera = mounted.getCamera();
        store.getState().setCluster({projects: list, total, point});
      }),
      mounted.on('camera', camera => {
        // The popover is anchored to a screen point; once the view moves it points at nothing.
        const state = store.getState();
        if (state.cluster && cameraMoved(camera, clusterCamera)) state.setCluster(null);
      }),
      mounted.on('ready', () => {
        store.getState().setGlobeReady(true);
        store.getState().setGlobeError(null);
      }),
      mounted.on('error', ({message}) => store.getState().setGlobeError(message)),
    ];
    return () => {
      for (const off of unsubscribe) off();
      release();
    };
  }, []);

  useEffect(() => {
    engine?.setTheme(theme);
  }, [engine, theme]);

  useEffect(() => {
    if (!engine) return;
    engine.setProjects(projects);
    // A freshly created engine (first mount, hot reload) knows nothing of the current selection.
    const selectedId = useAppStore.getState().selectedId;
    if (selectedId !== null && engine.getSelected()?.id !== selectedId) engine.select(selectedId);
  }, [engine, projects]);

  // Skip the no-op "show all" call: every setVisible re-uploads the whole project source.
  const filtered = useRef<{engine: GlobeEngine; active: boolean} | null>(null);
  useEffect(() => {
    if (!engine) return;
    const wasActive = filtered.current?.engine === engine && filtered.current.active;
    const active = statusFilter.size > 0;
    filtered.current = {engine, active};
    if (!active && !wasActive) return;
    engine.setVisible(active ? p => statusFilter.has(p.status) : null);
  }, [engine, statusFilter]);

  const lastViewport = useRef('');
  const {top, right, bottom, left} = padding;
  useEffect(() => {
    if (!engine) return;
    // Animate when a panel opens or closes; follow instantly while the window is being resized.
    const viewport = `${window.innerWidth}x${window.innerHeight}`;
    const resized = lastViewport.current !== '' && lastViewport.current !== viewport;
    engine.setPadding({top, right, bottom, left}, !resized);
    // A padding change shifts the whole view, so anything anchored to a screen point is stale.
    useAppStore.getState().setCluster(null);
  }, [engine, top, right, bottom, left]);
  // Runs after every render (and after the effect above): a resize that left the padding
  // unchanged must not make the NEXT panel toggle look like a resize and snap.
  useEffect(() => {
    lastViewport.current = `${window.innerWidth}x${window.innerHeight}`;
  });

  return <div ref={hostRef} className="globe" />;
}
