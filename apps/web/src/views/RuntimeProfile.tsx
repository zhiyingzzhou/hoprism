import { Button } from "@/components/ui/Button";
import { DialogBody } from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";
import { tr } from "@/i18n/messages";
import { api, type Backend, value } from "@/lib/api";
import { sourceRequest } from "@/lib/backend-sources";
import { standardProxyMode } from "@/lib/proxy-mode";
import { runtimeModes } from "@/lib/shortcuts";
import type { ProfileDialogRequest } from "./ProfileDialog";
import { DocumentFrame, DocumentPreview } from "./ProfileDialogSkeleton";
import { logLevels, runtimeFlags } from "./settings/catalog";
import { listenerRows, ParameterList } from "./settings/ParameterList";

export function runtimeProfileDialog(backend: Backend, close: () => void): ProfileDialogRequest {
  const title = tr("cfg.labelRuntimeProfile");
  return {
    layout: "runtime",
    title,
    preview: (state) => <DocumentPreview {...state} readOnly />,
    load: async (signal) => {
      const data = await value(
        api.GET("/backends/{backend}/runtime-profile", { ...sourceRequest(backend), signal }),
      );
      signal.throwIfAborted();
      if (typeof data !== "string")
        return <RuntimeParameters config={data.runtime} close={close} />;
      const { ProfileEditor } = await import("./ProfileDialogs");
      return (
        <ProfileEditor
          spec={{ title, initial: data, description: tr("cfg.runtimeProfileDesc") }}
          close={close}
        />
      );
    },
  };
}

function RuntimeParameters({
  config,
  close,
}: {
  config: Record<string, unknown>;
  close: () => void;
}) {
  const { t } = useI18n();
  const mode = standardProxyMode(config);
  const tun = config.tun;
  const level = config["log-level"];
  const rows = [
    [t("cfg.labelLogLevel"), logLevels.find((item) => item.value === level)?.label ?? level],
    [t("cfg.processMode"), config["find-process-mode"]],
    ...runtimeFlags
      .filter(({ key }) => key !== "allow-lan")
      .map(({ key, label }) => [label, config[key]] as const),
    [t("cfg.labelUnifiedDelay"), config["unified-delay"]],
    [
      t("tun.modeWithTag"),
      tun && typeof tun === "object" && "enable" in tun ? tun.enable : undefined,
    ],
  ] as const;
  return (
    <DocumentFrame
      title={t("cfg.labelRuntimeProfile")}
      readOnly
      actions={
        <Button variant="secondary" className="pointer-coarse:min-h-11" onClick={close}>
          {t("common.close")}
        </Button>
      }
    >
      <DialogBody className="grid gap-4 md:grid-cols-2">
        <ParameterList
          glyph="clashCore"
          label={t("cfg.labelRuntime")}
          badge={mode ? t(runtimeModes[mode]) : String(config.mode)}
          rows={rows}
        />
        <ParameterList glyph="ports" label={t("cfg.kernelListeners")} rows={listenerRows(config)} />
      </DialogBody>
    </DocumentFrame>
  );
}
