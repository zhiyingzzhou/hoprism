import { LoaderCircle } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useConfirmation } from "@/components/Confirmation";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Panel } from "@/components/panel/Panel";
import { Tag } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Choice } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";
import { usePermissions } from "@/lib/permissions";
import { type ProxyModeConfig, proxyModeChoices } from "@/lib/proxy-mode";
import { useAction, useApp } from "@/lib/queries/context";
import {
  core,
  patchRuntimeConfig,
  RuntimeReadbackMismatchError,
  supportsRuntimeConfig,
  supportsRuntimeSettings,
  useCore,
} from "@/lib/queries/core";
import { useSettings } from "@/lib/queries/settings";
import { ClashCoreDialog } from "@/views/settings/dialogs";
import TunControl from "../TunControl";
import { anchor, available, logLevels, maintenanceCommands, ports, runtimeFlags } from "./catalog";
import { RuntimePanelSkeleton, SettingsVersionSkeleton } from "./SettingsSkeleton";
import { useSettingFocus } from "./useSettingFocus";

type Config = Partial<
  Record<(typeof ports)[number]["key"], number> &
    Record<(typeof runtimeFlags)[number]["key"], boolean>
> &
  ProxyModeConfig & { "log-level"?: string };
export default function Runtime() {
  const { t } = useI18n();
  const ask = useConfirmation();
  const { backend } = useApp(),
    { isAdmin, canOperate } = usePermissions(),
    action = useAction(),
    settings = useSettings(),
    canOp = canOperate(backend.id),
    compatible = supportsRuntimeConfig(backend),
    editable = supportsRuntimeSettings(backend) && canOp;
  const config = useCore<Config>("config", false, compatible),
    version = useCore<{ version?: string }>("version", false, compatible);
  const capabilities = useCore<{ resources?: { runtime_settings?: { available?: boolean } } }>(
    "capabilities",
    30_000,
    backend.kind === "dae",
  );
  const [edited, setEdited] = useState<Record<string, { value: string; invalid: boolean }>>({}),
    [coreDialogOpen, setCoreDialogOpen] = useState(false),
    [runningCommand, setRunningCommand] = useState<string | null>(null);
  useSettingFocus(
    backend.kind === "dae" ? !capabilities.isLoading : !compatible || !config.isPending,
  );
  if (backend.kind === "dae")
    return (
      <Panel title={t("cfg.openDaeNativeTools")}>
        <div id={anchor("runtime")} tabIndex={-1}>
          {capabilities.isLoading ? (
            <LoadingSkeleton kind="inline" label={t("cfg.loadingCapabilities")} />
          ) : capabilities.error ? (
            <Issue error={capabilities.error} />
          ) : capabilities.data?.resources?.runtime_settings?.available === true ? (
            <Button asChild>
              <Link to="/?tab=runtimeSettings">{t("cfg.goToRuntimeParams")}</Link>
            </Button>
          ) : (
            <p>
              {capabilities.fetchStatus === "paused"
                ? t("cfg.offlineCapabilities")
                : t("cfg.daeNoRuntimeParams")}
            </p>
          )}
        </div>
      </Panel>
    );
  const data = config.data;
  const versionLabel = version.isLoading ? (
    <SettingsVersionSkeleton />
  ) : (
    version.data?.version || t("cfg.notConnected")
  );
  if (!data)
    return config.isLoading ? (
      <RuntimePanelSkeleton tools={versionLabel} />
    ) : (
      <Panel title={t("cfg.labelRuntime")} bodyClassName="stack">
        <Issue error={config.error} />
        <Button variant="outline" onClick={() => void config.refetch()}>
          {t("cfg.reloadRuntime")}
        </Button>
      </Panel>
    );
  function save(body: Record<string, unknown>, after?: () => void) {
    action.mutate({
      run: async () => {
        try {
          await patchRuntimeConfig(backend, body);
          after?.();
        } catch (error) {
          if (error instanceof RuntimeReadbackMismatchError) after?.();
          throw error;
        }
      },
      keys: [],
      success: t("cfg.runtimeUpdated"),
    });
  }
  const fields = ports
    .filter(({ key }) => data[key] != null)
    .map(({ key, label }) => {
      const value = edited[key]?.value ?? String(data[key] || "");
      const port = Number(value);
      return { key, label, value, port, changed: port !== data[key] };
    });
  const changes = fields.filter((field) => field.changed);
  const portFields = fields.map((field) => {
    const conflict =
      field.changed && field.port > 0
        ? fields.find((other) => other.key !== field.key && other.port === field.port)
        : undefined;
    const error = edited[field.key]?.invalid
      ? t("cfg.invalidPortRange")
      : conflict
        ? t("cfg.portConflict", { name: conflict.label })
        : undefined;
    return { ...field, error };
  });
  const logLevel = data["log-level"] === "warn" ? "warning" : data["log-level"];
  return (
    <>
      <Issue error={config.error} />
      <Panel
        title={t("cfg.labelRuntime")}
        bodyClassName="stack"
        actions={<Tag tone="primary">{versionLabel}</Tag>}
      >
        <div className="form-grid">
          {data.mode && (
            <Field label={t("cfg.runtimeMode")} layout="stacked">
              <Choice
                size="default"
                id={anchor("runtime")}
                value={data.mode}
                disabled={config.isError || action.isPending || !canOp}
                onValueChange={(choice) => save({ mode: choice })}
                aria-label={t("cfg.runtimeMode")}
                options={proxyModeChoices(data)}
              />
            </Field>
          )}
          {logLevel && (
            <Field label={t("cfg.labelLogLevel")} layout="stacked">
              {editable ? (
                <Choice
                  size="default"
                  value={logLevel}
                  disabled={config.isError || action.isPending || !canOp}
                  onValueChange={(choice) => save({ "log-level": choice })}
                  aria-label={t("cfg.labelLogLevel")}
                  options={logLevels}
                />
              ) : (
                <output className="text-sm">{logLevel}</output>
              )}
            </Field>
          )}
        </div>
        {editable && (
          <>
            <div className="tools flush">
              {runtimeFlags
                .filter(({ key }) => data[key] != null)
                .map(({ key, label }) => (
                  <label key={key}>
                    <Checkbox
                      aria-describedby={key === "sniffing" ? "runtime-sniffing-help" : undefined}
                      disabled={config.isError || action.isPending || !canOp}
                      checked={!!data[key]}
                      onCheckedChange={(checked) => save({ [key]: checked })}
                    />{" "}
                    {label}
                  </label>
                ))}
            </div>
            {typeof data.sniffing === "boolean" && (
              <p
                id="runtime-sniffing-help"
                className="text-xs leading-relaxed text-muted-foreground"
              >
                {t("cfg.sniffHelpIntro")}
                {backend.managed ? (
                  <>
                    {t("cfg.sniffHelpManagedPrefix")}
                    <code>sniffer.enable: true</code> {t("cfg.andConnector")}{" "}
                    <code>sniffer.sniff</code>
                    {t("cfg.sniffHelpManagedSuffix")}{" "}
                    <Link to="/profile" className="underline underline-offset-2">
                      {t("cfg.goToProfiles")}
                    </Link>
                  </>
                ) : (
                  <>
                    {t("cfg.sniffHelpUnmanagedPrefix")}
                    <code>sniffer.enable: true</code> {t("cfg.andConnector")}{" "}
                    <code>sniffer.sniff</code>
                    {t("cfg.sniffHelpUnmanagedSuffix")}
                  </>
                )}
              </p>
            )}
            <TunControl />
            <div className="form-grid" id={anchor("ports")} tabIndex={-1}>
              {portFields.map(({ key, label, value, error }) => (
                <Field key={key} label={label} layout="stacked" error={error}>
                  <Input
                    type="number"
                    min={0}
                    max={65535}
                    placeholder={t("cfg.portDisabled")}
                    value={value}
                    disabled={action.isPending}
                    onChange={({ currentTarget }) => {
                      const { value, validity } = currentTarget;
                      const invalid = !validity.valid || !/^\d*$/.test(value);
                      setEdited((current) => {
                        const next = { ...current };
                        if (!invalid && Number(value) === data[key]) delete next[key];
                        else next[key] = { value: value === "0" ? "" : value, invalid };
                        return next;
                      });
                    }}
                  />
                </Field>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{t("cfg.portHint")}</p>
            <Button
              variant="outline"
              disabled={
                !changes.length ||
                portFields.some((field) => field.error) ||
                config.isError ||
                action.isPending
              }
              onClick={() =>
                save(Object.fromEntries(changes.map(({ key, port }) => [key, port])), () =>
                  setEdited({}),
                )
              }
            >
              {t("cfg.applyPorts")}
            </Button>
          </>
        )}
      </Panel>
      {available("maintenance", backend, settings.data?.maintenance !== false, {
        isAdmin,
        canOperate: canOp,
      }) && (
        <Panel title={t("cfg.labelMaintenance")} bodyClassName="stack">
          <div className="tools flush" id={anchor("maintenance")} tabIndex={-1}>
            {maintenanceCommands(backend.kind).map(([command, label]) => (
              <Button
                key={command}
                variant="outline"
                aria-haspopup={command === "clashCore" ? "dialog" : undefined}
                disabled={action.isPending || runningCommand !== null}
                onClick={async () => {
                  if (command === "clashCore") {
                    setCoreDialogOpen(true);
                    return;
                  }
                  if (!(await ask(t("cfg.maintenanceConfirm", { label })))) return;
                  setRunningCommand(command);
                  action.mutate({
                    run: async () => {
                      try {
                        await core(backend, command);
                      } finally {
                        setRunningCommand(null);
                      }
                    },
                    keys: ["core"],
                    success: t("cfg.executedAction", { label }),
                  });
                }}
              >
                {runningCommand === command && (
                  <LoaderCircle className="motion-safe:animate-spin" aria-hidden />
                )}
                {label}
              </Button>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("cfg.maintenanceFootnote")}
          </p>
        </Panel>
      )}
      {coreDialogOpen && <ClashCoreDialog close={() => setCoreDialogOpen(false)} />}
    </>
  );
}
