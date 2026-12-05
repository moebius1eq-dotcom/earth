import {useEffect, useRef} from 'react';
import type {CameraState} from '../globe/engine';
import {useAppStore} from '../state/store';
import {toggleTheme} from './actions';
import {useEngine} from './globeHost';
import {GlobeIcon, MinusIcon, MoonIcon, NeedleIcon, PlusIcon, SunIcon} from './icons';

/** Bottom-right cluster: zoom, home, compass, theme. */
export function Controls() {
  const engine = useEngine();
  const theme = useAppStore(s => s.theme);
  const compassRef = useRef<HTMLButtonElement>(null);
  const needleRef = useRef<HTMLSpanElement>(null);

  // The needle follows the camera every frame, so it is written straight to the DOM;
  // going through React state would re-render on each frame of every pan.
  useEffect(() => {
    if (!engine) return;
    let lastBearing = Number.NaN;
    let lastQuiet: boolean | null = null;
    const apply = (camera: CameraState) => {
      const bearing = Math.round(camera.bearing * 10) / 10;
      if (bearing !== lastBearing) {
        lastBearing = bearing;
        if (needleRef.current) needleRef.current.style.transform = `rotate(${-bearing}deg)`;
      }
      // North-up and untilted: nothing to reset, so the button steps back.
      const quiet = Math.abs(camera.bearing) < 0.5 && camera.pitch < 0.5;
      if (quiet !== lastQuiet) {
        lastQuiet = quiet;
        if (compassRef.current) compassRef.current.dataset.quiet = String(quiet);
      }
    };
    apply(engine.getCamera());
    return engine.on('camera', apply);
  }, [engine]);

  const disabled = engine === null;
  const toLight = theme === 'dark';

  return (
    <div className="controls" role="group" aria-label="地球视图控制">
      <div className="control-group control-zoom">
        <button
          type="button"
          className="icon-btn"
          aria-label="放大"
          title="放大 (+)"
          disabled={disabled}
          onClick={() => engine?.zoomBy(1)}
        >
          <PlusIcon />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="缩小"
          title="缩小 (-)"
          disabled={disabled}
          onClick={() => engine?.zoomBy(-1)}
        >
          <MinusIcon />
        </button>
      </div>
      <div className="control-group">
        <button
          type="button"
          className="icon-btn"
          aria-label="回到全球视图"
          title="全球视图 (H)"
          disabled={disabled}
          onClick={() => engine?.home()}
        >
          <GlobeIcon />
        </button>
        <button
          ref={compassRef}
          type="button"
          className="icon-btn compass"
          data-quiet="true"
          aria-label="恢复正北朝上"
          title="正北朝上 (N)"
          disabled={disabled}
          onClick={() => engine?.resetOrientation()}
        >
          <span ref={needleRef} className="compass-needle">
            <NeedleIcon />
          </span>
        </button>
      </div>
      <div className="control-group">
        <button
          type="button"
          className="icon-btn"
          aria-label={toLight ? '切换到浅色主题' : '切换到深色主题'}
          title={toLight ? '浅色主题' : '深色主题'}
          onClick={toggleTheme}
        >
          {toLight ? <SunIcon /> : <MoonIcon />}
        </button>
      </div>
    </div>
  );
}
