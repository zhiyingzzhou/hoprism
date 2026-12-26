import { useMutation, useQuery } from "@tanstack/react-query";
import { RefreshCw, Settings } from "lucide-react";
import { useId, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { lazyDialog } from "@/components/LazyDialog";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { SettingAction } from "@/components/settings/SettingComp";
import { IconBtn } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/i18n";
import { sourceKey } from "@/lib/backend-sources";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import {
  canToggleTun,
  confirmTunToggle,
  readTunStatus,
  setTunEnabled,
  tunRoutingHint,
  tunStatusKey,
} from "@/lib/tun-control";
import { HomeTunShape, TunControlFrame } from "./TunControlFrame";

const TunSettingsDialog = lazyDialog(() => import("@/views/settings/TunSettingsDialog"), {
  title: "tun.mode",
  height: "workspace",
  showCloseButton: false,
});

export default function TunControl({ home = false }: { home?: boolean }) {
  const { language, t } = useI18n();
  const { backend } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const [settingsSource, openSettings] = useState<string | null>(null);
  const ask = useConfirmation();
  const description = useId();
  const status = useQuery({
    queryKey: tunStatusKey(backend, language),
    queryFn: ({ signal }) => readTunStatus(backend, signal),
    refetchInterval: 5000,
    refetchOnWindowFocus: "always",
  });
  const toggle = useMutation({
    onMutate: () => language,
    mutationFn: (enable: boolean) => setTunEnabled(backend, enable),
  });
  const toggleError = toggle.context === language ? toggle.error : null;
  const state = status.data;
  const disabled = !canOp || !canToggleTun(state) || status.isError || toggle.isPending;
  const message = status.isError
    ? t("tun.readError", { message: status.error.message })
    : toggle.isPending
      ? t("tun.verifying")
      : toggleError?.message || state?.message || (!state ? t("tun.checking") : "");
  const note = message && (
    <div id={description} role="status" className="tun-note">
      {message}
    </div>
  );
  if (home && status.isLoading)
    return (
      <LoadingSkeleton kind="form" label={t("tun.loadingStatus")}>
        <HomeTunShape />
      </LoadingSkeleton>
    );
  return (
    <>
      <TunControlFrame
        home={home}
        note={!status.isLoading && note}
        settingsAction={
          !home &&
          canOp &&
          state?.settingsAvailable && (
            <SettingAction
              label={t("tun.settings")}
              description={tunRoutingHint()}
              onClick={() => openSettings(sourceKey(backend))}
              disabled={toggle.isPending || status.isError}
            >
              <Settings />
            </SettingAction>
          )
        }
      >
        {(status.isError ||
          toggleError ||
          state?.availability === "blocked" ||
          state?.availability === "unknown") && (
          <IconBtn
            bare
            label={t("tun.recheckAria")}
            data-tooltip-content={t("tun.recheckTooltip")}
            disabled={toggle.isPending || status.isFetching}
            onClick={() => {
              toggle.reset();
              void status.refetch();
            }}
          >
            <RefreshCw />
          </IconBtn>
        )}
        {status.isLoading ? (
          <LoadingSkeleton kind="inline" label={t("tun.loadingInline")}>
            <SkeletonBlock shape="rect" className="h-5 w-9 rounded-full" />
          </LoadingSkeleton>
        ) : (
          <Switch
            disabled={disabled}
            checked={state?.enabled === true}
            aria-label={t("tun.mode")}
            aria-describedby={message ? description : undefined}
            onCheckedChange={async (enable) => {
              if (!disabled && (await confirmTunToggle(ask, enable))) toggle.mutate(enable);
            }}
          />
        )}
      </TunControlFrame>
      {settingsSource === sourceKey(backend) && (
        <TunSettingsDialog backend={backend} close={() => openSettings(null)} />
      )}
    </>
  );
}
