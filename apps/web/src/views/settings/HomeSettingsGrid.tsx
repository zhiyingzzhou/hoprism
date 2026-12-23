import { Fragment, type ReactNode } from "react";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { Empty } from "@/components/panel/Empty";
import { SettingList } from "@/components/settings/SettingComp";
import { useI18n } from "@/i18n";
import { tr } from "@/i18n/messages";
import type { Backend, Models } from "@/lib/api";
import { available, catalog } from "./catalog";
import "../settings-home.css";

export function isRuntimeSwitch(key: string): key is "allow-lan" | "ipv6" {
  return key === "allow-lan" || key === "ipv6";
}
const categories = [
  {
    key: "system",
    get label() {
      return tr("cfg.catSystem");
    },
    keys: ["tun", "pac"],
  },
  {
    key: "clash",
    get label() {
      return tr("cfg.catClash");
    },
    keys: [
      "allow-lan",
      "dnsOverride",
      "ipv6",
      "unified-delay",
      "log-level",
      "ports",
      "clashCore",
      "runtime",
      "dns",
    ],
  },
  {
    key: "basics",
    get label() {
      return tr("cfg.catBasics");
    },
    keys: [
      "skin",
      "themeMode",
      "language",
      "envType",
      "startPage",
      "theme",
      "appearance",
      "misc",
      "hotkeys",
    ],
  },
  {
    key: "advanced",
    get label() {
      return tr("cfg.catAdvanced");
    },
    keys: [
      "backups",
      "webhooks",
      "auditLogs",
      "geoip",
      "systemUpdate",
      "config",
      "users",
      "controllers",
    ],
  },
] as const;
export type HomeSetting = { key: (typeof categories)[number]["keys"][number]; label: string };
export type HomeSection = { key: string; label: string; items: HomeSetting[] };

export function homeSettings(
  backend: Backend,
  preferences: Models["Preferences"] | undefined,
  config: Record<string, unknown> | undefined,
  pending: boolean,
  access?: { isAdmin?: boolean; canOperate?: boolean },
) {
  const sections = categories.map(({ key, label, keys }) => {
    const items: HomeSetting[] = [];
    for (const field of keys) {
      if (!available(field, backend, preferences?.maintenance !== false, access)) continue;
      if (field === "envType" && config && typeof config["mixed-port"] !== "number") continue;
      if (
        field === "log-level" &&
        (config ? typeof config[field] !== "string" || !config[field] : !pending)
      )
        continue;
      if (isRuntimeSwitch(field) && (config ? config[field] == null : !pending)) continue;
      items.push({ key: field, label: catalog[field].label });
    }
    const sectionLabel =
      key === "clash" && backend.kind !== "mihomo" && backend.kind !== "smart"
        ? tr("cfg.catCore")
        : label;
    return { key, label: sectionLabel, items };
  });
  const ordered = [
    ...new Set([
      ...(Array.isArray(preferences?.settingsMenuOrder) ? preferences.settingsMenuOrder : []),
      ...sections.map(({ key }) => key),
    ]),
  ].flatMap((key) => sections.filter((section) => section.key === key));
  const hidden = Array.isArray(preferences?.hiddenSettingsItems)
    ? preferences.hiddenSettingsItems.filter((key): key is string => typeof key === "string")
    : [];
  const visible = ordered
    .filter(({ key }) => !hidden.includes(key))
    .map((section) => ({
      ...section,
      items: section.items.filter(({ key }) => !hidden.includes(key)),
    }))
    .filter(({ items }) => items.length);
  return { sections: ordered, order: ordered.map(({ key }) => key), hidden, visible };
}

export function HomeSettingsGrid({
  sections,
  loading,
  children,
}: {
  sections: HomeSection[];
  loading?: string;
  children: (item: HomeSetting) => ReactNode;
}) {
  const { t } = useI18n();
  if (!sections.length) return <Empty>{t("cfg.noVisibleSettings")}</Empty>;
  const middle = Math.ceil(sections.length / 2);
  const columns = [sections.slice(0, middle), sections.slice(middle)]
    .filter((column) => column.length)
    .map((column) => (
      <div key={column[0]?.key ?? ""} aria-hidden={loading ? true : undefined}>
        {column.map(({ key, label, items }) => (
          <SettingList key={key} title={label}>
            {items.map((item) => (
              <Fragment key={item.key}>{children(item)}</Fragment>
            ))}
          </SettingList>
        ))}
      </div>
    ));
  return loading ? (
    <LoadingSkeleton
      kind="cards"
      label={loading}
      className="settings-grid settings-card-placeholders"
    >
      {columns}
    </LoadingSkeleton>
  ) : (
    <div className="settings-grid">{columns}</div>
  );
}
