import { CloudDownload, Globe, LoaderCircle, RefreshCw, RotateCcw, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { Disclosure } from "@/components/Disclosure";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Issue } from "@/components/panel/Empty";
import { Field } from "@/components/panel/Field";
import { StatCell } from "@/components/panel/StatusCard";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Notice } from "@/components/ui/Notice";
import { FormIssue, ValidatedForm } from "@/components/ui/ValidatedForm";
import { useI18n } from "@/i18n";
import { ApiError, type Models } from "@/lib/api";
import { bytes, formatNumber, when } from "@/lib/format";
import { useApp } from "@/lib/queries/context";
import {
  lookupGeoIP,
  resetGeoIP,
  updateGeoIP,
  uploadGeoIP,
  useGeoIPStatus,
} from "@/lib/queries/settings";
import { formatRegion } from "@/lib/region";
import { useMountedRef, useRequestController, useViewSignal } from "@/lib/useRequestController";

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

function isValidHTTPUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

function busyLabel(busy: "update" | "upload" | "reset" | null, t: ReturnType<typeof useI18n>["t"]) {
  switch (busy) {
    case "update":
      return t("geoip.updating");
    case "upload":
      return t("geoip.uploading");
    case "reset":
      return t("geoip.resetting");
    default:
      return null;
  }
}

export function GeoIPDialog({ close }: { close: () => void }) {
  const ask = useConfirmation();
  const { notice } = useApp();
  const { t, language } = useI18n();
  const status = useGeoIPStatus();
  const fileRef = useRef<HTMLInputElement>(null);
  const ipv4InputRef = useRef<HTMLInputElement>(null);
  const ipv6InputRef = useRef<HTMLInputElement>(null);
  const pendingUrlFocusRef = useRef<"ipv4" | "ipv6" | null>(null);

  const [sourceOpen, setSourceOpen] = useState<boolean>();
  const [draft4, setIpv4Url] = useState<string>();
  const ipv4Url = draft4 ?? status.data?.ipv4Url ?? "";
  const [draft6, setIpv6Url] = useState<string>();
  const ipv6Url = draft6 ?? status.data?.ipv6Url ?? "";
  const isSourceOpen = sourceOpen ?? Boolean(ipv4Url || ipv6Url);
  const [urlErrors, setUrlErrors] = useState<{ ipv4?: string; ipv6?: string }>({});
  const [busy, setBusy] = useState<"update" | "upload" | "reset" | null>(null);
  const [error, setError] = useState<Error | null>(null);

  const [probeIP, setProbeIP] = useState("1.1.1.1");
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeError, setProbeError] = useState<Error | null>(null);
  const [probeResult, setProbeResult] = useState<Models["GeoIPLookupResult"] | null>(null);

  const data = status.data;
  const isCustom = data?.source === "custom";
  const progressText = busyLabel(busy, t);
  const probeRegion = formatRegion(probeResult?.country, language);

  const mounted = useMountedRef();
  const viewSignal = useViewSignal();
  const lookup = useRequestController();
  useEffect(() => {
    const wanted = pendingUrlFocusRef.current;
    if (!isSourceOpen || !wanted) return;
    const hasError = wanted === "ipv4" ? Boolean(urlErrors.ipv4) : Boolean(urlErrors.ipv6);
    if (!hasError) return;
    const target = wanted === "ipv4" ? ipv4InputRef.current : ipv6InputRef.current;
    if (!target) return;
    pendingUrlFocusRef.current = null;
    target.focus();
  }, [isSourceOpen, urlErrors]);

  function revealUrlError(nextErrors: { ipv4?: string; ipv6?: string }) {
    setUrlErrors(nextErrors);
    setError(null);
    pendingUrlFocusRef.current = nextErrors.ipv4 ? "ipv4" : nextErrors.ipv6 ? "ipv6" : null;
    setSourceOpen(true);
  }

  async function handleUpdate() {
    const trimmedV4 = ipv4Url.trim();
    const trimmedV6 = ipv6Url.trim();
    const nextErrors: { ipv4?: string; ipv6?: string } = {};
    if (trimmedV4 && (!isValidHTTPUrl(trimmedV4) || trimmedV4.length > 2048)) {
      nextErrors.ipv4 = t("geoip.invalidUrl");
    }
    if (trimmedV6 && (!isValidHTTPUrl(trimmedV6) || trimmedV6.length > 2048)) {
      nextErrors.ipv6 = t("geoip.invalidUrl");
    }
    if (nextErrors.ipv4 || nextErrors.ipv6) {
      revealUrlError(nextErrors);
      return;
    }
    setUrlErrors({});
    setBusy("update");
    setError(null);
    try {
      const updated = await updateGeoIP(
        trimmedV4 || trimmedV6
          ? {
              ...(trimmedV4 ? { ipv4Url: trimmedV4 } : {}),
              ...(trimmedV6 ? { ipv6Url: trimmedV6 } : {}),
            }
          : undefined,
        viewSignal(),
      );
      if (viewSignal().aborted) return;
      setIpv4Url(undefined);
      setIpv6Url(undefined);
      setProbeResult(null);
      notice(
        t("geoip.updatedNotice", {
          countries: updated.countries,
          ranges: updated.ipv4Ranges + updated.ipv6Ranges,
        }),
      );
    } catch (problem) {
      if (viewSignal().aborted) return;
      const apiField = problem instanceof ApiError ? problem.field : undefined;
      if (apiField === "ipv4Url") {
        revealUrlError({ ipv4: (problem as Error).message });
      } else if (apiField === "ipv6Url") {
        revealUrlError({ ipv6: (problem as Error).message });
      } else {
        setError(problem as Error);
      }
    } finally {
      if (!viewSignal().aborted) setBusy(null);
    }
  }

  async function handleUpload(file: File) {
    if (file.size === 0) {
      setError(Error(t("geoip.fileEmpty")));
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(Error(t("geoip.fileTooLarge")));
      return;
    }
    setBusy("upload");
    setError(null);
    try {
      const updated = await uploadGeoIP(file, viewSignal());
      if (viewSignal().aborted) return;
      setIpv4Url(undefined);
      setIpv6Url(undefined);
      setProbeResult(null);
      notice(t("geoip.uploadedNotice", { countries: updated.countries }));
    } catch (problem) {
      if (viewSignal().aborted) return;
      setError(problem as Error);
    } finally {
      if (!viewSignal().aborted) setBusy(null);
    }
  }

  async function handleReset() {
    if (!(await ask({ message: t("geoip.resetConfirm"), tone: "destructive" }, viewSignal()))) {
      return;
    }
    setBusy("reset");
    setError(null);
    try {
      const restored = await resetGeoIP(viewSignal());
      if (viewSignal().aborted) return;
      setIpv4Url(undefined);
      setIpv6Url(undefined);
      setProbeResult(null);
      notice(t("geoip.resetNotice", { countries: restored.countries }));
    } catch (problem) {
      if (viewSignal().aborted) return;
      setError(problem as Error);
    } finally {
      if (!viewSignal().aborted) setBusy(null);
    }
  }

  async function handleLookup() {
    const trimmed = probeIP.trim();
    if (!trimmed) return;
    const signal = lookup.begin();
    setProbeBusy(true);
    setProbeError(null);
    try {
      const result = await lookupGeoIP(trimmed, signal);
      if (signal.aborted || !mounted.current) return;
      setProbeResult(result);
    } catch (problem) {
      if (signal.aborted || !mounted.current) return;
      setProbeResult(null);
      setProbeError(problem as Error);
    } finally {
      if (!signal.aborted && mounted.current) setProbeBusy(false);
    }
  }

  return (
    <ModalDialog
      open
      title={t("geoip.title")}
      disableOk
      cancelBtn={t("geoip.close")}
      loading={busy !== null}
      onCancel={close}
      onClose={() => busy === null && close()}
      titleActions={
        <IconBtn
          bare
          label={t("geoip.refresh")}
          disabled={status.isFetching || busy !== null}
          onClick={() => void status.refetch()}
        >
          <RefreshCw className={status.isFetching ? "motion-safe:animate-spin" : undefined} />
        </IconBtn>
      }
    >
      <div className="stack">
        <p className="text-xs leading-relaxed text-muted-foreground">{t("geoip.description")}</p>

        <Issue error={error ?? status.error} />

        {status.isLoading ? (
          <LoadingSkeleton kind="form" label={t("geoip.loadingStatus")}>
            <div className="space-y-2.5">
              <SkeletonBlock className="h-16 w-full rounded-2xl" />
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <SkeletonBlock className="h-16 w-full rounded-xl" />
                <SkeletonBlock className="h-16 w-full rounded-xl" />
                <SkeletonBlock className="h-16 w-full rounded-xl" />
                <SkeletonBlock className="h-16 w-full rounded-xl" />
              </div>
            </div>
          </LoadingSkeleton>
        ) : (
          data && (
            <>
              <div className="surface-inset flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">{t("geoip.dbName")}</span>
                    <Tag tone={isCustom ? "primary" : "muted"}>
                      {isCustom ? t("geoip.customBadge") : t("geoip.embeddedBadge")}
                    </Tag>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>
                      {t("geoip.updatedAt", {
                        time: data.updatedAt
                          ? when(data.updatedAt, language)
                          : t("geoip.builtInTime"),
                      })}
                    </span>
                    <span className="font-mono">SHA-256: {data.sha256.slice(0, 12)}</span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <StatCell label={t("geoip.statCountries")} value={formatNumber(data.countries)} />
                <StatCell label={t("geoip.statIPv4")} value={formatNumber(data.ipv4Ranges)} />
                <StatCell label={t("geoip.statIPv6")} value={formatNumber(data.ipv6Ranges)} />
                <StatCell label={t("geoip.statSize")} value={bytes(data.sizeBytes)} />
              </div>
            </>
          )
        )}

        {progressText && (
          <Notice
            as="output"
            tone="info"
            aria-live="polite"
            icon={<LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden />}
          >
            {progressText}
          </Notice>
        )}

        <div className="tools flush">
          <Button
            type="button"
            disabled={busy !== null || status.isLoading}
            onClick={() => void handleUpdate()}
          >
            {busy === "update" ? (
              <LoaderCircle className="motion-safe:animate-spin" aria-hidden />
            ) : (
              <CloudDownload aria-hidden />
            )}
            {t("geoip.updateNow")}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy !== null}
            onClick={() => fileRef.current?.click()}
          >
            {busy === "upload" ? (
              <LoaderCircle className="motion-safe:animate-spin" aria-hidden />
            ) : (
              <Upload aria-hidden />
            )}
            {t("geoip.upload")}
          </Button>
          {isCustom && (
            <Button
              type="button"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void handleReset()}
            >
              {busy === "reset" ? (
                <LoaderCircle className="motion-safe:animate-spin" aria-hidden />
              ) : (
                <RotateCcw aria-hidden />
              )}
              {t("geoip.reset")}
            </Button>
          )}
          <input
            ref={fileRef}
            type="file"
            hidden
            accept=".gz,.bin,application/gzip,application/octet-stream"
            onChange={(event) => {
              const selected = event.target.files?.[0];
              event.target.value = "";
              if (selected) void handleUpload(selected);
            }}
          />
        </div>

        <Disclosure
          title={t("geoip.customSourceSection")}
          open={isSourceOpen}
          onOpenChange={setSourceOpen}
        >
          <div className="space-y-3">
            <Field
              label={t("geoip.ipv4CsvLabel")}
              layout="stacked"
              hint={data ? t("geoip.defaultSourceHint", { url: data.defaultIpv4Url }) : undefined}
              error={urlErrors.ipv4}
            >
              <Input
                ref={ipv4InputRef}
                type="url"
                placeholder={data?.defaultIpv4Url ?? "https://...ipv4.csv"}
                value={ipv4Url}
                disabled={busy !== null}
                onChange={(event) => {
                  setIpv4Url(event.target.value);
                  setUrlErrors((current) => ({ ...current, ipv4: undefined }));
                }}
              />
            </Field>
            <Field
              label={t("geoip.ipv6CsvLabel")}
              layout="stacked"
              hint={data ? t("geoip.defaultSourceHint", { url: data.defaultIpv6Url }) : undefined}
              error={urlErrors.ipv6}
            >
              <Input
                ref={ipv6InputRef}
                type="url"
                placeholder={data?.defaultIpv6Url ?? "https://...ipv6.csv"}
                value={ipv6Url}
                disabled={busy !== null}
                onChange={(event) => {
                  setIpv6Url(event.target.value);
                  setUrlErrors((current) => ({ ...current, ipv6: undefined }));
                }}
              />
            </Field>
            {(ipv4Url || ipv6Url) && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => {
                  setIpv4Url("");
                  setIpv6Url("");
                  setUrlErrors({});
                }}
              >
                {t("geoip.restoreDefaults")}
              </Button>
            )}
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("geoip.sourcePolicyHint")}
            </p>
          </div>
        </Disclosure>

        <Disclosure title={t("geoip.lookupSection")}>
          <div className="space-y-2.5">
            <ValidatedForm
              serverError={probeError}
              onSubmit={(event) => {
                event.preventDefault();
                void handleLookup();
              }}
            >
              <Field name="ip" label={t("geoip.lookupInputLabel")} required layout="stacked">
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    required
                    className="min-w-45 flex-1 font-mono"
                    placeholder={t("geoip.lookupPlaceholder")}
                    value={probeIP}
                    onChange={(event) => {
                      setProbeIP(event.target.value);
                      setProbeError(null);
                    }}
                  />
                  <Button type="submit" size="lg" variant="outline" disabled={probeBusy}>
                    {probeBusy ? (
                      <LoaderCircle className="motion-safe:animate-spin" aria-hidden />
                    ) : (
                      <Globe aria-hidden />
                    )}
                    {t("geoip.lookupAction")}
                  </Button>
                </div>
              </Field>
              <FormIssue />
            </ValidatedForm>
            {probeResult && (
              <Notice as="output" tone={probeResult.country ? "success" : "neutral"}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-mono font-medium text-foreground">{probeResult.ip}</span>
                  {!probeResult.public ? (
                    <span className="text-muted-foreground">{t("geoip.nonPublicIp")}</span>
                  ) : probeRegion ? (
                    <span className="inline-flex items-center gap-1.5">
                      {probeRegion.flag && (
                        <span className="text-base leading-none" aria-hidden="true">
                          {probeRegion.flag}
                        </span>
                      )}
                      <span className="font-medium text-foreground">{probeRegion.name}</span>
                      <Tag tone="muted" className="font-mono">
                        {probeRegion.code}
                      </Tag>
                    </span>
                  ) : probeResult.country ? (
                    <Tag tone="muted" className="font-mono">
                      {probeResult.country}
                    </Tag>
                  ) : (
                    <span className="text-muted-foreground">{t("geoip.unmappedIp")}</span>
                  )}
                </div>
              </Notice>
            )}
          </div>
        </Disclosure>
      </div>
    </ModalDialog>
  );
}
