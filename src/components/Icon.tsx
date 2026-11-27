// Minimal stroke icons (24×24), no external dependencies.
const PATHS: Record<string, string> = {
  home: "M3 11.5 12 4l9 7.5M5.5 10v9.5h13V10",
  chat: "M4 5h16v11H8l-4 4z",
  feed: "M4 5h16M4 12h16M4 19h10",
  play: "M7 4.5v15l12-7.5z",
  services: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  disk: "M4 7.5 12 4l8 3.5v9L12 20l-8-3.5zM4 7.5l8 3.5 8-3.5M12 11v9",
  bank: "M3 9.5 12 4l9 5.5M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18",
  shop: "M5 8h14l-1.2 11.5H6.2zM9 8V6.5a3 3 0 0 1 6 0V8",
  torrent: "M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4.5 15.5V20h15v-4.5",
  downloads: "M12 4v10m0 0-4-4m4 4 4-4M5 19h14",
  settings: "M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM19.4 13.5l1.6 1.2-2 3.4-1.9-.7a7.6 7.6 0 0 1-2 1.2L14.8 21h-4l-.3-2.4a7.6 7.6 0 0 1-2-1.2l-1.9.7-2-3.4 1.6-1.2a7.7 7.7 0 0 1 0-2.4L4.6 9.9l2-3.4 1.9.7a7.6 7.6 0 0 1 2-1.2L10.8 3h4l.3 2.4a7.6 7.6 0 0 1 2 1.2l1.9-.7 2 3.4-1.6 1.2a7.7 7.7 0 0 1 0 2.4z",
  back: "M14.5 6 8.5 12l6 6",
  forward: "M9.5 6l6 6-6 6",
  reload: "M19 12a7 7 0 1 1-2.1-5M19 4.5v4h-4",
  pause: "M8 5v14M16 5v14",
  resume: "M7 4.5v15l12-7.5z",
  folder: "M3.5 6.5h6l2 2h9v10h-17z",
  trash: "M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13",
  more: "M5.5 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M10.5 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M15.5 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0",
  plus: "M12 5v14M5 12h14",
  file: "M6 3.5h8l4 4v13H6zM14 3.5v4h4",
  magnet: "M6 4v7a6 6 0 0 0 12 0V4h-4v7a2 2 0 0 1-4 0V4zM6 8h4M14 8h4",
  close: "M6 6l12 12M18 6 6 18",
  check: "M5 12.5l4.5 4.5L19 7.5",
  star: "M12 4l2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z",
  up: "M12 19V5m0 0-6 6m6-6 6 6",
  down: "M12 5v14m0 0-6-6m6 6 6-6",
  next: "M6 5l9 7-9 7zM18 5v14",
  prev: "M18 5l-9 7 9 7zM6 5v14",
  warn: "M12 4 2.5 20h19zM12 10v4.5M12 17.5h.01",
  offline: "M3 3l18 18M8.5 16a5 5 0 0 1 7 0M5 12.5a10 10 0 0 1 4.5-2.4M19 12.5a10 10 0 0 0-3-1.9M2 9a15 15 0 0 1 4-2.5M22 9a15 15 0 0 0-9.5-3.9M12 19.5h.01",
  grid: "M4 6h16M4 12h16M4 18h16",
  cards: "M4 4h16v7H4zM4 13h16v7H4z",
  check2: "M4 12l5 5L20 6",
  shield: "M12 3.5 5 6.5v5c0 4.5 3 7.7 7 9 4-1.3 7-4.5 7-9v-5z",
  palette: "M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.8-.8 1.8-1.7 0-1.3-1.3-1.6-1.3-2.8 0-.9.7-1.5 1.7-1.5h2.3a4 4 0 0 0 4-4c0-4-3.8-7-8.5-7zM7.5 12h.01M9.5 8h.01M14.5 8h.01",
  window: "M3.5 5h17v14h-17zM3.5 9h17",
  bell: "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5h4",
  network: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM3.5 12h17M12 3.5c2.3 2.3 3.4 5.2 3.4 8.5s-1.1 6.2-3.4 8.5c-2.3-2.3-3.4-5.2-3.4-8.5S9.7 5.8 12 3.5z",
  info: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 11v5.5M12 7.8h.01",
  zoom: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20M8 10.5h5M10.5 8v5",
  sidebar: "M3.5 5h17v14h-17zM9 5v14",
  tray: "M4 13.5h4.5l1.5 2.5h4l1.5-2.5H20M4 13.5 6 5h12l2 8.5V19H4z",
  fullscreen: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  power: "M12 3.5v8M7 6.5a7 7 0 1 0 10 0",
  keyboard: "M3 7h18v10H3zM6.5 10.5h.01M9.5 10.5h.01M12.5 10.5h.01M15.5 10.5h.01M8 14h8",
  clock: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2",
  plug: "M9 3.5V8M15 3.5V8M6.5 8h11v3a5.5 5.5 0 0 1-11 0zM12 16.5v4",
};

export function Icon({ name, size = 20, className }: { name: keyof typeof PATHS | string; size?: number; className?: string }) {
  const d = PATHS[name] ?? PATHS.more;
  const filled = name === "play" || name === "resume" || name === "next" || name === "prev" || name === "more";
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={filled ? 0 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

export function Logo({ size = 34 }: { size?: number }) {
  return (
    <div className="logo" style={{ width: size, height: size }} aria-label="VVVion">
      <span className="logo-ring" />
      <span className="logo-ring2" />
      <span className="logo-core" />
    </div>
  );
}
