import { Copy, Eye, EyeOff, Globe, MapPin, RefreshCw } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { LoadingSkeleton } from "@/components/LoadingSkeleton";
import { Issue } from "@/components/panel/Empty";
import { Panel } from "@/components/panel/Panel";
import { Button, IconBtn } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/i18n";
import { ApiError, type Models } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { readDeviceSetting, useDeviceSetting } from "@/lib/device-settings";
import { noteExitIpBaselineRoute, shouldRefetchExitIpForRoute } from "@/lib/exit-ip-state";
import { exitRouteSignature } from "@/lib/exit-route";
import type { ProxyModeConfig } from "@/lib/proxy-mode";
import { useApp } from "@/lib/queries/context";
import {
  invalidateExitIp,
  type ProxyNode,
  supportsRuntimeConfig,
  supportsRuntimeSettings,
  useCore,
  useExitIp,
} from "@/lib/queries/core";
import { countryFlag, countryName } from "@/lib/region";
import { HomeIpInfoShape } from "./HomeSkeletons";

const IP_REFRESH_SECONDS = 300;
const COUNTDOWN_TICK_MS = 5_000;
const AUTO_REFRESH_KEY = "hoprism.home.ip.autoRefresh";

function displayCountry(
  country: string | undefined,
  code: string | undefined,
  locale: string,
  unknownRegion: string,
): string {
  const trimmed = country?.trim();
  const upperCode = code?.trim().toUpperCase();
  if (trimmed && trimmed.toUpperCase() !== upperCode) return trimmed;
  if (upperCode && /^[A-Z]{2}$/.test(upperCode)) {
    const name = countryName(upperCode, locale);
    if (name && name !== upperCode) return name;
  }
  return trimmed || upperCode || unknownRegion;
}

function formatCoordinates(info: Models["IpInfo"]): string {
  const parts: string[] = [];
  if (info.country_code) parts.push(info.country_code.toUpperCase());
  if (typeof info.longitude === "number" && typeof info.latitude === "number") {
    parts.push(info.longitude.toFixed(2), info.latitude.toFixed(2));
  }
  return parts.length ? parts.join(", ") : "—";
}

function savedAutoRefresh() {
  const stored = readDeviceSetting(AUTO_REFRESH_KEY) as { enabled?: boolean } | null;
  return { enabled: stored?.enabled !== false };
}

function remainingSeconds(lastAttempt: number): number {
  if (!lastAttempt) return IP_REFRESH_SECONDS;
  const elapsed = Math.max(0, Math.floor((Date.now() - lastAttempt) / 1000));
  return Math.max(0, IP_REFRESH_SECONDS - elapsed);
}

export function HomeIpInfoCard() {
  const { t, language } = useI18n();
  const { backend, notice } = useApp();
  const cardRef = useRef<HTMLElement>(null);
  const [showIp, setShowIp] = useState(false);
  const [autoRefresh, setAutoRefresh] = useDeviceSetting(
    AUTO_REFRESH_KEY,
    savedAutoRefresh,
    notice,
  );
  const [hasIntersected, setHasIntersected] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  const config = useCore<ProxyModeConfig>("config", false, supportsRuntimeConfig(backend));
  const proxies = useCore<{ proxies: Record<string, ProxyNode> }>("proxies");
  const routeSignature = exitRouteSignature(config.data, proxies.data?.proxies);

  const query = useExitIp(backend);

  const lastAttempt = Math.max(query.dataUpdatedAt, query.errorUpdatedAt);
  const [remaining, setRemaining] = useState(() => remainingSeconds(lastAttempt));
  useEffect(() => {
    setRemaining(remainingSeconds(lastAttempt));
  }, [lastAttempt]);

  useEffect(() => {
    if (!routeSignature) return;
    const source = { id: backend.id, sourceVersion: backend.sourceVersion };
    noteExitIpBaselineRoute(source, routeSignature);
    if (shouldRefetchExitIpForRoute(source, routeSignature)) {
      void invalidateExitIp(backend);
    }
  }, [backend, routeSignature]);

  useEffect(() => {
    const element = cardRef.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setHasIntersected(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setHasIntersected(true);
          observer.disconnect();
        }
      },
      { threshold: 0 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const tickCountdown = useEffectEvent(() => {
    if (!query.data) return;
    const next = remainingSeconds(lastAttempt);
    if (next <= 0) {
      if (hasIntersected && navigator.onLine && !document.hidden && !query.isFetching) {
        setRemaining(0);
        void query.refetch();
      }
      return;
    }
    setRemaining(next);
  });

  useEffect(() => {
    if (!autoRefresh.enabled) return;
    let timer: number | null = null;

    const start = () => {
      if (timer != null || document.hidden || !hasIntersected) return;
      timer = window.setInterval(tickCountdown, COUNTDOWN_TICK_MS);
    };
    const stop = () => {
      if (timer == null) return;
      window.clearInterval(timer);
      timer = null;
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        stop();
      } else if (hasIntersected) {
        tickCountdown();
        start();
      }
    };

    if (!document.hidden && hasIntersected) {
      tickCountdown();
      start();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [autoRefresh.enabled, hasIntersected]);

  const data = query.data;
  const flag = countryFlag(data?.country_code);
  const countryName = data
    ? displayCountry(data.country, data.country_code, language, t("home.ip.unknownRegion"))
    : "";
  const locationText = data ? [data.city, data.region].filter(Boolean).join(", ") : "";
  const needsPort =
    query.error instanceof ApiError &&
    query.error.status === 422 &&
    supportsRuntimeSettings(backend);

  async function copyIp() {
    if (!data?.ip) return;
    try {
      await copyText(data.ip);
      notice(t("home.ip.copied"));
    } catch {
      notice(t("home.ip.clipboardDenied"), "warning");
    }
  }

  return (
    <Panel
      ref={cardRef}
      className="home-ip-card"
      title={t("home.ip.title")}
      icon={<MapPin />}
      tone="success"
      actions={
        <IconBtn
          label={t("home.ip.refreshAria")}
          disabled={query.isFetching}
          aria-busy={query.isFetching || undefined}
          onClick={() => void query.refetch()}
        >
          <RefreshCw
            className={query.isFetching ? "motion-safe:animate-spin" : undefined}
            aria-hidden
          />
        </IconBtn>
      }
    >
      {query.isPending ? (
        <LoadingSkeleton kind="form" label={t("home.ip.loading")}>
          <HomeIpInfoShape />
        </LoadingSkeleton>
      ) : query.isError && !data ? (
        <div className="home-ip-error">
          <p role="alert">{query.error.message || t("home.ip.fetchError")}</p>
          <div className="home-ip-error-actions">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw size={14} aria-hidden />
              {t("home.ip.retry")}
            </Button>
            {needsPort && (
              <Button asChild size="sm" variant="ghost">
                <Link to="/settings?tab=core&section=ports">{t("home.ip.portSettings")}</Link>
              </Button>
            )}
          </div>
        </div>
      ) : data ? (
        <>
          {query.isError && <Issue error={query.error} />}
          <div className="home-ip-grid" aria-busy={query.isFetching || undefined}>
            <div className="home-ip-primary">
              <div className="home-ip-country">
                {flag ? (
                  <span className="home-ip-flag" aria-hidden="true">
                    {flag}
                  </span>
                ) : (
                  <Globe size={20} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                )}
                <strong className="home-ip-country-name" data-tooltip-content={countryName}>
                  {countryName}
                </strong>
              </div>
              <dl className="home-ip-meta">
                <div>
                  <dt>IP</dt>
                  <dd className="home-ip-value">
                    <span
                      className="min-w-0 truncate font-mono text-xs tabular-nums"
                      data-tooltip-content={showIp ? data.ip : undefined}
                    >
                      {showIp ? data.ip : "••••••••••"}
                    </span>
                    <IconBtn
                      bare
                      size="inline"
                      label={showIp ? t("home.ip.hideIp") : t("home.ip.showIp")}
                      aria-pressed={showIp}
                      onClick={() => setShowIp((prev) => !prev)}
                    >
                      {showIp ? <EyeOff /> : <Eye />}
                    </IconBtn>
                    {showIp && (
                      <IconBtn
                        bare
                        size="inline"
                        label={t("home.ip.copyIp")}
                        onClick={() => void copyIp()}
                      >
                        <Copy />
                      </IconBtn>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{t("home.ip.asn")}</dt>
                  <dd className="font-mono text-xs tabular-nums">
                    {data.asn ? `AS${data.asn}` : "—"}
                  </dd>
                </div>
              </dl>
            </div>
            <dl className="home-ip-details">
              <div>
                <dt>{t("home.ip.isp")}</dt>
                <dd>{data.organization || "—"}</dd>
              </div>
              <div>
                <dt>{t("home.ip.org")}</dt>
                <dd>{data.asn_organization || "—"}</dd>
              </div>
              <div>
                <dt>{t("home.ip.location")}</dt>
                <dd>{locationText || "—"}</dd>
              </div>
              <div>
                <dt>{t("home.ip.timezone")}</dt>
                <dd>{data.timezone || "—"}</dd>
              </div>
            </dl>
          </div>
          <div className="home-ip-footer">
            <label className="home-ip-auto">
              <Switch
                size="sm"
                checked={autoRefresh.enabled}
                onCheckedChange={(checked) => setAutoRefresh({ enabled: checked })}
              />
              <span className="tabular-nums">
                {query.isFetching
                  ? autoRefresh.enabled
                    ? t("home.ip.autoRefreshing")
                    : t("home.ip.refreshing")
                  : autoRefresh.enabled
                    ? t("home.ip.autoRefreshCountdown", { seconds: remaining })
                    : t("home.ip.autoRefresh")}
              </span>
            </label>
            <span className="home-ip-coords font-mono tabular-nums">{formatCoordinates(data)}</span>
          </div>
        </>
      ) : null}
    </Panel>
  );
}
