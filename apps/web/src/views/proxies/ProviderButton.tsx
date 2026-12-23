import type { UseQueryResult } from "@tanstack/react-query";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { Database, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Disclosure } from "@/components/Disclosure";
import { Empty, Issue } from "@/components/panel/Empty";
import { FieldError } from "@/components/panel/Field";
import { SearchInput } from "@/components/panel/FilterInput";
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
import { ApiError, type Models } from "@/lib/api";
import { latencyLabel, latencyTextClass } from "@/lib/delay";
import { bytes, when } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { core, type Provider } from "@/lib/queries/core";
import { useDialogPull } from "@/lib/useDialogPull";
import { cn } from "@/lib/utils";
import "dayjs/locale/zh-cn";
import "dayjs/locale/en";
import { ProviderTriggerSkeleton } from "./GroupSkeletons";
import { providerEntries } from "./members";
import { useSearchMatcher } from "./search";
import type { ProxyLatency } from "./useLatency";
import { useProviderRefresh } from "./useProviderRefresh";

dayjs.extend(relativeTime);
type Props = {
  collection: UseQueryResult<{ providers: Record<string, Provider> }>;
  latency: ProxyLatency;
  settings: Models["Preferences"];
  save: (patch: Models["Preferences"]) => void;
};
export function ProviderButton({ collection, latency, settings, save }: Props) {
  const { t, language } = useI18n();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [searchExpanded, setSearchExpanded] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState(false),
    [extra, setExtra] = useState(false),
    [filter, setFilter] = useState(""),
    [limit, setLimit] = useState(100);
  const { backend, notice } = useApp(),
    { canOperate } = usePermissions(),
    canOp = canOperate(backend.id),
    action = useAction(),
    byMember = settings.proxyProviderSearchMode !== "group";
  const close = () => setOpen(false),
    pull = useDialogPull(close);
  const { error, isFetching } = collection;
  const entries = providerEntries(collection.data?.providers ?? {});
  const refreshable = entries
    .filter(([, provider]) => provider.vehicleType?.toLowerCase() !== "inline")
    .map(([name]) => name);
  const matcher = useSearchMatcher(filter, {}, true),
    searching = extra && !!filter.trim();
  const { busy, update } = useProviderRefresh("proxy");
  const status = error instanceof ApiError ? error.controller?.status : undefined;
  if (!open && collection.isLoading) return <ProviderTriggerSkeleton />;
  if (!open && !entries.length && (!error || status === 404 || status === 405 || status === 501))
    return null;
  const visible = entries.filter(
    ([name, source]) =>
      !searching ||
      (byMember ? source.proxies?.some((node) => matcher.test(node.name)) : matcher.test(name)),
  );
  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Database aria-hidden />
        {t("proxyView.providers")}
      </Button>
      <DialogFrame
        open={open}
        onClose={close}
        contentRef={pull}
        showCloseButton={false}
        sheet
        aria-labelledby="proxy-providers-title"
      >
        <DialogHeader className="proxy-provider-title flex-row items-center justify-between gap-2 text-left">
          <DialogTitle id="proxy-providers-title">{t("proxyView.providers")}</DialogTitle>
          <DialogDescription className="sr-only">{t("proxyView.providersDesc")}</DialogDescription>
          {canOp && (
            <Button
              type="button"
              size="sm"
              disabled={!!error || !refreshable.some((name) => !busy.has(name))}
              onClick={() => update(refreshable)}
            >
              {t("proxyView.providersUpdateAll")}
            </Button>
          )}
        </DialogHeader>
        <ScrollArea className="form-dialog-scroll -mx-4 min-h-64" viewportClassName="px-4">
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
            {extra && (
              <div className="toolbar">
                <SearchInput
                  wrapperClassName="min-w-0 flex-1"
                  aria-label={t("proxyView.providersFilterLabel")}
                  value={filter}
                  placeholder={t(byMember ? "proxies.searchByNode" : "proxyView.searchByProvider")}
                  onChangeText={(next) => {
                    setFilter(next);
                    setLimit(100);
                  }}
                  onClear={() => setLimit(100)}
                />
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
                {!matcher.valid && <FieldError>{t("proxies.invalidRegex")}</FieldError>}
              </div>
            )}
            {visible.map(([name, provider]) => {
              const subscription = provider.subscriptionInfo,
                used = (subscription?.Upload ?? 0) + (subscription?.Download ?? 0),
                total = subscription?.Total ?? 0,
                members = (provider.proxies ?? []).filter(
                  (node) => !searching || !byMember || matcher.test(node.name),
                );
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
                        <small data-tooltip-content={when(provider.updatedAt)}>
                          {t("proxyView.providerUpdatedAt", {
                            time: provider.updatedAt
                              ? dayjs(provider.updatedAt)
                                  .locale(language === "en-US" ? "en" : "zh-cn")
                                  .fromNow()
                              : "—",
                          })}
                        </small>
                      </div>
                      {subscription && (
                        <>
                          <div className="proxy-provider-usage">
                            <span>
                              {bytes(used)} / {total ? bytes(total) : "—"}
                            </span>
                            <span>
                              {t("proxyView.providerExpiresAt", {
                                date: subscription.Expire
                                  ? dayjs.unix(subscription.Expire).format("YYYY-MM-DD")
                                  : "—",
                              })}
                            </span>
                          </div>
                          {total > 0 && <Progress value={Math.min(100, (100 * used) / total)} />}
                        </>
                      )}
                    </div>
                    {canOp && refreshable.includes(name) && (
                      <IconBtn
                        bare
                        data-tooltip-content={t("proxyView.providerUpdateTooltip", { name })}
                        label={t("proxyView.providerUpdateLabel")}
                        disabled={busy.has(name)}
                        onClick={() => update([name])}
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
                            return (
                              <Button
                                type="button"
                                key={node.name}
                                variant="outline"
                                size="sm"
                                disabled={action.isPending || ms.state === "testing"}
                                data-tooltip-content={
                                  "message" in ms ? ms.message : t("proxyView.testLatency")
                                }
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
                                {node.name} ·{" "}
                                <span
                                  className={cn("tabular-nums font-mono", latencyTextClass(ms))}
                                >
                                  {ms.state === "untested" ? "—" : latencyLabel(ms, true)}
                                </span>
                              </Button>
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
        <DialogFooter className="flex-row items-center justify-between gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={extra}
            onClick={() => setExtra(!extra)}
          >
            {t("proxyView.nodesAndHealth")}
          </Button>
          <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogFrame>
    </>
  );
}
