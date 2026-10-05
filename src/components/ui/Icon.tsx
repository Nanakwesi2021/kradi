/** Lucide-style 2px stroke icons from the approved design system. */
const PATHS = {
  plus: "M12 5v14M5 12h14",
  up: "M7 17 17 7M8 7h9v9",
  down: "M17 7 7 17M16 17H7V8",
  search: "M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14zM20 20l-4-4",
  qr: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2M14 18h2v2M18 18h2v2h-2",
  userplus: "M15 19c0-2.8-2.7-5-6-5s-6 2.2-6 5M9 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7zM19 8v6M16 11h6",
  back: "M19 12H5M12 19l-7-7 7-7",
  chev: "M9 6l6 6-6 6",
  home: "M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6",
  book: "M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2zM5 18a2 2 0 0 1 2-2h12M9 8h6",
  activity: "M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1",
  more: "M4 7h16M4 12h16M4 17h16",
  wifioff:
    "M3 3l18 18M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 5.2-2.8M19 12.9a10 10 0 0 0-2.3-1.7M2 9.3a15 15 0 0 1 4.2-2.6M22 9.3A15 15 0 0 0 11 5.1M12 20h.01",
  cloud: "M7 18a5 5 0 1 1 1-9.9A6 6 0 0 1 19.5 10 4 4 0 0 1 18 18zM9.5 13.5l2 2 3.5-3.5",
  refresh: "M20 11a8 8 0 0 0-14.9-3.5M4 4v4h4M4 13a8 8 0 0 0 14.9 3.5M20 20v-4h-4",
  check: "M5 12.5l4.5 4.5L19 7.5",
  alert: "M12 3.5l9.5 17h-19zM12 10v4.5M12 17.5h.01",
  x: "M6 6l12 12M18 6L6 18",
  phone: "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2",
  msg: "M4 5h16v11H9l-5 4z",
  bell: "M6 16v-5a6 6 0 1 1 12 0v5l2 2H4zM10 21h4",
  lock: "M6 11h12v10H6zM8 11V7a4 4 0 1 1 8 0v4",
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4",
  clock: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 7v5l3 2",
  undo: "M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3",
  users:
    "M16 19c0-2.5-2.5-4.5-5.5-4.5S5 16.5 5 19M10.5 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7zM17 11a3 3 0 0 0 0-6M20 19c0-2-1.2-3.6-3-4.2",
  sliders: "M4 6h9M17 6h3M4 12h3M11 12h9M4 18h12M20 18h0M15 4v4M9 10v4M18 16v4",
  chart: "M4 20V10M10 20V4M16 20v-7M3 20h18",
  store: "M4 9l1.5-5h13L20 9M4 9v11h16V9M4 9h16M9 20v-6h6v6",
  globe:
    "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z",
  bksp: "M9 5h11v14H9l-6-7zM12 9l6 6M18 9l-6 6",
  card: "M3 6h18v12H3zM3 10h18M7 15h3",
  cash: "M3 7h18v10H3zM12 10a2 2 0 1 0 0 4a2 2 0 0 0 0-4zM6 10v4M18 10v4",
  help: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 1-1 1.7M12 17h.01",
  logout: "M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10",
  send: "M4 12l16-8-6 16-3-7z",
  tag: "M4 4h8l8 8-8 8-8-8zM8.5 8.5h.01",
  flag: "M5 21V4M5 4h12l-2 4 2 4H5",
  user: "M18 20c0-3-2.7-5.5-6-5.5S6 17 6 20M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8z",
  pause: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM10 9v6M14 9v6",
  receipt: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6",
  edit: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4",
} as const;

export type IconName = keyof typeof PATHS;
/** Icons that point in the reading direction and must mirror in Arabic. */
const DIRECTIONAL: ReadonlySet<IconName> = new Set(["back", "chev", "undo", "bksp", "send", "logout"]);

export function Icon({
  name,
  size = 22,
  stroke = 2,
  className,
  label,
}: {
  name: IconName;
  size?: number;
  stroke?: number;
  className?: string;
  label?: string;
}) {
  const cls = [DIRECTIONAL.has(name) ? "dirflip" : "", className ?? ""].join(" ").trim() || undefined;
  return (
    <svg
      className={cls}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
