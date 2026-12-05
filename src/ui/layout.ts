import {useSyncExternalStore} from 'react';
import type {CameraState, Padding} from '../globe/engine';

/**
 * Layout numbers shared by CSS and by the camera.
 *
 * Panel sizes are decided here (not in a media query) and handed to CSS as
 * custom properties, so the area the camera treats as "covered by UI" can
 * never drift from what is actually on screen.
 */

/** Below this width the sidebar is a drawer and the detail panel a bottom sheet. */
export const NARROW_BELOW = 760;
/** Gap between floating panels and the viewport edge (matches --gap in CSS). */
const GAP = 12;
const GAP_NARROW = 8;
/** Height of the top bar (matches --topbar-h in CSS). */
const TOPBAR_H = 48;
/** The globe always keeps at least this much unobstructed width. */
const MIN_FREE_WIDTH = 200;
/** Phone bottom sheet: this share of the viewport height, but never taller than SHEET_MAX. */
const SHEET_FRACTION = 0.6;
const SHEET_MAX = 460;

export interface Viewport {
  width: number;
  height: number;
  narrow: boolean;
}

export interface Layout {
  narrow: boolean;
  sidebarWidth: number;
  panelWidth: number;
  /** Height of the phone bottom sheet (0 on desktop, where the panel is content-sized). */
  sheetHeight: number;
  /** How far bottom-left / bottom-right / bottom chrome has to move out of the way of panels. */
  offsetLeft: number;
  offsetRight: number;
  offsetBottom: number;
  /** Screen area covered by UI, for GlobeEngine.setPadding. */
  padding: Padding;
}

export interface LayoutInput {
  sidebarOpen: boolean;
  panelOpen: boolean;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function readViewport(): Viewport {
  const width = window.innerWidth;
  return {width, height: window.innerHeight, narrow: width < NARROW_BELOW};
}

export function computeLayout(viewport: Viewport, input: LayoutInput): Layout {
  const {width, height, narrow} = viewport;
  if (narrow) {
    // The sheet has a fixed height rather than hugging its content: the camera padding is then
    // known BEFORE the sheet opens and never changes between projects. (Changing the padding
    // while a flight is under way would cancel the flight; see goToProject.)
    const sheetHeight = Math.min(Math.round(height * SHEET_FRACTION), SHEET_MAX);
    const covered = input.panelOpen ? sheetHeight : 0;
    return {
      narrow,
      // The drawer overlays everything and closes on use, so it reserves no camera area.
      sidebarWidth: Math.min(340, Math.round(width * 0.86)),
      panelWidth: width,
      sheetHeight,
      offsetLeft: 0,
      offsetRight: 0,
      offsetBottom: covered,
      padding: {top: TOPBAR_H + GAP_NARROW * 2, right: 0, bottom: covered, left: 0},
    };
  }
  const sidebarWidth = clamp(Math.round(width * 0.3), 264, 320);
  const panelWidth = clamp(Math.round(width * 0.38), 304, 400);
  let left = input.sidebarOpen ? sidebarWidth + GAP * 2 : 0;
  let right = input.panelOpen ? panelWidth + GAP * 2 : 0;
  // On a small window both panels together would leave no globe to aim at; shrink the
  // reserved area proportionally rather than ask the camera for an impossible target.
  const budget = Math.max(0, width - MIN_FREE_WIDTH);
  if (left + right > budget) {
    const scale = budget / (left + right);
    left = Math.round(left * scale);
    right = Math.round(right * scale);
  }
  return {
    narrow,
    sidebarWidth,
    panelWidth,
    sheetHeight: 0,
    offsetLeft: input.sidebarOpen ? sidebarWidth + GAP : 0,
    offsetRight: input.panelOpen ? panelWidth + GAP : 0,
    offsetBottom: 0,
    padding: {top: 0, right, bottom: 0, left},
  };
}

// ------------------------------------------------------------ viewport hook

let snapshot: Viewport = readViewport();

function refresh(): boolean {
  const next = readViewport();
  if (next.width === snapshot.width && next.height === snapshot.height) return false;
  snapshot = next;
  return true;
}

function subscribe(listener: () => void): () => void {
  const onResize = () => {
    if (refresh()) listener();
  };
  window.addEventListener('resize', onResize);
  // Catch a resize that happened while nobody was subscribed.
  if (refresh()) listener();
  return () => window.removeEventListener('resize', onResize);
}

const getSnapshot = (): Viewport => snapshot;

/** Viewport size; re-renders on resize only. */
export function useViewport(): Viewport {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

// ------------------------------------------------------------ camera helper

/**
 * Whether the view really changed between two camera states.
 *
 * The engine reports the camera one animation frame late, so the report for
 * the END of a move can arrive just after something was anchored to the screen
 * (a tooltip, a popover). Comparing states tells "still the same view" from
 * "the anchor has moved away".
 */
export function cameraMoved(a: CameraState, b: CameraState): boolean {
  return (
    Math.abs(a.center[0] - b.center[0]) > 1e-7 ||
    Math.abs(a.center[1] - b.center[1]) > 1e-7 ||
    Math.abs(a.zoom - b.zoom) > 1e-5 ||
    Math.abs(a.bearing - b.bearing) > 1e-4 ||
    Math.abs(a.pitch - b.pitch) > 1e-4
  );
}
