import {useEffect, useRef} from 'react';
import {formatCoord} from '../data/format';
import type {CameraState} from '../globe/engine';
import {selectVisibleCount} from '../state/selectors';
import {useAppStore} from '../state/store';
import {useEngine} from './globeHost';
import {formatCount} from './text';

/**
 * Bottom-left: how many projects exist / are shown, and where the view is.
 *
 * The view part changes on every frame of a pan, so it is written to the DOM
 * through a ref. Only the counts (which change on load or filter) go through React.
 */
export function Readout() {
  const engine = useEngine();
  const total = useAppStore(s => s.projects.length);
  const visible = useAppStore(selectVisibleCount);
  const loaded = useAppStore(s => s.loadState === 'ready');
  const viewRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!engine) return;
    let last = '';
    const write = (camera: CameraState) => {
      // The camera longitude is not guaranteed to stay within ±180 after spinning the globe around.
      const lng = ((((camera.center[0] + 180) % 360) + 360) % 360) - 180;
      const text = `${formatCoord([lng, camera.center[1]], 2)} · 缩放 ${camera.zoom.toFixed(1)}`;
      // Skip identical writes: a slow drift often rounds to the same text for many frames.
      if (text === last) return;
      last = text;
      if (viewRef.current) viewRef.current.textContent = text;
    };
    write(engine.getCamera());
    return engine.on('camera', write);
  }, [engine]);

  return (
    <div className="readout" aria-label="视图信息">
      {loaded && (
        <span className="readout-counts">
          共 {formatCount(total)} 个项目
          {visible !== total && <> · 显示 {formatCount(visible)}</>}
        </span>
      )}
      <span ref={viewRef} className="readout-view" />
    </div>
  );
}
