import {projectFeed} from '../state/feed';
import {useAppStore} from '../state/store';
import {RetryIcon} from './icons';

/**
 * First-load and failure feedback. Deliberately a small chip, never an overlay:
 * the globe draws itself progressively and should stay visible while it does.
 */
export function StatusChip() {
  const loadState = useAppStore(s => s.loadState);
  const globeReady = useAppStore(s => s.globeReady);
  const globeFailed = useAppStore(s => s.globeFailed);
  const globeError = useAppStore(s => s.globeError);

  if (globeFailed) {
    return (
      <div className="status-chip panel" role="alert" data-kind="error">
        <span>地球无法显示：此浏览器或设备不支持 WebGL</span>
      </div>
    );
  }
  if (globeError !== null) {
    return (
      <div className="status-chip panel" role="alert" data-kind="error">
        <span>地球加载失败</span>
        <button type="button" className="text-btn" onClick={() => window.location.reload()}>
          <RetryIcon size={16} />
          重新加载
        </button>
      </div>
    );
  }
  if (loadState === 'error') {
    return (
      <div className="status-chip panel" role="alert" data-kind="error">
        <span>项目数据加载失败</span>
        <button type="button" className="text-btn" onClick={() => projectFeed.reload()}>
          <RetryIcon size={16} />
          重试
        </button>
      </div>
    );
  }
  if (loadState === 'loading' || !globeReady) {
    return (
      <div className="status-chip panel" role="status" aria-live="polite">
        加载中…
      </div>
    );
  }
  return null;
}
