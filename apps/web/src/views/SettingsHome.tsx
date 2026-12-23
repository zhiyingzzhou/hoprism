import { Network, RotateCw, Settings, SlidersHorizontal } from "lucide-react";
import { Fragment, lazy, useEffect, useId, useRef, useState } from "react";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { BasePage } from "@/components/layout/BasePage";
import { LayoutViewerFields } from "@/components/layout/LayoutViewerDialog";
import { ThemeModeSwitch } from "@/components/layout/ThemeModeSwitch";
import { PageLoader } from "@/components/PageLoader";
import { Empty, Issue } from "@/components/panel/Empty";
import { SearchInput } from "@/components/panel/FilterInput";
import {
  SettingAction,
  SettingGlyph,
  SettingHelp,
  SettingItem,
  SettingList,
} from "@/components/settings/SettingComp";
import { Button, IconBtn } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { ModalDialog } from "@/components/ui/Dialog";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/i18n";
import { usePermissions } from "@/lib/permissions";
import { languageOptions, pageOptions, preferenceLanguage, startPage } from "@/lib/preferences";
import { useAction, useApp } from "@/lib/queries/context";
import {
  patchRuntimeConfig,
  supportsRuntimeConfig,
  supportsRuntimeSettings,
  useCore,
} from "@/lib/queries/core";
import { updatePreferences, useSettings } from "@/lib/queries/settings";
import { resolveSkin, skinOptions } from "@/lib/skins";
import { BackupSettingsSkeleton } from "./BackupSkeleton";
import { ProfileDialog, type ProfileDialogRequest } from "./ProfileDialog";
import { runtimeProfileDialog } from "./RuntimeProfile";
import { AboutHoprism } from "./settings/AboutHoprism";
import {
  available,
  catalog,
  logLevels,
  type SettingKey,
  searchSettings,
  type Tab,
} from "./settings/catalog";
import { DnsOverrideSetting } from "./settings/DnsOverrideSetting";
import {
  type HomeSetting,
  HomeSettingsGrid,
  homeSettings,
  isRuntimeSwitch,
} from "./settings/HomeSettingsGrid";
import { ProxyEnvironmentSetting } from "./settings/ProxyEnvironmentSetting";
import { SectionLayoutFrame, SectionLayoutSkeleton } from "./settings/SectionLayoutFrame";
import { HomeSettingPlaceholder, SettingsHomeCardsSkeleton } from "./settings/SettingsSkeleton";
import { UnifiedDelaySetting } from "./settings/UnifiedDelaySetting";
import TunControl from "./TunControl";
import "./settings-home.css";

const Backups = lazy(() => import("./Backups"));
const LayoutViewer = lazy(() => import("@/components/layout/LayoutViewer"));
const SectionLayout = lazy(() => import("./settings/SectionLayout"));
const AuditLogsDialog = lazy(() =>
  import("./settings/AuditLogsDialog").then((m) => ({ default: m.AuditLogsDialog })),
);
const ClashCoreDialog = lazy(() => import("./settings/ClashCoreDialog"));
const GeoIPDialog = lazy(() =>
  import("./settings/GeoIPDialog").then((m) => ({ default: m.GeoIPDialog })),
);
const KernelListenersDialog = lazy(() => import("./settings/KernelListenersDialog"));
const MiscSettingsDialog = lazy(() =>
  import("./settings/MiscSettingsDialog").then((m) => ({ default: m.MiscSettingsDialog })),
);
const PersonalPreferenceDialog = lazy(() =>
  import("./settings/PersonalPreferenceDialog").then((m) => ({
    default: m.PersonalPreferenceDialog,
  })),
);
const ProxyPACDialog = lazy(() =>
  import("./settings/ProxyPACDialog").then((m) => ({ default: m.ProxyPACDialog })),
);
const SystemUpdateDialog = lazy(() =>
  import("./settings/SystemUpdateDialog").then((m) => ({ default: m.SystemUpdateDialog })),
);
const WebhookSettings = lazy(() =>
  import("./settings/WebhookSettings").then((m) => ({ default: m.WebhookSettings })),
);
function BackupDialog({ managed, close }: { managed: boolean; close: () => void }) {
  const action = useAction();
  const { t } = useI18n();
  return (
    <ModalDialog
      open
      title={t("settings.backups")}
      disableOk
      cancelBtn={t("common.close")}
      loading={action.isPending}
      onCancel={close}
      onClose={() => !action.isPending && close()}
    >
      <PageLoader fallback={<BackupSettingsSkeleton managed={managed} />}>
        <Backups action={action} />
      </PageLoader>
    </ModalDialog>
  );
}
export default function SettingsHome({ open }: { open: (tab: Tab, section?: SettingKey) => void }) {
  const { t } = useI18n();
  const { backend } = useApp(),
    { isAdmin, canOperate } = usePermissions(),
    prefs = useSettings(),
    config = useCore<Record<string, unknown>>("config", false, supportsRuntimeConfig(backend)),
    action = useAction();
  const canOp = canOperate(backend.id);
  const access = { isAdmin, canOperate: canOp };
  const maintenance = prefs.data?.maintenance !== false;
  const version = useCore<{ version?: string }>(
    "version",
    false,
    available("clashCore", backend, maintenance, access),
  );
  const [dialog, setDialog] = useState<
      | "backups"
      | "appearance"
      | "layout"
      | "pac"
      | "listeners"
      | "clashCore"
      | "misc"
      | "theme"
      | "hotkeys"
      | "webhooks"
      | "auditLogs"
      | "geoip"
      | "systemUpdate"
      | null
    >(null),
    [runtime, setRuntime] = useState<ProfileDialogRequest | null>(null),
    [term, setTerm] = useState("");
  const initialError = prefs.isLoadingError
    ? prefs.error
    : config.isLoadingError
      ? config.error
      : null;
  const readError = initialError ?? prefs.error ?? config.error;
  const errorId = useId();
  const searchInput = useRef<HTMLInputElement>(null);
  const restoreSearchFocus = useRef(false);
  useEffect(() => {
    if (readError || !restoreSearchFocus.current) return;
    restoreSearchFocus.current = false;
    if (document.activeElement === document.body)
      searchInput.current?.focus({ preventScroll: true });
  }, [readError]);
  const patch = (body: Record<string, unknown>) =>
    action.mutate({
      run: () => patchRuntimeConfig(backend, body),
      keys: [],
    });
  const closeDialog = () => setDialog(null);
  function activate(key: SettingKey) {
    if (
      key === "backups" ||
      key === "appearance" ||
      key === "clashCore" ||
      key === "misc" ||
      key === "theme" ||
      key === "hotkeys" ||
      key === "webhooks" ||
      key === "auditLogs" ||
      key === "geoip" ||
      key === "systemUpdate"
    ) {
      setDialog(key);
      return;
    }
    if (key === "config") {
      setRuntime(runtimeProfileDialog(backend, () => setRuntime(null)));
      return;
    }
    const { tab } = catalog[key];
    if (tab !== "home") open(tab, key);
  }
  const jump = (key: SettingKey) =>
    available(key, backend, maintenance, access) && (
      <SettingItem
        key={key}
        name={key}
        label={catalog[key].label}
        dialog={catalog[key].tab === "dialog"}
        onClick={() => activate(key)}
      />
    );
  const { sections, order, hidden, visible } = homeSettings(
    backend,
    prefs.data,
    config.data,
    config.isLoading,
    access,
  );
  const homeItems = sections.flatMap((section) => section.items);
  const matches = term.trim()
    ? searchSettings(term, backend, maintenance, access).filter(
        (key) => catalog[key].tab !== "home" || homeItems.some((item) => item.key === key),
      )
    : [];
  const layoutSections =
    dialog === "layout" && config.isLoading
      ? homeSettings(backend, prefs.data, undefined, false, access).sections
      : sections;
  const pendingCore = config.isLoading
    ? visible
        .flatMap((section) => section.items)
        .find((item) => isRuntimeSwitch(item.key) || item.key === "log-level")
    : undefined;
  function renderItem({ key, label }: HomeSetting) {
    if (isRuntimeSwitch(key) || key === "log-level") {
      if (config.isLoading)
        return (
          <HomeSettingPlaceholder
            item={{ key, label }}
            status={key === pendingCore?.key ? t("cfg.loadingCoreSettings") : undefined}
          />
        );
      if (key === "log-level") {
        const level = config.data?.[key] === "warn" ? "warning" : String(config.data?.[key]);
        const editable = supportsRuntimeSettings(backend);
        return (
          <SettingItem
            name={key}
            label={label}
            accessory={
              <SettingHelp label={t("cfg.logLevelHelpLabel")}>
                {editable ? t("cfg.logLevelHelpEditable") : t("cfg.logLevelHelpReadonly")}
              </SettingHelp>
            }
          >
            {editable ? (
              <Choice
                aria-label={label}
                options={logLevels}
                disabled={config.isError || action.isPending}
                value={level}
                onValueChange={(level) => patch({ [key]: level })}
              />
            ) : (
              <span className="text-sm">
                {logLevels.find((option) => option.value === level)?.label ?? level}
              </span>
            )}
          </SettingItem>
        );
      }
      const accessory =
        key === "allow-lan" ? (
          <SettingAction label={t("cfg.kernelListeners")} onClick={() => setDialog("listeners")}>
            <Network />
          </SettingAction>
        ) : undefined;
      return (
        <SettingItem name={key} label={label} accessory={accessory}>
          <Switch
            aria-label={label}
            checked={Boolean(config.data?.[key])}
            disabled={config.isError || action.isPending}
            onCheckedChange={(checked) => patch({ [key]: checked })}
          />
        </SettingItem>
      );
    }
    switch (key) {
      case "tun":
        return (
          <li className="setting-tun-row">
            <SettingGlyph name={key} />
            <TunControl />
          </li>
        );
      case "pac":
        return <SettingItem name={key} label={label} dialog onClick={() => setDialog("pac")} />;
      case "dnsOverride":
        return <DnsOverrideSetting />;
      case "unified-delay":
        return <UnifiedDelaySetting config={config} />;
      case "envType":
        return <ProxyEnvironmentSetting />;
      case "startPage":
        return (
          <SettingItem name={key} label={label}>
            <Choice
              aria-label={label}
              options={pageOptions}
              value={startPage(prefs.data?.start_page)}
              disabled={!prefs.data || action.isPending}
              onValueChange={(path) =>
                action.mutate({ run: () => updatePreferences({ start_page: path }), keys: [] })
              }
            />
          </SettingItem>
        );
      case "ports":
        return (
          <SettingItem name={key} label={label}>
            <Button
              className="min-w-20 px-3 py-1 font-mono text-control"
              variant="secondary"
              size="sm"
              aria-label={label}
              onClick={() => activate(key)}
            >
              {config.isLoading ? (
                <SkeletonBlock style={{ width: "5ch" }} />
              ) : (
                String(config.data?.["mixed-port"] ?? "—")
              )}
            </Button>
          </SettingItem>
        );
      case "clashCore":
        return (
          <SettingItem name={key} label={label}>
            <Button
              className="min-w-20 px-3 py-1 font-mono text-control"
              variant="secondary"
              size="sm"
              aria-label={label}
              aria-haspopup="dialog"
              onClick={() => setDialog("clashCore")}
            >
              {version.isLoading ? (
                <SkeletonBlock style={{ width: "6ch" }} />
              ) : (
                version.data?.version || t("cfg.manage")
              )}
            </Button>
          </SettingItem>
        );
      case "skin":
        return (
          <SettingItem name={key} label={label}>
            <Choice
              aria-label={label}
              options={skinOptions.map(({ value, labelKey }) => ({ value, label: t(labelKey) }))}
              value={resolveSkin(prefs.data?.skin)}
              disabled={!prefs.data || action.isPending}
              onValueChange={(skin) =>
                action.mutate({ run: () => updatePreferences({ skin }), keys: [] })
              }
            />
          </SettingItem>
        );
      case "themeMode":
        return (
          <SettingItem name={key} label={label}>
            <ThemeModeSwitch
              value={String(prefs.data?.theme ?? "system")}
              disabled={!prefs.data || action.isPending}
              onChange={(theme) =>
                action.mutate({ run: () => updatePreferences({ theme }), keys: [] })
              }
            />
          </SettingItem>
        );
      case "language":
        return (
          <SettingItem name={key} label={t("settings.language")}>
            <Choice
              aria-label={t("settings.language")}
              options={[...languageOptions]}
              value={preferenceLanguage(prefs.data?.language)}
              disabled={!prefs.data || action.isPending}
              onValueChange={(language) =>
                action.mutate({ run: () => updatePreferences({ language }), keys: [] })
              }
            />
          </SettingItem>
        );
      default:
        return jump(key);
    }
  }
  return (
    <BasePage
      title={t("settings.title")}
      className="settings-home-page"
      links="own-settings"
      header={
        <IconBtn label={t("settings.preferencesTooltip")} onClick={() => open("preferences")}>
          <Settings />
        </IconBtn>
      }
    >
      <div className="settings-search-row">
        <SearchInput
          inputRef={searchInput}
          type="search"
          surface="tool"
          wrapperClassName="settings-search"
          placeholder={t("settings.searchPlaceholder")}
          aria-label={t("settings.searchPlaceholder")}
          clearLabel={t("settings.clearSearch")}
          value={term}
          onChangeText={setTerm}
          onClear={() => searchInput.current?.focus()}
        />
        {readError && (
          <IconBtn
            size="toolbar"
            label={t("settings.reload")}
            aria-describedby={errorId}
            data-tooltip-content={t("settings.reloadTooltip", { message: readError.message })}
            onClick={(event) => {
              restoreSearchFocus.current = document.activeElement === event.currentTarget;
              if (prefs.isError) void prefs.refetch();
              if (config.isError) void config.refetch();
            }}
          >
            <RotateCw />
          </IconBtn>
        )}
        <IconBtn
          size="toolbar"
          label={t("settings.layoutTooltip")}
          disabled={!prefs.data}
          onClick={() => setDialog("layout")}
        >
          <SlidersHorizontal />
        </IconBtn>
      </div>
      {readError &&
        (initialError ? (
          <div id={errorId}>
            <Issue error={initialError} />
          </div>
        ) : (
          <span id={errorId} role="status" className="sr-only">
            {readError.message}
          </span>
        ))}
      {prefs.isLoading ? (
        <SettingsHomeCardsSkeleton backend={backend} />
      ) : !prefs.data ? null : term.trim() ? (
        <SettingList title={t("settings.searchResults")}>
          {matches.length ? (
            matches.map((key) => {
              const item = homeItems.find((item) => item.key === key);
              return <Fragment key={key}>{item ? renderItem(item) : jump(key)}</Fragment>;
            })
          ) : (
            <Empty>{t("settings.searchEmpty")}</Empty>
          )}
        </SettingList>
      ) : (
        <HomeSettingsGrid sections={visible}>{renderItem}</HomeSettingsGrid>
      )}
      {!term.trim() && <AboutHoprism />}
      {dialog === "layout" && (
        <SectionLayoutFrame close={closeDialog}>
          <PageLoader fallback={<SectionLayoutSkeleton sections={layoutSections} />}>
            <SectionLayout
              sections={layoutSections}
              order={order}
              hidden={hidden}
              loading={config.isLoading}
            />
          </PageLoader>
        </SectionLayoutFrame>
      )}
      {dialog === "backups" && <BackupDialog close={closeDialog} managed={backend.managed} />}
      <PageLoader key={dialog} fallback={null}>
        {dialog === "webhooks" && <WebhookSettings close={closeDialog} />}
        {dialog === "auditLogs" && <AuditLogsDialog close={closeDialog} />}
        {dialog === "geoip" && <GeoIPDialog close={closeDialog} />}
        {dialog === "systemUpdate" && <SystemUpdateDialog close={closeDialog} />}
        {dialog === "listeners" && <KernelListenersDialog close={closeDialog} />}
        {dialog === "clashCore" && <ClashCoreDialog close={closeDialog} />}
        {dialog === "pac" && <ProxyPACDialog backend={backend} close={closeDialog} />}
        {dialog === "misc" && prefs.data && (
          <MiscSettingsDialog settings={prefs.data} close={closeDialog} />
        )}
        {(dialog === "theme" || dialog === "hotkeys") && prefs.data && (
          <PersonalPreferenceDialog
            key={dialog}
            kind={dialog}
            settings={prefs.data}
            close={closeDialog}
          />
        )}
      </PageLoader>
      {dialog === "appearance" && (
        <ModalDialog
          open
          title={t("settings.appearanceTitle")}
          disableOk
          cancelBtn={t("common.close")}
          onClose={closeDialog}
          onCancel={closeDialog}
        >
          <PageLoader fallback={<LayoutViewerFields />}>
            <LayoutViewer />
          </PageLoader>
        </ModalDialog>
      )}
      {runtime && <ProfileDialog request={runtime} close={() => setRuntime(null)} />}
    </BasePage>
  );
}
