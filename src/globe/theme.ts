import type {ProjectStatus} from '../data/project';

export type ThemeName = 'dark' | 'light';

/**
 * Every colour the globe uses, per theme. The surface is deliberately quiet and
 * near-monochrome so that project markers are the only saturated thing on screen.
 */
export interface GlobeTokens {
  space: string;
  ocean: string;
  land: string;
  coast: string;
  border: string;
  graticule: string;
  horizon: string;
  label: string;
  labelMinor: string;
  labelHalo: string;
  markerStroke: string;
  cluster: string;
  clusterText: string;
  selection: string;
}

export const TOKENS: Record<ThemeName, GlobeTokens> = {
  dark: {
    space: '#05070a',
    ocean: '#0b1017',
    land: '#202834',
    coast: '#48566a',
    border: '#354151',
    graticule: '#ffffff',
    horizon: '#22354d',
    label: '#9aa6b5',
    labelMinor: '#6f7b8a',
    labelHalo: '#0b1017',
    markerStroke: '#0b1017',
    cluster: '#5cb6ff',
    clusterText: '#eaf5ff',
    selection: '#ffffff',
  },
  light: {
    space: '#f3f5f8',
    ocean: '#e6eaef',
    land: '#ffffff',
    coast: '#aab5c2',
    border: '#c3ccd6',
    graticule: '#0b1017',
    horizon: '#cfdbe8',
    label: '#4a5563',
    labelMinor: '#75808d',
    labelHalo: '#ffffff',
    markerStroke: '#ffffff',
    cluster: '#1f7fd6',
    clusterText: '#0b2a47',
    selection: '#0b1017',
  },
};

/** Status colours are shared by both themes (and by the UI legend). */
export const STATUS_COLORS: Record<ProjectStatus, string> = {
  active: '#34d399',
  planning: '#5cb6ff',
  paused: '#f5b941',
  risk: '#ff5f5f',
  done: '#8a94a3',
};

export const STATUS_LABELS_ZH: Record<ProjectStatus, string> = {
  active: '进行中',
  planning: '规划中',
  paused: '已暂停',
  risk: '有风险',
  done: '已完成',
};
