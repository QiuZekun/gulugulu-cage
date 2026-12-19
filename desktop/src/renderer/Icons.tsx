import React from 'react';

export interface IconProps {
  size?: number;
  className?: string;
}

export function IconSidebarLeft({ size = 15, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="2"
        y="2.5"
        width="12"
        height="11"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      <path d="M6 2.5V13.5" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function IconShield({ size = 14, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M8 1.8L2.8 3.9V7.6C2.8 10.9 5.0 13.7 8 14.5C11.0 13.7 13.2 10.9 13.2 7.6V3.9L8 1.8Z"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      <path
        d="M5.8 8.1L7.3 9.6L10.4 6.4"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconShieldAlert({ size = 15, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M8 1.8L2.8 3.9V7.6C2.8 10.9 5.0 13.7 8 14.5C11.0 13.7 13.2 10.9 13.2 7.6V3.9L8 1.8Z"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      <path
        d="M8 5.3V8.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="8" cy="11" r="0.85" fill="currentColor" />
    </svg>
  );
}

export function IconGlobe({ size = 13.5, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeWidth="1.35" />
      <path d="M2.5 8H13.5" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M8 2.3C9.6 3.9 10.4 5.9 10.4 8C10.4 10.1 9.6 12.1 8 13.7C6.4 12.1 5.6 10.1 5.6 8C5.6 5.9 6.4 3.9 8 2.3Z"
        stroke="currentColor"
        strokeWidth="1.3"
      />
    </svg>
  );
}

export function IconSplitWorkspace({ size = 13.5, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="2"
        y="2.5"
        width="12"
        height="11"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path d="M8.5 2.5V13.5" stroke="currentColor" strokeWidth="1.35" />
      <path d="M2 8.2H8.5" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export function IconCodeTerminal({ size = 13.5, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="2"
        y="2.5"
        width="12"
        height="11"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path
        d="M4.8 6.2L6.9 8L4.8 9.8"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8.3 10H11.2"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconFileTree({ size = 14, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M2.5 3.8C2.5 3.1 3.1 2.5 3.8 2.5H6.2L7.4 3.8H12.2C12.9 3.8 13.5 4.4 13.5 5.1V11.8C13.5 12.5 12.9 13.1 12.2 13.1H3.8C3.1 13.1 2.5 12.5 2.5 11.8V3.8Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconEditorPane({ size = 14, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="2"
        y="2.5"
        width="12"
        height="11"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path d="M2 8.5H14" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

export function IconKillSwitch({ size = 13.5, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M8 2.2V7.6"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
      <path
        d="M4.6 4.3C3.3 5.2 2.6 6.7 2.6 8.4C2.6 11.4 5.0 13.8 8 13.8C11.0 13.8 13.4 11.4 13.4 8.4C13.4 6.7 12.7 5.2 11.4 4.3"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconSettings({ size = 14.5, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M2.5 4.5H13.5M2.5 8H13.5M2.5 11.5H13.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
      <circle
        cx="5.5"
        cy="4.5"
        r="1.45"
        fill="var(--surface-1)"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <circle
        cx="10.5"
        cy="8"
        r="1.45"
        fill="var(--surface-1)"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <circle
        cx="6.8"
        cy="11.5"
        r="1.45"
        fill="var(--surface-1)"
        stroke="currentColor"
        strokeWidth="1.35"
      />
    </svg>
  );
}

export function IconFolder({
  size = 13.5,
  open = false,
  className
}: IconProps & { open?: boolean }): React.JSX.Element {
  if (open) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        className={className}
        aria-hidden="true"
      >
        <path
          d="M2.2 4.2C2.2 3.5 2.8 3 3.4 3H6.1L7.3 4.3H12.4C13.1 4.3 13.6 4.8 13.6 5.5V6.5H3.6L2.2 12.2V4.2Z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path
          d="M2.3 12.5L3.8 6.8H14.1L12.6 12.5H2.3Z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M2.3 4.2C2.3 3.5 2.8 3 3.5 3H6.2L7.4 4.3H12.5C13.2 4.3 13.7 4.8 13.7 5.5V11.8C13.7 12.5 13.2 13 12.5 13H3.5C2.8 13 2.3 12.5 2.3 11.8V4.2Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconFile({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M4 2.3H9.6L12.5 5.2V13.2C12.5 13.6 12.1 14 11.7 14H4C3.6 14 3.2 13.6 3.2 13.2V3.1C3.2 2.7 3.6 2.3 4 2.3Z"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path
        d="M9.4 2.4V5.4H12.4"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconFilePlus({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M3.8 2.2H9.5L12.4 5.1V13C12.4 13.5 12 13.8 11.6 13.8H3.8C3.4 13.8 3 13.5 3 13V3C3 2.5 3.4 2.2 3.8 2.2Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path
        d="M7.7 6.8V10.8M5.7 8.8H9.7"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconFolderPlus({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M2.2 4.1C2.2 3.5 2.7 3 3.3 3H6L7.2 4.2H12.7C13.3 4.2 13.8 4.7 13.8 5.3V11.9C13.8 12.5 13.3 13 12.7 13H3.3C2.7 13 2.2 12.5 2.2 11.9V4.1Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path
        d="M8 6.7V10.5M6.1 8.6H9.9"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconRefresh({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M13 8A5 5 0 1 1 11.6 4.5M13 3V5.8H10.2"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconExternal({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M6.2 3.5H12.5V9.8M12.2 3.8L3.8 12.2"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconCheck({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M3.5 8.3L6.6 11.4L12.6 4.8"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconCross({ size = 13, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconLock({ size = 11.5, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="3.3"
        y="7.2"
        width="9.4"
        height="6.3"
        rx="1.6"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path
        d="M5.4 7.2V5.2C5.4 3.8 6.5 2.7 8 2.7C9.5 2.7 10.6 3.8 10.6 5.2V7.2"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconMoon({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M12.9 10.1A5.4 5.4 0 0 1 5.9 3.1A5.5 5.5 0 1 0 12.9 10.1Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconSun({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="2.7" stroke="currentColor" strokeWidth="1.35" />
      <path
        d="M8 2V3.3M8 12.7V14M2 8H3.3M12.7 8H14M3.8 3.8L4.7 4.7M11.3 11.3L12.2 12.2M12.2 3.8L11.3 4.7M4.7 11.3L3.8 12.2"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function IconEdit({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M11.1 2.6L13.4 4.9L5.6 12.7H3.3V10.4L11.1 2.6Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconTrash({ size = 12, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M3.2 4.4H12.8M6.2 4.4V3.1C6.2 2.7 6.5 2.4 6.9 2.4H9.1C9.5 2.4 9.8 2.7 9.8 3.1V4.4M4.4 4.4L4.9 12.8C4.9 13.3 5.3 13.6 5.7 13.6H10.3C10.7 13.6 11.1 13.3 11.1 12.8L11.6 4.4"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconUpgradeArrow({ size = 12.5, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M8 10.9V5.4M5.6 7.5L8 5.1L10.4 7.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconChevronDown({ size = 10, className }: IconProps): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M2.6 4.4L6 7.8L9.4 4.4"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
