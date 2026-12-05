import {
  LngLat,
  Map as MlMap,
  setWorkerUrl,
  type GeoJSONSource,
  type LayerSpecification,
  type MapGeoJSONFeature,
  type MapMouseEvent,
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import type * as GeoJSON from 'geojson';
import {isValidPosition, toFeatureCollection, type Project} from '../data/project';
import manifestJson from './base-manifest.json';
import {
  boundsOf,
  distanceKm,
  fitZoom,
  fitZoomForPoints,
  flyDurationMs,
  isFacingCamera,
  meanDirection,
  pinchRatioToWheelDelta,
  zoomForDiameter,
} from './camera';
import {buildDeferred, buildStyle, FIRST_PROJECT_LAYER, HIRES_MIN_ZOOM, SHELL_MAX_ZOOM, type BaseManifest} from './style';
import {STATUS_COLORS, TOKENS, type ThemeName} from './theme';

// MapLibre 6 resolves its worker relative to its own module URL, which breaks
// once a bundler hashes the files; hand it the real URL.
setWorkerUrl(workerUrl);

const SRC = 'projects';
const SRC_SELECTED = 'project-selected';
const L_CLUSTER = FIRST_PROJECT_LAYER;
const L_CLUSTER_COUNT = 'project-cluster-count';
const L_POINT = 'project-point';
const L_SEL_HALO = 'project-selected-halo';
const L_SEL_RING = 'project-selected-ring';

/** Pick radius in CSS px: a finger needs a much bigger target than a cursor. */
const PICK_RADIUS = {mouse: 6, touch: 16};
/** The planet never gets smaller than this fraction of the shorter viewport side. */
const MIN_PLANET_FRACTION = 0.42;
/** Planet size at the home view, as a fraction of the shorter viewport side. */
const HOME_PLANET_FRACTION = 0.8;
/** Zoom a project is shown at when flown to. */
const PROJECT_ZOOM = 6;
/** Margin kept around a framed set of projects, and around a selected project, in CSS px. */
const FIT_MARGIN = 72;
const KEEP_VISIBLE_MARGIN = 32;
/** Duration of the ease that follows a panel opening or closing. */
const PADDING_EASE_MS = 350;

export interface CameraState {
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
}

export interface Padding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface GlobeEvents {
  /** Selection changed (by click on the globe or by `select()`). */
  select: {project: Project | null; via: 'globe' | 'api'};
  /** Pointer is over a project (null when it leaves). `point` is in CSS px relative to the globe container. */
  hover: {project: Project; point: [number, number]} | null;
  /** A cluster that cannot be expanded any further was clicked: these projects share (nearly) the same place. */
  cluster: {projects: Project[]; total: number; point: [number, number]; center: [number, number]};
  /** Camera moved. Emitted at most once per animation frame. */
  camera: CameraState;
  /** Fired once after the first complete render. */
  ready: undefined;
  /** The globe could not start (base data or style failed to load, or the GL context was lost before the first frame). */
  error: {message: string};
}

type Listener<T> = (payload: T) => void;

export interface GlobeOptions {
  container: HTMLElement;
  theme?: ThemeName;
  /** Initial view centre, [lng, lat]. */
  home?: [number, number];
}

/**
 * The globe. A thin, framework-free facade over MapLibre GL JS in globe
 * projection: the UI only ever talks to this class, never to MapLibre.
 *
 * Projects are drawn by GPU layers from one clustered source (never DOM
 * markers), so 10 or 100 000 projects cost about the same per frame.
 */
export class GlobeEngine {
  readonly map: MlMap;
  /** Resolves when the style is loaded and project layers exist. */
  readonly ready: Promise<void>;

  private projects: readonly Project[] = [];
  private indexById = new Map<string, number>();
  private visible: ((p: Project) => boolean) | null = null;
  private selectedIndex: number | null = null;
  /** Hovered project, and the id of the rendered feature that carries its hover state. */
  private hoverIndex: number | null = null;
  private hoverFeatureId: number | string | null = null;
  private padding: Padding = {top: 0, right: 0, bottom: 0, left: 0};
  private homeCenter: [number, number];
  private listeners = new Map<keyof GlobeEvents, Set<Listener<never>>>();
  /** The style is in: project layers exist and the camera may be driven. */
  private loaded = false;
  /** The first complete frame has been drawn; before that an error means there is no globe. */
  private booted = false;
  private destroyed = false;
  private pendingPointer: {x: number; y: number} | null = null;
  private hoverFrame = 0;
  private cameraFrame = 0;
  private dataVersion = 0;
  private disposers: (() => void)[] = [];
  /** True while the camera move in progress is `settle` itself, so its `moveend` does not settle again. */
  private settling = false;
  private pristine = true;
  /** Pointer type of the last press on the globe: a finger gets a larger pick radius than a cursor. */
  private lastPointerType = '';
  /** Where a `zoomBy` ease is heading, while it runs. */
  private zoomTarget: number | null = null;
  private theme: ThemeName;

  constructor(options: GlobeOptions) {
    const {container} = options;
    this.homeCenter = options.home ?? [104, 30];
    this.theme = options.theme ?? 'dark';
    const rect = container.getBoundingClientRect();
    const width = rect.width || 1280;
    const height = rect.height || 800;
    const homeZoom = fitZoom(width, height, this.homeCenter[1], HOME_PLANET_FRACTION);

    this.map = new MlMap({
      container,
      style: buildStyle(manifestJson as BaseManifest, import.meta.env.BASE_URL + 'base/'),
      center: this.homeCenter,
      zoom: homeZoom,
      // Keeps the planet from shrinking to a dot. On a globe MapLibre applies this limit
      // latitude-corrected, so it is a constant planet SIZE, not a constant zoom number.
      minZoom: zoomForDiameter(Math.min(width, height) * MIN_PLANET_FRACTION, 0, height),
      maxZoom: SHELL_MAX_ZOOM,
      maxPitch: 55,
      renderWorldCopies: false,
      fadeDuration: 120,
      attributionControl: false,
      maplibreLogo: false,
      // Retina is plenty; above 2x the fill-rate cost buys nothing visible.
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
      canvasContextAttributes: {antialias: true, powerPreference: 'high-performance'},
      globalState: {theme: this.theme},
    });

    const map = this.map;
    map.keyboard.enable();
    // Two-finger twist on touch screens fights with pinch-zoom on a globe; keep pinch only.
    map.touchZoomRotate.disableRotation();

    // Projects go in as soon as the (inline) style is parsed; they do not wait for basemap files.
    this.ready = new Promise(resolve => {
      map.once('style.load', () => {
        if (this.destroyed) return;
        this.installProjectLayers();
        this.loaded = true;
        map.setGlobalStateProperty('theme', this.theme);
        this.settle(false);
        this.pushData();
        this.pushSelection();
        resolve();
        map.once('idle', () => {
          if (this.destroyed) return;
          this.booted = true;
          this.emit('ready', undefined);
          this.installDeferredBasemap();
        });
      });
    });

    map.on('move', () => {
      if (this.cameraFrame) return;
      this.cameraFrame = requestAnimationFrame(() => {
        this.cameraFrame = 0;
        if (!this.destroyed) this.emit('camera', this.getCamera());
      });
    });
    map.on('moveend', () => {
      this.zoomTarget = null;
      if (this.destroyed) return;
      if (this.settling) {
        this.settling = false;
        return;
      }
      // A padding change that arrived mid-move (or whose own ease was cut short by a gesture) is
      // applied once the camera is at rest; while a gesture still holds it, its own end comes later.
      if (!this.map.isMoving()) this.settle(true);
    });
    // Before the first frame a failure means the globe will never appear (base data missing,
    // style rejected); afterwards MapLibre's errors are recoverable noise and are only logged.
    map.on('error', e => {
      if (this.destroyed) return;
      console.error('[earth] map error', e.error ?? e);
      if (!this.booted) this.emit('error', {message: e.error?.message ?? '地球加载失败'});
    });
    map.getCanvas().addEventListener('webglcontextlost', this.onContextLost);
    this.disposers.push(() => map.getCanvas().removeEventListener('webglcontextlost', this.onContextLost));
    map.on('mousemove', e => this.queueHover(e.point.x, e.point.y));
    map.on('mouseout', () => this.clearHover());
    map.on('movestart', e => {
      // Only a gesture counts as leaving home here; API moves mark it themselves, and the moves
      // MapLibre fires for a resize or a padding change must not.
      if ((e as {originalEvent?: unknown}).originalEvent) this.pristine = false;
      this.clearHover();
    });
    map.on('resize', () => {
      const canvas = map.getCanvas();
      const floor = zoomForDiameter(
        Math.min(canvas.clientWidth, canvas.clientHeight) * MIN_PLANET_FRACTION,
        0,
        canvas.clientHeight,
      );
      if (Number.isFinite(floor) && floor < map.getMaxZoom()) map.setMinZoom(floor);
      if (this.pristine) this.settle(false);
    });
    map.on('click', e => void this.handleClick(e));
    const onPress = (event: PointerEvent) => {
      this.lastPointerType = event.pointerType;
    };
    const onTouch = () => {
      this.lastPointerType = 'touch';
    };
    container.addEventListener('pointerdown', onPress, {capture: true, passive: true});
    container.addEventListener('touchstart', onTouch, {capture: true, passive: true});
    this.disposers.push(() => {
      container.removeEventListener('pointerdown', onPress, {capture: true});
      container.removeEventListener('touchstart', onTouch, {capture: true});
    });
    this.installSafariPinch(container);
    this.watchPixelRatio();
  }

  /**
   * City labels and the 1:10m tier are not needed for the first view, so they are added once it
   * is on screen. The 1:50m layers keep drawing at every zoom until the 1:10m data has arrived;
   * only then do they hand over at `HIRES_MIN_ZOOM`.
   */
  private installDeferredBasemap(): void {
    const map = this.map;
    const deferred = buildDeferred(manifestJson as BaseManifest, import.meta.env.BASE_URL + 'base/');
    for (const [id, source] of Object.entries(deferred.sources)) map.addSource(id, source);
    for (const {layer, before} of deferred.layers) map.addLayer(layer, before);
    if (deferred.hiSources.length === 0) return;
    const handOver = () => {
      if (this.destroyed || !deferred.hiSources.every(id => map.isSourceLoaded(id))) return;
      map.off('sourcedata', handOver);
      map.off('idle', handOver);
      for (const id of deferred.loLayers) map.setLayerZoomRange(id, 0, HIRES_MIN_ZOOM);
    };
    // `idle` as well: the last `sourcedata` of a source can arrive just before it reports loaded
    map.on('sourcedata', handOver);
    map.on('idle', handOver);
    this.disposers.push(() => {
      map.off('sourcedata', handOver);
      map.off('idle', handOver);
    });
  }

  /** Follow the display: a window dragged to another screen, or page zoom, changes the pixel ratio. */
  private watchPixelRatio(): void {
    if (typeof window.matchMedia !== 'function') return;
    let query: MediaQueryList | null = null;
    const onChange = () => {
      if (this.destroyed) return;
      this.map.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      arm();
    };
    const arm = () => {
      query?.removeEventListener('change', onChange);
      query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      query.addEventListener('change', onChange);
    };
    arm();
    this.disposers.push(() => query?.removeEventListener('change', onChange));
  }

  /**
   * Safari (and WKWebView app wrappers) reports a trackpad pinch through its
   * own gesture events rather than ctrl+wheel, and MapLibre does not listen to
   * them: without this the pinch would zoom the page, or do nothing.
   *
   * The pinch is replayed as the ctrl+wheel events every other browser sends,
   * so MapLibre's own zoom handler does the work and the point under the
   * fingers stays put (MapLibre cannot ease "around" a point on a globe itself).
   */
  private installSafariPinch(container: HTMLElement): void {
    if (!('GestureEvent' in window)) return;
    type SafariGestureEvent = Event & {scale: number; clientX: number; clientY: number};
    let lastScale = 1;
    const onStart = (event: Event) => {
      event.preventDefault();
      lastScale = 1;
    };
    const onChange = (event: Event) => {
      event.preventDefault();
      const e = event as SafariGestureEvent;
      if (!(e.scale > 0)) return;
      const ratio = e.scale / lastScale;
      lastScale = e.scale;
      if (ratio === 1) return;
      // MapLibre treats a wheel event with |delta| < 4 px as a trackpad (smooth, un-eased) and
      // anything larger as a possible mouse wheel, so the delta goes out in small equal slices.
      const total = pinchRatioToWheelDelta(ratio);
      const slices = Math.max(1, Math.ceil(Math.abs(total) / 3.9));
      const canvas = this.map.getCanvas();
      for (let i = 0; i < slices; i++) {
        canvas.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: total / slices,
            deltaMode: WheelEvent.DOM_DELTA_PIXEL,
            ctrlKey: true,
            clientX: e.clientX,
            clientY: e.clientY,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    };
    const onEnd = (event: Event) => event.preventDefault();
    container.addEventListener('gesturestart', onStart);
    container.addEventListener('gesturechange', onChange);
    container.addEventListener('gestureend', onEnd);
    this.disposers.push(() => {
      container.removeEventListener('gesturestart', onStart);
      container.removeEventListener('gesturechange', onChange);
      container.removeEventListener('gestureend', onEnd);
    });
  }

  private onContextLost = (): void => {
    // MapLibre restores the context by itself when the browser hands it back; if it never
    // does (GPU process gone), the UI at least knows why the globe is blank.
    console.error('[earth] WebGL context lost');
    if (!this.booted) this.emit('error', {message: '图形上下文丢失'});
  };

  // ---------------------------------------------------------------- events

  on<K extends keyof GlobeEvents>(type: K, listener: Listener<GlobeEvents[K]>): () => void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    const entry = listener as Listener<never>;
    set.add(entry);
    return () => {
      set.delete(entry);
    };
  }

  private emit<K extends keyof GlobeEvents>(type: K, payload: GlobeEvents[K]): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of [...set]) (listener as Listener<GlobeEvents[K]>)(payload);
  }

  // ------------------------------------------------------------------ data

  /** Replace the whole project set. Selection is kept if the selected id still exists. */
  setProjects(projects: readonly Project[]): void {
    const selectedId = this.selectedIndex !== null ? this.projects[this.selectedIndex]?.id : undefined;
    this.clearHover();
    this.projects = projects;
    this.indexById = new Map();
    for (let i = 0; i < projects.length; i++) this.indexById.set(projects[i].id, i);
    this.selectedIndex = selectedId !== undefined ? (this.indexById.get(selectedId) ?? null) : null;
    this.pushData();
    this.pushSelection();
    if (selectedId !== undefined && this.selectedIndex === null) this.emit('select', {project: null, via: 'api'});
  }

  /**
   * Show only the projects matching `predicate` (null = show all).
   * Cluster counts follow the filter, because the clustered source is rebuilt from the subset.
   */
  setVisible(predicate: ((p: Project) => boolean) | null): void {
    this.visible = predicate;
    this.clearHover();
    this.pushData();
  }

  getProject(id: string): Project | undefined {
    const i = this.indexById.get(id);
    return i === undefined ? undefined : this.projects[i];
  }

  private pushData(): void {
    if (!this.loaded) return;
    const source = this.map.getSource<GeoJSONSource>(SRC);
    if (!source) return;
    this.dataVersion++;
    // Feature state is keyed by feature id (= array index); a new array means stale state.
    this.hoverFeatureId = null;
    this.map.removeFeatureState({source: SRC});
    source.setData(toFeatureCollection(this.projects, this.visible ?? undefined));
  }

  // ------------------------------------------------------------- selection

  /** Select a project (or clear with null). Does not move the camera; see `flyToProject`. */
  select(id: string | null): void {
    this.applySelection(id === null ? null : (this.indexById.get(id) ?? null), 'api');
  }

  getSelected(): Project | null {
    return this.selectedIndex === null ? null : (this.projects[this.selectedIndex] ?? null);
  }

  private applySelection(index: number | null, via: 'globe' | 'api'): void {
    if (index === this.selectedIndex) return;
    this.selectedIndex = index;
    this.pushSelection();
    this.emit('select', {project: this.getSelected(), via});
  }

  private pushSelection(): void {
    if (!this.loaded) return;
    const source = this.map.getSource<GeoJSONSource>(SRC_SELECTED);
    if (!source) return;
    const p = this.getSelected();
    // a project without a usable position can be selected (it is in the list) but has no ring
    const features: GeoJSON.Feature<GeoJSON.Point>[] =
      p && isValidPosition(p.position)
      ? [{type: 'Feature', geometry: {type: 'Point', coordinates: p.position}, properties: {status: p.status}}]
      : [];
    source.setData({type: 'FeatureCollection', features});
  }

  // ---------------------------------------------------------------- camera

  getCamera(): CameraState {
    const c = this.map.getCenter();
    return {center: [c.lng, c.lat], zoom: this.map.getZoom(), bearing: this.map.getBearing(), pitch: this.map.getPitch()};
  }

  /**
   * Reserve screen area covered by UI (e.g. a detail panel) so that camera
   * targets land in the part of the globe that is actually visible.
   */
  setPadding(padding: Partial<Padding>, animate = true): void {
    const next = {...this.padding, ...padding};
    if (samePadding(next, this.padding)) return;
    this.padding = next;
    if (!this.loaded) return; // applied once the style is in
    // While the camera is moving, only record it: applying it would cut a running flight short.
    // Every camera call passes `this.padding`, and `moveend` settles whatever is left.
    if (this.map.isMoving()) return;
    this.settle(animate);
  }

  /**
   * Bring the map in line with `this.padding`.
   *
   * - At the home view the planet is refitted to the free area, so it never sits half under a panel.
   * - Elsewhere only the padding changes, which slides the view; if that would push the selected
   *   project under a panel (it was clicked on the globe and its panel is now opening on top of
   *   it), the view centres on the project instead.
   */
  private settle(animate: boolean): void {
    if (!this.loaded || this.destroyed) return;
    const map = this.map;
    const padding = this.padding;
    const now = this.mapPadding();
    let target: {center?: [number, number]; zoom?: number; padding: Padding};
    if (this.pristine) {
      const zoom = this.homeZoom();
      const c = map.getCenter();
      const atHome =
        Math.abs(map.getZoom() - zoom) < 1e-3 &&
        Math.abs(c.lng - this.homeCenter[0]) < 1e-6 &&
        Math.abs(c.lat - this.homeCenter[1]) < 1e-6;
      if (atHome && samePadding(now, padding)) return;
      target = {center: this.homeCenter, zoom, padding};
    } else {
      if (samePadding(now, padding)) return;
      target = {padding};
      const selected = this.getSelected();
      if (selected && isValidPosition(selected.position) && this.isOnScreen(selected.position)) {
        const canvas = map.getCanvas();
        const at = map.project(selected.position);
        // a padding change moves the whole view by half the difference between opposite sides
        const x = at.x + (padding.left - now.left - (padding.right - now.right)) / 2;
        const y = at.y + (padding.top - now.top - (padding.bottom - now.bottom)) / 2;
        const m = KEEP_VISIBLE_MARGIN;
        const covered =
          x < padding.left + m ||
          x > canvas.clientWidth - padding.right - m ||
          y < padding.top + m ||
          y > canvas.clientHeight - padding.bottom - m;
        if (covered) target.center = selected.position;
      }
    }
    this.settling = true;
    if (animate) map.easeTo({...target, duration: PADDING_EASE_MS});
    else map.jumpTo(target);
    // a move that changed nothing fires no `moveend`
    if (!map.isMoving()) this.settling = false;
  }

  /** The padding the map currently has (which trails `this.padding` while a move is pending). */
  private mapPadding(): Padding {
    const p = this.map.getPadding();
    return {top: p.top ?? 0, right: p.right ?? 0, bottom: p.bottom ?? 0, left: p.left ?? 0};
  }

  /** Is this place on the near side of the globe and inside the canvas right now? */
  private isOnScreen(position: [number, number]): boolean {
    const map = this.map;
    const canvas = map.getCanvas();
    const c = map.getCenter();
    if (!isFacingCamera([c.lng, c.lat], position, map.getZoom(), canvas.clientHeight)) return false;
    const at = map.project(position);
    return at.x >= 0 && at.y >= 0 && at.x <= canvas.clientWidth && at.y <= canvas.clientHeight;
  }

  /** Back to the whole-planet view. */
  home(): void {
    this.flyTo(this.homeCenter, this.homeZoom());
    this.pristine = true;
  }

  /** Zoom at which the whole planet fits the area not covered by UI, for a view centred at `lat`. */
  private homeZoom(lat: number = this.homeCenter[1]): number {
    const canvas = this.map.getCanvas();
    const zoom = fitZoom(
      Math.max(200, canvas.clientWidth - this.padding.left - this.padding.right),
      Math.max(200, canvas.clientHeight - this.padding.top - this.padding.bottom),
      lat,
      HOME_PLANET_FRACTION,
      canvas.clientHeight,
    );
    return Math.max(zoom, this.floorZoom(lat));
  }

  /** Lowest zoom the planet-size floor allows for a view centred at `lat`. */
  private floorZoom(lat: number): number {
    const canvas = this.map.getCanvas();
    return zoomForDiameter(
      Math.min(canvas.clientWidth, canvas.clientHeight) * MIN_PLANET_FRACTION,
      lat,
      canvas.clientHeight,
    );
  }

  zoomBy(delta: number): void {
    this.pristine = false;
    // Steps accumulate: a second press while the first is still easing continues from where
    // that one was heading, not from the half-way zoom the camera happens to be at. The target
    // is clamped, or presses against a limit would pile up and the opposite key would seem dead.
    const base = this.zoomTarget ?? this.map.getZoom();
    const floor = this.floorZoom(this.map.getCenter().lat);
    const target = Math.max(floor, Math.min(this.map.getMaxZoom(), base + delta));
    this.map.easeTo({zoom: target, duration: 260});
    // set after easeTo: starting it ends the previous ease, whose `moveend` clears the target
    this.zoomTarget = target;
  }

  /** North up, no tilt. */
  resetOrientation(): void {
    this.map.easeTo({bearing: 0, pitch: 0, duration: 400});
  }

  /**
   * Fly to a project and select it.
   *
   * `padding` is the UI padding that will apply once the selection has opened its panel: the
   * flight then lands the project in the area that stays visible, without a separate padding move.
   */
  flyToProject(id: string, options: {zoom?: number; select?: boolean; padding?: Partial<Padding>} = {}): void {
    const p = this.getProject(id);
    if (!p) return;
    if (options.padding) this.padding = {...this.padding, ...options.padding};
    if (options.select !== false) this.applySelection(this.indexById.get(id) ?? null, 'api');
    // A project without a usable position is selectable (its details still open) but has nowhere to fly to.
    if (!isValidPosition(p.position)) {
      if (options.padding && this.loaded && !this.map.isMoving()) this.settle(true);
      return;
    }
    const zoom = Math.min(this.map.getMaxZoom(), options.zoom ?? Math.max(this.map.getZoom(), PROJECT_ZOOM));
    this.flyTo(p.position, zoom);
  }

  /** Frame a set of projects (a search result, a country, a filter…). */
  fitProjects(ids: readonly string[]): void {
    const points: [number, number][] = [];
    for (const id of ids) {
      const p = this.getProject(id);
      if (p && isValidPosition(p.position)) points.push(p.position);
    }
    const box = boundsOf(points);
    if (!box) return;
    if (points.length === 1 || (box.spanLng < 0.02 && box.north - box.south < 0.02)) {
      this.flyTo(points[0], Math.min(this.map.getMaxZoom(), PROJECT_ZOOM));
      return;
    }
    const canvas = this.map.getCanvas();
    const freeWidth = canvas.clientWidth - this.padding.left - this.padding.right;
    const freeHeight = canvas.clientHeight - this.padding.top - this.padding.bottom;
    const margin = Math.min(FIT_MARGIN, 0.2 * Math.min(freeWidth, freeHeight));
    const lng = box.west + box.spanLng / 2;
    const center: [number, number] = [lng > 180 ? lng - 360 : lng, (box.south + box.north) / 2];
    const zoom = fitZoomForPoints(
      center,
      points,
      freeWidth / 2 - margin,
      freeHeight / 2 - margin,
      canvas.clientHeight,
      this.homeZoom(center[1]),
      Math.min(this.map.getMaxZoom(), PROJECT_ZOOM + 1),
    );
    // A set that does not fit the free area even at the whole-planet zoom (more than the visible
    // side of the globe) cannot be framed: show the whole planet, turned so its bulk faces the viewer.
    if (zoom === null) {
      this.showWholePlanetFacing(points);
      return;
    }
    this.flyTo(center, zoom);
  }

  private showWholePlanetFacing(points: readonly [number, number][]): void {
    const facing = meanDirection(points);
    // points spread evenly round the planet have no "front": the home view is as good as any
    if (!facing) {
      this.home();
      return;
    }
    // not too far north or south: looking down on a pole is a disorienting way to see "everything"
    const center: [number, number] = [facing[0], Math.max(-40, Math.min(40, facing[1]))];
    this.flyTo(center, this.homeZoom(center[1]));
  }

  flyTo(center: [number, number], zoom: number): void {
    this.pristine = false;
    const map = this.map;
    const here = map.getCenter();
    const dist = distanceKm([here.lng, here.lat], center);
    const dz = zoom - map.getZoom();
    const duration = flyDurationMs(dist, dz);
    if (dist < 400) {
      // Already there? Judge it on screen, not on the ground: 30 km is nothing at world scale
      // and several screens at city scale.
      const at = map.project(center);
      const c = map.project(here);
      const there =
        Math.hypot(at.x - c.x, at.y - c.y) < 4 &&
        Math.abs(dz) < 0.05 &&
        map.getBearing() === 0 &&
        map.getPitch() === 0 &&
        samePadding(this.mapPadding(), this.padding);
      if (there) return;
      // A short hop needs no zoom-out arc.
      map.easeTo({center, zoom, bearing: 0, pitch: 0, padding: this.padding, duration});
      return;
    }
    map.flyTo({
      center: new LngLat(center[0], center[1]),
      zoom,
      bearing: 0,
      pitch: 0,
      padding: this.padding,
      curve: 1.2,
      // never zoom out further than the whole-planet view on the way
      minZoom: Math.min(map.getZoom(), zoom, this.wholePlanetZoom(center[1])),
      duration,
    });
  }

  private wholePlanetZoom(lat: number): number {
    const canvas = this.map.getCanvas();
    return fitZoom(canvas.clientWidth, canvas.clientHeight, lat, HOME_PLANET_FRACTION * 0.85);
  }

  // ----------------------------------------------------------------- theme

  setTheme(theme: ThemeName): void {
    this.theme = theme;
    // MapLibre throws if global state is touched before the style has loaded; `load` applies it then.
    if (this.loaded) this.map.setGlobalStateProperty('theme', theme);
  }

  // --------------------------------------------------------------- picking

  private queueHover(x: number, y: number): void {
    this.pendingPointer = {x, y};
    if (this.hoverFrame) return;
    this.hoverFrame = requestAnimationFrame(() => {
      this.hoverFrame = 0;
      const p = this.pendingPointer;
      this.pendingPointer = null;
      // Never pick while the camera is moving: it costs frame time exactly when smoothness matters.
      if (!p || this.destroyed || !this.loaded || this.map.isMoving()) return;
      const hit = this.pick(p.x, p.y, PICK_RADIUS.mouse);
      const canvas = this.map.getCanvas();
      if (hit && hit.kind === 'point') {
        this.setHover(hit.index, hit.featureId);
        canvas.style.cursor = 'pointer';
        const project = this.projects[hit.index];
        const at = this.map.project(project.position);
        this.emit('hover', {project, point: [at.x, at.y]});
      } else {
        const had = this.hoverIndex !== null;
        this.setHover(null, null);
        canvas.style.cursor = hit ? 'pointer' : '';
        if (had) this.emit('hover', null);
      }
    });
  }

  private clearHover(): void {
    this.pendingPointer = null;
    if (this.hoverIndex === null) return;
    this.setHover(null, null);
    this.map.getCanvas().style.cursor = '';
    this.emit('hover', null);
  }

  private setHover(index: number | null, featureId: number | string | null): void {
    if (index === this.hoverIndex && featureId === this.hoverFeatureId) return;
    if (this.hoverFeatureId !== null) this.map.setFeatureState({source: SRC, id: this.hoverFeatureId}, {hover: false});
    this.hoverIndex = index;
    this.hoverFeatureId = featureId;
    if (featureId !== null) this.map.setFeatureState({source: SRC, id: featureId}, {hover: true});
  }

  /** Nearest project or cluster within `radius` px of a screen point; projects win ties. */
  private pick(
    x: number,
    y: number,
    radius: number,
  ): {kind: 'point'; index: number; featureId: number | string} | {kind: 'cluster'; feature: MapGeoJSONFeature} | null {
    if (!this.map.getLayer(L_POINT)) return null;
    const features = this.map.queryRenderedFeatures(
      [
        [x - radius, y - radius],
        [x + radius, y + radius],
      ],
      {layers: [L_POINT, L_CLUSTER]},
    );
    let best: MapGeoJSONFeature | null = null;
    let bestScore = Infinity;
    for (const f of features) {
      if (f.geometry.type !== 'Point') continue;
      const at = this.map.project(f.geometry.coordinates as [number, number]);
      const isCluster = f.properties.cluster === true;
      // a cluster bubble is big, so only its own disc counts; a project dot gets the full pick radius
      const score = Math.hypot(at.x - x, at.y - y) + (isCluster ? radius : 0);
      if (score < bestScore) {
        bestScore = score;
        best = f;
      }
    }
    if (!best) return null;
    if (best.properties.cluster === true) return {kind: 'cluster', feature: best};
    // Resolve through the project id, not the feature id: feature ids are array indices, and
    // the tiles on screen may still be those of the previous array for a moment after an update.
    const index = this.indexById.get(String(best.properties.pid));
    return index === undefined || best.id === undefined ? null : {kind: 'point', index, featureId: best.id};
  }

  private async handleClick(e: MapMouseEvent): Promise<void> {
    if (!this.loaded) return;
    // Not every engine's `click` carries a pointer type (WebKit's was a plain MouseEvent for
    // years), so the type of the press that led to it is remembered instead.
    const original = e.originalEvent as MouseEvent & {pointerType?: string};
    const type = original.pointerType || this.lastPointerType;
    const coarse =
      type === 'touch' ||
      type === 'pen' ||
      (type === '' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
    const hit = this.pick(e.point.x, e.point.y, coarse ? PICK_RADIUS.touch : PICK_RADIUS.mouse);
    if (!hit) {
      this.applySelection(null, 'globe');
      return;
    }
    if (hit.kind === 'point') {
      this.applySelection(hit.index, 'globe');
      return;
    }
    const source = this.map.getSource<GeoJSONSource>(SRC);
    if (!source) return;
    const {feature} = hit;
    const clusterId = feature.properties.cluster_id as number;
    const total = feature.properties.point_count as number;
    const center = (feature.geometry as GeoJSON.Point).coordinates as [number, number];
    const version = this.dataVersion;
    try {
      const expansion = await source.getClusterExpansionZoom(clusterId);
      if (version !== this.dataVersion || this.destroyed) return;
      const maxZoom = this.map.getMaxZoom();
      if (expansion <= maxZoom && this.map.getZoom() < maxZoom - 0.05) {
        this.pristine = false;
        this.map.easeTo({
          center,
          zoom: Math.min(maxZoom, Math.max(expansion + 0.4, this.map.getZoom() + 1)),
          padding: this.padding,
          duration: 600,
        });
        return;
      }
      // These projects sit on (nearly) the same spot and cannot be pulled apart by zooming: list them.
      const leaves = await source.getClusterLeaves(clusterId, 500, 0);
      if (version !== this.dataVersion || this.destroyed) return;
      const projects: Project[] = [];
      for (const leaf of leaves) {
        const p = this.getProject(String(leaf.properties?.pid));
        if (p) projects.push(p);
      }
      const at = this.map.project(center);
      this.emit('cluster', {projects, total, point: [at.x, at.y], center});
    } catch {
      // the cluster id went stale because the data changed mid-click; nothing to do
    }
  }

  // ---------------------------------------------------------------- layers

  private installProjectLayers(): void {
    const map = this.map;
    const themed = (key: keyof (typeof TOKENS)['dark']) =>
      ['case', ['==', ['global-state', 'theme'], 'light'], TOKENS.light[key], TOKENS.dark[key]] as const;
    const statusColor = [
      'match',
      ['get', 'status'],
      'active',
      STATUS_COLORS.active,
      'planning',
      STATUS_COLORS.planning,
      'paused',
      STATUS_COLORS.paused,
      'risk',
      STATUS_COLORS.risk,
      STATUS_COLORS.done,
    ] as const;

    const markerRadius = (base: number) =>
      ['+', base, ['*', 3, ['get', 'w']], ['case', ['boolean', ['feature-state', 'hover'], false], 2, 0]] as never;

    map.addSource(SRC, {
      type: 'geojson',
      data: {type: 'FeatureCollection', features: []},
      cluster: true,
      clusterRadius: 34,
      // cluster at every zoom the shell can reach (its max zoom is 10.5); what still overlaps
      // there is listed on click. Deeper levels would only cost index-build time.
      clusterMaxZoom: 10,
      clusterMinPoints: 2,
      clusterProperties: {
        risk: ['+', ['case', ['==', ['get', 'status'], 'risk'], 1, 0]],
      },
      maxzoom: 11,
    });
    map.addSource(SRC_SELECTED, {type: 'geojson', data: {type: 'FeatureCollection', features: []}});

    const layers: LayerSpecification[] = [
      {
        id: L_CLUSTER,
        type: 'circle',
        source: SRC,
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': themed('cluster') as never,
          'circle-opacity': 0.2,
          // a cluster turns red only when a real share of it is at risk; one troubled project in a
          // hundred must not paint a whole region red
          'circle-stroke-color': [
            'case',
            ['>=', ['/', ['get', 'risk'], ['get', 'point_count']], 0.3],
            STATUS_COLORS.risk,
            themed('cluster'),
          ] as never,
          'circle-stroke-width': 1.4,
          'circle-stroke-opacity': 0.95,
          'circle-radius': ['interpolate', ['linear'], ['get', 'point_count'], 2, 11, 20, 15, 200, 21, 2000, 28, 20000, 36],
        },
      },
      {
        id: L_CLUSTER_COUNT,
        type: 'symbol',
        source: SRC,
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-font': ['system-ui'],
          'text-size': 11.5,
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: {'text-color': themed('clusterText') as never},
      },
      {
        id: L_POINT,
        type: 'circle',
        source: SRC,
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-color': statusColor as never,
          // `zoom` may only be the input of a top-level interpolate, so the
          // per-feature part (weight, hover) is repeated inside each stop.
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 0, markerRadius(3.6), 4, markerRadius(4.6), 8, markerRadius(6)],
          'circle-stroke-color': themed('markerStroke') as never,
          'circle-stroke-width': 1.5,
        },
      },
      {
        id: L_SEL_HALO,
        type: 'circle',
        source: SRC_SELECTED,
        paint: {
          'circle-color': statusColor as never,
          'circle-opacity': 0.22,
          'circle-radius': 22,
        },
      },
      {
        id: L_SEL_RING,
        type: 'circle',
        source: SRC_SELECTED,
        paint: {
          'circle-color': statusColor as never,
          'circle-radius': 7.5,
          'circle-stroke-color': themed('selection') as never,
          'circle-stroke-width': 2.2,
        },
      },
    ];
    for (const layer of layers) map.addLayer(layer);
  }

  // --------------------------------------------------------------- cleanup

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.hoverFrame);
    cancelAnimationFrame(this.cameraFrame);
    this.listeners.clear();
    for (const dispose of this.disposers) dispose();
    this.disposers = [];
    this.map.remove();
  }
}

function samePadding(a: Padding, b: Padding): boolean {
  return a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left;
}
