import {useEffect, useRef} from 'react';
import {displayName} from '../data/project';
import {useAppStore} from '../state/store';
import {selectInPlace} from './actions';
import {StatusDot} from './StatusDot';
import {formatCount, joinParts} from './text';

const WIDTH = 288;
const ROW_HEIGHT = 44;
const HEADER_HEIGHT = 38;
const MAX_VISIBLE_ROWS = 8;
/** Distance from the anchor point, and from the viewport edges. */
const OFFSET = 14;
const EDGE = 8;

/**
 * Projects that sit on (nearly) the same spot and cannot be separated by
 * zooming: the globe hands them over as a list, anchored where they are.
 * Closed by Esc (global key handler), a press outside, or a camera move (GlobeView).
 */
export function ClusterPopover() {
  const cluster = useAppStore(s => s.cluster);
  const setCluster = useAppStore(s => s.setCluster);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!cluster) return;
    // Put keyboard focus in the list so arrow keys / Tab work without a second click.
    rootRef.current?.focus({preventScroll: true});
    const onPointerDown = (event: PointerEvent) => {
      const root = rootRef.current;
      if (root && event.target instanceof Node && root.contains(event.target)) return;
      setCluster(null);
    };
    // Capture phase: the globe canvas stops propagation of some of its pointer events.
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [cluster, setCluster]);

  if (!cluster) return null;
  const {projects, total, point} = cluster;
  const visibleRows = Math.min(projects.length, MAX_VISIBLE_ROWS);
  const height = HEADER_HEIGHT + visibleRows * ROW_HEIGHT + 8;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = Math.min(WIDTH, viewportWidth - EDGE * 2);

  // Prefer the right of the anchor; flip to the left when it would leave the viewport.
  let x = point[0] + OFFSET;
  if (x + width > viewportWidth - EDGE) x = point[0] - OFFSET - width;
  x = Math.min(Math.max(x, EDGE), Math.max(EDGE, viewportWidth - EDGE - width));
  const y = Math.min(Math.max(point[1] - HEADER_HEIGHT / 2, EDGE), Math.max(EDGE, viewportHeight - EDGE - height));

  return (
    <div
      ref={rootRef}
      className="cluster-pop panel"
      role="dialog"
      aria-label={`此处共 ${total} 个项目`}
      tabIndex={-1}
      style={{left: Math.round(x), top: Math.round(y), width}}
    >
      <div className="cluster-head">
        <span>共 {formatCount(total)} 个项目</span>
        {projects.length < total && <span className="muted">显示前 {formatCount(projects.length)} 个</span>}
      </div>
      <ul className="cluster-list scroll" style={{maxHeight: MAX_VISIBLE_ROWS * ROW_HEIGHT}}>
        {projects.map(project => (
          <li key={project.id}>
            <button type="button" className="row-btn cluster-row" onClick={() => selectInPlace(project.id)}>
              <StatusDot status={project.status} />
              <span className="row-text">
                <span className="row-title">{displayName(project)}</span>
                <span className="row-sub">{joinParts(project.city, project.category)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
