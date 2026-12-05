import {useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref} from 'react';

export interface VirtualListHandle {
  /** Bring a row into view; does nothing when it is already fully visible. */
  scrollToIndex(index: number): void;
}

interface VirtualListProps {
  /** Total number of rows. */
  count: number;
  /** Every row has exactly this height, which is what makes the maths O(1). */
  rowHeight: number;
  /** Extra rows rendered above and below the viewport, so fast scrolling shows no gaps. */
  overscan?: number;
  renderRow: (index: number) => ReactNode;
  className?: string;
  ariaLabel: string;
  ref?: Ref<VirtualListHandle>;
}

interface Range {
  start: number;
  end: number;
}

/**
 * A windowed list: only the rows inside the viewport (plus a small overscan)
 * exist in the DOM, so 100 000 rows cost the same as 30.
 *
 * Scrolling changes React state only when the range of visible ROWS changes,
 * not on every scroll pixel.
 */
export function VirtualList({count, rowHeight, overscan = 6, renderRow, className, ariaLabel, ref}: VirtualListProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<Range>({start: 0, end: 0});

  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const first = Math.floor(el.scrollTop / rowHeight);
    const last = Math.ceil((el.scrollTop + el.clientHeight) / rowHeight);
    const start = Math.max(0, first - overscan);
    const end = Math.min(count, last + overscan);
    setRange(prev => (prev.start === start && prev.end === end ? prev : {start, end}));
  }, [count, rowHeight, overscan]);

  // Re-measure when the row count changes (filter, collapse) and when the list is resized.
  useLayoutEffect(() => {
    measure();
    const el = scrollerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToIndex(index: number) {
        const el = scrollerRef.current;
        if (!el || index < 0 || index >= count) return;
        const top = index * rowHeight;
        if (top >= el.scrollTop && top + rowHeight <= el.scrollTop + el.clientHeight) return;
        el.scrollTop = Math.max(0, top - (el.clientHeight - rowHeight) / 2);
      },
    }),
    [count, rowHeight],
  );

  // The range can be stale for one render right after `count` shrinks.
  const start = Math.min(range.start, count);
  const end = Math.min(range.end, count);
  const rows: ReactNode[] = [];
  for (let i = start; i < end; i++) {
    rows.push(
      <div key={i} className="vlist-row" role="listitem" style={{top: i * rowHeight, height: rowHeight}}>
        {renderRow(i)}
      </div>,
    );
  }

  return (
    <div ref={scrollerRef} className={className ? `vlist ${className}` : 'vlist'} onScroll={measure}>
      <div className="vlist-sizer" role="list" aria-label={ariaLabel} style={{height: count * rowHeight}}>
        {rows}
      </div>
    </div>
  );
}
