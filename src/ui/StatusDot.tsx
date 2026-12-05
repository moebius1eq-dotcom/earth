import type {ProjectStatus} from '../data/project';
import {STATUS_COLORS} from '../globe/theme';

/** The status colour as a dot. Colours come from the globe theme, so markers and UI always agree. */
export function StatusDot({status, className}: {status: ProjectStatus; className?: string}) {
  return (
    <span
      className={className ? `status-dot ${className}` : 'status-dot'}
      style={{backgroundColor: STATUS_COLORS[status]}}
      aria-hidden="true"
    />
  );
}
