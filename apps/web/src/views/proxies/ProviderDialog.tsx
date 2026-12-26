import type { UseQueryResult } from "@tanstack/react-query";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { RefreshCw } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Disclosure } from "@/components/Disclosure";
import { Empty, Issue } from "@/components/panel/Empty";
import { FieldError } from "@/components/panel/Field";
import { SearchInput } from "@/components/panel/FilterInput";
import { HelpButton } from "@/components/panel/PanelTooltip";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import {
  DialogDescription,
  DialogFooter,
  DialogFrame,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { Progress } from "@/components/ui/Progress";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { failureDetails, latencyLabel, latencyTextClass } from "@/lib/delay";
import { bytes, when } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { core, type Provider } from "@/lib/queries/core";
import { useDialogPull } from "@/lib/useDialogPull";
import { cn } from "@/lib/utils";
import "dayjs/locale/zh-cn";
import "dayjs/locale/en";
import { subscriptionQuota } from "@/lib/subscription-quota";
import { ProviderNotes } from "./ProviderNotes";
import { providerAction, providerQuota, providerUpdatedAt } from "./sources";
import "./providers.css";
import { providerEntries } from "./members";
import { useSearchMatcher } from "./search";
import type { ProxyLatency } from "./useLatency";
import type { useProviderRefresh } from "./useProviderRefresh";

dayjs.extend(relativeTime);
export type ProviderDialogProps = {
  collection: UseQueryResult<{ providers: Record<string, Provider> }>;
  latency: ProxyLatency;
  settings?: Models["Preferences"];
  save?: (patch: Models["Preferences"]) => void;
};
export function ProviderDialog({
  collection,
  latency,
  settings,
  save,
  focus,
  close,
  refresh,
}: ProviderDialogProps & {
  focus?: string;
  close: () => void;
  refresh: ReturnType<typeof useProviderRefresh>;
}) {
  const { t, language } = useI18n();
  const [expanded, setExpanded] = useState<Record<string, boolean>>(focus ? { [focus]: true } : {});
  const [searchExpanded, setSearchExpanded] = useState<Record<string, boolean>>({});
  const [extra, setExtra] = useState(!!focus),
    [filter, setFilter] = useState(""),
    [limit, setLimit] = useState(100);
  const { backend, notice } = useApp(),
    { canOperate } = usePermissions(),
    canOp = canOperate(backend.id),
    action = useAction(),
    byMember = settings?.proxyProviderSearchMode !== "group";
  const pull = useDialogPull(close);
  const viewport = useRef<HTMLDivElement>(null);
  const { error, isFetching } = collection;
  const entries = useMemo(
    () =>
      providerEntries(collection.data?.providers ?? {})
        .filter(([name]) => !focus || focus === name)
        .map(([name, provider]) => [name, provider, providerQuota(provider)] as const),
    [collection.data, focus],
  );
  const refreshable = entries
    .filter(([, provider]) => providerAction(provider))
    .map(([name]) => name);
  const filesOnly = refreshable.every(
    (name) => collection.data?.providers[name]?.vehicleType?.toLowerCase() === "file",
  );
  const matcher = useSearchMatcher(filter, {}, true),
    searching = extra && !!filter.trim();
  const { busy, update } = refresh;
  const visible = entries.filter(
    ([name, source]) =>
      !searching ||
      (byMember ? source.proxies?.some((node) => matcher.test(node.name)) : matcher.test(name)),
  );
  return (
    <DialogFrame
      open
      onClose={close}
      contentRef={pull}
      height="workspace"
      showCloseButton={false}
      sheet
      aria-labelledby="proxy-providers-title"
    >
      <DialogHeader className="proxy-provider-title flex-row items-center justify-between gap-2 text-left">
        <DialogTitle id="proxy-providers-title">{t("proxyView.providers")}</DialogTitle>
        <DialogDescription className="sr-only">{t("proxyView.providersDesc")}</DialogDescription>
        {!focus && canOp && refreshable.length > 0 && (
          <Button
            type="button"
            size="sm"
            disabled={!!error || !refreshable.some((name) => !busy.has(name))}
            onClick={() => update(refreshable, filesOnly ? "reload" : "update")}
          >
            {t(filesOnly ? "sources.reloadAll" : "proxyView.providersUpdateAll")}
          </Button>
        )}
      </DialogHeader>
      {extra && (
        <div className="toolbar shrink-0">
          <SearchInput
            wrapperClassName="min-w-0 flex-1"
            aria-label={t("proxyView.providersFilterLabel")}
            value={filter}
            placeholder={t(byMember ? "proxies.searchByNode" : "proxyView.searchByProvider")}
            onChangeText={(next) => {
              viewport.current?.scrollTo(0, 0);
              setFilter(next);
              setLimit(100);
            }}
          />
          {save && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={t("proxyView.toggleProviderSearch")}
              aria-pressed={byMember}
              onClick={() =>
                save({
                  proxyProviderSearchMode: byMember ? "group" : "global",
                })
              }
            >
              {t(byMember ? "proxies.searchByNode" : "proxyView.searchByProvider")}
            </Button>
          )}
          {!matcher.valid && <FieldError>{t("proxies.invalidRegex")}</FieldError>}
        </div>
      )}
      <ScrollArea
        className={cn("form-dialog-scroll -mx-4", !focus && "min-h-64")}
        viewportRef={viewport}
        viewportClassName="px-4"
      >
        <div className="space-y-3 py-1">
          {error && (
            <>
              <Issue error={error} />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isFetching}
                onClick={() => void collection.refetch()}
              >
                {t("proxyView.providersReload")}
              </Button>
            </>
          )}
          {visible.map(([name, provider, { usage: subscription, notes }]) => {
            const { used, total, percent } = subscriptionQuota(subscription),
              updated = providerUpdatedAt(provider),
              reload = providerAction(provider) === "reload",
              members =
                searching && byMember
                  ? (provider.proxies ?? []).filter((node) => matcher.test(node.name))
                  : (provider.proxies ?? []);
            return (
              <section key={name} data-provider={name} className="proxy-provider">
                <div className="proxy-provider-line">
                  <div className="proxy-provider-body">
                    <div className="proxy-provider-meta">
                      <h3
                        className="truncate text-sm font-semibold text-foreground"
                        data-tooltip-content={name}
                      >
                        {name}
                      </h3>
                      <Tag>{provider.proxies?.length ?? 0}</Tag>
                      <Tag tone="primary">{provider.vehicleType}</Tag>
                      {updated && (
                        <small data-tooltip-content={when(updated)}>
                          {t(reload ? "sources.readAt" : "proxyView.providerUpdatedAt", {
                            time: dayjs(updated)
                              .locale(language === "en-US" ? "en" : "zh-cn")
                              .fromNow(),
                          })}
                        </small>
                      )}
                    </div>
                    {notes && (
                      <div className="my-2">
                        <ProviderNotes notes={notes} />
                      </div>
                    )}
                    {subscription && (
                      <>
                        <div className="proxy-provider-usage">
                          {(used !== undefined || total !== undefined) && (
                            <span>
                              {bytes(used)} / {bytes(total)}
                            </span>
                          )}
                          {subscription.expire && (
                            <span>
                              {t("proxyView.providerExpiresAt", {
                                date: dayjs.unix(subscription.expire).format("YYYY-MM-DD"),
                              })}
                            </span>
                          )}
                        </div>
                        {percent !== undefined && <Progress value={Math.min(100, percent)} />}
                      </>
                    )}
                  </div>
                  {canOp && providerAction(provider) && (
                    <IconBtn
                      bare
                      data-tooltip-content={t(
                        reload ? "sources.reloadName" : "proxyView.providerUpdateTooltip",
                        { name },
                      )}
                      label={t(reload ? "sources.reload" : "proxyView.providerUpdateLabel")}
                      disabled={!!error || busy.has(name)}
                      onClick={() => update([name], reload ? "reload" : "update")}
                    >
                      <RefreshCw
                        className={busy.has(name) ? "motion-safe:animate-spin" : undefined}
                      />
                    </IconBtn>
                  )}
                </div>
                {extra && (
                  <div>
                    {canOp && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={action.isPending}
                        onClick={() =>
                          action.mutate({
                            run: () => core(backend, "testProvider", { name }),
                            keys: ["core"],
                            success: t("proxyView.providerHealthTriggered"),
                          })
                        }
                      >
                        {t("proxyView.providerHealthCheck")}
                      </Button>
                    )}
                    <Disclosure
                      open={
                        searching && byMember
                          ? (searchExpanded[name] ?? true)
                          : expanded[name] === true
                      }
                      onOpenChange={(next) => {
                        const set = searching && byMember ? setSearchExpanded : setExpanded;
                        set((old) => ({ ...old, [name]: next }));
                      }}
                      title={t("proxyView.providerNodeCount", { count: members.length })}
                    >
                      <div className="flex flex-wrap gap-2">
                        {members.slice(0, limit).map((node) => {
                          const ms = latency.delay(node.name, { provider: name }, node);
                          const details = failureDetails(ms);
                          return (
                            <div
                              key={node.name}
                              className="flex min-w-0 max-w-full items-center gap-1"
                            >
                              <Button
                                type="button"
                                className="min-w-0 shrink pointer-coarse:min-h-10"
                                variant="outline"
                                size="sm"
                                disabled={!canOp || action.isPending || ms.state === "testing"}
                                data-tooltip-content={details ?? t("proxyView.testLatency")}
                                onClick={() => {
                                  void latency
                                    .testNode(node.name, { provider: name })
                                    .catch((error: unknown) => {
                                      if (error instanceof Error && error.name === "AbortError")
                                        return;
                                      notice(
                                        error instanceof Error
                                          ? error.message
                                          : t("app.delay.probeIncomplete"),
                                        "error",
                                      );
                                    });
                                }}
                              >
                                <span className="truncate">{node.name}</span> ·{" "}
                                <span
                                  className={cn(
                                    "shrink-0 tabular-nums font-mono",
                                    latencyTextClass(ms),
                                  )}
                                >
                                  {latencyLabel(ms, true)}
                                </span>
                              </Button>
                              {details && (
                                <HelpButton
                                  inline
                                  label={t("app.delay.details", { name: node.name })}
                                >
                                  {details}
                                </HelpButton>
                              )}
                            </div>
                          );
                        })}
                        {members.length > limit && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setLimit(limit + 100)}
                          >
                            {t("proxyView.providerShowMore")}
                          </Button>
                        )}
                      </div>
                    </Disclosure>
                  </div>
                )}
              </section>
            );
          })}
          {!visible.length &&
            !error &&
            (isFetching ? (
              <Progress
                aria-label={t("proxyView.loadingProviders")}
                value={50}
                className="motion-safe:animate-pulse"
              />
            ) : (
              <Empty>
                {t(searching ? "proxyView.noMatchingProviders" : "proxyView.noProviders")}
              </Empty>
            ))}
        </div>
      </ScrollArea>
      <DialogFooter className={cn("items-center", !focus && "justify-between")}>
        {!focus && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={extra}
            onClick={() => setExtra(!extra)}
          >
            {t("proxyView.nodesAndHealth")}
          </Button>
        )}
        <Button type="button" variant="secondary" onClick={close}>
          {t("common.close")}
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}
