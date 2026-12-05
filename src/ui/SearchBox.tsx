import {
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import {displayName, type Project} from '../data/project';
import {searchProjects} from '../data/search';
import {getSearchIndex} from '../state/selectors';
import {useAppStore} from '../state/store';
import {fitToProjects, goToProject} from './actions';
import {CloseIcon, SearchIcon} from './icons';
import {StatusDot} from './StatusDot';
import {formatCount, joinParts} from './text';

/** Upper bound asked from the index; enough to frame "all results" without ever building a huge array. */
const SEARCH_LIMIT = 1000;
/** Rows rendered in the dropdown. More than this is a sign to keep typing, not to scroll. */
const MAX_ROWS = 50;
const NO_RESULTS: Project[] = [];

const IS_APPLE = /Mac|iPhone|iPad/.test(navigator.platform);

interface SearchBoxProps {
  /** Owned by the app so global shortcuts (⌘K, /) can focus the field. */
  inputRef: RefObject<HTMLInputElement | null>;
}

export function SearchBox({inputRef}: SearchBoxProps) {
  const query = useAppStore(s => s.query);
  const setQuery = useAppStore(s => s.setQuery);
  const projects = useAppStore(s => s.projects);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();

  // Typing stays responsive even when one search takes a few milliseconds:
  // the input updates immediately, the result list follows.
  const deferredQuery = useDeferredValue(query);
  const term = deferredQuery.trim();
  const results = useMemo(
    () => (term === '' ? NO_RESULTS : searchProjects(getSearchIndex(projects), term, SEARCH_LIMIT)),
    [projects, term],
  );

  // New results → highlight the first one again (state derived during render, no extra paint).
  const [resultsSeen, setResultsSeen] = useState(results);
  if (resultsSeen !== results) {
    setResultsSeen(results);
    setActive(0);
  }

  const rows = results.length > MAX_ROWS ? results.slice(0, MAX_ROWS) : results;
  const showPopup = open && query.trim() !== '';
  const capped = results.length >= SEARCH_LIMIT;
  const countLabel = capped ? `${formatCount(SEARCH_LIMIT)}+` : formatCount(results.length);
  const optionId = (index: number) => `${listId}-option-${index}`;

  useEffect(() => {
    if (!showPopup) return;
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({block: 'nearest'});
  }, [active, showPopup, rows]);

  const close = () => {
    setOpen(false);
    inputRef.current?.blur();
  };

  const pick = (project: Project) => {
    close();
    goToProject(project.id);
  };

  const showAll = () => {
    close();
    fitToProjects(results);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // While an IME is composing (pinyin → 汉字), Enter and the arrows belong to the IME.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault();
        if (!open) setOpen(true);
        if (rows.length === 0) return;
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActive(current => (current + step + rows.length) % rows.length);
        return;
      }
      case 'Enter': {
        const project = rows[active];
        if (showPopup && project) {
          event.preventDefault();
          pick(project);
        }
        return;
      }
      case 'Escape': {
        // Handled here so the global Esc chain does not also run for the same key press.
        event.preventDefault();
        event.stopPropagation();
        if (query !== '') setQuery('');
        else close();
        return;
      }
    }
  };

  return (
    <div
      ref={rootRef}
      className="search"
      onBlur={event => {
        // Focus moving within the search (e.g. to the "show all" button) keeps the popup open.
        if (!(event.relatedTarget instanceof Node) || !rootRef.current?.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <span className="search-icon">
        <SearchIcon />
      </span>
      <input
        ref={inputRef}
        className="search-input"
        type="text"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        placeholder="搜索项目、城市、国家…"
        aria-label="搜索项目、城市、国家"
        role="combobox"
        aria-expanded={showPopup}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showPopup && rows[active] ? optionId(active) : undefined}
        value={query}
        onChange={event => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
      />
      {query !== '' ? (
        <button
          type="button"
          className="icon-btn search-clear"
          aria-label="清除搜索"
          onClick={() => {
            setQuery('');
            inputRef.current?.focus();
          }}
        >
          <CloseIcon size={16} />
        </button>
      ) : (
        <kbd className="search-hint" aria-hidden="true">
          {IS_APPLE ? '⌘K' : '/'}
        </kbd>
      )}

      {showPopup && (
        <div
          className="search-pop panel"
          // Keep focus in the input: a mousedown here would blur it and close the popup before the click lands
          // (Safari does not focus buttons on click, so the blur handler alone cannot tell).
          onMouseDown={event => event.preventDefault()}
        >
          {results.length > 0 ? (
            <>
              <div className="search-meta">
                <span>{countLabel} 个结果</span>
                {results.length > 1 && (
                  <button type="button" className="link-btn" onClick={showAll}>
                    在地球上显示全部 {countLabel} 个结果
                  </button>
                )}
              </div>
              <ul ref={listRef} id={listId} className="search-list scroll" role="listbox" aria-label="搜索结果">
                {rows.map((project, index) => (
                  <li
                    key={project.id}
                    id={optionId(index)}
                    className="row-btn search-row"
                    role="option"
                    aria-selected={index === active}
                    onMouseMove={() => {
                      if (index !== active) setActive(index);
                    }}
                    onClick={() => pick(project)}
                  >
                    <StatusDot status={project.status} />
                    <span className="row-text">
                      <span className="row-title">{displayName(project)}</span>
                      <span className="row-sub">{joinParts(project.city, project.countryName, project.category)}</span>
                    </span>
                  </li>
                ))}
              </ul>
              {results.length > rows.length && (
                <div className="search-more">仅列出前 {MAX_ROWS} 个，继续输入以缩小范围</div>
              )}
            </>
          ) : (
            <div id={listId} className="empty" role="status">
              {term === query.trim() ? `未找到与“${term}”相关的项目` : '搜索中…'}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
