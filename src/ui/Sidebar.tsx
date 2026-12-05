import {memo, useCallback, useEffect, useMemo, useRef, type ReactNode} from 'react';
import type {ProjectGroup} from '../data/grouping';
import {displayName, PROJECT_STATUSES, type Project} from '../data/project';
import {STATUS_LABELS_ZH} from '../globe/theme';
import {projectFeed} from '../state/feed';
import {selectGroups, selectStatusCounts, selectVisibleCount} from '../state/selectors';
import {useAppStore} from '../state/store';
import {fitToProjects, goToProject} from './actions';
import {ChevronIcon, CloseIcon, CollapseAllIcon, ExpandAllIcon, LocateIcon} from './icons';
import {StatusDot} from './StatusDot';
import {formatCount, joinParts} from './text';
import {VirtualList, type VirtualListHandle} from './VirtualList';

/** Group headers and project rows share one height so the list can be windowed with plain arithmetic. */
const ROW_HEIGHT = 46;

/**
 * The list as the virtualiser sees it: one flat run of rows, where each group
 * contributes a header row plus (unless collapsed) one row per project.
 * Only the group start offsets are stored, so collapsing a group or changing
 * the filter never copies 100k rows.
 */
interface RowModel {
  /** starts[g] = flat index of group g's header row. */
  starts: number[];
  total: number;
}

function buildRowModel(groups: readonly ProjectGroup[], collapsed: ReadonlySet<string>): RowModel {
  const starts: number[] = [];
  let total = 0;
  for (const group of groups) {
    starts.push(total);
    total += 1 + (collapsed.has(group.key) ? 0 : group.projects.length);
  }
  return {starts, total};
}

/** Index of the group that contains flat row `index` (binary search over group starts). */
function groupAt(starts: readonly number[], index: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

interface SidebarProps {
  open: boolean;
  /** Phone layout: the sidebar is a drawer with its own close button. */
  narrow: boolean;
  onClose: () => void;
}

export function Sidebar({open, narrow, onClose}: SidebarProps) {
  const groups = useAppStore(selectGroups);
  const counts = useAppStore(selectStatusCounts);
  const total = useAppStore(s => s.projects.length);
  const statusFilter = useAppStore(s => s.statusFilter);
  const collapsed = useAppStore(s => s.collapsed);
  const selectedId = useAppStore(s => s.selectedId);
  const loadState = useAppStore(s => s.loadState);
  const toggleStatus = useAppStore(s => s.toggleStatus);
  const clearStatusFilter = useAppStore(s => s.clearStatusFilter);
  const toggleGroup = useAppStore(s => s.toggleGroup);
  const setCollapsed = useAppStore(s => s.setCollapsed);
  const listRef = useRef<VirtualListHandle>(null);

  const model = useMemo(() => buildRowModel(groups, collapsed), [groups, collapsed]);
  const visibleCount = useAppStore(selectVisibleCount);
  const allCollapsed = groups.length > 0 && groups.every(group => collapsed.has(group.key));

  // Reveal the selected project in the list once per selection (not again when the user
  // scrolls away or collapses its group afterwards).
  const lastSelected = useRef<string | null>(null);
  const pendingReveal = useRef<string | null>(null);
  useEffect(() => {
    if (selectedId !== lastSelected.current) {
      lastSelected.current = selectedId;
      pendingReveal.current = selectedId;
    }
    const id = pendingReveal.current;
    if (id === null || !open) return;
    for (let g = 0; g < groups.length; g++) {
      const i = groups[g].projects.findIndex(p => p.id === id);
      if (i < 0) continue;
      if (collapsed.has(groups[g].key)) {
        // Expanding changes the row model, which runs this effect again to do the scroll.
        toggleGroup(groups[g].key);
        return;
      }
      listRef.current?.scrollToIndex(model.starts[g] + 1 + i);
      pendingReveal.current = null;
      return;
    }
  }, [selectedId, open, groups, collapsed, model, toggleGroup]);

  const renderRow = useCallback(
    (index: number): ReactNode => {
      const g = groupAt(model.starts, index);
      const group = groups[g];
      if (!group) return null;
      const offset = index - model.starts[g];
      if (offset === 0) {
        return <GroupRow group={group} collapsed={collapsed.has(group.key)} onToggle={toggleGroup} />;
      }
      const project = group.projects[offset - 1];
      return project ? <ProjectRow project={project} selected={project.id === selectedId} /> : null;
    },
    [model, groups, collapsed, selectedId, toggleGroup],
  );

  let body: ReactNode;
  if (model.total > 0) {
    body = (
      <VirtualList
        ref={listRef}
        className="scroll sidebar-list"
        count={model.total}
        rowHeight={ROW_HEIGHT}
        renderRow={renderRow}
        ariaLabel="按国家分组的项目"
      />
    );
  } else if (loadState === 'loading') {
    body = <div className="empty">正在加载项目…</div>;
  } else if (loadState === 'error') {
    body = (
      <div className="empty">
        <p>项目数据加载失败</p>
        <button type="button" className="text-btn" onClick={() => projectFeed.reload()}>
          重试
        </button>
      </div>
    );
  } else if (total === 0) {
    body = <div className="empty">暂无项目</div>;
  } else {
    body = (
      <div className="empty">
        <p>没有符合筛选条件的项目</p>
        <button type="button" className="text-btn" onClick={clearStatusFilter}>
          清除筛选
        </button>
      </div>
    );
  }

  return (
    <aside id="sidebar" className="sidebar panel" aria-label="项目列表" data-open={open} inert={!open}>
      <header className="sidebar-head">
        <h2 className="sidebar-title">
          项目
          <span className="sidebar-count">
            {visibleCount === total ? formatCount(total) : `${formatCount(visibleCount)} / ${formatCount(total)}`}
          </span>
        </h2>
        <button
          type="button"
          className="icon-btn"
          aria-label={allCollapsed ? '展开全部国家' : '折叠全部国家'}
          title={allCollapsed ? '展开全部' : '折叠全部'}
          disabled={groups.length === 0}
          onClick={() => setCollapsed(allCollapsed ? [] : groups.map(group => group.key))}
        >
          {allCollapsed ? <ExpandAllIcon /> : <CollapseAllIcon />}
        </button>
        {narrow && (
          <button type="button" className="icon-btn" aria-label="关闭项目列表" onClick={onClose}>
            <CloseIcon />
          </button>
        )}
      </header>

      <div className="chips" role="group" aria-label="按状态筛选">
        <button type="button" className="chip" aria-pressed={statusFilter.size === 0} onClick={clearStatusFilter}>
          全部
          <span className="chip-count">{formatCount(total)}</span>
        </button>
        {PROJECT_STATUSES.map(status => (
          <button
            key={status}
            type="button"
            className="chip"
            aria-pressed={statusFilter.has(status)}
            onClick={() => toggleStatus(status)}
          >
            <StatusDot status={status} />
            {STATUS_LABELS_ZH[status]}
            <span className="chip-count">{formatCount(counts[status] ?? 0)}</span>
          </button>
        ))}
      </div>

      {body}
    </aside>
  );
}

interface GroupRowProps {
  group: ProjectGroup;
  collapsed: boolean;
  onToggle: (key: string) => void;
}

const GroupRow = memo(function GroupRow({group, collapsed, onToggle}: GroupRowProps) {
  return (
    <div className="group-row">
      <button
        type="button"
        className="group-toggle"
        aria-expanded={!collapsed}
        onClick={() => onToggle(group.key)}
      >
        <ChevronIcon className="group-chevron" size={16} />
        <span className="group-label">{group.label}</span>
        <span className="group-count">{formatCount(group.count)}</span>
      </button>
      <button
        type="button"
        className="text-btn group-locate"
        aria-label={`在地球上定位${group.label}的 ${group.count} 个项目`}
        onClick={() => fitToProjects(group.projects)}
      >
        <LocateIcon size={16} />
        定位
      </button>
    </div>
  );
});

interface ProjectRowProps {
  project: Project;
  selected: boolean;
}

const ProjectRow = memo(function ProjectRow({project, selected}: ProjectRowProps) {
  return (
    <button
      type="button"
      className="row-btn project-row"
      aria-current={selected ? 'true' : undefined}
      onClick={() => goToProject(project.id)}
    >
      <StatusDot status={project.status} />
      <span className="row-text">
        <span className="row-title">{displayName(project)}</span>
        <span className="row-sub">{joinParts(project.city, project.category)}</span>
      </span>
    </button>
  );
});
