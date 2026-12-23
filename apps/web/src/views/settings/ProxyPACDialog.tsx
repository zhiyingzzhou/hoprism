import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { Disclosure } from "@/components/Disclosure";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { PageLoader } from "@/components/PageLoader";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { Button } from "@/components/ui/Button";
import { DialogFrame, FormDialogContent } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { useI18n } from "@/i18n";
import { ApiError, api, type Backend, type Models, value } from "@/lib/api";
import { revisionRequest, sourceQueryKey, sourceRequest } from "@/lib/backend-sources";
import { download } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import { ConfigEditor } from "@/views/ConfigEditor";
import { EditorSkeleton } from "../EditorSkeleton";
import { CopyValue } from "./ProxyAccessValue";
import { readMixedProxyAddress } from "./read-mixed-proxy-address";

const pacPath = "/backends/{backend}/proxy-pac";
type PACDocument = Models["ProxyPACDocument"];

export function ProxyPACDialog({ backend, close }: { backend: Backend; close: () => void }) {
  const { t } = useI18n();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const title = t("cfg.labelPac");
  const busyRef = useRef(false);
  const query = useQuery({
    queryKey: sourceQueryKey("proxy-pac", backend),
    queryFn: ({ signal }) => value(api.GET(pacPath, { ...sourceRequest(backend), signal })),
    enabled: canOp,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  return (
    <DialogFrame open onClose={() => !busyRef.current && close()}>
      {!canOp ? (
        <FormDialogContent title={title} cancelBtn={t("common.close")} disableOk onCancel={close}>
          <Issue error={new Error(t("cfg.pacLoadFailed"))} />
        </FormDialogContent>
      ) : !query.data ? (
        <FormDialogContent title={title} cancelBtn={t("common.close")} disableOk onCancel={close}>
          {query.isError ? (
            <div className="stack">
              <Issue error={query.error} />
              <Button variant="outline" onClick={() => void query.refetch()}>
                {t("cfg.reload")}
              </Button>
            </div>
          ) : (
            <LoadingSkeleton kind="form" label={t("cfg.pacLoading")}>
              <div className="stack">
                <SkeletonBlock className="h-10 w-full" />
                <SkeletonBlock className="h-24 w-full" />
              </div>
            </LoadingSkeleton>
          )}
        </FormDialogContent>
      ) : (
        <ProxyPACForm
          backend={backend}
          initial={query.data}
          close={close}
          onBusyChange={(next) => {
            busyRef.current = next;
          }}
          read={async () => {
            const current = await query.refetch();
            if (!current.isSuccess) throw current.error ?? new Error(t("cfg.pacLoadFailed"));
            return current.data;
          }}
        />
      )}
    </DialogFrame>
  );
}

function ProxyPACForm({
  backend,
  initial,
  close,
  onBusyChange,
  read,
}: {
  backend: Backend;
  initial: PACDocument;
  close: () => void;
  onBusyChange: (busy: boolean) => void;
  read: () => Promise<PACDocument>;
}) {
  const { t } = useI18n();
  const { notice } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const ask = useConfirmation();
  const [saved, setSaved] = useState(initial);
  const [editedProxy, setProxy] = useState<string | null>(null);
  const [focusedProxy, setFocusedProxy] = useState<string | null>(null);
  const mixedAddress = useQuery({
    queryKey: sourceQueryKey("mixed-proxy-address", backend),
    queryFn: ({ signal }) => readMixedProxyAddress(backend, signal),
    enabled:
      !saved.draft.proxy ||
      (Boolean(editedProxy?.toLowerCase().startsWith("http://")) &&
        editedProxy !== saved.draft.proxy),
    gcTime: 0,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const suggestedProxy = mixedAddress.data ? `http://${mixedAddress.data}` : "";
  const proxy = editedProxy ?? focusedProxy ?? (saved.draft.proxy || suggestedProxy);
  const address = proxy.trim().toLowerCase();
  const hasProxy = Boolean(address);
  const needsAddress = mixedAddress.isError && !saved.draft.proxy && !hasProxy;
  const addressError = needsAddress
    ? t("cfg.pacProxyAutoFailed")
    : editedProxy !== null && !hasProxy
      ? t("cfg.pacProxyRequired")
      : undefined;
  const mixedPort =
    hasProxy &&
    (address === saved.draft.proxy
      ? saved.draft.mixedPort === true
      : address === suggestedProxy.toLowerCase());
  const template = mixedPort
    ? saved.defaultScripts.mixed
    : address.startsWith("http://")
      ? saved.defaultScripts.http
      : address.startsWith("socks5://")
        ? saved.defaultScripts.socks5
        : "";
  const [bypass, setBypass] = useState(initial.draft.bypass.join("\n"));
  const [editedScript, setScript] = useState<string | null>(null);
  const script = editedScript ?? saved.draft.script;
  const [editingScript, setEditingScript] = useState(Boolean(initial.draft.script));
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [needsRead, setNeedsRead] = useState(false);
  const request = sourceRequest(backend);
  const draft = {
    proxy,
    mixedPort,
    bypass: bypass
      .split(/[\n,;]+/)
      .map((rule) => rule.trim())
      .filter(Boolean),
    script,
  };
  const hasChanges =
    (editedProxy !== null && editedProxy !== (saved.draft.proxy || suggestedProxy)) ||
    bypass !== saved.draft.bypass.join("\n") ||
    script !== saved.draft.script;
  const closeWhenIdle = () => {
    if (!busy) close();
  };
  const change = (update: (next: string) => void, next: string) => {
    update(next);
    setPreview("");
    if (!needsRead) setError(null);
  };
  async function perform(operation: () => Promise<void>) {
    onBusyChange(true);
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (problem) {
      setError(problem as Error);
      if (problem instanceof ApiError && (problem.status === 409 || problem.status === 428))
        setNeedsRead(true);
    } finally {
      onBusyChange(false);
      setBusy(false);
    }
  }
  const publish = () =>
    perform(async () => {
      const published = await value(
        api.PUT(pacPath, { ...request, body: { revision: saved.revision, draft } }),
      );
      setSaved(published);
      setProxy(published.draft.proxy);
      setBypass(published.draft.bypass.join("\n"));
      setScript(null);
      notice(t("cfg.pacPublished"));
    });
  const revoke = async () => {
    if (!(await ask({ message: t("cfg.pacRevokeConfirm"), tone: "destructive" }))) return;
    await perform(async () => {
      setSaved(await value(api.DELETE(pacPath, revisionRequest(backend, saved.revision))));
      notice(t("cfg.pacRevoked"));
    });
  };
  const showPreview = () =>
    perform(async () => {
      const document = await value(
        api.POST("/backends/{backend}/proxy-pac/preview", { ...request, body: draft }),
      );
      setPreview(document.text);
    });
  const reload = async () => {
    if (
      hasChanges &&
      !(await ask({ message: t("cfg.pacReloadDiscardConfirm"), tone: "destructive" }))
    )
      return;
    await perform(async () => {
      const current = await read();
      setSaved(current);
      setProxy(null);
      setBypass(current.draft.bypass.join("\n"));
      setScript(null);
      setEditingScript((open) => open || Boolean(current.draft.script));
      setPreview("");
      setNeedsRead(false);
    });
  };
  function downloadPreview() {
    download("hoprism.pac", preview, "application/x-ns-proxy-autoconfig");
  }
  return (
    <FormDialogContent
      title={t("cfg.labelPac")}
      cancelBtn={t(canOp ? "common.cancel" : "common.close")}
      okBtn={t("cfg.pacSaveAndPublish")}
      disableOk={!canOp}
      onCancel={closeWhenIdle}
      loading={busy}
      okDisabled={!canOp || !hasProxy || needsRead}
      onOk={() => void publish()}
    >
      <div className="stack">
        <p className="text-xs leading-relaxed text-muted-foreground">{t("cfg.pacShareHint")}</p>
        {saved.path && (
          <>
            <CopyValue
              label={t("cfg.pacAddress")}
              text={new URL(saved.path, window.location.origin).href}
            />
            <div className="tools flush">
              <Button variant="outline" size="sm" asChild>
                <a href={saved.path} download="hoprism.pac">
                  {t("cfg.pacDownloadPublished")}
                </a>
              </Button>
              {canOp && (
                <Button
                  variant="ghost"
                  tone="destructive"
                  size="sm"
                  disabled={busy || needsRead}
                  onClick={() => void revoke()}
                >
                  {t("cfg.pacRevokeLink")}
                </Button>
              )}
            </div>
          </>
        )}
        <Field label={t("cfg.pacProxyLabel")} required layout="stacked" error={addressError}>
          <Input
            aria-label={t("cfg.pacProxyLabel")}
            required
            value={proxy}
            disabled={busy || !canOp}
            dir="ltr"
            spellCheck={false}
            placeholder="http://proxy.example.net:7890"
            onFocus={() => setFocusedProxy(proxy)}
            onBlur={() => setFocusedProxy(null)}
            onChange={(event) => change(setProxy, event.target.value)}
          />
        </Field>
        <Field label={t("cfg.pacBypassLabel")} layout="stacked" hint={t("cfg.pacBypassHint")}>
          <Textarea
            value={bypass}
            disabled={busy || !canOp}
            spellCheck={false}
            dir="ltr"
            rows={4}
            placeholder={"example.net\n*.example.net\n192.168.0.0/16"}
            onChange={(event) => change(setBypass, event.target.value)}
          />
        </Field>
        <Disclosure
          open={editingScript}
          onOpenChange={setEditingScript}
          disabled={busy || !canOp}
          title={t("cfg.pacEditScript")}
          actions={
            canOp ? (
              <Button
                variant="outline"
                disabled={busy || !hasProxy}
                onClick={() => void showPreview()}
              >
                {t("cfg.pacPreviewAction")}
              </Button>
            ) : undefined
          }
        >
          <div className="stack">
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("cfg.pacHelpFullPrefix")}
              <code>FindProxyForURL(url, host)</code>
              {t("cfg.pacHelpFullMid")}
              <code>%proxy_host%</code>
              {t("cfg.pacHelpAnd")}
              <code>%mixed-port%</code>
              {t("cfg.pacHelpHostPortSuffix")}
            </p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("cfg.pacHelpBodyPrefix")}
              <code>url</code>
              {t("cfg.pacHelpListSep")}
              <code>host</code>
              {t("cfg.pacHelpAnd")}
              <code>proxy</code>
              {t("cfg.pacHelpBodySuffix")}
            </p>
            <div className="h-40 min-w-0 overflow-hidden rounded-xl border">
              <PageLoader fallback={<EditorSkeleton label={t("cfg.pacLoadingEditor")} />}>
                <ConfigEditor
                  title={t("cfg.pacScriptTitle")}
                  language="js"
                  value={editedScript ?? (saved.draft.script || template)}
                  readOnly={busy || !canOp}
                  onChange={(next) => change(setScript, next)}
                />
              </PageLoader>
            </div>
          </div>
        </Disclosure>
        {preview && (
          <>
            <CopyValue label={t("cfg.pacPreviewScriptLabel")} text={preview} multiline />
            <div className="tools flush">
              <Button variant="outline" size="sm" disabled={busy} onClick={downloadPreview}>
                {t("cfg.pacDownloadPreview")}
              </Button>
            </div>
          </>
        )}
        <Issue error={error} />
        {needsRead && (
          <div className="tools flush">
            <Button variant="outline" disabled={busy} onClick={() => void reload()}>
              {t("cfg.reload")}
            </Button>
          </div>
        )}
      </div>
    </FormDialogContent>
  );
}
