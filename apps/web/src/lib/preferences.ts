import { resolveLanguage, tr } from "../i18n/messages.ts";

export { languageOptions } from "../i18n/messages.ts";

export const maxLogEntries = 5000;
export const noticePositions = [
  {
    value: "top-right",
    get label() {
      return tr("app.prefs.noticeTopRight");
    },
  },
  {
    value: "top-left",
    get label() {
      return tr("app.prefs.noticeTopLeft");
    },
  },
  {
    value: "bottom-right",
    get label() {
      return tr("app.prefs.noticeBottomRight");
    },
  },
  {
    value: "bottom-left",
    get label() {
      return tr("app.prefs.noticeBottomLeft");
    },
  },
] as const;
export const noticePosition = (value: unknown) =>
  noticePositions.find((option) => option.value === value)?.value ?? "top-right";

export const preferenceLanguage = (value: unknown): "zh-CN" | "en-US" => resolveLanguage(value);

export function logEntryLimit(value: unknown) {
  return Math.min(maxLogEntries, Math.max(20, Number(value) || 1000));
}

export const tiles = {
  get UPLOAD() {
    return tr("app.prefs.tileUpload");
  },
  get DOWNLOAD() {
    return tr("app.prefs.tileDownload");
  },
  get CONNECTIONS() {
    return tr("app.prefs.tileConnections");
  },
  get UPLOADED() {
    return tr("app.prefs.tileUploaded");
  },
  get DOWNLOADED() {
    return tr("app.prefs.tileDownloaded");
  },
  get MEMORY() {
    return tr("app.prefs.tileMemory");
  },
};
export type Tile = keyof typeof tiles;
export const tileKeys = Object.keys(tiles) as [Tile, ...Tile[]];
export function tileOrder(saved: unknown): Tile[] {
  const defaults = tileKeys;
  return [
    ...new Set([
      ...(Array.isArray(saved) ? saved.filter((key): key is Tile => defaults.includes(key)) : []),
      ...defaults,
    ]),
  ];
}
export const pageOptions = [
  {
    value: "/",
    get label() {
      return tr("nav./");
    },
  },
  {
    value: "/proxies",
    get label() {
      return tr("nav./proxies");
    },
  },
  {
    value: "/profile",
    get label() {
      return tr("nav./profile");
    },
  },
  {
    value: "/connections",
    get label() {
      return tr("nav./connections");
    },
  },
  {
    value: "/rules",
    get label() {
      return tr("nav./rules");
    },
  },
  {
    value: "/logs",
    get label() {
      return tr("nav./logs");
    },
  },
  {
    value: "/unlock",
    get label() {
      return tr("nav./unlock");
    },
  },
  {
    value: "/settings",
    get label() {
      return tr("nav./settings");
    },
  },
] as const;
export const defaultPaths: string[] = pageOptions.map((page) => page.value);
export const startPage = (value: unknown) =>
  pageOptions.find((page) => page.value === value)?.value ?? "/";
export function shortcutPaths(saved: unknown) {
  return [
    ...new Set([
      ...(Array.isArray(saved) ? saved.filter((path) => defaultPaths.includes(path)) : []),
      ...defaultPaths,
    ]),
  ];
}
