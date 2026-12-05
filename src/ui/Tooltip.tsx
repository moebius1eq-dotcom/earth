import {useEffect, useState} from 'react';
import {displayName, type Project} from '../data/project';
import {STATUS_LABELS_ZH} from '../globe/theme';
import {useEngine} from './globeHost';
import {cameraMoved} from './layout';
import {StatusDot} from './StatusDot';
import {joinParts} from './text';

interface Hover {
  project: Project;
  point: [number, number];
}

/** Half of the card's max-width (see .tooltip-card) plus a margin: keeps the centred card on screen. */
const EDGE = 124;
/** Below this distance from the top there is no room above the marker. */
const FLIP_BELOW = 76;

/** Name, place and status of the project under the pointer. Never intercepts the pointer. */
export function Tooltip() {
  const engine = useEngine();
  const [hover, setHover] = useState<Hover | null>(null);

  useEffect(() => {
    if (!engine) return;
    let shown = false;
    let shownAt = engine.getCamera();
    const offHover = engine.on('hover', next => {
      shown = next !== null;
      if (next) shownAt = engine.getCamera();
      setHover(next);
    });
    // The engine already clears hover when a move starts; this covers any move it did not start itself.
    const offCamera = engine.on('camera', camera => {
      if (shown && cameraMoved(camera, shownAt)) {
        shown = false;
        setHover(null);
      }
    });
    return () => {
      offHover();
      offCamera();
      setHover(null);
    };
  }, [engine]);

  if (!hover) return null;
  const {project, point} = hover;
  const below = point[1] < FLIP_BELOW;
  const x = Math.min(Math.max(point[0], EDGE), window.innerWidth - EDGE);
  const place = joinParts(project.city, project.countryName);

  return (
    <div
      className="tooltip"
      role="tooltip"
      data-below={below}
      style={{transform: `translate3d(${Math.round(x)}px, ${Math.round(point[1])}px, 0)`}}
    >
      <div className="tooltip-card">
        <div className="tooltip-name">
          <StatusDot status={project.status} />
          <span>{displayName(project)}</span>
        </div>
        <div className="tooltip-sub">{joinParts(place, STATUS_LABELS_ZH[project.status])}</div>
      </div>
    </div>
  );
}
