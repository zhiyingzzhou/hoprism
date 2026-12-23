import { Columns3, Ellipsis, LayoutList, Pause, Play, Rows3, Trash2 } from "lucide-react";
import { lazy, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useConfirmation } from "@/components/Confirmation";
import { BasePage } from "@/components/layout/BasePage";
import { PageLoader } from "@/components/PageLoader";
import { Empty } from "@/components/panel/Empty";
import { FieldError } from "@/components/panel/Field";
import { FilterInput } from "@/components/panel/FilterInput";
import { type InspectorSelection, RecordInspector } from "@/components/panel/RecordInspector";
import StreamStatus from "@/components/StreamStatus";
import { Button, IconBtn } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/DropdownMenu";
import { useI18n } from "@/i18n";
import { useDeviceSetting } from "@/lib/device-settings";
import { download, formatNumber } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { core, useStream } from "@/lib/queries/core";
import { useSettings } from "@/lib/queries/settings";
import parseTraffic from "@/lib/traffic-value";
import { useRequestController } from "@/lib/useRequestController";
import { type SearchOptions, useSearchMatcher } from "../proxies/search";
import { closeConnections } from "./actions";
import ConnectionCards from "./ConnectionCards";
import { ConnectionDetailSkeleton, ConnectionStatus } from "./ConnectionDetailFrame";
import ConnectionList from "./ConnectionList";
import { ConnectionSettingsFrame, ConnectionSettingsSkeleton } from "./ConnectionSettingsFrame";
import {
  ConnectionResultsSkeleton,
  type ConnectionScrollAnchor,
  type ConnectionScrollHandle,
  ConnectionStatusTabs,
  ConnectionToolbar,
} from "./ConnectionSkeleton";
import ConnectionTable from "./ConnectionTable";
import {
  applyConnectionOrder,
  initialHistory,
  querySamples,
  receiveSnapshot,
  type Sample,
} from "./model";
import { type Layout, layoutKey, loadLayout } from "./preferences";

const LayoutSettings = lazy(() => import("./LayoutSettings")),
  ConnectionDetail = lazy(() => import("./ConnectionDetail"));
const noLabels: Record<string, string> = {};
const deltaStreamParams = { mode: "delta" };

export default function Connections() {
  const { t } = useI18n();
  const ask = useConfirmation();
  const { backend, notice } = useApp(),
    { canOperate } = usePermissions(),
    canOp = canOperate(backend.id),
    settings = useSettings(),
    action = useAction(),
    [params, setParams] = useSearchParams();
  const history = params.get("view") === "closed";
  const [paused, setPaused] = useState<Sample[] | null>(null);
  const [hoverOrder, setHoverOrder] = useState<{
    context: string;
    rank: ReadonlyMap<string, number>;
  } | null>(null);
  const [initial] = useState(initialHistory),
    stream = useStream(
      backend,
      "connections",
      initial,
      receiveSnapshot,
      true,
      undefined,
      deltaStreamParams,
      !!paused,
    );
  const [layout, change] = useDeviceSetting(layoutKey, loadLayout, notice),
    [filter, setFilter] = useState(params.get("q") ?? ""),
    [flags, setFlags] = useState<SearchOptions>({}),
    [options, setOptions] = useState(false),
    [selection, setSelection] = useState<InspectorSelection<Sample> | null>(null),
    [order, setOrder] = useState<"start" | "ulSpeed" | "dlSpeed">("start"),
    container = useRef<HTMLDivElement>(null),
    filterInput = useRef<HTMLInputElement>(null),
    viewScrollRef = useRef<ConnectionScrollHandle | null>(null),
    pendingAnchorRef = useRef<ConnectionScrollAnchor | null>(null);
  const labels =
      (settings.data?.sourceLabels as Record<string, Record<string, string>> | undefined)?.[
        backend.id
      ] ?? noLabels,
    format = useMemo(() => ({ labels, reverse: layout.reverse }), [labels, layout.reverse]);
  const deferredFilter = useDeferredValue(filter);
  const match = useSearchMatcher(deferredFilter, flags);
  const table = !layout.cards && !layout.list;
  const input = paused ?? (history ? stream.state.closed : stream.state.active);
  const canHoverFreeze = !history && !paused && !selection;
  const hoverContext = useMemo(
    () =>
      canHoverFreeze
        ? JSON.stringify([
            deferredFilter,
            flags,
            table,
            order,
            layout.sort,
            layout.direction,
            layout.cards,
            layout.list,
            layout.group,
          ])
        : "",
    [
      canHoverFreeze,
      deferredFilter,
      flags,
      table,
      order,
      layout.sort,
      layout.direction,
      layout.cards,
      layout.list,
      layout.group,
    ],
  );
  const activeHoverOrder =
    hoverOrder && hoverOrder.context === hoverContext ? hoverOrder.rank : null;
  const filteredSamples = useMemo(
    () =>
      activeHoverOrder
        ? querySamples(input, deferredFilter, "", "asc", format, match.test)
        : querySamples(
            input,
            deferredFilter,
            table ? layout.sort : order,
            table ? layout.direction : "desc",
            format,
            match.test,
          ),
    [
      input,
      deferredFilter,
      table,
      order,
      layout.sort,
      layout.direction,
      format,
      match,
      activeHoverOrder,
    ],
  );
  const samples = filteredSamples;
  const prevHistory = useRef(history);
  useEffect(() => {
    if (prevHistory.current === history) return;
    prevHistory.current = history;
    setPaused(null);
    setSelection(null);
    setOptions(false);
  }, [history]);
  const prevScrollKey = useRef({ deferredFilter, flags, history, group: layout.group });
  useEffect(() => {
    const prev = prevScrollKey.current;
    if (
      prev.deferredFilter === deferredFilter &&
      prev.flags === flags &&
      prev.history === history &&
      prev.group === layout.group
    ) {
      return;
    }
    prevScrollKey.current = { deferredFilter, flags, history, group: layout.group };
    pendingAnchorRef.current = null;
    container.current?.querySelector(".table-window")?.scrollTo(0, 0);
  }, [deferredFilter, flags, history, layout.group]);
  const switchView = (edits: Partial<Layout>) => {
    pendingAnchorRef.current = viewScrollRef.current?.captureAnchor() ?? null;
    change(edits);
  };
  const inspect = useCallback(
    (item: Sample, opener: HTMLElement) => setSelection({ item, opener }),
    [],
  );
  const closeDetail = useCallback(() => setSelection(null), []);
  const orderedSamples = useMemo(
    () => applyConnectionOrder(samples, activeHoverOrder),
    [samples, activeHoverOrder],
  );
  const shared = { samples: orderedSamples, layout, change, format, inspect };
  const selected = selection?.item;
  const liveSample = selected && stream.state.byId.get(selected.record.id);
  const detailSample =
    selected &&
    (paused
      ? selected
      : (liveSample ??
        stream.state.closed.find((item) => item.record.id === selected.record.id) ??
        selected));
  const batch = useRequestController(backend.sourceVersion);
  async function disconnect() {
    if (history || paused || !samples.length || filter !== deferredFilter) return;
    const signal = batch.begin();
    const partial = !!deferredFilter.trim(),
      ids = partial ? orderedSamples.map((item) => item.record.id) : [];
    if (
      !(await ask({
        message: partial
          ? t("conn.closeMatchedConfirm", { count: ids.length })
          : t("conn.closeAllConfirm"),
        tone: "destructive",
      }))
    )
      return;
    if (signal.aborted) return;
    action.mutate({
      run: () =>
        partial ? closeConnections(backend, ids, signal) : core(backend, "closeAll", {}, signal),
      keys: [],
    });
  }
  const hasSnapshot = stream.state.timestamp !== null;
  const waiting = !hasSnapshot && stream.status !== "offline";
  const statusVisible = !!filter.trim() || !!paused || stream.status === "offline";
  const amount = (total?: number) => (total == null ? "—" : parseTraffic(total).join(" "));
  const freezeOnHover = (event: React.PointerEvent<HTMLDivElement>) => {
    if (
      event.pointerType === "mouse" &&
      canHoverFreeze &&
      !activeHoverOrder &&
      orderedSamples.length > 0 &&
      window.matchMedia("(hover: hover) and (pointer: fine)").matches
    ) {
      setHoverOrder({
        context: hoverContext,
        rank: new Map(orderedSamples.map((sample, index) => [sample.record.id, index])),
      });
    }
  };
  return (
    <BasePage
      full
      className="stream-page connections-page"
      title={t("conn.title")}
      header={
        <ConnectionToolbar
          download={amount(stream.state.downloadTotal)}
          upload={amount(stream.state.uploadTotal)}
          actions={
            <>
              <IconBtn
                label={paused ? t("conn.resume") : t("conn.pause")}
                active={!!paused}
                disabled={!hasSnapshot}
                onClick={() => setPaused(paused ? null : input)}
              >
                {paused ? <Play /> : <Pause />}
              </IconBtn>
              <IconBtn
                label={table ? t("conn.switchToList") : t("conn.switchToTable")}
                data-tooltip-content={table ? t("conn.listView") : t("conn.tableView")}
                onClick={() => switchView({ cards: false, list: table })}
              >
                {table ? <LayoutList /> : <Rows3 />}
              </IconBtn>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconBtn label={t("conn.moreActions")}>
                    <Ellipsis />
                  </IconBtn>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={() => switchView({ cards: !layout.cards, list: layout.cards })}
                  >
                    {layout.cards ? t("conn.switchToList") : t("conn.groupedCards")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!hasSnapshot}
                    onSelect={() =>
                      download(
                        "connections.json",
                        JSON.stringify(
                          orderedSamples.map((sample) => sample.record),
                          null,
                          2,
                        ),
                      )
                    }
                  >
                    {t("conn.exportCurrent")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {!history && canOp && (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={
                    filter !== deferredFilter || !!paused || action.isPending || !samples.length
                  }
                  onClick={disconnect}
                >
                  {filter.trim() ? t("conn.closeMatched") : t("conn.closeAll")}
                </Button>
              )}
            </>
          }
        />
      }
    >
      <div className="list-search connection-search">
        <div
          className="connection-count"
          data-testid="connection-count"
          data-count={hasSnapshot ? input.length : undefined}
        >
          <ConnectionStatusTabs
            history={history}
            active={hasSnapshot ? stream.state.active.length : undefined}
            closed={hasSnapshot ? stream.state.closed.length : undefined}
            onChange={(view) =>
              setParams(
                (previous) => {
                  const next = new URLSearchParams(previous);
                  if (view === "closed") next.set("view", "closed");
                  else next.delete("view");
                  return next;
                },
                { replace: true },
              )
            }
          />
        </div>
        {!table && (
          <Choice
            size="default"
            shape="pill"
            surface="tool"
            className="connection-order"
            aria-label={t("conn.sort")}
            value={order}
            onValueChange={(choice) => setOrder(choice as typeof order)}
            options={[
              { value: "start", label: t("conn.sortDefault") },
              { value: "ulSpeed", label: t("conn.field.ulSpeed") },
              { value: "dlSpeed", label: t("conn.field.dlSpeed") },
            ]}
          />
        )}
        <FilterInput
          inputRef={filterInput}
          label={t("conn.filterLabel")}
          testId="connection-filter"
          placeholder={t("conn.filterPlaceholder")}
          clearLabel={t("conn.clearFilter")}
          text={filter}
          changeText={setFilter}
          options={flags}
          setOptions={setFlags}
          valid={match.valid}
        />
        {!layout.list && (
          <IconBtn
            size="toolbar"
            className="connection-config"
            label={layout.cards ? t("conn.cardSettings") : t("conn.columnSettings")}
            onClick={() => setOptions(true)}
          >
            <Columns3 />
          </IconBtn>
        )}
        {!match.valid && <FieldError>{t("conn.invalidRegex")}</FieldError>}
      </div>
      <div className={statusVisible ? undefined : "sr-only"}>
        <StreamStatus status={stream.status} paused={!!paused}>
          {t("conn.matchedCount", { count: formatNumber(samples.length) })}
        </StreamStatus>
      </div>
      <div
        ref={container}
        className="connection-results"
        onPointerEnter={freezeOnHover}
        onPointerMove={freezeOnHover}
        onPointerLeave={() => setHoverOrder(null)}
      >
        {waiting ? (
          <ConnectionResultsSkeleton layout={layout} closed={history} />
        ) : !orderedSamples.length ? (
          <Empty>
            {!hasSnapshot
              ? t("conn.waitingCore")
              : filter.trim()
                ? t("conn.noMatches")
                : stream.status !== "open"
                  ? t("conn.waitingCore")
                  : t("conn.empty")}
          </Empty>
        ) : layout.cards ? (
          <ConnectionCards
            key={String(history)}
            {...shared}
            scrollHandleRef={viewScrollRef}
            pendingAnchorRef={pendingAnchorRef}
          />
        ) : layout.list ? (
          <ConnectionList
            key={String(history)}
            samples={orderedSamples}
            reverse={layout.reverse}
            inspect={inspect}
            closed={history || !!paused}
            scrollHandleRef={viewScrollRef}
            pendingAnchorRef={pendingAnchorRef}
          />
        ) : (
          <ConnectionTable
            {...shared}
            scrollHandleRef={viewScrollRef}
            pendingAnchorRef={pendingAnchorRef}
          />
        )}
      </div>
      {history && samples.length > 0 && (
        <Button
          type="button"
          variant="outline"
          className="scroll-top-btn"
          data-above-footer={table ? "" : undefined}
          onClick={() => {
            stream.setState((old: typeof stream.state) => ({ ...old, closed: [] }));
            setPaused(null);
          }}
        >
          <Trash2 aria-hidden />
          {t("conn.clear")}
        </Button>
      )}
      {options && (
        <ConnectionSettingsFrame layout={layout} change={change} close={() => setOptions(false)}>
          <PageLoader fallback={<ConnectionSettingsSkeleton layout={layout} />}>
            <LayoutSettings layout={layout} change={change} />
          </PageLoader>
        </ConnectionSettingsFrame>
      )}
      {selection && detailSample && (
        <RecordInspector
          key={detailSample.record.id}
          title={t("conn.detailTitle")}
          badge={<ConnectionStatus live={!!liveSample} />}
          opener={selection.opener}
          fallbackFocus={filterInput}
          onClose={closeDetail}
        >
          <PageLoader
            fallback={
              <ConnectionDetailSkeleton
                sample={detailSample}
                format={format}
                live={!!liveSample}
                smart={
                  backend.kind === "smart" && detailSample.record.metadata.smartBlock === "normal"
                }
              />
            }
          >
            <ConnectionDetail
              sample={detailSample}
              format={format}
              live={!!liveSample}
              onClose={closeDetail}
            />
          </PageLoader>
        </RecordInspector>
      )}
    </BasePage>
  );
}
