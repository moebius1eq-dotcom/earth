import type * as GeoJSON from 'geojson';
import type {
  ExpressionSpecification,
  LayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from 'maplibre-gl';
import {TOKENS, type GlobeTokens} from './theme';

/**
 * The basemap style, generated in code.
 *
 * - Everything is served from this app's own origin (public/base). No tiles,
 *   no fonts and no sprites are fetched from anywhere else, so the globe is
 *   instant and works offline.
 * - Theme is a `global-state` lookup inside each colour, so switching theme is
 *   one `map.setGlobalStateProperty('theme', …)` call: no reload, no re-tiling.
 * - There is no `glyphs` URL on purpose: MapLibre then rasterises text locally
 *   from system fonts (PingFang on macOS/iOS), which is what makes Chinese
 *   labels free.
 */

/** Zoom at which the high-detail (1:10m) shell replaces the 1:50m one. */
export const HIRES_MIN_ZOOM = 4.5;
/**
 * The 1:10m layers exist (fully transparent) from this zoom on, so their tiles are already
 * loaded when the switch happens: MapLibre fetches no tiles for a source whose layers are all
 * zoom-hidden, and an exact cut would blank the land for a moment.
 */
export const HIRES_PRELOAD_ZOOM = 3;
/**
 * Deepest zoom allowed on the local shell. The 1:10m outlines are crisp to about zoom 8.5 and
 * turn visibly low-poly beyond; the extra two levels exist so that projects a few kilometres
 * apart in one city can still be pulled apart.
 */
export const SHELL_MAX_ZOOM = 10.5;

/** First layer id of the project stack; basemap layers always stay below it. */
export const FIRST_PROJECT_LAYER = 'project-cluster';

const themed = (key: keyof GlobeTokens): ExpressionSpecification => [
  'case',
  ['==', ['global-state', 'theme'], 'light'],
  TOKENS.light[key],
  TOKENS.dark[key],
];

const PLACE_LABEL_LAYER = 'place-label';
const COUNTRY_LABEL_LAYER = 'country-label';
/**
 * Highest city rank shown per zoom (rank 0 = the world's first cities). Integer stops only:
 * `zoom` inside a filter is evaluated per tile, i.e. at whole zoom levels.
 */
// Labels per rank 0..10: 27, 41, 118, 403, 681, 528, 778, 901, 1094, 1309, 1415 (worldwide).
const CITY_RANK_BY_ZOOM: ExpressionSpecification = ['step', ['zoom'], 0, 4, 1, 5, 2, 6, 3, 7, 5, 8, 7, 9, 9, 10, 10];

const FONT = ['system-ui'];
const LABEL_NAME: ExpressionSpecification = ['coalesce', ['get', 'zh'], ['get', 'en']];

export interface BaseManifest {
  /** true when the 1:10m files (land10/coast10/borders10) exist in public/base */
  hires: boolean;
  /** true when coast.json (seam-free coastline lines) exists; else the land outline is stroked */
  coast: boolean;
}

export const DEFAULT_MANIFEST: BaseManifest = {hires: false, coast: false};

const coastWidth: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 0, 0.6, 4, 0.9, 8, 1.2];
const borderWidth: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 0, 0.35, 4, 0.8, 8, 1.1];
const borderDash: ExpressionSpecification = ['case', ['==', ['get', 'k'], 1], ['literal', [2.5, 2.5]], ['literal', [1, 0]]];

const shapeSource = (url: string, maxzoom: number, tolerance: number): SourceSpecification => ({
  type: 'geojson',
  data: url,
  maxzoom,
  tolerance,
  buffer: 8,
});

/**
 * The style the map starts with: only what the whole-planet view draws (about 0.7 MB gzip).
 * City labels and the 1:10m tier are added afterwards, see `buildDeferred`.
 */
export function buildStyle(manifest: BaseManifest = DEFAULT_MANIFEST, baseUrl = '/base/'): StyleSpecification {
  const file = (name: string) => `${baseUrl}${name}.json`;
  const shape = (name: string, maxzoom: number, tolerance: number) => shapeSource(file(name), maxzoom, tolerance);

  const layers: LayerSpecification[] = [
    {id: 'ocean', type: 'background', paint: {'background-color': themed('ocean')}},
    {id: 'land', type: 'fill', source: 'land', paint: {'fill-color': themed('land'), 'fill-antialias': true}},
    {id: 'lakes', type: 'fill', source: 'lakes', paint: {'fill-color': themed('ocean')}},
  ];
  layers.push({
    id: 'graticule',
    type: 'line',
    source: 'graticule',
    maxzoom: 6,
    paint: {
      'line-color': themed('graticule'),
      'line-opacity': ['interpolate', ['linear'], ['zoom'], 0, 0.055, 4, 0.04, 6, 0],
      'line-width': 0.6,
    },
  });
  // Places that are not sovereign states (台湾, 香港, 澳门, overseas territories…) carry `t: 1`
  // in countries.json and are lettered like regions, not like countries.
  const isPlace: ExpressionSpecification = ['==', ['coalesce', ['get', 't'], 0], 1];
  layers.push(
    {
      id: 'coast',
      type: 'line',
      source: manifest.coast ? 'coast' : 'land',
      layout: {'line-join': 'round'},
      paint: {'line-color': themed('coast'), 'line-width': coastWidth},
    },
    {
      id: 'borders',
      type: 'line',
      source: 'borders',
      layout: {'line-join': 'round'},
      paint: {'line-color': themed('border'), 'line-width': borderWidth, 'line-dasharray': borderDash},
    },
    {
      id: PLACE_LABEL_LAYER,
      type: 'symbol',
      source: 'countries',
      minzoom: 3,
      maxzoom: 8,
      filter: ['all', isPlace, ['<=', ['get', 'r'], ['step', ['zoom'], 0, 3, 4, 5, 9]]],
      layout: {
        'text-field': LABEL_NAME,
        'text-font': FONT,
        'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10.5, 8, 13],
        'symbol-sort-key': ['get', 'r'],
        'text-padding': 6,
        'text-max-width': 8,
      },
      paint: {
        'text-color': themed('labelMinor'),
        'text-halo-color': themed('labelHalo'),
        'text-halo-width': 1.2,
      },
    },
    {
      id: COUNTRY_LABEL_LAYER,
      type: 'symbol',
      source: 'countries',
      minzoom: 0.4,
      maxzoom: 7,
      // NOTE: `zoom` inside a filter is evaluated per tile, i.e. at whole zoom levels only, so
      // the stops are integers. Rank 1 = the 16 largest countries, rank 2 adds about 20 more.
      filter: ['all', ['!', isPlace], ['<=', ['get', 'r'], ['step', ['zoom'], 1, 1, 2, 3, 3, 4, 4, 5, 9]]],
      layout: {
        'text-field': LABEL_NAME,
        'text-font': FONT,
        'text-size': ['interpolate', ['linear'], ['zoom'], 1, 10.5, 2, 11, 6, 15],
        'text-letter-spacing': 0.08,
        'symbol-sort-key': ['get', 'r'],
        'text-padding': 10,
        'text-max-width': 7,
      },
      paint: {
        'text-color': themed('label'),
        'text-halo-color': themed('labelHalo'),
        'text-halo-width': 1.4,
      },
    },
  );

  return {
    version: 8,
    name: 'project-board',
    projection: {type: 'globe'},
    state: {theme: {default: 'dark'}},
    // The atmosphere is MapLibre's scattering model lit by `light`. A sun high
    // behind the planet leaves only a thin rim of light along the top edge:
    // enough to read the disc as a sphere without washing out the surface.
    sky: {
      'sky-color': themed('space'),
      'horizon-color': themed('horizon'),
      'sky-horizon-blend': 0.6,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 0.7, 4, 0.5, 6.5, 0],
    },
    light: {anchor: 'viewport', position: [1.15, 180, 32]},
    sources: {
      land: shape('land', 5, 0.3),
      lakes: shape('lakes', 5, 0.3),
      borders: shape('borders', 5, 0.3),
      ...(manifest.coast ? {coast: shape('coast', 5, 0.3)} : {}),
      countries: {type: 'geojson', data: file('countries')},
      graticule: {type: 'geojson', data: graticule(15), maxzoom: 4},
    },
    layers,
  };
}

export interface DeferredStyle {
  sources: Record<string, SourceSpecification>;
  /** Layers in the order they must be added; `before` is the id of the layer each goes under. */
  layers: {layer: LayerSpecification; before: string}[];
  /** Sources of the 1:10m tier; once all are loaded, `loLayers` may stop at `HIRES_MIN_ZOOM`. */
  hiSources: string[];
  /** The 1:50m layers the 1:10m tier replaces. */
  loLayers: string[];
}

/**
 * Everything the first view does not need: city labels (from zoom 3.2) and the 1:10m tier
 * (from zoom 4.5), about 2.7 MB gzip together. The engine adds these after the first frame so
 * they never delay it, and keeps the 1:50m layers drawn until the 1:10m data has arrived.
 */
export function buildDeferred(manifest: BaseManifest = DEFAULT_MANIFEST, baseUrl = '/base/'): DeferredStyle {
  const file = (name: string) => `${baseUrl}${name}.json`;
  const out: DeferredStyle = {
    sources: {cities: {type: 'geojson', data: file('cities')}},
    layers: [
      {
        before: PLACE_LABEL_LAYER,
        layer: {
          id: 'city-label',
          type: 'symbol',
          source: 'cities',
          minzoom: 3.2,
          filter: ['<=', ['get', 'r'], CITY_RANK_BY_ZOOM],
          layout: {
            'text-field': LABEL_NAME,
            'text-font': FONT,
            'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10.5, 8, 13],
            'symbol-sort-key': ['get', 'r'],
            'text-padding': 6,
            'text-max-width': 8,
          },
          paint: {
            'text-color': themed('labelMinor'),
            'text-halo-color': themed('labelHalo'),
            'text-halo-width': 1.2,
          },
        },
      },
    ],
    hiSources: [],
    loLayers: [],
  };
  if (!manifest.hires) return out;

  // Transparent until the switch, opaque from it: both tiers change in the same frame.
  const fromSwitch: ExpressionSpecification = ['step', ['zoom'], 0, HIRES_MIN_ZOOM, 1];
  Object.assign(out.sources, {
    land10: shapeSource(file('land10'), 8, 0.25),
    lakes10: shapeSource(file('lakes10'), 8, 0.25),
    coast10: shapeSource(file('coast10'), 8, 0.25),
    borders10: shapeSource(file('borders10'), 8, 0.25),
  });
  out.hiSources = ['land10', 'lakes10', 'coast10', 'borders10'];
  out.loLayers = ['land', 'lakes', 'coast', 'borders'];
  out.layers.push(
    {
      before: 'graticule',
      layer: {
        id: 'land-hi',
        type: 'fill',
        source: 'land10',
        minzoom: HIRES_PRELOAD_ZOOM,
        paint: {'fill-color': themed('land'), 'fill-opacity': fromSwitch},
      },
    },
    {
      before: 'graticule',
      layer: {
        id: 'lakes-hi',
        type: 'fill',
        source: 'lakes10',
        minzoom: HIRES_PRELOAD_ZOOM,
        paint: {'fill-color': themed('ocean'), 'fill-opacity': fromSwitch},
      },
    },
    {
      before: 'city-label',
      layer: {
        id: 'coast-hi',
        type: 'line',
        source: 'coast10',
        minzoom: HIRES_PRELOAD_ZOOM,
        layout: {'line-join': 'round'},
        paint: {'line-color': themed('coast'), 'line-width': coastWidth, 'line-opacity': fromSwitch},
      },
    },
    {
      before: 'city-label',
      layer: {
        id: 'borders-hi',
        type: 'line',
        source: 'borders10',
        minzoom: HIRES_PRELOAD_ZOOM,
        layout: {'line-join': 'round'},
        paint: {
          'line-color': themed('border'),
          'line-width': borderWidth,
          'line-dasharray': borderDash,
          'line-opacity': fromSwitch,
        },
      },
    },
  );
  return out;
}

/** A 15° grid; makes rotation legible on a flat-coloured sphere. */
export function graticule(step: number): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  const line = (coordinates: number[][]): GeoJSON.Feature<GeoJSON.LineString> => ({
    type: 'Feature',
    properties: {},
    geometry: {type: 'LineString', coordinates},
  });
  for (let lng = -180; lng < 180; lng += step) {
    features.push(line(Array.from({length: 161}, (_, i) => [lng, -80 + i])));
  }
  for (let lat = -75; lat <= 75; lat += step) {
    features.push(line(Array.from({length: 181}, (_, i) => [-180 + i * 2, lat])));
  }
  return {type: 'FeatureCollection', features};
}
