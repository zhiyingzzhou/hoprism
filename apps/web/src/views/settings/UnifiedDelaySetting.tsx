import type { UseQueryResult } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { Button, IconBtn } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/i18n";
import { useApp } from "@/lib/queries/context";
import { useStateInfo } from "@/lib/queries/profiles";
import { catalog } from "./catalog";
import { useProfileConfigSettings } from "./profile-config-settings";
import { UnifiedDelayRow } from "./UnifiedDelayRow";

type CoreConfig = Pick<UseQueryResult<Record<string, unknown>>, "data" | "isError">;
type TranslateFn = ReturnType<typeof useI18n>["t"];

function describe(
  config: CoreConfig,
  running: boolean | undefined,
  configured: boolean | undefined,
  t: TranslateFn,
) {
  if (config.isError)
    return running === undefined
      ? t("cfg.coreStateReadFailed")
      : t("cfg.lastReadState", { state: running ? t("cfg.enabled") : t("cfg.disabled") });
  if (!config.data) return t("cfg.readingCoreState");
  if (running === undefined) return t("cfg.coreNotReported");
  if (configured === undefined) return t("cfg.followProfile");
  if (configured !== running)
    return t("cfg.coreCurrentState", { state: running ? t("cfg.enabled") : t("cfg.disabled") });
  return t("cfg.usingInstanceOverride");
}

export function UnifiedDelaySetting({ config }: { config: CoreConfig }) {
  const { t } = useI18n();
  const modes = [
    { value: "inherit", label: t("cfg.followProfile") },
    { value: "enabled", label: t("cfg.enabled") },
    { value: "disabled", label: t("cfg.disabled") },
  ] as const;
  const { draft, saving, error, retry, save } = useProfileConfigSettings();
  const state = useStateInfo();
  const { notice } = useApp();
  const navigate = useNavigate();
  const controlId = useId();
  const noteId = `${controlId}-note`;
  const returnFocus = useRef(false);
  const configured = draft?.unifiedDelay;
  const lastConfigured = useRef(configured);
  useEffect(() => {
    const changed = lastConfigured.current !== configured;
    lastConfigured.current = configured;
    if (saving || !returnFocus.current) return;
    if (!changed && configured === undefined) return;
    returnFocus.current = false;
    if (document.activeElement === document.body)
      document.getElementById(controlId)?.focus({ preventScroll: true });
  }, [configured, saving, controlId]);

  async function change(value: boolean | null, replacesControl = false) {
    returnFocus.current = replacesControl;
    try {
      await save({ unifiedDelay: value });
      notice(t("cfg.unifiedDelaySaved"));
    } catch (problem) {
      returnFocus.current = false;
      notice((problem as Error).message, "error");
    }
  }
  if (error)
    return (
      <UnifiedDelayRow note={t("cfg.readDraftFailed")}>
        <Button variant="ghost" size="sm" onClick={() => void retry()}>
          {t("cfg.reload")}
        </Button>
      </UnifiedDelayRow>
    );
  if (!draft)
    return (
      <UnifiedDelayRow
        select={!!config.data && typeof config.data["unified-delay"] !== "boolean"}
      />
    );

  const field = config.data?.["unified-delay"];
  const running = typeof field === "boolean" ? field : undefined;
  const checked = configured ?? running;
  const draftMode = configured === undefined ? "inherit" : configured ? "enabled" : "disabled";
  const published = state.data?.publishedUnifiedDelay;
  const pending =
    state.isSuccess &&
    (published === undefined
      ? state.data.profile === "" && draftMode !== "inherit"
      : published !== draftMode);
  const pendingSubscription =
    !pending && state.isSuccess && published === undefined && state.data.pendingChanges === true;
  const control = {
    id: controlId,
    "aria-label": catalog["unified-delay"].label,
    "aria-describedby": noteId,
    disabled: saving,
  };
  return (
    <UnifiedDelayRow
      note={describe(config, running, configured, t)}
      noteId={noteId}
      reset={
        configured !== undefined && (
          <IconBtn
            bare
            label={t("cfg.resetUnifiedDelayAria")}
            disabled={saving}
            onClick={() => void change(null, true)}
          >
            <RotateCcw />
          </IconBtn>
        )
      }
      pending={
        (pending || pendingSubscription) && (
          <Button
            variant="ghost"
            size="xs"
            aria-label={pending ? undefined : t("cfg.profilePendingChangesAria")}
            onClick={() => navigate("/profile")}
          >
            {pending ? t("cfg.pendingApply") : t("cfg.profilePendingApply")}
          </Button>
        )
      }
    >
      {checked !== undefined ? (
        <Switch {...control} checked={checked} onCheckedChange={(value) => void change(value)} />
      ) : config.data || config.isError ? (
        <Choice
          {...control}
          value="inherit"
          options={modes}
          onValueChange={(mode) => {
            if (mode !== "inherit") void change(mode === "enabled", true);
          }}
        />
      ) : undefined}
    </UnifiedDelayRow>
  );
}
