import { Settings } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useConfirmation } from "@/components/Confirmation";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { SettingAction, SettingHelp, SettingItem } from "@/components/settings/SettingComp";
import { Button } from "@/components/ui/Button";
import { DialogFrame, FormDialogContent } from "@/components/ui/Dialog";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/i18n";
import { sourceKey } from "@/lib/backend-sources";
import { useApp } from "@/lib/queries/context";
import { catalog } from "./catalog";
import defaultDnsConfig from "./dns-defaults.yaml?raw";
import { useProfileConfigSettings } from "./profile-config-settings";
import { HomeSettingPlaceholder } from "./SettingsSkeleton";

const DnsOverrideDialog = lazy(() => import("./DnsOverrideDialog"));
type Session = {
  source: string;
  version: string;
  initial: string;
  enabled: boolean;
  hasProfile: boolean;
};

export function DnsOverrideSetting() {
  const { t } = useI18n();
  const { backend, notice } = useApp();
  const { draft, loading, saving, error, retry, save } = useProfileConfigSettings();
  const [session, setSession] = useState<Session | null>(null);
  const ask = useConfirmation();
  const scope = useRef<AbortController | null>(null);
  const source = sourceKey(backend);
  const label = catalog.dnsOverride.label;
  const active = Boolean(draft?.profileId && !error);
  const stale = Boolean(
    session && (session.source !== source || session.version !== draft?.version || error),
  );
  const draftVersion = draft?.version;
  const prevAbortKey = useRef({ source, draftVersion });
  useEffect(() => {
    if (
      prevAbortKey.current.source !== source ||
      prevAbortKey.current.draftVersion !== draftVersion
    ) {
      prevAbortKey.current = { source, draftVersion };
      scope.current?.abort();
    }
    const controller = new AbortController();
    scope.current = controller;
    return () => controller.abort();
  }, [source, draftVersion]);

  function edit() {
    if (draft && !error)
      setSession({
        source,
        version: draft.version,
        initial: draft.dns.content,
        enabled: draft.dns.enabled,
        hasProfile: active,
      });
  }

  async function persist(content: string, enabled: boolean, version: string) {
    const signal = scope.current?.signal;
    if (!draft || !active || signal?.aborted || draft.version !== version)
      throw Error(t("cfg.profileDraftChanged"));
    const confirmDnsPolicy = enabled && !draft.dns.enabled && draft.dnsNeedsConfirmation;
    if (
      confirmDnsPolicy &&
      !(await ask(
        {
          title: t("cfg.dnsConfirmEnableTitle"),
          message: t("cfg.dnsConfirmEnableMsg"),
          cancelLabel: t("cfg.keepDisabled"),
          confirmLabel: t("cfg.enableAnyway"),
        },
        signal,
      ))
    )
      return;
    if (signal?.aborted) throw Error(t("cfg.profileDraftChanged"));
    await save({ dns: { content, enabled }, confirmDnsPolicy }, version);
    notice(t("cfg.dnsSavedNotice"));
    setSession(null);
  }

  async function toggle(enabled: boolean) {
    if (!draft) return;
    const content = enabled && !draft.dns.content.trim() ? defaultDnsConfig : draft.dns.content;
    try {
      await persist(content, enabled, draft.version);
    } catch (problem) {
      notice((problem as Error).message, "error");
    }
  }

  const close = () => {
    if (!saving) setSession(null);
  };
  return (
    <>
      {loading ? (
        <HomeSettingPlaceholder
          item={{ key: "dnsOverride", label }}
          status={t("cfg.loadingDnsOverride")}
        />
      ) : (
        <SettingItem
          name="dnsOverride"
          label={label}
          accessory={
            <>
              <SettingAction
                label={t("cfg.editDnsOverride")}
                onClick={edit}
                disabled={!draft || Boolean(error) || saving}
              >
                <Settings />
              </SettingAction>
              <SettingHelp label={t("cfg.dnsOverrideHelpLabel")}>
                {t("cfg.dnsProfileScope")}
              </SettingHelp>
              {draft?.dnsPolicyChanged && (
                <span className="text-xs text-muted-foreground">
                  {t("cfg.dnsAutoDisabledNotice")}
                </span>
              )}
            </>
          }
        >
          {error ? (
            <Button variant="ghost" size="sm" onClick={() => void retry()}>
              {t("cfg.reload")}
            </Button>
          ) : draft?.profileId ? (
            <Switch
              aria-label={label}
              checked={draft.dns.enabled}
              disabled={saving}
              onCheckedChange={toggle}
            />
          ) : (
            <Button asChild variant="ghost" size="sm">
              <Link to="/profile">{t("cfg.selectProfile")}</Link>
            </Button>
          )}
        </SettingItem>
      )}
      {session && (
        <DialogFrame open height="workspace" onClose={close} showCloseButton={false} sheet>
          <Suspense
            fallback={
              <FormDialogContent
                title={label}
                titleActions={
                  <>
                    <SkeletonBlock shape="rect" className="h-8 w-28 rounded-full" />
                    <SkeletonBlock shape="rect" className="h-8 w-14 rounded-full" />
                  </>
                }
                cancelBtn={t("common.cancel")}
                okDisabled
                okBtn={t("common.save")}
                onCancel={close}
              >
                <LoadingSkeleton kind="form" label={t("cfg.loadingDnsEditor")} className="stack">
                  <SkeletonBlock shape="rect" className="h-11 w-full" />
                  <SkeletonBlock className="w-4/5" />
                  <SkeletonBlock className="w-20" />
                  {["d1", "d2", "d3", "d4", "d5", "d6"].map((rowId) => (
                    <div className="flex h-12 items-center justify-between" key={rowId}>
                      <SkeletonBlock className="w-24" />
                      <SkeletonBlock
                        shape="rect"
                        className={rowId === "d1" ? "h-5 w-9" : "h-10 w-36"}
                      />
                    </div>
                  ))}
                </LoadingSkeleton>
              </FormDialogContent>
            }
          >
            <DnsOverrideDialog
              initial={session.initial}
              hasProfile={session.hasProfile}
              saving={saving}
              stale={stale}
              close={close}
              save={(content) => persist(content, session.enabled, session.version)}
            />
          </Suspense>
        </DialogFrame>
      )}
    </>
  );
}
