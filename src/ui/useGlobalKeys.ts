import {useEffect, type RefObject} from 'react';
import {useAppStore} from '../state/store';
import {clearSelection} from './actions';
import {getEngine} from './globeHost';

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT';
}

/**
 * App-wide keyboard shortcuts.
 *
 *   ⌘K / Ctrl+K, "/"   focus search
 *   Esc                close popover → drawer → clear selection → clear search (one step per press)
 *   Home, H            whole-planet view
 *   N                  north up
 *   + / -              zoom
 *
 * Plain keys are never taken while the user is typing; the search field handles its own Esc.
 */
export function useGlobalKeys(searchRef: RefObject<HTMLInputElement | null>): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;

      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      // Everything below is a plain key: leave browser/OS chords (⌘+, Ctrl+H…) and typing alone.
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;

      if (event.key === 'Escape') {
        const state = useAppStore.getState();
        if (state.cluster) state.setCluster(null);
        else if (state.drawerOpen) state.setDrawerOpen(false);
        // the panel is the thing on screen; a query left in the (unfocused) search field comes last
        else if (state.selectedId !== null) clearSelection();
        else if (state.query !== '') state.setQuery('');
        else return;
        event.preventDefault();
        return;
      }

      if (event.key === '/') {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }

      const engine = getEngine();
      if (!engine) return;
      // With focus on the map canvas, MapLibre's own keyboard handler already zooms on + / -.
      const onGlobe = event.target instanceof Element && event.target.closest('.globe') !== null;
      switch (event.key) {
        case 'Home':
        case 'h':
        case 'H':
          event.preventDefault();
          engine.home();
          break;
        case 'n':
        case 'N':
          event.preventDefault();
          engine.resetOrientation();
          break;
        case '+':
        case '=':
          if (onGlobe) break;
          event.preventDefault();
          engine.zoomBy(1);
          break;
        case '-':
        case '_':
          if (onGlobe) break;
          event.preventDefault();
          engine.zoomBy(-1);
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchRef]);
}
