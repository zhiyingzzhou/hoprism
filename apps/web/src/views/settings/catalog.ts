import { tr } from "@/i18n/messages";
import type { Backend } from "@/lib/api";
import { maxLogEntries } from "@/lib/preferences";
import { supportsRuntimeConfig, supportsRuntimeSettings } from "@/lib/queries/core";
import { skinOptions } from "@/lib/skins";
import { themeFields } from "@/lib/theme-fields";

export const helpText = {
  get import() {
    return tr("pref.helpImport");
  },
  get preferenceBackup() {
    return tr("pref.helpBackup");
  },
  get fakeIP() {
    return tr("cfg.helpFakeIp");
  },
  get noFakeIP() {
    return tr("cfg.helpNoFakeIp");
  },
  get sources() {
    return tr("cfg.helpSources");
  },
};

export const ports = [
  {
    key: "mixed-port",
    get label() {
      return tr("cfg.portMixed");
    },
  },
  {
    key: "socks-port",
    get label() {
      return tr("cfg.portSocks");
    },
  },
  {
    key: "port",
    get label() {
      return tr("cfg.portHttp");
    },
  },
  {
    key: "redir-port",
    get label() {
      return tr("cfg.portRedir");
    },
  },
  {
    key: "tproxy-port",
    get label() {
      return tr("cfg.portTproxy");
    },
  },
] as const;
export const logLevels = [
  { value: "debug", label: "Debug" },
  { value: "info", label: "Info" },
  { value: "warning", label: "Warn" },
  { value: "error", label: "Error" },
  { value: "silent", label: "Silent" },
];
export const runtimeFlags = [
  { key: "ipv6", label: "IPv6" },
  {
    key: "sniffing",
    get label() {
      return tr("cfg.flagSniffing");
    },
  },
  {
    key: "tcp-concurrent",
    get label() {
      return tr("cfg.flagTcpConcurrent");
    },
  },
  {
    key: "allow-lan",
    get label() {
      return tr("cfg.labelAllowLan");
    },
  },
] as const;
export function maintenanceCommands(
  kind: Backend["kind"],
): Array<readonly ["geo" | "clashCore" | "flushWeights", string]> {
  return [
    ["geo", tr("cfg.maintGeo")],
    ["clashCore", tr("cfg.labelClashCore")],
    ...(kind === "smart" ? ([["flushWeights", tr("cfg.maintFlushWeights")]] as const) : []),
  ];
}

export const tabs = {
  get preferences() {
    return tr("cfg.tabPreferences");
  },
  get core() {
    return tr("cfg.tabCore");
  },
  get backends() {
    return tr("cfg.tabBackends");
  },
  get users() {
    return tr("cfg.tabUsers");
  },
  get dns() {
    return tr("cfg.tabDns");
  },
} as const;
export type Tab = keyof typeof tabs;
export function visibleTabs(isAdmin: boolean): Tab[] {
  return (Object.keys(tabs) as Tab[]).filter(
    (tab) => isAdmin || (tab !== "backends" && tab !== "users"),
  );
}

export type MiscField = {
  label: string;
  hint?: string;
  id?: string;
} & (
  | {
      key: "logLimit" | "testTimeout" | "auto_delay_detection_interval_minutes";
      type: "number";
      initial: number;
      min: number;
      max: number;
    }
  | {
      key:
        | "auto_close_connection"
        | "auto_close_connection_on_mode_change"
        | "enable_auto_delay_detection";
      type: "check";
    }
  | { key: "proxy_layout_column"; type: "select" }
  | { key: "testUrl"; type: "url" }
);
export const nodeColumns: MiscField = {
  key: "proxy_layout_column",
  type: "select",
  get label() {
    return tr("pref.nodeColumns");
  },
};
export const closeOldConnections: MiscField = {
  key: "auto_close_connection",
  type: "check",
  get label() {
    return tr("pref.closeOldConnections");
  },
};
const latencyFields: readonly MiscField[] = [
  {
    key: "testUrl",
    type: "url",
    get label() {
      return tr("pref.testUrl");
    },
    id: anchor("latency"),
    get hint() {
      return tr("pref.testUrlHint");
    },
  },
  {
    key: "testTimeout",
    type: "number",
    get label() {
      return tr("pref.testTimeout");
    },
    get hint() {
      return tr("pref.testTimeoutHint");
    },
    min: 500,
    max: 20000,
    initial: 10000,
  },
  {
    key: "enable_auto_delay_detection",
    type: "check",
    get label() {
      return tr("pref.autoDelayDetection");
    },
    get hint() {
      return tr("pref.autoDelayDetectionHint");
    },
  },
  {
    key: "auto_delay_detection_interval_minutes",
    type: "number",
    get label() {
      return tr("pref.autoDelayInterval");
    },
    get hint() {
      return tr("pref.autoDelayIntervalHint");
    },
    min: 1,
    max: 1440,
    initial: 5,
  },
];
export const miscPreferenceFields: readonly MiscField[] = [
  {
    key: "logLimit",
    type: "number",
    get label() {
      return tr("pref.logLimit");
    },
    id: anchor("retention"),
    get hint() {
      return tr("pref.logLimitHint", { max: maxLogEntries });
    },
    min: 20,
    max: maxLogEntries,
    initial: 1000,
  },
  nodeColumns,
  ...latencyFields,
  closeOldConnections,
  {
    key: "auto_close_connection_on_mode_change",
    type: "check",
    get label() {
      return tr("pref.closeConnectionsOnModeChange");
    },
  },
];

type Setting = {
  label: string;
  tab: Tab | "dialog" | "home";
  words: string;
  capability?: "managed" | "runtime" | "runtime-config" | "maintenance";
  adminOnly?: boolean;
  operateRequired?: boolean;
};
export const catalog = {
  tun: {
    get label() {
      return tr("tun.mode");
    },
    tab: "home",
    get words() {
      return tr("tun.words");
    },
    capability: "runtime",
    operateRequired: true,
  },
  pac: {
    get label() {
      return tr("cfg.labelPac");
    },
    tab: "home",
    get words() {
      return tr("cfg.wordsPac");
    },
    capability: "runtime",
    operateRequired: true,
  },
  "allow-lan": {
    get label() {
      return tr("cfg.labelAllowLan");
    },
    tab: "home",
    get words() {
      return tr("cfg.wordsAllowLan");
    },
    capability: "runtime",
    operateRequired: true,
  },
  dnsOverride: {
    get label() {
      return tr("cfg.labelDnsOverride");
    },
    tab: "home",
    get words() {
      return tr("cfg.wordsDnsOverride");
    },
    capability: "managed",
    operateRequired: true,
  },
  ipv6: {
    label: "IPv6",
    tab: "home",
    get words() {
      return tr("cfg.wordsIpv6");
    },
    capability: "runtime",
    operateRequired: true,
  },
  "unified-delay": {
    get label() {
      return tr("cfg.labelUnifiedDelay");
    },
    tab: "home",
    get words() {
      return tr("cfg.wordsUnifiedDelay");
    },
    capability: "managed",
    operateRequired: true,
  },
  "log-level": {
    get label() {
      return tr("cfg.labelLogLevel");
    },
    tab: "home",
    get words() {
      return tr("cfg.wordsLogLevel");
    },
    capability: "runtime-config",
    operateRequired: true,
  },
  themeMode: {
    get label() {
      return tr("pref.themeMode");
    },
    tab: "home",
    get words() {
      return tr("pref.themeWords");
    },
  },
  envType: {
    get label() {
      return tr("cfg.labelCopyEnvType");
    },
    tab: "home",
    get words() {
      return tr("cfg.wordsCopyEnvType");
    },
    capability: "runtime",
  },
  startPage: {
    get label() {
      return tr("cfg.labelStartPage");
    },
    tab: "home",
    get words() {
      return tr("cfg.wordsStartPage");
    },
  },
  misc: {
    get label() {
      return tr("pref.miscTitle");
    },
    tab: "dialog",
    get words() {
      return `${tr("cfg.tabPreferences")} ${miscPreferenceFields.map((field) => field.label).join(" ")}`;
    },
  },
  skin: {
    get label() {
      return tr("pref.skin");
    },
    tab: "preferences",
    get words() {
      return `${tr("cfg.wordsSkin")} ${skinOptions.map((option) => tr(option.labelKey)).join(" ")}`;
    },
  },
  language: {
    get label() {
      return tr("settings.language");
    },
    tab: "home",
    get words() {
      return tr("cfg.wordsLanguage");
    },
  },
  theme: {
    get label() {
      return tr("cfg.labelTheme");
    },
    tab: "dialog",
    get words() {
      return `${tr("cfg.wordsTheme")} ${themeFields.map((field) => tr(field.labelKey)).join(" ")}`;
    },
  },
  appearance: {
    get label() {
      return tr("settings.appearanceTitle");
    },
    tab: "dialog",
    get words() {
      return tr("cfg.wordsAppearance");
    },
  },
  hotkeys: {
    get label() {
      return tr("cfg.labelHotkeys");
    },
    tab: "dialog",
    get words() {
      return tr("cfg.wordsHotkeys");
    },
  },
  gestures: {
    get label() {
      return tr("pref.swipeInPages");
    },
    tab: "preferences",
    get words() {
      return tr("cfg.wordsGestures");
    },
  },
  retention: {
    get label() {
      return tr("pref.logLimit");
    },
    tab: "preferences",
    get words() {
      return tr("cfg.wordsRetention");
    },
  },
  latency: {
    get label() {
      return tr("cfg.labelLatency");
    },
    tab: "preferences",
    get words() {
      return latencyFields.map((field) => field.label).join(" ");
    },
  },
  import: {
    get label() {
      return tr("pref.importFromUrlTitle");
    },
    tab: "preferences",
    get words() {
      return tr("pref.importUrlWords");
    },
  },
  ports: {
    get label() {
      return tr("cfg.labelPorts");
    },
    tab: "core",
    words: "mixed-port http socks-port redir-port tproxy-port",
    capability: "runtime",
    operateRequired: true,
  },
  clashCore: {
    get label() {
      return tr("cfg.labelClashCore");
    },
    tab: "dialog",
    get words() {
      return tr("cfg.wordsClashCore");
    },
    capability: "maintenance",
    operateRequired: true,
  },
  runtime: {
    get label() {
      return tr("cfg.labelRuntime");
    },
    tab: "core",
    get words() {
      return tr("cfg.wordsRuntime");
    },
  },
  maintenance: {
    get label() {
      return tr("cfg.labelMaintenance");
    },
    tab: "core",
    get words() {
      return tr("cfg.wordsMaintenance");
    },
    capability: "maintenance",
    operateRequired: true,
  },
  dns: {
    get label() {
      return tr("cfg.tabDns");
    },
    tab: "dns",
    get words() {
      return tr("cfg.wordsDns");
    },
    operateRequired: true,
  },
  backups: {
    get label() {
      return tr("settings.backups");
    },
    tab: "dialog",
    get words() {
      return tr("cfg.wordsBackups");
    },
    operateRequired: true,
  },
  webhooks: {
    get label() {
      return tr("settings.webhooks");
    },
    tab: "dialog",
    get words() {
      return tr("cfg.wordsWebhooks");
    },
    adminOnly: true,
  },
  auditLogs: {
    get label() {
      return tr("settings.auditLogs");
    },
    tab: "dialog",
    get words() {
      return tr("cfg.wordsAuditLogs");
    },
    adminOnly: true,
  },
  geoip: {
    get label() {
      return tr("settings.geoip");
    },
    tab: "dialog",
    get words() {
      return tr("cfg.wordsGeoip");
    },
    adminOnly: true,
  },
  systemUpdate: {
    get label() {
      return tr("settings.systemUpdate");
    },
    tab: "dialog",
    get words() {
      return tr("cfg.wordsSystemUpdate");
    },
    adminOnly: true,
  },
  config: {
    get label() {
      return tr("cfg.labelRuntimeProfile");
    },
    tab: "dialog",
    get words() {
      return tr("cfg.wordsRuntimeProfile");
    },
    capability: "managed",
  },
  users: {
    get label() {
      return tr("cfg.tabUsers");
    },
    tab: "users",
    get words() {
      return tr("cfg.wordsUsers");
    },
    adminOnly: true,
  },
  controllers: {
    get label() {
      return tr("cfg.tabBackends");
    },
    tab: "backends",
    get words() {
      return tr("cfg.wordsControllers");
    },
    adminOnly: true,
  },
  sources: {
    get label() {
      return tr("cfg.labelSources");
    },
    tab: "backends",
    get words() {
      return tr("cfg.wordsSources");
    },
    adminOnly: true,
  },
  fakeIP: {
    get label() {
      return tr("cfg.labelFakeIp");
    },
    tab: "backends",
    get words() {
      return tr("cfg.wordsFakeIp");
    },
    adminOnly: true,
  },
} as const satisfies Record<string, Setting>;
export type SettingKey = keyof typeof catalog;
export function isPersonalPreferenceSection(section: string | null | undefined) {
  return (
    section === "theme" ||
    section === "appearance" ||
    section === "hotkeys" ||
    section === "gestures"
  );
}
export function available(
  key: SettingKey,
  backend: Backend,
  maintenance: boolean,
  access?: { isAdmin?: boolean; canOperate?: boolean },
) {
  const item: Setting = catalog[key];
  if (item.adminOnly && access?.isAdmin === false) return false;
  if (item.operateRequired && access?.canOperate === false) return false;
  if (item.capability === "managed") return backend.managed;
  if (item.capability === "maintenance")
    return maintenance && ["mihomo", "smart"].includes(backend.kind);
  if (item.capability === "runtime-config") return supportsRuntimeConfig(backend);
  return item.capability !== "runtime" || supportsRuntimeSettings(backend);
}
export function searchSettings(
  term: string,
  backend: Backend,
  maintenance: boolean,
  access?: { isAdmin?: boolean; canOperate?: boolean },
) {
  const words = term.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const runtimeWords = supportsRuntimeSettings(backend) ? tr("cfg.wordsRuntimeCapable") : "";
  return (Object.keys(catalog) as SettingKey[]).filter(
    (key) =>
      available(key, backend, maintenance, access) &&
      words.every((word) =>
        `${catalog[key].label} ${catalog[key].words}${key === "runtime" ? runtimeWords : ""}`
          .toLowerCase()
          .includes(word),
      ),
  );
}
export function anchor(key: SettingKey) {
  return `setting-${key}`;
}
export function focusSetting(key: string | null) {
  if (!key || !Object.hasOwn(catalog, key)) return;
  const target = document.getElementById(anchor(key as SettingKey));
  if (!target) return;
  const control = target.matches("input,button,a")
    ? target
    : (target.querySelector<HTMLElement>("input:not([disabled]),button:not([disabled]),a") ??
      target);
  control.focus({ preventScroll: true });
  control.scrollIntoView({ block: "center", behavior: "instant" });
}
