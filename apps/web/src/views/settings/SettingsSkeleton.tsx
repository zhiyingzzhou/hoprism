import type { ReactNode } from "react";
import {
  ButtonSkeleton,
  DisclosureSkeleton,
  LoadingSkeleton,
  SkeletonBlock,
} from "@/components/LoadingSkeleton";
import { BasePage } from "@/components/layout/BasePage";
import { Field } from "@/components/panel/Field";
import { searchInputShellClassName } from "@/components/panel/FilterInput";
import { InsetList, InsetListItem } from "@/components/panel/InsetList";
import { Panel } from "@/components/panel/Panel";
import { SettingGlyph, SettingItem } from "@/components/settings/SettingComp";
import { Tag } from "@/components/ui/Badge";
import { buttonVariants } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { type Backend, type Models, qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import { usePermissions } from "@/lib/permissions";
import { defaultPaths, tileKeys, tiles } from "@/lib/preferences";
import { useApp } from "@/lib/queries/context";
import { supportsRuntimeConfig, supportsRuntimeSettings, useCore } from "@/lib/queries/core";
import { useSettings } from "@/lib/queries/settings";
import { themeFields } from "@/lib/theme-fields";
import { tunStatusKey } from "@/lib/tun-control";
import { cn } from "@/lib/utils";
import { TunControlFrame } from "../TunControlFrame";
import {
  available,
  catalog,
  helpText,
  isPersonalPreferenceSection,
  maintenanceCommands,
  ports,
  runtimeFlags,
  type Tab,
} from "./catalog";
import { SettingsTabPage } from "./SettingsTabPage";
import "../settings-home.css";
import "./settings-skeleton.css";

import { DeviceCssField } from "./DeviceCssField";
import {
  type HomeSetting,
  HomeSettingsGrid,
  homeSettings,
  isRuntimeSwitch,
} from "./HomeSettingsGrid";
import { MiscPreferenceFields } from "./MiscPreferenceFields";
import { UnifiedDelayRow } from "./UnifiedDelayRow";

function Value({ shape = "input" }: { shape?: "input" | "select" | "toggle" | "check" }) {
  return <SkeletonBlock shape="rect" className={`setting-placeholder-${shape}`} />;
}

export function SettingsFieldPlaceholder({
  label,
  shape,
  className,
}: {
  label: string;
  shape?: "select" | "input";
  className?: string;
}) {
  return (
    <Field label={label} layout="stacked" className={className} data-placeholder-field={label}>
      <Value shape={shape} />
    </Field>
  );
}

function CheckRow({ children }: { children: ReactNode }) {
  return (
    <span className="check-label">
      <Value shape="check" />
      {children}
    </span>
  );
}

function TunSettingPlaceholder() {
  const { backend } = useApp();
  const { language } = useI18n();
  const state = qc.getQueryData<Models["TunStatus"]>(tunStatusKey(backend, language));
  return (
    <TunControlFrame
      home={false}
      settingsAction={
        state?.settingsAvailable && <SkeletonBlock shape="circle" className="size-8" />
      }
      note={
        state?.message && (
          <div className="tun-note">
            <SkeletonBlock>{state.message}</SkeletonBlock>
          </div>
        )
      }
    >
      {(state?.availability === "blocked" || state?.availability === "unknown") && (
        <SkeletonBlock shape="circle" className="size-8 shrink-0" />
      )}
      <Value shape="toggle" />
    </TunControlFrame>
  );
}

export function PreferencesPanelSkeleton({
  label,
  section,
}: {
  label?: string;
  section?: string | null;
}) {
  const { t } = useI18n();
  const resolvedLabel = label ?? t("pref.loading");
  const personal = isPersonalPreferenceSection(section),
    importing = section === "import";
  const prefs = qc.getQueryData<Models["Preferences"]>(["settings"]);
  return (
    <Panel title={t("cfg.tabPreferences")}>
      <LoadingSkeleton kind="form" label={resolvedLabel} className="stack">
        <div className="form-grid" aria-hidden="true">
          <SettingsFieldPlaceholder label={catalog.skin.label} shape="select" />
          <SettingsFieldPlaceholder label={t("pref.themeMode")} shape="select" />
        </div>
        <MiscPreferenceFields />
        <div className="surface-inset space-y-1 p-3.5" aria-hidden="true">
          <div className="text-sm font-medium">{t("pref.keyboardNavTitle")}</div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("pref.keyboardNavDesc")}
          </p>
        </div>
        <div aria-hidden="true">
          <DisclosureSkeleton width={112} />
          {personal && (
            <div className="stack pt-2.5">
              <div className="form-grid">
                <SettingsFieldPlaceholder label={t("pref.languageBilingual")} shape="select" />
                <SettingsFieldPlaceholder label={t("pref.uiFont")} shape="select" />
                {prefs?.font === "custom" && (
                  <SettingsFieldPlaceholder label={t("pref.localFont")} />
                )}
                {themeFields.map(({ key, labelKey }) => (
                  <SettingsFieldPlaceholder key={key} label={t(labelKey)} />
                ))}
                <DeviceCssField placeholder />
              </div>
              <CheckRow>{t("pref.enableHotkeys")}</CheckRow>
              <SkeletonBlock shape="rect" className="h-9 w-24 rounded-full" />
              <CheckRow>{t("pref.swipeInPages")}</CheckRow>
              <CheckRow>{t("pref.swipeInTabs")}</CheckRow>
              <div className="form-grid">
                {defaultPaths.map((path, index) => (
                  <SettingsFieldPlaceholder
                    key={path}
                    label={`Alt + ${index + 1}`}
                    shape="select"
                  />
                ))}
              </div>
              <div className="grid gap-2">
                <span className="text-sm font-semibold text-foreground">
                  {t("pref.overviewTiles")}
                </span>
                <InsetList>
                  {tileKeys.map((key) => (
                    <InsetListItem key={key}>
                      <span className="min-w-0 flex-1 text-sm">
                        <CheckRow>{tiles[key]}</CheckRow>
                      </span>
                      <SkeletonBlock shape="rect" className="h-8 w-13 rounded-full" />
                    </InsetListItem>
                  ))}
                </InsetList>
              </div>
              <CheckRow>{t("pref.showMaintenance")}</CheckRow>
            </div>
          )}
        </div>
        <div aria-hidden="true">
          <DisclosureSkeleton width={150} />
          {importing && (
            <div className="stack pt-3">
              <SettingsFieldPlaceholder label={t("pref.hostedJsonUrl")} />
              <p className="text-xs leading-relaxed text-muted-foreground">{helpText.import}</p>
              <CheckRow>{t("pref.checkFileOnNextOpen")}</CheckRow>
              <SkeletonBlock shape="rect" className="h-9 rounded-full" />
            </div>
          )}
        </div>
        <div className="tools flush" aria-hidden="true">
          {[t("pref.saveSettings"), t("pref.exportSettings"), t("pref.importSettings")].map(
            (text, index) => (
              <SkeletonBlock key={text} shape="rect" className="inline-flex h-9 rounded-full">
                <span className={buttonVariants({ variant: index === 0 ? "default" : "outline" })}>
                  <span className="size-4" />
                  {text}
                </span>
              </SkeletonBlock>
            ),
          )}
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground" aria-hidden="true">
          <SkeletonBlock>{helpText.preferenceBackup}</SkeletonBlock>
        </p>
      </LoadingSkeleton>
    </Panel>
  );
}

export function SettingsVersionSkeleton() {
  const { t } = useI18n();
  return <LoadingSkeleton kind="inline" label={t("cfg.loadingVersion")} style={{ width: "8ch" }} />;
}

export function RuntimePanelSkeleton({
  label,
  tools = <SettingsVersionSkeleton />,
}: {
  label?: string;
  tools?: ReactNode;
}) {
  const { t } = useI18n();
  const resolvedLabel = label ?? t("cfg.loadingRuntime");
  const { backend } = useApp();
  const compatible = supportsRuntimeConfig(backend);
  const editable = supportsRuntimeSettings(backend);
  const settings = useSettings(editable);
  const config = useCore<Record<string, unknown>>("config", false, false).data;
  if (!compatible)
    return (
      <Panel title={t("cfg.openDaeNativeTools")}>
        <LoadingSkeleton kind="inline" label={resolvedLabel}>
          <SkeletonBlock style={{ width: "12ch" }} />
        </LoadingSkeleton>
      </Panel>
    );
  return (
    <>
      <Panel title={t("cfg.labelRuntime")} actions={<Tag tone="primary">{tools}</Tag>}>
        <LoadingSkeleton kind="form" label={resolvedLabel} className="stack">
          <div className="form-grid" aria-hidden="true">
            {(!config || Boolean(config.mode)) && (
              <SettingsFieldPlaceholder label={t("cfg.runtimeMode")} shape="select" />
            )}
            {(!config || Boolean(config["log-level"])) &&
              (editable ? (
                <SettingsFieldPlaceholder label={t("cfg.labelLogLevel")} shape="select" />
              ) : (
                <div className="grid content-start gap-(--field-gap)">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t("cfg.labelLogLevel")}
                  </span>
                  <SkeletonBlock className="h-5 w-12" />
                </div>
              ))}
          </div>
          {editable && (
            <>
              <div className="tools flush" aria-hidden="true">
                {runtimeFlags
                  .filter(({ key }) => !config || config[key] != null)
                  .map(({ key, label }) => (
                    <CheckRow key={key}>{label}</CheckRow>
                  ))}
              </div>
              <div aria-hidden="true">
                <TunSettingPlaceholder />
              </div>
              <div className="form-grid" aria-hidden="true">
                {ports
                  .filter(({ key }) => !config || config[key] != null)
                  .map(({ key, label }) => (
                    <SettingsFieldPlaceholder key={key} label={label} />
                  ))}
              </div>
              <SkeletonBlock shape="rect" style={{ width: 88, height: 36 }} />
            </>
          )}
        </LoadingSkeleton>
      </Panel>
      {available("maintenance", backend, settings.data?.maintenance !== false) && (
        <Panel title={t("cfg.labelMaintenance")}>
          <LoadingSkeleton kind="form" label={t("cfg.loadingMaintenance")} className="stack">
            <div className="tools flush" aria-hidden="true">
              {maintenanceCommands(backend.kind).map(([key, text]) => (
                <ButtonSkeleton key={key} label={text} />
              ))}
            </div>
            <SkeletonBlock style={{ width: "min(44ch, 100%)", height: 16 }} />
          </LoadingSkeleton>
        </Panel>
      )}
    </>
  );
}

export function ControllerRowsSkeleton({ label }: { label?: string }) {
  const { t } = useI18n();
  const { backend } = useApp();
  const controllers = qc.getQueryData<Backend[]>(["backends"]) ?? [backend];
  return (
    <LoadingSkeleton kind="list" label={label ?? t("cfg.loadingControllers")}>
      <InsetList>
        {controllers.map((item) => (
          <ControllerRowPlaceholder key={item.id} removable={item.removable} />
        ))}
      </InsetList>
    </LoadingSkeleton>
  );
}

function ControllerRowPlaceholder({ removable }: { removable?: boolean }) {
  return (
    <InsetListItem className="entity-row grid" aria-hidden="true">
      <div className="entity-icon">
        <SkeletonBlock shape="circle" className="size-4.5" />
      </div>
      <div className="grow setting-placeholder-row-text">
        <SkeletonBlock shape="text" style={{ width: "min(17ch, 80%)", height: 14 }} />
        <SkeletonBlock shape="text" style={{ width: "min(25ch, 92%)", height: 12 }} />
      </div>
      <div className="entity-actions">
        <ButtonSkeleton size="sm" width={52} />
        <ButtonSkeleton size="sm" width={52} />
        {removable && <ButtonSkeleton size="sm" width={52} />}
      </div>
    </InsetListItem>
  );
}

export function UsersRowsSkeleton({ label }: { label?: string }) {
  const { t } = useI18n();
  return (
    <LoadingSkeleton kind="list" label={label ?? t("users.loading")}>
      <InsetList>
        {[0, 1, 2].map((index) => (
          <InsetListItem key={index} className="entity-row entity-row-wide grid" aria-hidden="true">
            <div className="entity-icon">
              <SkeletonBlock shape="circle" className="size-4.5" />
            </div>
            <div className="grow setting-placeholder-row-text">
              <SkeletonBlock shape="text" style={{ width: "min(17ch, 80%)", height: 14 }} />
              <SkeletonBlock shape="text" style={{ width: "min(25ch, 92%)", height: 12 }} />
            </div>
            <div className="entity-actions">
              <ButtonSkeleton size="sm" width={52} />
              <ButtonSkeleton size="sm" width={68} />
              <ButtonSkeleton size="sm" width={68} />
              <ButtonSkeleton size="sm" width={52} />
            </div>
          </InsetListItem>
        ))}
      </InsetList>
    </LoadingSkeleton>
  );
}

export function WorkspaceFieldsSkeleton({ section }: { section?: string | null }) {
  const { t } = useI18n();
  const sources = section === "sources",
    fake = section === "fakeIP";
  const cached = qc.getQueryData<Models["Workspace"]>(["workspace"]);
  return (
    <LoadingSkeleton kind="form" label={t("cfg.loadingSources")} className="stack">
      <div aria-hidden="true">
        <DisclosureSkeleton width={117} />
        {fake && (
          <div className="stack pt-3">
            <p className="text-xs leading-relaxed text-muted-foreground">{helpText.fakeIP}</p>
            {cached?.fakeIPHosts.length ? (
              <InsetList>
                {cached.fakeIPHosts.map((host) => (
                  <InsetListItem key={host}>
                    <SkeletonBlock className="min-w-0 flex-1 break-all font-mono text-sm">
                      {host}
                    </SkeletonBlock>
                    <SkeletonBlock className="h-8 w-13 rounded-full" />
                  </InsetListItem>
                ))}
              </InsetList>
            ) : (
              <p className="text-sm text-muted-foreground">
                <SkeletonBlock>
                  {cached ? helpText.noFakeIP : t("cfg.loadingDomains")}
                </SkeletonBlock>
              </p>
            )}
          </div>
        )}
      </div>
      <div aria-hidden="true">
        <DisclosureSkeleton width={112} />
        {sources && (
          <div className="stack pt-3">
            <SettingsFieldPlaceholder label={t("cfg.trustedSourceHosts")} />
            <p className="text-xs leading-relaxed text-muted-foreground">{helpText.sources}</p>
            <SkeletonBlock shape="rect" style={{ width: 144, height: 36 }} />
          </div>
        )}
      </div>
    </LoadingSkeleton>
  );
}

function DnsPanelSkeleton() {
  const { t } = useI18n();
  return (
    <Panel title={t("cfg.tabDns")}>
      <LoadingSkeleton kind="form" label={t("cfg.loadingSettings")} className="stack">
        <div className="form-grid" aria-hidden="true">
          <SettingsFieldPlaceholder label={t("cfg.dnsDomain")} />
          <SettingsFieldPlaceholder label={t("cfg.dnsRecordType")} shape="select" />
        </div>
        <div className="tools flush" aria-hidden="true">
          {[88, 114, 132].map((width) => (
            <SkeletonBlock key={width} shape="rect" style={{ width, height: 36 }} />
          ))}
        </div>
      </LoadingSkeleton>
    </Panel>
  );
}

function DnsOverrideControlPlaceholder() {
  const { t } = useI18n();
  const { backend } = useApp();
  const draft = qc.getQueryData<Models["ProfileSettings"]>(
    sourceQueryKey("profile-settings", backend),
  );
  const state = qc.getQueryData<Models["State"]>(sourceQueryKey("state", backend));
  if (draft?.profileId ?? state?.profile) return <Value shape="toggle" />;
  return (
    <SkeletonBlock
      shape="rect"
      className={buttonVariants({ variant: "ghost", size: "sm", className: "pointer-events-none" })}
    >
      {t("cfg.selectProfile")}
    </SkeletonBlock>
  );
}

export function HomeSettingPlaceholder({
  item: { key, label },
  status,
}: {
  item: HomeSetting;
  status?: string;
}) {
  const { backend } = useApp();
  if (key === "tun")
    return (
      <li className="setting-tun-row">
        <SettingGlyph name={key} />
        <TunSettingPlaceholder />
      </li>
    );
  if (key === "unified-delay") return <UnifiedDelayRow />;
  const readOnlyLogLevel = key === "log-level" && !supportsRuntimeSettings(backend);
  const control =
    key === "dnsOverride" ? (
      <DnsOverrideControlPlaceholder />
    ) : isRuntimeSwitch(key) ? (
      <Value shape="toggle" />
    ) : readOnlyLogLevel ? (
      <SkeletonBlock className="h-5 w-12" />
    ) : key === "log-level" ||
      key === "skin" ||
      key === "language" ||
      key === "envType" ||
      key === "startPage" ? (
      <Value shape="select" />
    ) : key === "ports" || key === "clashCore" ? (
      <SkeletonBlock shape="rect" className="h-8 w-20 rounded-full" />
    ) : key === "themeMode" ? (
      <SkeletonBlock shape="rect" className="setting-placeholder-theme" />
    ) : (
      <SkeletonBlock shape="rect" className="setting-placeholder-chevron" />
    );
  const accessoryCount =
    key === "dnsOverride" ? 2 : ["allow-lan", "log-level", "envType"].includes(key) ? 1 : 0;
  return (
    <SettingItem
      name={key}
      label={label}
      accessory={(accessoryCount === 2
        ? ["acc1", "acc2"]
        : accessoryCount === 1
          ? ["acc1"]
          : []
      ).map((slot) => (
        <span key={slot} className="grid size-8 shrink-0 place-items-center pointer-coarse:size-11">
          <SkeletonBlock shape="circle" className="size-icon-sm" />
        </span>
      ))}
    >
      {status ? (
        <LoadingSkeleton kind="inline" label={status} className="setting-value-status">
          {control}
        </LoadingSkeleton>
      ) : (
        control
      )}
    </SettingItem>
  );
}

export function SettingsHomeCardsSkeleton({
  backend,
  settings,
  label,
}: {
  backend: Backend;
  settings?: Models["Preferences"];
  label?: string;
}) {
  const { t } = useI18n();
  const { isAdmin, canOperate } = usePermissions();
  const config = useCore<Record<string, unknown>>("config", false, false);
  const { visible } = homeSettings(backend, settings, config.data, !config.data, {
    isAdmin,
    canOperate: canOperate(backend.id),
  });
  return (
    <HomeSettingsGrid sections={visible} loading={label ?? t("cfg.loadingSettings")}>
      {(item) => <HomeSettingPlaceholder item={item} />}
    </HomeSettingsGrid>
  );
}

export function SettingsTabSkeleton({
  tab,
  section,
  label,
}: {
  tab: Tab;
  section?: string | null;
  label?: string;
}) {
  const { t } = useI18n();
  const resolvedLabel = label ?? t("cfg.loadingSettings");
  const { backend } = useApp();
  if (tab === "preferences")
    return <PreferencesPanelSkeleton label={resolvedLabel} section={section} />;
  if (tab === "core")
    return (
      <RuntimePanelSkeleton
        label={resolvedLabel}
        tools={<SkeletonBlock shape="text" style={{ width: "8ch" }} />}
      />
    );
  if (tab === "dns")
    return backend.kind === "dae" ? (
      <Panel title={t("cfg.openDaeNativeTools")}>
        <LoadingSkeleton kind="inline" label={resolvedLabel}>
          <SkeletonBlock className="h-9 w-24 rounded-full" />
        </LoadingSkeleton>
      </Panel>
    ) : (
      <DnsPanelSkeleton />
    );
  if (tab === "users")
    return (
      <Panel
        title={t("users.panelTitle")}
        bodyClassName="entity-list stack"
        actions={<SkeletonBlock shape="rect" style={{ width: 92, height: 32 }} />}
      >
        <div className="flex flex-wrap items-center gap-2" aria-hidden="true">
          <SkeletonBlock shape="rect" className="h-9 min-w-40 flex-1 rounded-full" />
          <SkeletonBlock shape="rect" className="h-9 w-32 rounded-full" />
        </div>
        <UsersRowsSkeleton label={resolvedLabel} />
      </Panel>
    );
  return (
    <>
      <Panel
        title={t("cfg.controllersTitle")}
        bodyClassName="entity-list"
        actions={<ButtonSkeleton size="sm" width={100} />}
      >
        <ControllerRowsSkeleton label={resolvedLabel} />
      </Panel>
      {!backend.managed && (backend.kind === "mihomo" || backend.kind === "smart") && (
        <DisclosureSkeleton variant="inset" label={t("controller.dockerHelpTitle")} />
      )}
      <Panel title={t("cfg.sourcesPanelTitle")}>
        <WorkspaceFieldsSkeleton section={section} />
      </Panel>
    </>
  );
}

export function SettingsRouteSkeleton({
  backend,
  tab,
  section,
  settings,
}: {
  backend: Backend;
  settings?: Models["Preferences"];
  tab?: Tab | null;
  section?: string | null;
}) {
  const { t } = useI18n();
  return tab ? (
    <SettingsTabPage tab={tab}>
      <SettingsTabSkeleton tab={tab} section={section} label={t("profiles.loadingWorkspace")} />
    </SettingsTabPage>
  ) : (
    <BasePage
      title={t("settings.title")}
      className="settings-home-page"
      links="own-settings"
      header={<SkeletonBlock shape="circle" className="size-8 pointer-coarse:size-11" />}
    >
      <div className="settings-search-row" aria-hidden="true">
        <span
          className={cn(
            searchInputShellClassName("tool"),
            "settings-search settings-search-placeholder",
          )}
        >
          <SkeletonBlock shape="circle" className="size-4" />
          <SkeletonBlock style={{ width: "4em", height: 15 }} />
        </span>
        <SkeletonBlock shape="circle" className="size-10 shrink-0" />
      </div>
      <SettingsHomeCardsSkeleton
        backend={backend}
        settings={settings}
        label={t("profiles.loadingWorkspace")}
      />
    </BasePage>
  );
}
