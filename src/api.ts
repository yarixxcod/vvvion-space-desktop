import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type TorrentStatus = "metadata" | "queued" | "downloading" | "checking" | "seeding" | "paused" | "completed" | "error";

export interface TorrentView {
  id: number;
  infoHash: string;
  name: string;
  status: TorrentStatus;
  progress: number;
  totalBytes: number;
  downloadedBytes: number;
  uploadedBytes: number;
  ratio: number;
  downloadBps: number;
  uploadBps: number;
  peers: number;
  seeds: number;
  etaSecs: number | null;
  outputFolder: string;
  error: string | null;
  addedAt: number;
  completedAt: number | null;
  fileCount: number;
  private: boolean;
  queuePosition: number;
  finished: boolean;
}

export interface FileView {
  index: number;
  path: string;
  length: number;
  downloaded: number;
  selected: boolean;
  highPriority: boolean;
  risky: boolean;
}

export interface TorrentDetails extends TorrentView {
  peerList: { ip: string; port: number; client: string | null; country: string | null; downloadBps: number | null; uploadBps: number | null }[];
  files: FileView[];
  trackersHint: string[];
}

export interface PreviewFile {
  index: number;
  path: string;
  length: number;
  risky: boolean;
}

export interface TorrentPreview {
  previewId: string;
  infoHash: string;
  name: string;
  totalBytes: number;
  fileCount: number;
  files: PreviewFile[];
  private: boolean;
  alreadyAdded: boolean;
  defaultFolder: string;
  freeSpace: number | null;
}

export interface EngineSummary {
  total: number;
  downloading: number;
  seeding: number;
  downloadBps: number;
  uploadBps: number;
  dhtEnabled: boolean;
  listenPort: number | null;
  effectiveDownloadLimitKib: number;
  effectiveUploadLimitKib: number;
  scheduleActive: boolean;
}

export interface SpeedSchedule {
  enabled: boolean;
  startHour: number;
  endHour: number;
  downloadLimitKib: number;
  uploadLimitKib: number;
}

export interface TorrentSettings {
  downloadDir: string;
  maxActiveDownloads: number;
  downloadLimitKib: number;
  uploadLimitKib: number;
  schedule: SpeedSchedule;
  seedAfterComplete: boolean;
  seedRatioLimit: number;
  privacyMode: boolean;
  enableUtp: boolean;
  enableUpnp: boolean;
  listenPort: number;
  peerLimit: number;
  preferredCountries: string[];
  undesiredCountries: string[];
  notifyOnComplete: boolean;
  viaVpn: boolean;
}

export interface AppSettings {
  closeToTray: boolean;
  startMinimized: boolean;
  autostart: boolean;
  theme: "system" | "dark" | "light";
  zoom: number;
  magnetHandler: boolean;
  globalMediaKeys: boolean;
  checkUpdates: boolean;
  downloadsDir: string;
  notifyDownloads: boolean;
  lastPath: string;
  sidebarCompact: boolean;
  /** Global shortcut for a new question; "" is off. */
  quickKey: string;
  taskbarProgress: boolean;
}

/** What the site shows now; the header and the side menu of the program follow it. */
export interface SiteBars {
  tab: string;
  title: string;
  back: boolean;
  unread: number;
  admin: boolean;
  search: boolean;
  me: { name: string; image: string | null } | null;
}

export interface SiteCall {
  id: string;
  phase: "incoming" | "dialing" | "connecting" | "talking" | "weak";
  name: string;
  image: string | null;
  video: boolean;
  since: number | null;
  microphone: boolean;
}

export type HeaderAction = "back" | "reload" | "search" | "account" | "menu" | "call-open" | "call-answer" | "call-answer-voice" | "call-end" | "call-microphone";

export interface HistoryEntry {
  infoHash: string;
  name: string;
  totalBytes: number;
  folder: string;
  addedAt: number;
  completedAt: number | null;
  removedAt: number | null;
}

export interface SiteDownload {
  id: number;
  url: string;
  fileName: string;
  path: string;
  state: "active" | "done" | "failed";
  startedAt: number;
  finishedAt: number | null;
  risky: boolean;
}

export interface MediaState {
  playing: boolean;
  title: string;
  artist: string;
}

export interface UpdateProgress {
  version: string;
  phase: "downloading" | "verifying" | "failed";
  downloaded: number;
  total: number | null;
  bytesPerSecond: number;
}

export interface UpdateInfo {
  version: string;
  notes: string | null;
  date: string | null;
}

export interface AppInfo {
  version: string;
  site: string;
  dataDir: string;
  platform: string;
  exe: string;
  updateCheckedAt: number | null;
  updateFailed: string | null;
}

export type VpnAccountState = "loading" | "ready" | "empty" | "guest" | "unavailable" | "blocked" | "expired" | "exhausted";

export interface VpnAccountStatus {
  state: VpnAccountState;
  message: string | null;
}

export interface VpnProfile {
  id: string; name: string; subscription: boolean; updated: number;
  quota: { upload: number | null; download: number | null; total: number | null; expire: number | null };
  nodes: { name: string; kind: string; transport: string; warning: string | null; supported: boolean }[];
}

export interface VpnSettings {
  routing: "all" | "regionalDirect" | "blockedOnly";
  direct: string; proxy: string; block: string; doh: string;
  fragment: boolean; autoconnect: boolean; reconnect: boolean;
  upMbps: number; downMbps: number; urltestMinutes: number;
  capture: "systemProxy" | "tun";
}

export interface VpnStatus {
  connected: boolean; reconnecting: boolean; selected: string; active: string | null; uptime: number; error: string | null;
  mode: "systemProxy" | "tun";
  phase: "off" | "connecting" | "elevating" | "up" | "reconnecting" | "error" | "denied" | "unavailable";
}

/** Counted by the app on this computer, in bytes. */
export interface VpnUsage { since: number; upload: number; download: number; recent: number }

export interface VpnSnapshot {
  usage: Record<string, VpnUsage>;
  status: VpnStatus;
  traffic: { upload: number; download: number; up: number; down: number };
  connections: { id: string; host: string; chains: string[]; rule: string; upload: number; download: number; start: string }[];
}

export const api = {
  vpnSettings: () => invoke<VpnSettings>("vpn_settings"),
  vpnSetCapture: (capture: VpnSettings["capture"]) => invoke<void>("vpn_save_settings", { capture }),
  vpnSaveSettings: (settings: VpnSettings) => invoke<void>("vpn_save_settings", { settings }),
  vpnAccountStatus: () => invoke<VpnAccountStatus>("vpn_account_status"),
  vpnSyncAccount: () => invoke<void>("vpn_sync_account"),
  vpnList: () => invoke<VpnProfile[]>("vpn_list"),
  vpnPreview: (text?: string) => invoke<VpnProfile>("vpn_preview", { text: text ?? null }),
  vpnImport: (id: string, connect: boolean) => invoke<VpnProfile[]>("vpn_import", { id, connect }),
  vpnRefresh: (id: string) => invoke<VpnProfile[]>("vpn_refresh", { id }),
  vpnRemove: (id: string) => invoke<VpnProfile[]>("vpn_remove", { id }),
  vpnRename: (id: string, name: string) => invoke<VpnProfile[]>("vpn_rename", { id, name }),
  vpnUsageReset: (id: string) => invoke<void>("vpn_usage_reset", { id }),
  vpnConnect: (tag: string) => invoke<VpnStatus>("vpn_connect", { tag }),
  vpnDisconnect: () => invoke<VpnStatus>("vpn_disconnect"),
  vpnSelect: (tag: string) => invoke<VpnStatus>("vpn_select", { tag }),
  vpnSnapshot: (connections: boolean) => invoke<VpnSnapshot>("vpn_snapshot", { connections }),
  vpnDiagnostics: (tag: string) => invoke<{ tcp: boolean | null; latency: number | null; dns: boolean; received: number; wininet: string | null }>("vpn_diagnostics", { tag }),
  vpnCheckLatency: (tags: string[]) => invoke<Record<string, number | null>>("vpn_check_latency", { tags }),
  vpnCloseConnection: (id: string) => invoke<void>("vpn_close_connection", { id }),
  shellReady: () => invoke<void>("shell_ready"),
  appInfo: () => invoke<AppInfo>("app_info"),
  appSettings: () => invoke<AppSettings>("app_settings_get"),
  setAppSettings: (settings: AppSettings) => invoke<AppSettings>("app_settings_set", { settings }),
  checkUpdate: () => invoke<UpdateInfo | null>("app_check_update"),
  installUpdate: () => invoke<void>("app_install_update"),
  updateProgress: () => invoke<UpdateProgress | null>("app_update_progress"),
  updateReady: () => invoke<UpdateInfo | null>("app_update_ready"),
  quit: () => invoke<void>("app_quit"),
  pickFolder: (start?: string) => invoke<string | null>("app_pick_folder", { start: start || null }),
  siteGo: (path: string) => invoke<void>("site_go", { path }),
  setMode: (mode: "site" | "native") => invoke<void>("set_view_mode", { mode }),
  windowControl: (action: WindowAction) => invoke<void>("window_control", { action }),
  windowState: () => invoke<WindowInfo>("window_state"),
  siteBars: () => invoke<SiteBars | null>("site_bars"),
  siteCall: () => invoke<SiteCall | null>("site_call"),
  header: (action: HeaderAction) => invoke<void>("header_action", { action }),
  media: (action: "toggle" | "nexttrack" | "previoustrack") => invoke<void>("media_control", { action }),
  mediaState: () => invoke<MediaState>("media_state"),
  downloads: () => invoke<SiteDownload[]>("downloads_list"),
  openDownload: (id: number) => invoke<void>("downloads_open", { id }),
  revealDownload: (id: number) => invoke<void>("downloads_reveal", { id }),
  clearDownloads: () => invoke<void>("downloads_clear"),
  engineStatus: () => invoke<{ ready: boolean; error: string | null }>("torrent_engine_status"),
  previewMagnet: (magnet: string) => invoke<TorrentPreview>("torrent_preview_magnet", { magnet }),
  previewFile: (path: string) => invoke<TorrentPreview>("torrent_preview_file", { path }),
  pickTorrent: () => invoke<TorrentPreview | null>("torrent_pick_file"),
  add: (request: { previewId: string; folder: string; selected: number[]; highPriority: number[]; startPaused: boolean }) =>
    invoke<TorrentView>("torrent_add", { request }),
  list: () => invoke<TorrentView[]>("torrent_list"),
  summary: () => invoke<EngineSummary>("torrent_summary"),
  details: (id: number) => invoke<TorrentDetails>("torrent_details", { id }),
  pause: (id: number) => invoke<void>("torrent_pause", { id }),
  resume: (id: number) => invoke<void>("torrent_resume", { id }),
  remove: (id: number, deleteFiles: boolean, confirmed: boolean) => invoke<void>("torrent_remove", { id, deleteFiles, confirmed }),
  recheck: (id: number) => invoke<void>("torrent_recheck", { id }),
  setFiles: (id: number, selected: number[], highPriority: number[]) => invoke<void>("torrent_set_files", { id, selected, highPriority }),
  move: (id: number, direction: "top" | "up" | "down" | "bottom") => invoke<void>("torrent_move", { id, direction }),
  setSeeding: (id: number, on: boolean) => invoke<void>("torrent_set_seeding", { id, on }),
  openFolder: (id: number) => invoke<void>("torrent_open_folder", { id }),
  torrentSettings: () => invoke<TorrentSettings>("torrent_settings_get"),
  setTorrentSettings: (settings: TorrentSettings) =>
    invoke<{ settings: TorrentSettings; restartRequired: boolean }>("torrent_settings_set", { settings }),
  history: () => invoke<HistoryEntry[]>("torrent_history"),
  clearHistory: () => invoke<void>("torrent_clear_history"),
  freeSpace: (path: string) => invoke<number | null>("torrent_free_space", { path }),
};

export function on<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  return listen<T>(event, (e) => cb(e.payload));
}

export const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface WindowInfo {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
  /** Only icons in the side menu: by choice or because the window is narrow. */
  compact: boolean;
  /** Compact for lack of room. */
  narrow: boolean;
  theme: "system" | "light" | "dark" | string;
}

export type WindowAction = "showUpdates" | "minimize" | "toggleMaximize" | "toggleFullscreen" | "exitFullscreen" | "close";
