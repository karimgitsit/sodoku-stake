import type { ReactNode } from 'react';

interface IconProps {
  size?: number;
}

function Icon({ size = 22, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

export const HomeIcon = (props: IconProps) => (
  <Icon {...props}><path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z" /></Icon>
);

export const PuzzleIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="4" y="4" width="16" height="16" rx="2" />
    <path d="M4 9.3h16M4 14.7h16M9.3 4v16M14.7 4v16" />
  </Icon>
);

export const RanksIcon = (props: IconProps) => (
  <Icon {...props}><path d="M5 20v-7h4v7M10 20V5h4v15M15 20V10h4v10" /></Icon>
);

export const ProfileIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="12" cy="8" r="4" />
    <path d="M4.5 20c1-4 4-6 7.5-6s6.5 2 7.5 6" />
  </Icon>
);

export const UndoIcon = (props: IconProps) => (
  <Icon {...props}><path d="M4 7v5h5" /><path d="M20 17a8 8 0 0 0-13.5-7.5L4 12" /></Icon>
);

export const ClearIcon = (props: IconProps) => (
  <Icon {...props}><path d="M9 5h11v14H9l-6-7z" /><path d="M12 9.5l5 5M17 9.5l-5 5" /></Icon>
);

export const NotesIcon = (props: IconProps) => (
  <Icon {...props}><path d="M4 20l1-4L16 5l3 3L8 19z" /></Icon>
);

export const RevealIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M9 18h6M10 21h4" />
    <path d="M12 3a6 6 0 0 0-3.5 10.900V15h7v-1.100A6 6 0 0 0 12 3z" />
  </Icon>
);

export const BackIcon = (props: IconProps) => (
  <Icon {...props}><path d="M15 5l-7 7 7 7" /></Icon>
);

export const ChevronDownIcon = (props: IconProps) => (
  <Icon {...props}><path d="M5 9l7 7 7-7" /></Icon>
);

export const ShareIcon = (props: IconProps) => (
  <Icon {...props}><path d="M12 15V4M8 8l4-4 4 4M5 13v6h14v-6" /></Icon>
);

export const ShieldIcon = (props: IconProps) => (
  <Icon {...props}><path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z" /><path d="M9 12l2 2 4-4" /></Icon>
);

export const CheckIcon = (props: IconProps) => (
  <Icon {...props}><path d="M5 12.5l4.5 4.5L19 7.5" /></Icon>
);

export const BellIcon = (props: IconProps) => (
  <Icon {...props}><path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4" /></Icon>
);

export function HeartIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width={30}
      height={30}
      viewBox="0 0 24 24"
      strokeWidth={2.6}
      strokeLinejoin="round"
      className={`stroke-ink transition-[fill] duration-300 ${filled ? 'fill-accent' : 'fill-tan'}`}
    >
      <path d="M12 20.5S3.5 15.5 3.5 9.300A4.6 4.6 0 0 1 12 6.800a4.6 4.6 0 0 1 8.5 2.500C20.5 15.5 12 20.5 12 20.500z" />
    </svg>
  );
}

export function FlameIcon({ size = 26 }: IconProps) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" className="shrink-0">
      <path
        fill="#f97316"
        d="M12.5 2c.6 3.6-1 5.2-2.6 7C8.3 10.8 6 12.8 6 16a6 6 0 0 0 12 0c0-2.6-1.3-4.6-2.4-6-.3 1.5-1 2.4-2.1 2.900C14.5 9.3 14.6 5 12.5 2z"
      />
    </svg>
  );
}

export function Logo() {
  return (
    <svg aria-hidden="true" width={44} height={47} viewBox="0 0 48 51" className="shrink-0">
      <rect y="3" width="48" height="48" rx="8" className="fill-edge" />
      <rect width="48" height="48" rx="8" className="fill-ink" />
      {Array.from({ length: 9 }, (_, i) => (
        <rect key={i} x={4 + (i % 3) * 14} y={4 + Math.floor(i / 3) * 14} width="12" height="12" rx="2" className="fill-tile" />
      ))}
      <text
        x="24"
        y="35"
        textAnchor="middle"
        fontSize="32"
        fontWeight="700"
        strokeWidth="5"
        paintOrder="stroke"
        className="fill-money stroke-ink"
      >
        $
      </text>
    </svg>
  );
}
