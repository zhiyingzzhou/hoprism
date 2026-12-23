import { z } from "zod";
import { tr } from "../i18n/messages.ts";
import {
  defaultPaths,
  languageOptions,
  maxLogEntries,
  noticePositions,
  tileKeys,
} from "../lib/preferences.ts";
import { skins } from "../lib/skins.ts";
import { fontOptions, hexColor, themeFields, validFontFamily } from "../lib/theme-fields.ts";
import { isStoredIcon, remoteIconURL } from "./proxies/group-icons.ts";
import { shells } from "./settings/proxy-access.ts";

const label = z.string().max(160);
const groupIconMappings = z.custom<Record<string, string | null>>(
  (value) =>
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([group, icon]) =>
        !!group.trim() &&
        (icon === null ||
          (typeof icon === "string" && (isStoredIcon(icon) || !!remoteIconURL(icon)))),
    ),
);
const fields = z
  .strictObject({
    enable_auto_backup_schedule: z.boolean(),
    auto_backup_interval_hours: z.int().min(1).max(168),
    auto_backup_on_change: z.boolean(),
    test_list: z
      .array(
        z.strictObject({
          uid: label,
          name: label,
          icon: z.string().max(16384),
          url: z.url({ protocol: /^https?$/ }).max(2048),
        }),
      )
      .max(64),
    menuOrder: z.array(z.string().max(32)).max(8),
    settingsMenuOrder: z.array(z.enum(["system", "clash", "basics", "advanced"])).max(4),
    hiddenSettingsItems: z.array(label).max(128),
    menu_icon: z.enum(["monochrome", "colorful", "disable"]),
    collapse_navbar: z.boolean(),
    notice_position: z.enum(noticePositions.map((option) => option.value)),
    pause_render_traffic_stats_on_blur: z.boolean(),
    traffic_graph: z.boolean(),
    enable_memory_usage: z.boolean(),
    profileOrder: z.array(label).max(2048),
    homeCards: z.record(label, z.boolean().nullable()),
    theme: z.enum(["light", "dark", "system"]),
    skin: z.enum(skins),
    language: z.enum(languageOptions.map((option) => option.value)),
    start_page: z.enum(defaultPaths),
    env_type: z.enum(shells),
    testUrl: z.url({ protocol: /^https?$/ }),
    testTimeout: z.int().min(500).max(20000),
    enable_auto_delay_detection: z.boolean(),
    auto_delay_detection_interval_minutes: z.int().min(1).max(1440),
    proxy_layout_column: z.int().min(0).max(6),
    proxy_group_tools_position: z.enum(["left", "right"]),
    auto_close_connection: z.boolean(),
    auto_close_connection_on_mode_change: z.boolean(),
    enable_hover_jump_navigator: z.boolean(),
    hover_jump_navigator_delay: z.int().min(0).max(5000),
    enable_group_icon: z.boolean(),
    twoColumnProxyGroup: z.boolean(),
    groupProxiesByProvider: z.boolean(),
    proxyGroupIcons: z.record(label, groupIconMappings),
    proxyGroupIconMargin: z.int().min(0).max(24),
    proxyGroupIconSize: z.int().min(12).max(48),
    groupTestUrlsByScope: z.record(
      z.string().max(512),
      z.record(label, z.union([z.literal(""), z.url({ protocol: /^https?$/ })]).nullable()),
    ),
    logLimit: z.int().min(20).max(maxLogEntries),
    folders: z.record(label, z.array(label).nullable()),
    groupTestUrls: z.record(
      label,
      z.union([z.literal(""), z.url({ protocol: /^https?$/ })]).nullable(),
    ),
    sourceLabels: z.record(label, z.record(label, label.nullable())),
    ruleOptions: z
      .strictObject({
        disconnect: z.boolean(),
        details: z.boolean(),
        node: z.boolean(),
        delay: z.boolean(),
        cards: z.boolean(),
      })
      .partial(),
    tileOrder: z.array(z.enum(tileKeys)).max(tileKeys.length),
    hiddenTiles: z.array(z.enum(tileKeys)).max(tileKeys.length),
    shortcuts: z.boolean(),
    keyboardShortcuts: z.record(z.string().max(64), z.string().max(64).nullable()),
    swipeInPages: z.boolean(),
    swipeInTabs: z.boolean(),
    manageHiddenGroup: z.boolean(),
    hiddenGroupMap: z.record(label, z.record(label, z.boolean().nullable())),
    proxySearchMode: z.enum(["group", "global"]),
    proxyProviderSearchMode: z.enum(["group", "global"]),
    hideUnavailableProxies: z.boolean(),
    proxySort: z.enum(["original", "name", "delay"]),
    proxyTestMode: z.enum(["core", "panel"]),
    shortcutPaths: z.array(z.string().max(32)).max(8),
    maintenance: z.boolean(),
    font: z.enum(fontOptions.map((option) => option.value)),
    font_family: z.string().refine(validFontFamily),
    ...Object.fromEntries(
      themeFields.map(({ key }) => [key, z.string().regex(hexColor).nullable()]),
    ),
  })
  .partial();
export function readPreferences(data: unknown) {
  const parsed = fields.safeParse(data);
  if (!parsed.success) throw Error(tr("pref.invalidFormat"));
  return parsed.data;
}
export async function fromAddress(input: string, signal: AbortSignal) {
  const address = new URL(input, location.origin);
  if (
    address.origin !== location.origin ||
    address.username ||
    address.password ||
    !address.pathname.endsWith(".json") ||
    address.pathname.startsWith("/api/")
  )
    throw Error(tr("pref.importSameOriginOnly"));
  const response = await fetch(address, {
    signal,
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    cache: "no-store",
  });
  if (response.status === 404) throw Error(tr("pref.importNotFound"));
  if (!response.ok || !response.body)
    throw Error(tr("pref.importHttpError", { status: response.status }));
  const reader = response.body.getReader();
  let received = 0,
    content = "";
  const decoder = new TextDecoder();
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      received += part.value.byteLength;
      if (received > 65536) {
        await reader.cancel();
        throw Error(tr("pref.importTooLarge"));
      }
      content += decoder.decode(part.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return readPreferences(JSON.parse(content + decoder.decode()));
  } catch {
    throw Error(tr("pref.invalidFile"));
  }
}
