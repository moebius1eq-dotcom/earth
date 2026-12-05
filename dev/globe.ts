// Bare-engine bench page (no UI): /dev/globe.html?stress=20000&theme=light
import {GlobeEngine} from '../src/globe/engine';
import type {Project, ProjectStatus} from '../src/data/project';

const q = new URLSearchParams(location.search);
const t0 = performance.now();
const engine = new GlobeEngine({container: document.getElementById('g')!, theme: q.get('theme') === 'light' ? 'light' : 'dark'});
if (q.get('theme') === 'light') document.body.style.background = '#f3f5f8';
const st: ProjectStatus[] = ['active', 'active', 'active', 'planning', 'paused', 'done', 'active', 'risk', 'active', 'planning'];
const n = Number(q.get('stress') ?? 300);
let seed = 7;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const hubs: [number, number][] = [[121.47, 31.23], [114.06, 22.54], [103.82, 1.35], [55.27, 25.2], [-0.12, 51.5], [-74, 40.71], [-46.63, -23.55], [3.38, 6.52], [151.2, -33.87], [139.69, 35.68], [77.2, 28.6], [-122.4, 37.77], [13.4, 52.52], [37.62, 55.75], [28.05, -26.2], [-99.13, 19.43]];
const projects: Project[] = Array.from({length: n}, (_, i) => {
  const h = hubs[Math.floor(rnd() * hubs.length)];
  const r = rnd() < 0.7 ? 0.6 : 9;
  return {
    id: 'p' + i,
    name: {zh: '项目 ' + i},
    position: [h[0] + (rnd() - 0.5) * r, Math.max(-80, Math.min(80, h[1] + (rnd() - 0.5) * r))] as [number, number],
    status: st[i % st.length],
    weight: 1 + rnd() * 9,
  };
});
engine.setProjects(projects);
const timings: Record<string, number> = {};
void engine.ready.then(() => (timings.load = Math.round(performance.now() - t0)));
engine.on('ready', () => (timings.idle = Math.round(performance.now() - t0)));
Object.assign(window, {engine, timings});
