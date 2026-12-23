import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { BasePage, PageToolbar } from "@/components/layout/BasePage";
import { ModeSwitch } from "@/components/panel/ModeSwitch";
import { NoProfileEmpty } from "@/components/panel/NoProfileEmpty";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useWindowWidth } from "@/hooks/useWindowWidth";
import { useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import { type ProxyModeConfig, standardProxyMode } from "@/lib/proxy-mode";
import { useApp } from "@/lib/queries/context";
import type { Provider, ProxyNode } from "@/lib/queries/core";
import { cn } from "@/lib/utils";
import { groupIcons } from "./group-icons";
import { columnsFor, compactGroupCards, memberRowHeight } from "./group-model";
import { providerEntries } from "./members";
import { readGroupHeads } from "./useGroupHeads";
import "./groups.css";

type Settings = Models["Preferences"];
const slots = (count: number) => Array.from({ length: count }, (_, index) => index);

function Blocks({ count, height }: { count: number; height: number }) {
  return slots(count).map((index) => <SkeletonBlock key={index} shape="rect" style={{ height }} />);
}

export function ProxyOptionsSkeleton() {
  const { t } = useI18n();
  const sections = [
    [t("proxies.sectionSearch"), "proxy-option-search", 3],
    [t("proxies.sectionLayout"), "proxy-option-fields", 3],
    [t("proxies.sectionDisplay"), "proxy-option-checks", 6],
    [t("proxies.sectionActions"), "proxy-option-diagnostics", 2],
  ] as const;
  return (
    <LoadingSkeleton kind="form" label={t("proxyView.loadingOptions")}>
      {sections.map(([title, layout, count]) => (
        <div key={title} className="proxy-option-section" aria-hidden="true">
          <h2>{title}</h2>
          <div className={layout}>
            {slots(count).map((index) => (
              <div
                key={index}
                className={
                  layout === "proxy-option-fields"
                    ? "proxy-option-field"
                    : layout === "proxy-option-checks"
                      ? "proxy-option-check"
                      : "min-w-0"
                }
              >
                {layout === "proxy-option-checks" ? (
                  <>
                    <SkeletonBlock shape="rect" style={{ width: 16, height: 16 }} />
                    <SkeletonBlock style={{ width: "9ch" }} />
                  </>
                ) : (
                  <SkeletonBlock shape="rect" style={{ height: 32, minWidth: "5ch" }} />
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </LoadingSkeleton>
  );
}

function MemberRowShape({
  columns,
  count,
  start,
  end,
}: {
  columns: number;
  count: number;
  start?: boolean;
  end?: boolean;
}) {
  return (
    <div
      className="proxy-member-row"
      data-columns={columns}
      data-group-start={start || undefined}
      data-group-end={end || undefined}
      style={{ gridTemplateColumns: `repeat(${columns},minmax(0,1fr))` }}
    >
      <Blocks count={count} height={memberRowHeight(columns) - 8} />
    </div>
  );
}

export function ChainInstruction({ hops, pending = false }: { hops: number; pending?: boolean }) {
  const { t } = useI18n();
  const message = t(hops === 1 ? "chain.instructionOneHop" : "chain.instructionEmpty");
  const warning = hops === 1;
  return (
    <Notice
      tone={pending ? "neutral" : warning ? "warning" : "info"}
      role={pending ? "presentation" : "alert"}
      aria-hidden={pending || undefined}
      className={cn("mb-4", pending && "border-border bg-surface text-muted-foreground")}
    >
      {pending ? <SkeletonBlock>{message}</SkeletonBlock> : message}
    </Notice>
  );
}

export function ChainSkeleton({
  configuredColumns,
  global = false,
}: {
  configuredColumns?: unknown;
  global?: boolean;
}) {
  const { t } = useI18n();
  const { backend } = useApp();
  const state = qc.getQueryData<Models["State"]>(sourceQueryKey("state", backend));
  const profiles = qc.getQueryData<Models["Profile"][]>(sourceQueryKey("profiles", backend));
  const { width } = useWindowWidth(),
    columns = columnsFor(width, configuredColumns);
  if (state?.profile === "" || profiles?.length === 0)
    return <NoProfileEmpty count={profiles?.length} loading />;
  const hops = state?.hops.length ?? 0;
  return (
    <LoadingSkeleton kind="form" label={t("chain.loadingConfig")} className="chain-layout">
      <section className="content-pane">
        <div className="chain-panel-heading">
          <div className="flex min-w-0 items-center gap-4">
            <SkeletonBlock className="text-panel-title font-semibold">
              {t(global ? "chain.modeGlobal" : "chain.modeRule")}
            </SkeletonBlock>
            {global && <SkeletonBlock shape="rect" className="h-5 w-24" />}
          </div>
          {!global && <SkeletonBlock shape="rect" className="chain-group-select" />}
        </div>
        <ScrollArea className="chain-candidate-area" viewportClassName="chain-candidate-list">
          {slots(2).map((index) => (
            <MemberRowShape key={index} columns={columns} count={columns} />
          ))}
        </ScrollArea>
      </section>
      <section className="chain-card">
        <div className="chain-panel-heading">
          <div className="flex min-w-0 items-center gap-1">
            <SkeletonBlock className="text-panel-title font-semibold">
              {t("chain.configTitle")}
            </SkeletonBlock>
            <SkeletonBlock shape="circle" className="size-8 shrink-0 pointer-coarse:size-11" />
          </div>
          <Button disabled aria-hidden size="sm" className="min-w-24">
            <SkeletonBlock shape="circle" className="size-4.5" />
            <SkeletonBlock>{t("chain.connect")}</SkeletonBlock>
          </Button>
        </div>
        <ChainInstruction hops={hops} pending />
        <ScrollArea className="chain-workflow-area" contentClassName="chain-workflow-content">
          {hops ? (
            <ol className="chain-items">
              {slots(hops).map((index) => (
                <li key={index}>
                  <SkeletonBlock shape="rect" className="h-16 w-full" />
                  {index < hops - 1 && <SkeletonBlock className="mx-auto my-0.5 size-3.5" />}
                </li>
              ))}
            </ol>
          ) : (
            <div className="chain-empty">
              <SkeletonBlock>{t("chain.emptyNodes")}</SkeletonBlock>
              <SkeletonBlock shape="rect" style={{ width: 64, height: 32 }} />
            </div>
          )}
        </ScrollArea>
      </section>
    </LoadingSkeleton>
  );
}

function CompactGroupShapes({ count }: { count: number }) {
  const { t } = useI18n();
  const rows = Math.ceil(count / 2);
  const { height, gap, inset } = compactGroupCards;
  return (
    <div
      className="proxy-card-grid"
      style={{ height: 2 * inset + rows * height + Math.max(0, rows - 1) * gap }}
    >
      {slots(rows).map((row) => (
        <div key={row} className="proxy-card-pair" style={{ top: inset + row * (height + gap) }}>
          {slots(Math.min(2, count - row * 2)).map((card) => (
            <article key={card} className="proxy-summary-card">
              <div className="proxy-card-open">
                <strong>
                  <SkeletonBlock style={{ width: "55%", height: "1lh" }} />
                </strong>
                <small>
                  <SkeletonBlock style={{ width: "36%", height: "1lh" }} />
                </small>
                <span>
                  <SkeletonBlock style={{ width: "68%", height: "1lh" }} />
                </span>
              </div>
              <Button size="sm" variant="outline" className="proxy-card-delay" disabled aria-hidden>
                <SkeletonBlock>{t("proxyView.testShort")}</SkeletonBlock>
              </Button>
            </article>
          ))}
        </div>
      ))}
    </div>
  );
}

export function ProxyGroupsSkeleton({
  settings = {},
  label,
  groups,
  backend,
  profile,
  searching = false,
}: {
  settings?: Settings;
  label?: string;
  groups?: ProxyNode[];
  backend?: string;
  profile?: string;
  searching?: boolean;
}) {
  const { t } = useI18n();
  const { width } = useWindowWidth();
  const split = settings.twoColumnProxyGroup === true && (groups?.length ?? 2) > 1;
  const cards = split && width <= 768;
  const heads = useMemo(
    () =>
      backend && profile !== undefined
        ? readGroupHeads(
            `hoprism.proxy.heads:${JSON.stringify([backend, profile])}`,
            backend,
            profile,
          )
        : {},
    [backend, profile],
  );
  const scroller = useRef<HTMLDivElement>(null),
    [available, setAvailable] = useState(0);
  useLayoutEffect(() => {
    if (!scroller.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setAvailable(entry.contentRect.width);
    });
    observer.observe(scroller.current);
    return () => observer.disconnect();
  }, []);
  const columns = columnsFor(
    (available || width) / (split && !cards ? 2 : 1),
    settings.proxy_layout_column,
  );
  const icons = groupIcons(settings, backend ?? "");
  const count = Math.min(groups?.length ?? 4, 6);
  const left = settings.proxy_group_tools_position === "left";
  const groupCount = <SkeletonBlock shape="rect" className="proxy-count h-6 w-7 shrink-0" />;
  return (
    <LoadingSkeleton
      kind="list"
      label={label ?? t("proxyView.loadingGroups")}
      className="proxy-list-area"
    >
      <ScrollArea
        className="h-full"
        viewportClassName="proxy-list-scroll"
        viewportRef={scroller}
        viewportProps={{ "data-layout": cards ? "cards" : split ? "dual" : "single" }}
      >
        {cards ? (
          <CompactGroupShapes count={count} />
        ) : (
          <div
            className="proxy-lanes"
            style={{ gridTemplateColumns: `repeat(${split ? 2 : 1},minmax(0,1fr))` }}
          >
            {slots(split ? 2 : 1).map((lane) => (
              <div className="proxy-lane" key={lane}>
                {slots(split ? Math.ceil((count - lane) / 2) : count).map((index) => {
                  const position = split ? index * 2 + lane : index,
                    group = groups?.[position];
                  const saved =
                    group && Object.hasOwn(heads, group.name) ? heads[group.name] : undefined;
                  const open =
                    !!group &&
                    (searching || (saved?.open ?? (!split && width >= 900 && position === 0)));
                  const members = group?.all?.length ?? 0,
                    rows = open ? Math.ceil(members / columns) : 0;
                  const visibleRows = Math.min(
                    rows,
                    Math.ceil(window.innerHeight / memberRowHeight(columns)) + 1,
                  );
                  return (
                    <div key={group?.name ?? index}>
                      <div className="proxy-header-wrap">
                        <div
                          className="proxy-header"
                          data-open={open || undefined}
                          data-tools-side={left ? "left" : "right"}
                          data-editing={saved?.input ?? undefined}
                        >
                          <div className="proxy-header-name">
                            <div
                              className="proxy-group-label flex items-center"
                              style={{ gap: icons.margin }}
                            >
                              {settings.enable_group_icon !== false && (
                                <SkeletonBlock
                                  shape="circle"
                                  style={{ width: icons.size, height: icons.size }}
                                />
                              )}
                              <div className="proxy-group-caption">
                                <SkeletonBlock style={{ width: "8ch", height: "19.6px" }} />
                                <div className="proxy-group-subtitle">
                                  <SkeletonBlock style={{ width: "10ch", height: 20 }} />
                                </div>
                              </div>
                            </div>
                          </div>
                          {saved?.input && (
                            <div className="proxy-head-input">
                              <SkeletonBlock shape="rect" className="h-9 w-full" />
                            </div>
                          )}
                          <div className="proxy-header-tools">
                            {left && groupCount}
                            {slots(settings.manageHiddenGroup === true ? 7 : 6).map((tool) => (
                              <SkeletonBlock
                                key={tool}
                                shape="circle"
                                className="size-8 shrink-0"
                              />
                            ))}
                            {!left && groupCount}
                          </div>
                          <SkeletonBlock
                            shape="circle"
                            className="proxy-header-toggle size-8 shrink-0"
                          />
                        </div>
                      </div>
                      {slots(visibleRows).map((row) => (
                        <MemberRowShape
                          key={row}
                          columns={columns}
                          count={Math.min(columns, members - row * columns)}
                          start={row === 0}
                          end={row === rows - 1}
                        />
                      ))}
                      {rows > visibleRows && (
                        <div
                          aria-hidden="true"
                          data-group-end
                          style={{
                            blockSize: (rows - visibleRows) * memberRowHeight(columns),
                            boxSizing: "content-box",
                          }}
                        />
                      )}
                      {open && !members && (
                        <div className="proxy-no-members" data-group-start data-group-end>
                          <SkeletonBlock shape="circle" className="size-6" />
                          <SkeletonBlock className="w-14" />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </ScrollArea>
    </LoadingSkeleton>
  );
}

export function ProviderTriggerSkeleton() {
  const { t } = useI18n();
  return (
    <Button disabled aria-hidden size="sm" variant="outline">
      <SkeletonBlock shape="rect" className="size-4.5" />
      <SkeletonBlock>{t("proxyView.providers")}</SkeletonBlock>
    </Button>
  );
}

export function ProxiesRouteSkeleton({
  settings,
  chain = false,
  managed = false,
}: {
  settings?: Settings;
  chain?: boolean;
  managed?: boolean;
}) {
  const { t } = useI18n();
  const { backend } = useApp();
  const providers = qc.getQueryData<{ providers: Record<string, Provider> }>(
    sourceQueryKey("core", backend, "providers"),
  );
  const config = qc.getQueryData<ProxyModeConfig>(sourceQueryKey("core", backend, "config"));
  const mode = standardProxyMode(config);
  return (
    <BasePage
      full
      className="proxy-page"
      title={t(chain ? "proxyView.titleChain" : "proxyView.titleGroups")}
      header={
        <PageToolbar className="proxy-toolbar">
          <div className="proxy-mode-actions" inert aria-hidden>
            {(!providers || providerEntries(providers.providers).length > 0) && (
              <ProviderTriggerSkeleton />
            )}
            <ModeSwitch
              size="sm"
              disabled
              onChange={() => {}}
              chain={managed ? { disabled: true } : undefined}
            />
          </div>
          {!chain && mode !== "direct" && (
            <SkeletonBlock
              shape="circle"
              className="proxy-options-trigger size-9 pointer-coarse:size-11"
            />
          )}
        </PageToolbar>
      }
    >
      {mode === "direct" ? (
        <div className="proxy-mode-empty">{t("proxyView.directMode")}</div>
      ) : chain ? (
        <ScrollArea className="flex-1" viewportClassName="proxy-chain-scroll">
          <ChainSkeleton
            configuredColumns={settings?.proxy_layout_column}
            global={mode === "global"}
          />
        </ScrollArea>
      ) : (
        <ProxyGroupsSkeleton settings={settings} />
      )}
    </BasePage>
  );
}
