import {useId, useState} from 'react';
import {formatCoord, formatDate, formatMoney} from '../data/format';
import {hasLocation, type Project} from '../data/project';
import {STATUS_LABELS_ZH} from '../globe/theme';
import {clearSelection, locateProject} from './actions';
import {CloseIcon, LocateIcon} from './icons';
import {StatusDot} from './StatusDot';
import {formatCount, joinParts} from './text';

type MetaValue = string | number | boolean | null;

function formatMeta(value: MetaValue): string {
  if (value === null || value === '') return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  // Group digits only for clearly "amount-like" integers; a year such as 2021 must not become "2,021".
  if (typeof value === 'number') return Number.isInteger(value) && Math.abs(value) >= 10000 ? formatCount(value) : String(value);
  return value;
}

interface ProjectPanelProps {
  /** The selected project, or null when nothing is selected. */
  project: Project | null;
}

/**
 * Details of the selected project: right-hand panel on desktop, bottom sheet on phones.
 *
 * The element stays mounted and keeps showing the last project while it slides
 * out, so closing animates instead of blinking away.
 */
export function ProjectPanel({project}: ProjectPanelProps) {
  const titleId = useId();

  const [lastShown, setLastShown] = useState<Project | null>(project);
  if (project && project !== lastShown) setLastShown(project);
  const shown = project ?? lastShown;
  const open = project !== null;

  const place = shown ? joinParts(shown.countryName ?? shown.country, shown.city) : '';
  const meta = shown?.meta ? Object.entries(shown.meta) : [];

  return (
    <section
      className="detail panel"
      role="dialog"
      aria-modal="false"
      aria-labelledby={shown ? titleId : undefined}
      aria-label={shown ? undefined : '项目详情'}
      data-open={open}
      inert={!open}
    >
      {shown && (
        <>
          <header className="detail-head">
            <div className="detail-titles">
              <h2 id={titleId} className="detail-title">
                {shown.name.zh || shown.name.en || shown.id}
              </h2>
              {shown.name.en && shown.name.zh && <p className="detail-subtitle">{shown.name.en}</p>}
            </div>
            <button type="button" className="icon-btn" aria-label="关闭项目详情" title="关闭 (Esc)" onClick={clearSelection}>
              <CloseIcon />
            </button>
          </header>

          {/* Keyed by project so a new selection starts scrolled to the top. */}
          <div key={shown.id} className="detail-body scroll">
            <div className="detail-tags">
              <span className="pill">
                <StatusDot status={shown.status} />
                {STATUS_LABELS_ZH[shown.status]}
              </span>
              {shown.category && <span className="pill pill-plain">{shown.category}</span>}
            </div>

            {shown.summary && <p className="detail-summary">{shown.summary}</p>}

            <dl className="facts">
              {place && (
                <div className="fact">
                  <dt>国家 / 城市</dt>
                  <dd>{place}</dd>
                </div>
              )}
              <div className="fact">
                <dt>坐标</dt>
                <dd className="num">{formatCoord(shown.position)}</dd>
              </div>
              {shown.weight !== undefined && (
                <div className="fact">
                  <dt>投资规模</dt>
                  <dd className="num">{formatMoney(shown.weight)}</dd>
                </div>
              )}
              {shown.updatedAt && (
                <div className="fact">
                  <dt>更新时间</dt>
                  <dd className="num">{formatDate(shown.updatedAt)}</dd>
                </div>
              )}
            </dl>

            {meta.length > 0 && (
              <>
                <h3 className="detail-section">更多信息</h3>
                <dl className="facts">
                  {meta.map(([key, value]) => (
                    <div key={key} className="fact">
                      <dt>{key}</dt>
                      <dd className={typeof value === 'number' ? 'num' : undefined}>{formatMeta(value)}</dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
          </div>

          {hasLocation(shown) ? (
            <footer className="detail-foot">
              <button type="button" className="btn btn-primary" onClick={() => locateProject(shown.id)}>
                <LocateIcon />
                定位
              </button>
            </footer>
          ) : (
            <footer className="detail-foot detail-foot-note">此项目没有坐标，无法在地球上定位</footer>
          )}
        </>
      )}
    </section>
  );
}
