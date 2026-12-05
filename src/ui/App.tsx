import {useEffect, useMemo, useRef, type CSSProperties} from 'react';
import {TOKENS} from '../globe/theme';
import {selectSelectedProject} from '../state/selectors';
import {useAppStore} from '../state/store';
import {toggleSidebar} from './actions';
import {ClusterPopover} from './ClusterPopover';
import {Controls} from './Controls';
import {GlobeView} from './GlobeView';
import {BrandMark, SidebarIcon} from './icons';
import {computeLayout, useViewport} from './layout';
import {ProjectPanel} from './ProjectPanel';
import {Readout} from './Readout';
import {SearchBox} from './SearchBox';
import {Sidebar} from './Sidebar';
import {StatusChip} from './StatusChip';
import {Tooltip} from './Tooltip';
import {useGlobalKeys} from './useGlobalKeys';

/** The globe fills the screen; everything else floats above it. */
export function App() {
  const viewport = useViewport();
  const theme = useAppStore(s => s.theme);
  const sidebarOpen = useAppStore(s => s.sidebarOpen);
  const drawerOpen = useAppStore(s => s.drawerOpen);
  const setDrawerOpen = useAppStore(s => s.setDrawerOpen);
  const selected = useAppStore(selectSelectedProject);
  const globeFailed = useAppStore(s => s.globeFailed);
  const searchRef = useRef<HTMLInputElement>(null);

  useGlobalKeys(searchRef);

  const {narrow} = viewport;
  const listOpen = narrow ? drawerOpen : sidebarOpen;
  const panelOpen = selected !== null;

  const layout = useMemo(
    () => computeLayout(viewport, {sidebarOpen: !narrow && sidebarOpen, panelOpen}),
    [viewport, narrow, sidebarOpen, panelOpen],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    // Browser chrome (mobile address bar, PWA title bar) follows the space colour behind the globe.
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', TOKENS[theme].space);
  }, [theme]);

  // A drawer left open on a phone must not reappear as an overlay state after rotating to a wide layout and back.
  useEffect(() => {
    if (!narrow) setDrawerOpen(false);
  }, [narrow, setDrawerOpen]);

  const style = {
    '--sidebar-w': `${layout.sidebarWidth}px`,
    '--panel-w': `${layout.panelWidth}px`,
    '--sheet-h': `${layout.sheetHeight}px`,
    '--offset-left': `${layout.offsetLeft}px`,
    '--offset-right': `${layout.offsetRight}px`,
    '--offset-bottom': `${layout.offsetBottom}px`,
  } as CSSProperties;

  return (
    <div
      className="app"
      data-narrow={narrow}
      data-panel-open={panelOpen}
      data-globe={globeFailed ? 'off' : 'on'}
      style={style}
    >
      <GlobeView padding={layout.padding} />

      <Readout />
      <Controls />
      <Tooltip />
      <ClusterPopover />

      {narrow && (
        <div className="scrim" data-open={drawerOpen} aria-hidden="true" onClick={() => setDrawerOpen(false)} />
      )}
      <Sidebar open={listOpen} narrow={narrow} onClose={() => setDrawerOpen(false)} />
      <ProjectPanel project={selected} />

      <header className="topbar panel">
        <button
          type="button"
          className="icon-btn"
          aria-label={listOpen ? '收起项目列表' : '展开项目列表'}
          aria-expanded={listOpen}
          aria-controls="sidebar"
          title="项目列表"
          onClick={toggleSidebar}
        >
          <SidebarIcon />
        </button>
        <span className="brand" role="img" aria-label="项目地球">
          <BrandMark />
        </span>
        <SearchBox inputRef={searchRef} />
      </header>

      <StatusChip />
    </div>
  );
}
