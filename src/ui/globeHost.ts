import {useSyncExternalStore} from 'react';
import {GlobeEngine} from '../globe/engine';
import type {ThemeName} from '../globe/theme';

/**
 * Owns the one GlobeEngine of the app.
 *
 * The engine is deliberately kept out of React state and out of the store: it
 * is a long-lived imperative object with a WebGL context behind it. React only
 * decides WHERE it is mounted; this module decides WHEN it is created and
 * destroyed, which is what makes StrictMode's mount → unmount → mount (and Fast
 * Refresh re-running effects) reuse the same map instead of building a second one.
 */
let engine: GlobeEngine | null = null;
/** The engine's own container. It is moved between hosts rather than recreated. */
let stage: HTMLDivElement | null = null;
let pendingDestroy: number | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function destroyEngine(): void {
  if (pendingDestroy !== null) {
    window.clearTimeout(pendingDestroy);
    pendingDestroy = null;
  }
  if (!engine) return;
  engine.destroy();
  engine = null;
  stage?.remove();
  stage = null;
  notify();
}

/**
 * Mount the globe into `host`, creating the engine on first use.
 * Returns the release function for the effect cleanup.
 * Throws when the engine cannot be created (e.g. WebGL is unavailable).
 */
export function attachEngine(host: HTMLElement, theme: ThemeName): () => void {
  if (pendingDestroy !== null) {
    window.clearTimeout(pendingDestroy);
    pendingDestroy = null;
  }
  if (!engine || !stage) {
    const element = document.createElement('div');
    element.className = 'globe-stage';
    // Attach before constructing: the engine measures its container to pick the home zoom.
    host.appendChild(element);
    try {
      engine = new GlobeEngine({container: element, theme});
    } catch (error) {
      // No WebGL (or a lost GPU): leave nothing half-built behind and let the caller report it.
      element.remove();
      throw error;
    }
    stage = element;
    notify();
  } else if (stage.parentElement !== host) {
    host.appendChild(stage);
  }
  return () => {
    // Deferred by one task: a StrictMode / Fast Refresh remount re-attaches first and cancels this.
    // A real unmount has nobody to cancel it, so the map and its GL context are released.
    if (pendingDestroy === null) pendingDestroy = window.setTimeout(destroyEngine, 0);
  };
}

export function getEngine(): GlobeEngine | null {
  return engine;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getServerSnapshot = (): GlobeEngine | null => null;

/** The engine once it exists; components re-render only when it is created or destroyed. */
export function useEngine(): GlobeEngine | null {
  return useSyncExternalStore(subscribe, getEngine, getServerSnapshot);
}

// Development only: lets the console (and automated checks) reach the engine as `__earth.engine`.
if (import.meta.env.DEV) {
  Object.defineProperty(window, '__earth', {configurable: true, value: {get engine() { return engine; }}});
}

// When this module (or the engine it imports) is hot-replaced, the new copy starts with no
// engine and would build a second map next to the old one. Tear the old one down first.
if (import.meta.hot) import.meta.hot.dispose(destroyEngine);
