import React from 'react';

/* =============================================================================
   Gulugulu Cage v1.2 — Unified Line Icon System (Step 6.3)
   - Single 16×16 grid, 1.4px optical stroke, round caps & joins
   - `currentColor` driven so every icon inherits semantic text tokens
   - Replaces scattered raw emoji glyphs across topbar / sidebar / file tree /
     terminal bar / settings / modals (country flag badges are intentionally kept)
   ============================================================================= */

export interface IconProps {
  size?: number;
  className?: string;
  /** Optional accessible title; icons are decorative (`aria-hidden`) by default. */
  title?: string;
}

const STROKE = 1.4;

interface BaseIconProps extends IconProps {
  children: React.ReactNode;
  viewBox?: string;
  strokeWidth?: number;
}

function BaseIcon({
  size = 14,
  className,
  title,
  children,
  viewBox = '0 0 16 16',
  strokeWidth = STROKE
}: BaseIconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox={viewBox}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ? `gc-icon ${className}` : 'gc-icon'}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      {children}
    </svg>
  );
}

/* -----------------------------------------------------------------------------
   Brand Mark — visually homologous with Resources/GuluguluCage-icon.svg
   (ink-iris squircle · silver cage dome · mint "gulu" core orb)
   ----------------------------------------------------------------------------- */

export function IconBrandMark({ size = 18, className }: IconProps): React.JSX.Element {
  const uid = React.useId().replace(/:/g, '');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={className ? `gc-brand-mark ${className}` : 'gc-brand-mark'}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`gcb-body-${uid}`} x1="16" y1="1" x2="16" y2="31" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#4B4FC4" />
          <stop offset="0.5" stopColor="#23256B" />
          <stop offset="1" stopColor="#111232" />
        </linearGradient>
        <radialGradient id={`gcb-orb-${uid}`} cx="14.6" cy="16.4" r="5.2" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#F0FFFB" />
          <stop offset="0.35" stopColor="#99F6E4" />
          <stop offset="1" stopColor="#14B8A6" />
        </radialGradient>
      </defs>
      <path
        d="M16 1C27 1 31 5 31 16C31 27 27 31 16 31C5 31 1 27 1 16C1 5 5 1 16 1Z"
        fill={`url(#gcb-body-${uid})`}
      />
      <path
        d="M16 1.6C26.4 1.6 30.4 5.6 30.4 16C30.4 26.4 26.4 30.4 16 30.4C5.6 30.4 1.6 26.4 1.6 16C1.6 5.6 5.6 1.6 16 1.6Z"
        stroke="#FFFFFF"
        strokeOpacity="0.18"
        strokeWidth="0.8"
      />
      <circle cx="16" cy="18" r="6.4" fill="#2DD4BF" fillOpacity="0.22" />
      <path d="M12.9 22.6V11.6M19.1 22.6V11.6" stroke="#DCDEFF" strokeOpacity="0.7" strokeWidth="1.1" />
      <circle cx="16" cy="17.6" r="3.5" fill={`url(#gcb-orb-${uid})`} />
      <path
        d="M9.6 23.2V14.6C9.6 11 12.4 8.3 16 8.3C19.6 8.3 22.4 11 22.4 14.6V23.2"
        stroke="#F1F2FF"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
      <path d="M16 8.3V6.7" stroke="#F1F2FF" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="8.1" y="22.6" width="15.8" height="2.6" rx="1.3" fill="#C9CCF7" />
    </svg>
  );
}

/* -----------------------------------------------------------------------------
   Workbench Chrome
   ----------------------------------------------------------------------------- */

export function IconSidebarLeft({ size = 15, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <rect x="2" y="2.75" width="12" height="10.5" rx="2.2" />
      <path d="M6.2 2.75V13.25" />
      <path d="M3.7 5.4H4.6M3.7 7.4H4.6" strokeWidth={1.2} />
    </BaseIcon>
  );
}

export function IconShield({ size = 14, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M8 1.9L3 3.85V7.5C3 10.75 5.1 13.4 8 14.25C10.9 13.4 13 10.75 13 7.5V3.85L8 1.9Z" />
      <path d="M5.9 8.05L7.35 9.5L10.3 6.45" />
    </BaseIcon>
  );
}

export function IconShieldAlert({ size = 15, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M8 1.9L3 3.85V7.5C3 10.75 5.1 13.4 8 14.25C10.9 13.4 13 10.75 13 7.5V3.85L8 1.9Z" />
      <path d="M8 5.4V8.5" />
      <circle cx="8" cy="10.75" r="0.55" fill="currentColor" stroke="none" />
    </BaseIcon>
  );
}

export function IconGlobe({ size = 13.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M2.4 8H13.6" />
      <path d="M8 2.3C9.55 3.9 10.35 5.9 10.35 8C10.35 10.1 9.55 12.1 8 13.7C6.45 12.1 5.65 10.1 5.65 8C5.65 5.9 6.45 3.9 8 2.3Z" />
    </BaseIcon>
  );
}

export function IconSplitWorkspace({ size = 13.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <rect x="2" y="2.75" width="12" height="10.5" rx="2.2" />
      <path d="M8.6 2.75V13.25" />
      <path d="M2 8.1H8.6" />
    </BaseIcon>
  );
}

export function IconCodeTerminal({ size = 13.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <rect x="2" y="2.75" width="12" height="10.5" rx="2.2" />
      <path d="M4.9 6.2L6.9 8L4.9 9.8" />
      <path d="M8.4 10H11.1" />
    </BaseIcon>
  );
}

export function IconFileTree({ size = 14, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <rect x="2" y="2.75" width="12" height="10.5" rx="2.2" />
      <path d="M6.2 2.75V13.25" />
      <path d="M8.4 5.9H11.6M8.4 8H11.6M8.4 10.1H10.6" strokeWidth={1.2} />
    </BaseIcon>
  );
}

export function IconEditorPane({ size = 14, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <rect x="2" y="2.75" width="12" height="10.5" rx="2.2" />
      <path d="M2 8.6H14" />
      <path d="M4.4 5.4H8.2" strokeWidth={1.2} />
    </BaseIcon>
  );
}

export function IconKillSwitch({ size = 13.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M8 2.3V7.5" strokeWidth={1.55} />
      <path d="M4.7 4.35C3.45 5.25 2.7 6.7 2.7 8.35C2.7 11.3 5.05 13.6 8 13.6C10.95 13.6 13.3 11.3 13.3 8.35C13.3 6.7 12.55 5.25 11.3 4.35" />
    </BaseIcon>
  );
}

export function IconSettings({ size = 14.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M2.5 4.5H4.05M6.95 4.5H13.5M2.5 8H9.05M11.95 8H13.5M2.5 11.5H5.35M8.25 11.5H13.5" />
      <circle cx="5.5" cy="4.5" r="1.45" />
      <circle cx="10.5" cy="8" r="1.45" />
      <circle cx="6.8" cy="11.5" r="1.45" />
    </BaseIcon>
  );
}

export function IconFolder({
  size = 13.5,
  open = false,
  className
}: IconProps & { open?: boolean }): React.JSX.Element {
  if (open) {
    return (
      <BaseIcon size={size} className={className} strokeWidth={1.3}>
        <path d="M2.2 11.8V4.2C2.2 3.55 2.75 3 3.4 3H6.1L7.3 4.3H12.4C13.05 4.3 13.6 4.85 13.6 5.5V6.6" />
        <path d="M2.3 12.5L3.85 6.85H14.1L12.6 12.5H2.3Z" />
      </BaseIcon>
    );
  }
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <path d="M2.3 4.2C2.3 3.55 2.85 3 3.5 3H6.2L7.4 4.3H12.5C13.15 4.3 13.7 4.85 13.7 5.5V11.8C13.7 12.45 13.15 13 12.5 13H3.5C2.85 13 2.3 12.45 2.3 11.8V4.2Z" />
    </BaseIcon>
  );
}

export function IconFile({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.25}>
      <path d="M4 2.3H9.6L12.5 5.2V13.2C12.5 13.6 12.1 14 11.7 14H4C3.6 14 3.2 13.6 3.2 13.2V3.1C3.2 2.7 3.6 2.3 4 2.3Z" />
      <path d="M9.4 2.4V5.4H12.4" />
    </BaseIcon>
  );
}

export function IconFileText({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.25}>
      <path d="M4 2.3H9.6L12.5 5.2V13.2C12.5 13.6 12.1 14 11.7 14H4C3.6 14 3.2 13.6 3.2 13.2V3.1C3.2 2.7 3.6 2.3 4 2.3Z" />
      <path d="M9.4 2.4V5.4H12.4" />
      <path d="M5.4 8.2H10.2M5.4 10.6H8.9" />
    </BaseIcon>
  );
}

export function IconFilePlus({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <path d="M3.8 2.2H9.5L12.4 5.1V13C12.4 13.5 12 13.8 11.6 13.8H3.8C3.4 13.8 3 13.5 3 13V3C3 2.5 3.4 2.2 3.8 2.2Z" />
      <path d="M7.7 6.8V10.8M5.7 8.8H9.7" />
    </BaseIcon>
  );
}

export function IconFolderPlus({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <path d="M2.2 4.1C2.2 3.5 2.7 3 3.3 3H6L7.2 4.2H12.7C13.3 4.2 13.8 4.7 13.8 5.3V11.9C13.8 12.5 13.3 13 12.7 13H3.3C2.7 13 2.2 12.5 2.2 11.9V4.1Z" />
      <path d="M8 6.7V10.5M6.1 8.6H9.9" />
    </BaseIcon>
  );
}

export function IconRefresh({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M13 8A5 5 0 1 1 11.6 4.5M13 3V5.8H10.2" />
    </BaseIcon>
  );
}

export function IconExternal({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M6.4 3.4H12.6V9.6M12.3 3.7L4 12" />
    </BaseIcon>
  );
}

export function IconCheck({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.7}>
      <path d="M3.5 8.3L6.6 11.4L12.6 4.8" />
    </BaseIcon>
  );
}

export function IconCross({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.6}>
      <path d="M4.6 4.6L11.4 11.4M11.4 4.6L4.6 11.4" />
    </BaseIcon>
  );
}

export function IconLock({ size = 11.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <rect x="3.3" y="7.2" width="9.4" height="6.3" rx="1.6" />
      <path d="M5.4 7.2V5.2C5.4 3.8 6.5 2.7 8 2.7C9.5 2.7 10.6 3.8 10.6 5.2V7.2" />
    </BaseIcon>
  );
}

export function IconMoon({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M12.9 10.1A5.4 5.4 0 0 1 5.9 3.1A5.5 5.5 0 1 0 12.9 10.1Z" />
    </BaseIcon>
  );
}

export function IconSun({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <circle cx="8" cy="8" r="2.7" />
      <path d="M8 2V3.3M8 12.7V14M2 8H3.3M12.7 8H14M3.8 3.8L4.7 4.7M11.3 11.3L12.2 12.2M12.2 3.8L11.3 4.7M4.7 11.3L3.8 12.2" />
    </BaseIcon>
  );
}

export function IconMonitor({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <rect x="2.2" y="2.9" width="11.6" height="8" rx="1.6" />
      <path d="M6 13.4H10M8 10.9V13.4" />
    </BaseIcon>
  );
}

export function IconEdit({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <path d="M11.1 2.6L13.4 4.9L5.6 12.7H3.3V10.4L11.1 2.6Z" />
      <path d="M9.6 4.1L11.9 6.4" />
    </BaseIcon>
  );
}

export function IconTrash({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <path d="M3.2 4.4H12.8M6.2 4.4V3.1C6.2 2.7 6.5 2.4 6.9 2.4H9.1C9.5 2.4 9.8 2.7 9.8 3.1V4.4M4.4 4.4L4.9 12.8C4.9 13.3 5.3 13.6 5.7 13.6H10.3C10.7 13.6 11.1 13.3 11.1 12.8L11.6 4.4" />
      <path d="M6.9 6.8V11.1M9.1 6.8V11.1" strokeWidth={1.15} />
    </BaseIcon>
  );
}

export function IconUpgradeArrow({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.35}>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M8 10.9V5.4M5.6 7.5L8 5.1L10.4 7.5" />
    </BaseIcon>
  );
}

export function IconChevronDown({ size = 10, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} viewBox="0 0 12 12" strokeWidth={1.45}>
      <path d="M2.6 4.4L6 7.8L9.4 4.4" />
    </BaseIcon>
  );
}

export function IconChevronRight({ size = 10, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} viewBox="0 0 12 12" strokeWidth={1.45}>
      <path d="M4.4 2.6L7.8 6L4.4 9.4" />
    </BaseIcon>
  );
}

/* -----------------------------------------------------------------------------
   Navigation & Actions
   ----------------------------------------------------------------------------- */

export function IconPlus({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.55}>
      <path d="M8 3.2V12.8M3.2 8H12.8" />
    </BaseIcon>
  );
}

export function IconArrowLeft({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.5}>
      <path d="M12.8 8H3.4M7.2 4.1L3.3 8L7.2 11.9" />
    </BaseIcon>
  );
}

export function IconArrowRight({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.5}>
      <path d="M3.2 8H12.6M8.8 4.1L12.7 8L8.8 11.9" />
    </BaseIcon>
  );
}

export function IconArrowUp({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.5}>
      <path d="M8 12.8V3.4M4.1 7.2L8 3.3L11.9 7.2" />
    </BaseIcon>
  );
}

export function IconArrowDown({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.5}>
      <path d="M8 3.2V12.6M4.1 8.8L8 12.7L11.9 8.8" />
    </BaseIcon>
  );
}

export function IconSearch({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <circle cx="7.1" cy="7.1" r="4.3" />
      <path d="M10.3 10.3L13.4 13.4" />
    </BaseIcon>
  );
}

export function IconCopy({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <rect x="5.4" y="5.4" width="8" height="8" rx="1.8" />
      <path d="M10.6 5.2V3.9C10.6 3.1 10 2.6 9.3 2.6H3.9C3.2 2.6 2.6 3.1 2.6 3.9V9.3C2.6 10 3.2 10.6 3.9 10.6H5.2" />
    </BaseIcon>
  );
}

export function IconDownload({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M8 2.6V10M4.9 7L8 10.1L11.1 7" />
      <path d="M3 12.9H13" />
    </BaseIcon>
  );
}

export function IconUpload({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M8 10.4V3M4.9 6L8 2.9L11.1 6" />
      <path d="M3 12.9H13" />
    </BaseIcon>
  );
}

export function IconPlay({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M5.2 3.4L12.2 8L5.2 12.6V3.4Z" />
    </BaseIcon>
  );
}

export function IconPackage({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <path d="M8 1.9L13.3 4.8V11.2L8 14.1L2.7 11.2V4.8L8 1.9Z" />
      <path d="M2.9 4.9L8 7.7L13.1 4.9M8 7.7V13.9" />
      <path d="M5.4 3.4L10.6 6.3" strokeWidth={1.15} />
    </BaseIcon>
  );
}

export function IconLink({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M6.9 9.1L9.1 6.9" />
      <path d="M8.9 10.4L7.6 11.7C6.5 12.8 4.7 12.8 3.6 11.7V11.7C2.5 10.6 2.5 8.8 3.6 7.7L4.9 6.4" />
      <path d="M7.1 5.6L8.4 4.3C9.5 3.2 11.3 3.2 12.4 4.3V4.3C13.5 5.4 13.5 7.2 12.4 8.3L11.1 9.6" />
    </BaseIcon>
  );
}

export function IconEye({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M1.9 8C3.3 5.2 5.4 3.8 8 3.8C10.6 3.8 12.7 5.2 14.1 8C12.7 10.8 10.6 12.2 8 12.2C5.4 12.2 3.3 10.8 1.9 8Z" />
      <circle cx="8" cy="8" r="2" />
    </BaseIcon>
  );
}

export function IconBookmark({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M4.3 2.6H11.7V13.4L8 10.9L4.3 13.4V2.6Z" />
    </BaseIcon>
  );
}

/* -----------------------------------------------------------------------------
   Status & Feedback
   ----------------------------------------------------------------------------- */

export function IconCheckCircle({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <circle cx="8" cy="8" r="5.9" />
      <path d="M5.5 8.1L7.2 9.8L10.6 6.3" strokeWidth={1.5} />
    </BaseIcon>
  );
}

export function IconXCircle({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <circle cx="8" cy="8" r="5.9" />
      <path d="M6 6L10 10M10 6L6 10" strokeWidth={1.5} />
    </BaseIcon>
  );
}

export function IconAlertTriangle({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M7.05 2.75C7.47 2.02 8.53 2.02 8.95 2.75L14.05 11.6C14.47 12.33 13.94 13.25 13.1 13.25H2.9C2.06 13.25 1.53 12.33 1.95 11.6L7.05 2.75Z" />
      <path d="M8 6.1V8.9" strokeWidth={1.5} />
      <circle cx="8" cy="11" r="0.6" fill="currentColor" stroke="none" />
    </BaseIcon>
  );
}

export function IconInfo({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <circle cx="8" cy="8" r="5.9" />
      <path d="M8 7.3V11" strokeWidth={1.5} />
      <circle cx="8" cy="5.1" r="0.6" fill="currentColor" stroke="none" />
    </BaseIcon>
  );
}

export function IconLightbulb({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <path d="M6 11.2H10M6.5 13.4H9.5" />
      <path d="M5.9 11.2C5.9 9.9 5.1 9.3 4.6 8.5C4.2 7.9 4 7.2 4 6.5C4 4.3 5.8 2.6 8 2.6C10.2 2.6 12 4.3 12 6.5C12 7.2 11.8 7.9 11.4 8.5C10.9 9.3 10.1 9.9 10.1 11.2" />
    </BaseIcon>
  );
}

export function IconZap({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <path d="M8.9 1.9L3.4 9.1H7.7L7.1 14.1L12.6 6.9H8.3L8.9 1.9Z" />
    </BaseIcon>
  );
}

export function IconClock({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <circle cx="8" cy="8" r="5.9" />
      <path d="M8 4.8V8.2L10.2 9.6" />
    </BaseIcon>
  );
}

export function IconCpu({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <rect x="4" y="4" width="8" height="8" rx="1.6" />
      <rect x="6.3" y="6.3" width="3.4" height="3.4" rx="0.6" />
      <path d="M6.2 2.2V4M9.8 2.2V4M6.2 12V13.8M9.8 12V13.8M2.2 6.2H4M2.2 9.8H4M12 6.2H13.8M12 9.8H13.8" />
    </BaseIcon>
  );
}

export function IconCloud({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M4.6 12.4H11.6C13 12.4 14.1 11.3 14.1 9.9C14.1 8.6 13.1 7.5 11.8 7.4C11.5 5.3 9.9 3.8 7.9 3.8C6.2 3.8 4.8 4.9 4.3 6.5C2.9 6.7 1.9 7.9 1.9 9.4C1.9 11 3.1 12.4 4.6 12.4Z" />
    </BaseIcon>
  );
}

export function IconKey({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <circle cx="5.4" cy="10.6" r="2.8" />
      <path d="M7.4 8.6L13 3M11 5L12.6 6.6M9.6 6.4L10.9 7.7" />
    </BaseIcon>
  );
}

export function IconSparkle({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.25}>
      <path d="M8 2.2L9.2 6.1C9.3 6.4 9.6 6.7 9.9 6.8L13.8 8L9.9 9.2C9.6 9.3 9.3 9.6 9.2 9.9L8 13.8L6.8 9.9C6.7 9.6 6.4 9.3 6.1 9.2L2.2 8L6.1 6.8C6.4 6.7 6.7 6.4 6.8 6.1L8 2.2Z" />
    </BaseIcon>
  );
}

export function IconBroom({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <path d="M13.2 2.8L8.6 7.4" />
      <path d="M7.3 6.6L9.4 8.7C9.6 8.9 9.6 9.3 9.4 9.5L8.9 10C8.2 10.7 7.6 12 7.4 13.4L2.6 8.6C4 8.4 5.3 7.8 6 7.1L6.5 6.6C6.7 6.4 7.1 6.4 7.3 6.6Z" />
      <path d="M4.6 10.8L5.6 9.8" strokeWidth={1.15} />
    </BaseIcon>
  );
}

export function IconTerminalPrompt({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.5}>
      <path d="M3.2 4.6L6.6 8L3.2 11.4" />
      <path d="M8.2 11.6H12.8" />
    </BaseIcon>
  );
}

export function IconUnplug({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M2.6 13.4L5 11" />
      <path d="M11 5L13.4 2.6" />
      <path d="M4.2 8.2L7.8 11.8L6.6 13C5.6 14 4 14 3 13C2 12 2 10.4 3 9.4L4.2 8.2Z" />
      <path d="M11.8 7.8L8.2 4.2L9.4 3C10.4 2 12 2 13 3C14 4 14 5.6 13 6.6L11.8 7.8Z" />
    </BaseIcon>
  );
}

export function IconSnowflake({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <path d="M8 2V14M2.8 5L13.2 11M13.2 5L2.8 11" />
      <path d="M6.6 3L8 4.3L9.4 3M6.6 13L8 11.7L9.4 13" strokeWidth={1.15} />
    </BaseIcon>
  );
}

export function IconLayers({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className}>
      <path d="M8 2.4L13.6 5.4L8 8.4L2.4 5.4L8 2.4Z" />
      <path d="M2.4 8.2L8 11.2L13.6 8.2" />
      <path d="M2.4 10.9L8 13.9L13.6 10.9" />
    </BaseIcon>
  );
}

export function IconServer({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <rect x="2.6" y="2.8" width="10.8" height="4.4" rx="1.4" />
      <rect x="2.6" y="8.8" width="10.8" height="4.4" rx="1.4" />
      <path d="M5 5H5.6M5 11H5.6" strokeWidth={1.6} />
    </BaseIcon>
  );
}

export function IconFingerprint({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.25}>
      <path d="M4.1 4.4C5.1 3.4 6.5 2.8 8 2.8C11 2.8 13.2 5.1 13.2 8.1V8.8" />
      <path d="M2.8 7.2C2.9 6.6 3.1 6 3.4 5.5" />
      <path d="M5.3 12.9C5.9 11.6 6.1 10.2 6.1 8.6C6.1 7.5 6.9 6.6 8 6.6C9.1 6.6 9.9 7.5 9.9 8.6C9.9 10.4 9.6 12 8.9 13.4" />
      <path d="M3.4 10.9C3.8 10.1 4 9.3 4 8.4C4 6.2 5.8 4.6 8 4.6C10.2 4.6 11.9 6.3 11.9 8.4C11.9 9.9 11.7 11.3 11.2 12.6" />
      <path d="M8 8.6C8 10.6 7.6 12.4 6.8 13.9" />
    </BaseIcon>
  );
}

export function IconHardDrive({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.3}>
      <path d="M2.4 9.4L4.3 3.9C4.5 3.3 5 2.9 5.6 2.9H10.4C11 2.9 11.5 3.3 11.7 3.9L13.6 9.4" />
      <rect x="2.4" y="9.2" width="11.2" height="3.9" rx="1.3" />
      <path d="M10.6 11.15H11.2" strokeWidth={1.6} />
    </BaseIcon>
  );
}

/** Small animated activity spinner (honours `prefers-reduced-motion` via CSS). */
export function IconSpinner({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className ? `gc-spin ${className}` : 'gc-spin'} strokeWidth={1.6}>
      <path d="M8 2.4A5.6 5.6 0 1 1 2.4 8" />
    </BaseIcon>
  );
}

/**
 * Maps persisted bookmark glyph strings (legacy emoji such as '🛡️' / '🔍' / '🔖', or '✦')
 * to the unified line icon system at render time — stored data stays untouched.
 */
export function BookmarkGlyph({
  icon,
  size = 12,
  className
}: IconProps & { icon: string | undefined | null }): React.JSX.Element {
  const key = (icon ?? '').replace(/\uFE0F/g, '').trim();
  switch (key) {
    case '✦':
      return <IconSparkle size={size} className={className} />;
    case '🛡':
      return <IconShield size={size} className={className} />;
    case '🔍':
    case '🔎':
      return <IconSearch size={size} className={className} />;
    case '🌐':
      return <IconGlobe size={size} className={className} />;
    default:
      return <IconBookmark size={size} className={className} />;
  }
}

export function IconPause({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <BaseIcon size={size} className={className} strokeWidth={1.6}>
      <path d="M5.6 3.6V12.4M10.4 3.6V12.4" />
    </BaseIcon>
  );
}
