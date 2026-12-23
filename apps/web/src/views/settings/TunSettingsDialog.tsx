import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { cidrv4, cidrv6, union } from "zod";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { Field } from "@/components/panel/Field";
import { Segmented } from "@/components/panel/Segmented";
import { SettingHelp } from "@/components/settings/SettingComp";
import { Button } from "@/components/ui/Button";
import { DialogFrame, FormDialogContent } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { FormIssue, ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { ApiError, api, type Backend, type Models, value } from "@/lib/api";
import { sourceQueryKey, sourceRequest } from "@/lib/backend-sources";
import { useApp } from "@/lib/queries/context";
import { refreshRuntime } from "@/lib/queries/core";
import { refreshTunStatus } from "@/lib/tun-control";
import { splitTunList, TunExcludedRoutes } from "./TunExcludedRoutes";

type Fields = Models["TunFields"];
type Settings = Models["TunSettings"];
const stacks = ["System", "gVisor", "Mixed", "Mips"].map((label) => ({
  label,
  value: label.toLowerCase(),
}));
const cidr = union([cidrv4(), cidrv6()]);
const fieldsToDraft = (fields: Fields) => ({
  ...fields,
  "dns-hijack": (fields["dns-hijack"] ?? []).join(", "),
  "route-exclude-address": (fields["route-exclude-address"] ?? []).join(", "),
});
const defaults = fieldsToDraft({
  stack: "mips",
  device: "",
  mtu: 1500,
  "dns-mode": "",
  "dns-hijack": ["any:53"],
  "auto-route": true,
  "auto-redirect": false,
  "strict-route": false,
  "auto-detect-interface": true,
  "route-exclude-address": [],
});

function changedFields(
  original: Fields,
  draft: ReturnType<typeof fieldsToDraft>,
  routes: string[],
): Fields {
  const next: Fields = {
    ...draft,
    "dns-hijack": splitTunList(draft["dns-hijack"]).sort(),
    "route-exclude-address": [...routes].sort(),
  };
  return Object.fromEntries(
    (Object.keys(original) as (keyof Fields)[])
      .filter(
        (key) =>
          next[key] !== undefined && JSON.stringify(original[key]) !== JSON.stringify(next[key]),
      )
      .map((key) => [key, next[key]]),
  );
}

function TunMode({
  name,
  label,
  help,
  options,
  value,
  onChange,
  loading,
}: {
  name: keyof Fields;
  label: string;
  help?: string;
  options: { label: string; value: string }[];
  value: string;
  onChange: (value: string) => void;
  loading: boolean;
}) {
  const { t } = useI18n();
  const choices = options.some((option) => option.value === value)
    ? options
    : [...options, { label: value, value, disabled: true }];
  return (
    <Field
      name={name}
      label={label}
      className="flex flex-wrap justify-between gap-x-3 gap-y-1 [&_[data-slot=field-error]]:basis-full"
      labelAction={help && <SettingHelp label={t("tun.helpAria", { label })}>{help}</SettingHelp>}
    >
      {loading ? (
        <SkeletonBlock shape="rect" className="h-9 w-52 rounded-full" />
      ) : (
        <Segmented
          size="sm"
          aria-label={label}
          value={value}
          options={choices}
          onChange={onChange}
          className="max-w-full flex-wrap"
        />
      )}
    </Field>
  );
}

export default function TunSettingsDialog({
  backend,
  close,
}: {
  backend: Backend;
  close: () => void;
}) {
  const { t } = useI18n();
  const { notice } = useApp();
  const request = sourceRequest(backend);
  const settings = useQuery({
    queryKey: sourceQueryKey("tun", backend, "settings"),
    queryFn: ({ signal }) =>
      value(api.GET("/backends/{backend}/tun/settings", { ...request, signal })),
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const edit = useMutation({
    mutationFn: async (body: { revision: string; changes: Fields }) => {
      try {
        return await value(
          api.PATCH("/backends/{backend}/tun/settings", {
            ...request,
            body,
            signal: AbortSignal.timeout(20_000),
          }),
        );
      } catch (problem) {
        if (
          problem instanceof DOMException &&
          (problem.name === "TimeoutError" || problem.name === "AbortError")
        ) {
          throw Error(t("tun.saveTimeout"));
        }
        throw problem;
      }
    },
    onSuccess: (_settings, { changes }) => {
      notice(
        changes["auto-redirect"] === undefined
          ? t("tun.settingsApplied")
          : t("tun.settingsSavedRedirectHint"),
      );
      close();
    },
    onSettled: () => {
      void refreshTunStatus(backend);
      void refreshRuntime(backend, "config");
    },
  });
  return (
    <DialogFrame
      open
      onClose={() => {
        if (!edit.isPending) close();
      }}
      sheet
      showCloseButton={false}
    >
      <TunEditor
        key={settings.dataUpdatedAt}
        settings={settings.data}
        error={settings.error ?? edit.error}
        reading={settings.isFetching}
        saving={edit.isPending}
        save={edit.mutate}
        needsRead={
          settings.isError ||
          Boolean(edit.error && (!(edit.error instanceof ApiError) || edit.error.status !== 422))
        }
        reload={() => {
          edit.reset();
          void settings.refetch();
        }}
        close={close}
      />
    </DialogFrame>
  );
}

function TunEditor({
  settings,
  reading,
  saving,
  error,
  needsRead,
  reload,
  close,
  save,
}: {
  settings?: Settings;
  reading: boolean;
  saving: boolean;
  error: Error | null;
  needsRead: boolean;
  reload: () => void;
  close: () => void;
  save: (input: { revision: string; changes: Fields }) => void;
}) {
  const { t } = useI18n();
  const switches = [
    ["auto-route", t("tun.autoRoute")],
    ["auto-redirect", t("tun.autoRedirect")],
    ["strict-route", t("tun.strictRoute")],
    ["auto-detect-interface", t("tun.autoDetectInterface")],
  ] as const;
  const form = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState(() => fieldsToDraft(settings?.fields ?? {}));
  const routes = splitTunList(draft["route-exclude-address"]);
  const invalidRoutes = !routes.every((route) => cidr.safeParse(route).success);
  const enabledRoutesInvalid = Boolean(draft["auto-route"] && invalidRoutes);
  const changed = settings
    ? changedFields(
        settings.fields,
        draft,
        invalidRoutes ? (settings.fields["route-exclude-address"] ?? []) : routes,
      )
    : {};
  const canSave =
    !reading && !needsRead && !enabledRoutesInvalid && Object.keys(changed).length > 0;
  const inputWidth = "w-[min(44vw,15.625rem)]";
  function control(child: ReactNode, shape = `h-10 ${inputWidth} rounded-xl`) {
    return settings ? child : <SkeletonBlock shape="rect" className={shape} />;
  }
  return (
    <FormDialogContent
      title={t("tun.mode")}
      titleActions={
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!settings || saving || needsRead}
          onClick={() => {
            setDraft({
              ...defaults,
              "dns-mode":
                settings?.fields["dns-mode"] === undefined ? undefined : defaults["dns-mode"],
            });
          }}
        >
          {t("cfg.resetToDefaults")}
        </Button>
      }
      okBtn={t("common.save")}
      cancelBtn={t("common.cancel")}
      loading={saving}
      okDisabled={!canSave}
      onCancel={close}
      onOk={() => form.current?.requestSubmit()}
    >
      <ValidatedForm
        className="grid gap-3"
        ref={form}
        serverError={error}
        onSubmit={(event) => {
          event.preventDefault();
          if (settings && canSave && !saving)
            save({ revision: settings.revision, changes: changed });
        }}
      >
        <FormIssue />
        {needsRead && (
          <div className="grid justify-items-start gap-2">
            <Button size="sm" variant="outline" type="button" disabled={reading} onClick={reload}>
              {t("cfg.reload")}
            </Button>
          </div>
        )}
        {(settings || !error) && (
          <>
            {settings?.enabled && (
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t("tun.rebuildWarning")}
              </p>
            )}
            <fieldset
              disabled={!settings || reading || saving}
              aria-busy={!settings && reading}
              className="grid min-w-0"
            >
              <TunMode
                name="stack"
                label={t("tun.stack")}
                loading={!settings}
                options={stacks}
                value={draft.stack ?? ""}
                onChange={(stack) => setDraft({ ...draft, stack })}
              />
              {(!settings || draft["dns-mode"] !== undefined) && (
                <TunMode
                  name="dns-mode"
                  label={t("tun.dnsMode")}
                  help={t("tun.dnsModeHelp")}
                  loading={!settings}
                  options={[
                    { value: "", label: t("tun.dnsAuto") },
                    { value: "disabled", label: t("tun.dnsDisabled") },
                    { value: "native", label: t("tun.dnsNative") },
                    { value: "hijack", label: t("tun.dnsIntercept") },
                  ]}
                  value={draft["dns-mode"] ?? ""}
                  onChange={(mode) => setDraft({ ...draft, "dns-mode": mode })}
                />
              )}
              <Field name="device" label={t("tun.deviceName")}>
                {control(
                  <Input
                    className={inputWidth}
                    value={draft.device ?? ""}
                    placeholder={t("tun.devicePlaceholder")}
                    spellCheck={false}
                    onChange={(event) => setDraft({ ...draft, device: event.target.value })}
                  />,
                )}
              </Field>
              {switches.map(([key, label]) => {
                const toggle = control(
                  <Switch
                    aria-label={label}
                    checked={draft[key] ?? false}
                    disabled={key === "auto-redirect" && !draft["auto-route"]}
                    onCheckedChange={(checked) =>
                      setDraft({
                        ...draft,
                        [key]: checked,
                        ...(key === "auto-route" && !checked ? { "auto-redirect": false } : {}),
                      })
                    }
                  />,
                  "h-5 w-9 rounded-full",
                );
                return (
                  <Field
                    key={key}
                    name={key}
                    label={label}
                    labelAction={
                      key === "auto-redirect" && (
                        <SettingHelp label={t("tun.helpAria", { label })}>
                          {t("tun.autoRedirectHelp")}
                        </SettingHelp>
                      )
                    }
                  >
                    {toggle}
                  </Field>
                );
              })}
              <Field name="dns-hijack" label={t("tun.dnsHijack")}>
                {control(
                  <Input
                    className={inputWidth}
                    dir="ltr"
                    spellCheck={false}
                    value={draft["dns-hijack"]}
                    placeholder={t("tun.dnsHijackPlaceholder")}
                    onChange={(event) => setDraft({ ...draft, "dns-hijack": event.target.value })}
                  />,
                )}
              </Field>
              <Field name="mtu" label={t("tun.mtu")} required>
                {control(
                  <Input
                    className={inputWidth}
                    type="number"
                    required
                    min={0}
                    max={65535}
                    step={1}
                    value={draft.mtu ?? ""}
                    placeholder="1500"
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        mtu: event.target.value === "" ? undefined : event.target.valueAsNumber,
                      })
                    }
                  />,
                )}
              </Field>
              {control(
                <TunExcludedRoutes
                  value={draft["route-exclude-address"]}
                  disabled={!draft["auto-route"]}
                  invalid={enabledRoutesInvalid}
                  onChange={(routes) => setDraft({ ...draft, "route-exclude-address": routes })}
                />,
                "h-24 w-full rounded-xl",
              )}
            </fieldset>
          </>
        )}
      </ValidatedForm>
    </FormDialogContent>
  );
}
