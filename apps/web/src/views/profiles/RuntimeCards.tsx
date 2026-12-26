import dayjs from "dayjs";
import { Database, FileText, Layers, RefreshCw } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { Issue } from "@/components/panel/Empty";
import { Tag } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ModalDialog } from "@/components/ui/Dialog";
import { useI18n } from "@/i18n";
import { bytes, when } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import { subscriptionQuota } from "@/lib/subscription-quota";
import { ProviderNotes } from "../proxies/ProviderNotes";
import SourceDetails from "../proxies/SourceDetails";
import {
  providerAction,
  providerKind,
  providerUpdatedAt,
  type RuntimeSource,
} from "../proxies/sources";
import { useProviderRefresh } from "../proxies/useProviderRefresh";
import type { RuntimeSources } from "../proxies/useRuntimeSources";

function SourceSummary({
  source,
  count,
  more,
  open,
  refresh,
  stale,
}: {
  source?: RuntimeSource;
  count?: number;
  stale?: boolean;
  more?: number;
  open: () => void;
  refresh: ReturnType<typeof useProviderRefresh>;
}) {
  const { t } = useI18n();
  const { backend } = useApp();
  const { canOperate } = usePermissions();
  const kind = source && providerKind(source.provider);
  const action = source && providerAction(source.provider);
  const updated = source && providerUpdatedAt(source.provider);
  const Icon = kind === "file" ? FileText : source ? Database : Layers;
  const { used, total } = subscriptionQuota(source?.usage);
  const name =
    source?.name ?? (more ? t("sources.multiple", { count: more }) : t("sources.static"));
  const busy = source && refresh.busy.has(source.name);
  return (
    <article
      className="relative flex h-full min-w-0 flex-col gap-3"
      data-runtime-source={source?.name}
    >
      <header className="flex items-center gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-full bg-highlight-soft text-primary-text">
          <Icon size={20} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-panel-title font-semibold" data-tooltip-content={name}>
            {name}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t("sources.controller")}
            {kind && <> · {t(`sources.${kind}`)}</>}
          </p>
        </div>
        {source?.selected && <Tag tone="success">{t("sources.selected")}</Tag>}
      </header>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
        {count !== undefined && (
          <span className="font-medium text-foreground">
            {t("proxyView.providerNodeCount", { count })}
          </span>
        )}
        {updated && (
          <time dateTime={updated}>
            {t(kind === "file" ? "sources.readAt" : "proxyView.providerUpdatedAt", {
              time: when(updated),
            })}
          </time>
        )}
        {(used !== undefined || total !== undefined) && (
          <span>
            {bytes(used)} / {bytes(total)}
          </span>
        )}
        {source?.usage?.expire ? (
          <span>
            {t("proxyView.providerExpiresAt", {
              date: dayjs.unix(source.usage.expire).format("YYYY-MM-DD"),
            })}
          </span>
        ) : null}
      </div>
      {source?.notes && <ProviderNotes notes={source.notes} />}
      <footer className="mt-auto flex flex-wrap items-center gap-2">
        {more ? (
          <Button asChild size="sm" variant="secondary">
            <Link to="/profile">{t("proxyView.providers")}</Link>
          </Button>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            onClick={open}
            className="after:absolute after:inset-0 motion-safe:active:scale-100"
            aria-label={t("sources.viewName", { name })}
          >
            {t("sources.view")}
          </Button>
        )}
        {source && action && canOperate(backend.id) && (
          <Button
            className="relative"
            variant="outline"
            size="sm"
            disabled={stale || busy}
            onClick={() => refresh.update([source.name], action)}
            data-tooltip-content={
              action === "reload"
                ? t("sources.localHint")
                : t("proxyView.providerUpdateTooltip", { name: source.name })
            }
          >
            <RefreshCw aria-hidden className={busy ? "motion-safe:animate-spin" : undefined} />
            {t(action === "reload" ? "sources.reload" : "proxyView.providerUpdateLabel")}
          </Button>
        )}
      </footer>
    </article>
  );
}

export function RuntimeCards({
  runtime,
  home = false,
  children,
}: {
  runtime: RuntimeSources;
  home?: boolean;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [focus, setFocus] = useState<string | null>(null);
  const [staticOpen, setStaticOpen] = useState(false);
  const refresh = useProviderRefresh("proxy");
  const { sources, selected, standalone, loading, error, offline } = runtime;
  const summary = home && sources.length > 1;
  const visible = summary ? (selected ? [selected] : []) : sources;
  const hasData = sources.length > 0 || standalone.length > 0;
  if (loading && (!sources.length || summary))
    return (
      <LoadingSkeleton
        kind="cards"
        label={t("proxyView.loadingProviders")}
        className={home ? undefined : "profile-pairs"}
      >
        <SkeletonBlock className="h-36 w-full rounded-2xl" />
      </LoadingSkeleton>
    );
  if (!hasData && !error && !offline) return children;
  return (
    <>
      {(error || offline) && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {error ? <Issue error={error} /> : t("visual.insights.providersOffline")}
          <Button size="sm" variant="outline" onClick={runtime.retry}>
            {t("proxyView.providersReload")}
          </Button>
        </div>
      )}
      {hasData && (
        <div className={home ? "grid min-w-0 flex-1" : "profile-pairs"}>
          {visible.map((source) => (
            <div key={source.name} className={home ? undefined : "card-surface grid min-w-0 p-5"}>
              <SourceSummary
                source={source}
                stale={!!error || offline}
                count={source.provider.proxies?.length}
                refresh={refresh}
                open={() => setFocus(source.name)}
              />
            </div>
          ))}
          {!visible.length && (
            <div className={home ? undefined : "card-surface min-w-0 p-5"}>
              <SourceSummary
                more={summary ? sources.length : undefined}
                count={summary ? undefined : standalone.length}
                refresh={refresh}
                open={() => setStaticOpen(true)}
              />
            </div>
          )}
        </div>
      )}
      {focus && (
        <SourceDetails
          runtime={runtime}
          focus={focus}
          refresh={refresh}
          close={() => setFocus(null)}
        />
      )}
      {staticOpen && (
        <ModalDialog
          open
          height="workspace"
          title={t("sources.static")}
          onClose={() => setStaticOpen(false)}
        >
          <ul className="space-y-2">
            {standalone.map((node) => (
              <li className="wrap-anywhere" key={node.name}>
                {node.name} · {node.type}
              </li>
            ))}
          </ul>
        </ModalDialog>
      )}
    </>
  );
}
