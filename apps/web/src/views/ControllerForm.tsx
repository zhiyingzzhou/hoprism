import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Disclosure } from "@/components/Disclosure";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Choice } from "@/components/ui/Choice";
import { DialogBody, DialogFooter } from "@/components/ui/Dialog";
import { Input, PasswordInput } from "@/components/ui/Input";
import { Notice } from "@/components/ui/Notice";
import { FormIssue, ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import type { ApiError } from "@/lib/api";
import { api, type Backend, type Models, value } from "@/lib/api";
import { backendListChanged, invalidateBackendCaches, sourceRequest } from "@/lib/backend-sources";
import { probeBackend, supportsRuntimeSettings } from "@/lib/queries/core";
import { useWorkspace } from "@/lib/queries/settings";
import { useMountedRef, useViewSignal } from "@/lib/useRequestController";

const backendKindOptions = [
  { value: "mihomo", label: "Mihomo" },
  { value: "smart", label: "Mihomo Smart" },
  { value: "refind", label: "sing-box (reF1nd)" },
  { value: "honk", label: "Honk" },
  { value: "dae", label: "dae" },
] as const;

const urlPlaceholders: Record<string, string> = {
  mihomo: "http://mihomo:9090",
  dae: "https://dae.internal:8443",
  honk: "http://honk:9090",
  smart: "http://mihomo:9090",
  refind: "http://refind:9090",
};

type ControllerField = "url" | "name" | "secret" | "mixedProxyAddress";

function classifyServerError(code?: string): ControllerField | null {
  switch (code) {
    case "CORE_AUTH_FAILED":
    case "SECRET_REQUIRED_ON_CHANGE":
      return "secret";
    case "INVALID_CONTROLLER_URL":
    case "CORE_VERSION_MISSING":
    case "CORE_VERSION_UNRECOGNIZED":
      return "url";
    case "CONTROLLER_NAME_TOO_LONG":
      return "name";
    case "INVALID_MIXED_PROXY":
    case "MIXED_PROXY_UNSUPPORTED":
      return "mixedProxyAddress";
    default:
      return null;
  }
}

export function ControllerForm({
  controller,
  initial,
  first = false,
  onSaved,
  onWritingChange,
}: {
  controller?: Backend;
  initial?: Models["BackendInput"];
  first?: boolean;
  onSaved: () => void;
  onWritingChange?: (writing: boolean) => void;
}) {
  const { t } = useI18n();
  const workspace = useWorkspace();
  const id = controller?.id;
  const mounted = useMountedRef();
  const viewSignal = useViewSignal(controller?.sourceVersion);
  const [url, setUrl] = useState(initial?.url ?? ""),
    [name, setName] = useState(initial?.name ?? ""),
    [kind, setKind] = useState(initial?.kind ?? "mihomo"),
    [secret, setSecret] = useState(""),
    [username, setUsername] = useState(initial?.username ?? ""),
    [mixedAddress, setMixedAddress] = useState<string | null>(null),
    [autoRestore, setAutoRestore] = useState(
      initial ? Boolean(initial.autoRestoreOnRestart) : true,
    ),
    [forget, setForget] = useState(false),
    [pending, setPending] = useState<"test" | "save" | null>(null),
    [result, setResult] = useState(""),
    [error, setError] = useState<Error | null>(null);
  const validateFormRef = useRef<(() => boolean) | null>(null);
  const urlTouched = useRef(Boolean(initial?.url));
  const suggestedUrl = workspace.data?.suggestedUrl?.trim() ?? "";
  useEffect(() => {
    if (
      first &&
      !id &&
      !urlTouched.current &&
      (kind === "mihomo" || kind === "smart") &&
      suggestedUrl
    ) {
      setUrl(suggestedUrl);
    }
  }, [first, id, kind, suggestedUrl]);
  const urlPlaceholder =
    (kind === "mihomo" || kind === "smart") && suggestedUrl
      ? suggestedUrl
      : (urlPlaceholders[kind] ?? "http://mihomo:9090");
  const account = kind === "dae" ? username.trim() : "";
  const hasMixedListener = supportsRuntimeSettings({ kind });
  const hasMoreOptions = hasMixedListener || Boolean(id);
  const endpointChanged =
    !initial || url.trim().replace(/\/+$/, "") !== initial.url || kind !== initial.kind;
  const sourceChanged =
    endpointChanged || account !== (initial.username ?? "") || Boolean(secret) || forget;
  const clearFeedback = () => {
    setResult("");
    setError(null);
  };
  async function submit(save: boolean) {
    if (pending) return;
    const signal = viewSignal();
    setPending(save ? "save" : "test");
    setResult("");
    setError(null);
    try {
      const body: Models["BackendInput"] = {
        name: name.trim(),
        kind,
        url: url.trim(),
        username: account,
        secret: id && !secret && !forget ? undefined : secret,
        mixedProxyAddress: hasMixedListener
          ? mixedAddress !== null
            ? mixedAddress.trim()
            : endpointChanged
              ? ""
              : undefined
          : undefined,
        autoRestoreOnRestart: kind === "mihomo" ? autoRestore : undefined,
      };
      if (!save || sourceChanged) {
        const checked = await probeBackend(controller, body, signal);
        if (signal.aborted) return;
        if (!save) {
          setResult(t("controller.testSuccess", { version: checked.version }));
          return;
        }
      }
      onWritingChange?.(true);
      if (controller)
        await value(
          api.PUT("/backends/{backend}", {
            ...sourceRequest(controller),
            signal,
            body,
          }),
        );
      else await value(api.POST("/backends", { signal, body }));
      await backendListChanged();
      if (id && sourceChanged) {
        await invalidateBackendCaches(id);
      }
      if (signal.aborted) return;
      setSecret("");
      onSaved();
    } catch (failure) {
      if (!signal.aborted) setError(failure as Error);
    } finally {
      if (mounted.current) {
        onWritingChange?.(false);
        setPending(null);
      }
    }
  }
  const secretPlaceholder = id
    ? t("controller.secretKeepPlaceholder")
    : kind === "dae"
      ? account
        ? t("controller.secretDaePasswordPlaceholder")
        : t("controller.secretDaeTokenPlaceholder")
      : t("controller.secretOptionalPlaceholder");

  const secretField = (
    <Field
      name="secret"
      label={kind === "dae" && account ? t("controller.daePassword") : t("controller.secret")}
      layout="stacked"
    >
      <PasswordInput
        autoComplete="off"
        placeholder={secretPlaceholder}
        value={secret}
        onChange={(event) => {
          setSecret(event.target.value);
          clearFeedback();
        }}
      />
    </Field>
  );

  const actionButtons = (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={pending !== null}
        onClick={() => {
          if (validateFormRef.current && !validateFormRef.current()) return;
          void submit(false);
        }}
      >
        {pending === "test" && <LoaderCircle className="motion-safe:animate-spin" aria-hidden />}
        {pending === "test" ? t("controller.testing") : t("controller.test")}
      </Button>
      <Button type="submit" disabled={pending !== null}>
        {pending === "save" && <LoaderCircle className="motion-safe:animate-spin" aria-hidden />}
        {pending === "save"
          ? t("controller.saving")
          : first
            ? t("controller.saveFirst")
            : t("controller.save")}
      </Button>
    </>
  );

  const fields = (
    <>
      <fieldset disabled={pending !== null} className="stack min-w-0">
        <div className="form-grid">
          <Field label={t("controller.kind")} layout="stacked">
            <Choice
              size="default"
              value={kind}
              onValueChange={(choice) => {
                setKind(choice);
                if (
                  first &&
                  !id &&
                  !urlTouched.current &&
                  choice !== "mihomo" &&
                  choice !== "smart" &&
                  url === suggestedUrl
                ) {
                  setUrl("");
                }
                clearFeedback();
              }}
              aria-label={t("controller.kind")}
              options={backendKindOptions}
            />
          </Field>
          <Field name="name" label={t("controller.name")} layout="stacked">
            <Input
              value={name}
              placeholder={t("controller.namePlaceholder")}
              maxLength={160}
              onChange={(event) => {
                setName(event.target.value);
                clearFeedback();
              }}
            />
          </Field>
        </div>
        <div className="space-y-1.5">
          <Field name="url" label={t("controller.url")} required layout="stacked">
            <Input
              type="url"
              required
              dir="ltr"
              className="font-mono"
              value={url}
              placeholder={urlPlaceholder}
              autoCapitalize="none"
              spellCheck={false}
              onChange={(event) => {
                urlTouched.current = true;
                setUrl(event.target.value);
                clearFeedback();
              }}
            />
          </Field>
          {first && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("controller.firstHint")}
            </p>
          )}
        </div>
        {kind === "dae" ? (
          <div className="form-grid">
            <Field name="username" label={t("controller.daeUsername")} layout="stacked">
              <Input
                value={username}
                autoComplete="off"
                placeholder={t("controller.daeUsernamePlaceholder")}
                onChange={(event) => {
                  setUsername(event.target.value);
                  clearFeedback();
                }}
              />
            </Field>
            {secretField}
          </div>
        ) : (
          secretField
        )}
        {hasMoreOptions && (
          <Disclosure
            defaultOpen={Boolean(initial?.mixedProxyAddress) || undefined}
            title={t("controller.moreOptions")}
          >
            <div className="stack">
              {hasMixedListener && (
                <Field
                  name="mixedProxyAddress"
                  label={t("controller.mixedProxy")}
                  layout="stacked"
                  hint={t("controller.mixedProxyHint")}
                >
                  <Input
                    aria-label={t("controller.mixedProxy")}
                    className="font-mono"
                    value={
                      mixedAddress ?? (endpointChanged ? "" : (initial?.mixedProxyAddress ?? ""))
                    }
                    dir="ltr"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="proxy.example.net:17890"
                    onChange={(event) => {
                      setMixedAddress(event.target.value);
                      clearFeedback();
                    }}
                  />
                </Field>
              )}
              {kind === "mihomo" && (
                <div className="space-y-1">
                  <label className="text-sm">
                    <Checkbox
                      checked={autoRestore}
                      onCheckedChange={(checked) => {
                        setAutoRestore(checked);
                        clearFeedback();
                      }}
                    />
                    {t("controller.autoRestore")}
                  </label>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t("controller.autoRestoreHint")}
                  </p>
                </div>
              )}
              {id && (
                <label className="text-sm">
                  <Checkbox
                    checked={forget}
                    onCheckedChange={(checked) => {
                      setForget(checked);
                      clearFeedback();
                    }}
                  />
                  {t("controller.forgetSecret")}
                </label>
              )}
            </div>
          </Disclosure>
        )}
      </fieldset>
      {first && (kind === "mihomo" || kind === "smart") && <DockerHelp />}
      <FormIssue error={workspace.error} />
      {result && (
        <Notice tone="success" role="status">
          {result}
        </Notice>
      )}
    </>
  );
  return (
    <ValidatedForm
      className={first ? "stack" : "flex min-h-0 flex-1 flex-col"}
      validateRef={validateFormRef}
      serverError={error}
      classifyServerError={(failure: ApiError) => classifyServerError(failure.code)}
      onChange={clearFeedback}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(true);
      }}
    >
      {first ? fields : <DialogBody className="stack">{fields}</DialogBody>}
      {first ? (
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">{actionButtons}</div>
      ) : (
        <DialogFooter className="flex-row shrink-0 flex-wrap justify-end gap-2 pt-1">
          {actionButtons}
        </DialogFooter>
      )}
    </ValidatedForm>
  );
}

function InlineCodeText({ text }: { text: string }) {
  const segments: { key: string; code: boolean; value: string }[] = [];
  let cursor = 0;
  let open = text.indexOf("`");
  while (open !== -1) {
    const close = text.indexOf("`", open + 1);
    if (close === -1) break;
    if (open > cursor) {
      segments.push({ key: `t-${cursor}`, code: false, value: text.slice(cursor, open) });
    }
    segments.push({ key: `c-${open}`, code: true, value: text.slice(open + 1, close) });
    cursor = close + 1;
    open = text.indexOf("`", cursor);
  }
  if (cursor < text.length) {
    segments.push({ key: `t-${cursor}`, code: false, value: text.slice(cursor) });
  }
  return (
    <>
      {segments.map((segment) =>
        segment.code ? (
          <code
            key={segment.key}
            className="rounded bg-muted px-1 py-0.5 font-mono text-2xs wrap-anywhere text-foreground"
          >
            {segment.value}
          </code>
        ) : (
          <span key={segment.key}>{segment.value}</span>
        ),
      )}
    </>
  );
}

const dockerHelpItems = [
  ["controller.dockerHelpExistingTitle", "controller.dockerHelpExistingDesc"],
  ["controller.dockerHelpNewTitle", "controller.dockerHelpNewDesc"],
  ["controller.dockerHelpHostTitle", "controller.dockerHelpHostDesc"],
] as const;

export function DockerHelp() {
  const { t } = useI18n();
  return (
    <Disclosure variant="inset" title={t("controller.dockerHelpTitle")}>
      <div className="space-y-2.5 text-xs leading-relaxed text-muted-foreground">
        <ul className="space-y-2">
          {dockerHelpItems.map(([titleKey, descKey]) => (
            <li key={titleKey} className="flex flex-col gap-0.5">
              <span className="font-medium text-foreground">{t(titleKey)}</span>
              <span>
                <InlineCodeText text={t(descKey)} />
              </span>
            </li>
          ))}
        </ul>
        <p className="border-t border-border/50 pt-2">{t("controller.dockerHelpNote")}</p>
      </div>
    </Disclosure>
  );
}
