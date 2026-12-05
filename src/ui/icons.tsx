import type {ReactNode, SVGProps} from 'react';

/**
 * Hand-drawn line icons: 24 px grid, drawn at 18 px, 1.6 px stroke, currentColor.
 * All of them are decorative; the button around an icon carries the label.
 */
type IconProps = Omit<SVGProps<SVGSVGElement>, 'children'> & {size?: number};

function Icon({size = 18, children, ...rest}: IconProps & {children: ReactNode}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export function SearchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4 4" />
    </Icon>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </Icon>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 5.5v13M5.5 12h13" />
    </Icon>
  );
}

export function MinusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5.5 12h13" />
    </Icon>
  );
}

/** Whole planet: the "home" view. */
export function GlobeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17" />
      <path d="M12 3.5c3.2 2.4 3.2 14.6 0 17M12 3.5c-3.2 2.4-3.2 14.6 0 17" />
    </Icon>
  );
}

/** Compass needle; the filled half points north. Rotated by the caller. */
export function NeedleIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 3.5l3.2 8.5H8.8z" fill="currentColor" />
      <path d="M8.8 12l3.2 8.5 3.2-8.5" />
    </Icon>
  );
}

export function SunIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="3.6" />
      <path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6L18 18M18 6l-1.4 1.4M7.4 16.6L6 18" />
    </Icon>
  );
}

export function MoonIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M19.5 14.3A8 8 0 019.7 4.5a8 8 0 109.8 9.8z" />
    </Icon>
  );
}

export function ChevronIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 10l5 5 5-5" />
    </Icon>
  );
}

/** Crosshair: "locate on the globe". */
export function LocateIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="5.5" />
      <path d="M12 3v3.5M12 17.5V21M3 12h3.5M17.5 12H21" />
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
    </Icon>
  );
}

/** Sidebar toggle. */
export function SidebarIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="4" y="5" width="16" height="14" rx="3" />
      <path d="M9.5 5v14" />
    </Icon>
  );
}

export function RetryIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M19 12a7 7 0 11-2.05-4.95" />
      <path d="M19 5v4h-4" />
    </Icon>
  );
}

export function CollapseAllIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 6l5 4 5-4M7 18l5-4 5 4" />
    </Icon>
  );
}

export function ExpandAllIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 9l5-4 5 4M7 15l5 4 5-4" />
    </Icon>
  );
}

/** Brand mark: a planet with one highlighted place on it. */
export function BrandMark({size = 22}: {size?: number}) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M3.4 9.5c3 1.6 14.2 1.6 17.2 0M3.4 14.5c3-1.6 14.2-1.6 17.2 0"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        opacity="0.55"
      />
      <circle cx="15.2" cy="9.4" r="2.4" fill="var(--accent)" />
    </svg>
  );
}
