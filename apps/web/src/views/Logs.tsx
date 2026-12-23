import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  Download,
  LayoutList,
  Pause,
  Play,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BasePage, PageToolbar } from "@/components/layout/BasePage";
import { Empty } from "@/components/panel/Empty";
import { FieldError } from "@/components/panel/Field";
import { FilterInput } from "@/components/panel/FilterInput";
import type { InspectorSelection } from "@/components/panel/RecordInspector";
import StreamStatus from "@/components/StreamStatus";
import { Button, IconBtn } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Choice } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";
import { useDeviceSetting } from "@/lib/device-settings";
import { download, formatNumber } from "@/lib/format";
import { clearBackendLogs, type LogEntry, useLogStream } from "@/lib/log-store";
import { usePermissions } from "@/lib/permissions";
import { logEntryLimit } from "@/lib/preferences";
import { useApp } from "@/lib/queries/context";
import { useSettings } from "@/lib/queries/settings";
import {
  captureScrollAnchor,
  captureVisibleAnchor,
  isAtScrollEdge,
  resolveScrollAnchorIndex,
  SCROLL_EDGE_THRESHOLD,
  type ScrollAnchor,
  type VisibleAnchor,
} from "@/lib/scroll-anchor";
import { useRequestController } from "@/lib/useRequestController";
import { LogDetail } from "./logs/LogDetail";
import {
  LogControlsFrame,
  LogResults,
  LogRowContent,
  LogRowsSkeleton,
  loadLogPreferences,
  logPreferencesKey,
  logRowClass,
  logRowHeight,
} from "./logs/LogSkeleton";
import { LogText } from "./logs/LogText";
import {
  type SearchOptions,
  type TextHighlighter,
  useHighlightExpression,
  useSearchMatcher,
} from "./proxies/search";

type RegexMatcher = { test: (input: string) => boolean };
const nestedQuantifierPattern =
  /(?:[+*]|\{\d+,?\d*\})[^)]*(?:\)[+*?]|\)\{\d+,?\d*\})|\([^)]*(?:[+*]|\{\d+,?\d*\})[^)]*\)[+*?{]/;
const inlineFlagPattern = /\(\?[a-z-]+/i;

async function compile(pattern: string): Promise<RegexMatcher | null> {
  if (!pattern.trim()) return null;
  if (
    pattern.length <= 256 &&
    !nestedQuantifierPattern.test(pattern) &&
    !inlineFlagPattern.test(pattern)
  ) {
    try {
      return new RegExp(pattern, "i");
    } catch {
      // Fall through to RE2JS for RE2-specific syntax or validation error.
    }
  }
  const { RE2JS } = await import("re2js");
  return RE2JS.compile(pattern, RE2JS.CASE_INSENSITIVE);
}

const LogStreamFooter = memo(function LogStreamFooter({
  backend,
  cap,
  pausedAtTotal,
  filtering,
  matchedCount,
  totalCount,
}: {
  backend: ReturnType<typeof useApp>["backend"];
  cap: number;
  pausedAtTotal: number | null;
  filtering: boolean;
  matchedCount: number;
  totalCount: number;
}) {
  const { t } = useI18n();
  const stream = useLogStream(backend, cap, false);
  const pausedDelta =
    pausedAtTotal !== null ? Math.max(0, stream.receivedTotal - pausedAtTotal) : 0;
  return (
    <StreamStatus status={stream.status} paused={pausedAtTotal !== null}>
      <span data-testid="log-count" data-count={totalCount}>
        {filtering && <>{t("logs.matchedPrefix", { count: formatNumber(matchedCount) })} / </>}
        {t("logs.totalCount", { count: formatNumber(totalCount) })}
        {pausedDelta > 0 && (
          <span className="log-paused-delta">
            {" "}
            {t("logs.pausedDelta", { count: formatNumber(pausedDelta) })}
          </span>
        )}
      </span>
    </StreamStatus>
  );
});

const LogVirtualRow = memo(function LogVirtualRow({
  id,
  index,
  start,
  time,
  type,
  payload,
  logCards,
  expression,
  measureElement,
  onInspect,
}: {
  id: number;
  index: number;
  start: number;
  time: string;
  type: string;
  payload: string;
  logCards: boolean;
  expression?: TextHighlighter;
  measureElement: (node: HTMLElement | null) => void;
  onInspect: (id: number, opener: HTMLElement) => void;
}) {
  return (
    <Button
      focus="inset"
      variant="plain"
      data-index={index}
      ref={measureElement}
      type="button"
      className={logRowClass(logCards)}
      data-log-id={id}
      style={{
        transform: `translateY(${start}px)`,
      }}
      onClick={(event) => onInspect(id, event.currentTarget)}
    >
      <LogRowContent
        level={type}
        time={<LogText text={time} expression={expression} />}
        type={<LogText text={type} expression={expression} />}
        payload={<LogText text={payload} expression={expression} />}
      />
    </Button>
  );
});

export default function Logs() {
  const { t } = useI18n();
  const { backend, notice } = useApp(),
    { canOperate } = usePermissions(),
    canOp = canOperate(backend.id),
    settings = useSettings();
  const cap = logEntryLimit(settings.data?.logLimit);
  const [prefs, change] = useDeviceSetting(logPreferencesKey, loadLogPreferences, notice),
    [term, setTerm] = useState(""),
    [flags, setFlags] = useState<SearchOptions>({}),
    [selection, setSelection] = useState<InspectorSelection<LogEntry> | null>(null),
    [paused, setPaused] = useState<{ rows: LogEntry[]; atTotal: number } | null>(null),
    [atEdge, setAtEdge] = useState(true),
    [options, setOptions] = useState(false),
    [pattern, setPattern] = useState(prefs.expression),
    [error, setError] = useState(""),
    [regex, setRegex] = useState<RegexMatcher | null>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const closeDetail = useCallback(() => setSelection(null), []);
  const levels = [
    ...(backend.kind === "honk" ? ["trace"] : []),
    "debug",
    "info",
    "warning",
    "error",
  ];
  const validation = useRequestController(backend.sourceVersion);
  const level = levels.includes(prefs.level) ? prefs.level : "";
  useEffect(() => {
    setPattern(prefs.expression);
  }, [prefs.expression]);
  useEffect(() => {
    let active = true;
    if (!prefs.hidden || !prefs.expression) {
      setRegex(null);
      return;
    }
    void compile(prefs.expression).then(
      (value) => {
        if (active) setRegex(value);
      },
      (problem) => {
        if (active) {
          setError(String(problem));
          setRegex(null);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [prefs.expression, prefs.hidden]);
  const logStream = useLogStream(backend, cap, !!paused);
  const retained = useMemo(() => {
    if (paused) return [];
    const data = logStream.entries;
    return data.length > cap ? data.slice(0, cap) : data;
  }, [paused, logStream.entries, cap]);
  const input = paused?.rows ?? retained;
  const deferredTerm = useDeferredValue(term);
  const match = useSearchMatcher(deferredTerm, flags);
  const expression = useHighlightExpression(deferredTerm, flags);
  const filterCacheRef = useRef<{
    key: string;
    match: typeof match;
    regex: RegexMatcher | null;
    newestId: number;
    descMatches: LogEntry[];
  } | null>(null);
  const descRows = useMemo(() => {
    const trimmed = deferredTerm.trim();
    const singlePlainTerm = !!trimmed && !flags.regex && !flags.wholeWord && !trimmed.includes(" ");
    const predicate = (entry: LogEntry) =>
      (!level || entry.type === level) &&
      !regex?.test(entry.payload) &&
      (!trimmed ||
        (singlePlainTerm
          ? match.test(entry.payload) || match.test(entry.type) || match.test(entry.time)
          : match.test(`${entry.time} ${entry.type} ${entry.payload}`)));
    const cacheKey = `${paused ? "p" : "l"}\0${level}\0${trimmed}\0${flags.regex ? 1 : 0}\0${flags.matchCase ? 1 : 0}\0${flags.wholeWord ? 1 : 0}`;
    const cache = filterCacheRef.current;
    if (
      !paused &&
      cache &&
      cache.key === cacheKey &&
      cache.match === match &&
      cache.regex === regex &&
      input.length > 0
    ) {
      const oldestId = (input[input.length - 1] as LogEntry).id;
      const headMatches: LogEntry[] = [];
      let reachedPrev = false;
      for (let i = 0; i < input.length; i++) {
        const entry = input[i] as LogEntry;
        if (entry.id <= cache.newestId) {
          reachedPrev = true;
          break;
        }
        if (predicate(entry)) headMatches.push(entry);
      }
      if (reachedPrev) {
        let tailEnd = cache.descMatches.length;
        while (tailEnd > 0 && (cache.descMatches[tailEnd - 1] as LogEntry).id < oldestId) {
          tailEnd--;
        }
        const nextDesc =
          headMatches.length === 0 && tailEnd === cache.descMatches.length
            ? cache.descMatches
            : headMatches.length === 0
              ? cache.descMatches.slice(0, tailEnd)
              : tailEnd === cache.descMatches.length
                ? headMatches.concat(cache.descMatches)
                : headMatches.concat(cache.descMatches.slice(0, tailEnd));
        filterCacheRef.current = {
          key: cacheKey,
          match,
          regex,
          newestId: (input[0] as LogEntry).id,
          descMatches: nextDesc,
        };
        return nextDesc;
      }
    }
    const result = input.filter(predicate);
    filterCacheRef.current = {
      key: cacheKey,
      match,
      regex,
      newestId: input[0]?.id ?? 0,
      descMatches: result,
    };
    return result;
  }, [
    input,
    paused,
    match,
    deferredTerm,
    flags.regex,
    flags.matchCase,
    flags.wholeWord,
    level,
    regex,
  ]);
  const rows = useMemo(
    () => (prefs.ascending ? descRows.slice().reverse() : descRows),
    [descRows, prefs.ascending],
  );
  const scroll = useRef<HTMLDivElement>(null),
    followTail = useRef(true),
    pendingAnchor = useRef<ScrollAnchor<number> | null>(null),
    readingAnchor = useRef<VisibleAnchor<number> | null>(null),
    pendingEndSize = useRef<number | null>(null),
    pendingItemAnchor = useRef<{ id: number; fallbackIndex: number; totalSize: number } | null>(
      null,
    ),
    previousLogCards = useRef(prefs.logCards),
    rowsRef = useRef(rows),
    listRowHeight = useRef(logRowHeight(false));
  rowsRef.current = rows;
  const inspectLog = useCallback((id: number, opener: HTMLElement) => {
    const found = rowsRef.current.find((entry) => entry.id === id);
    if (found) setSelection({ item: found, opener });
  }, []);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => (prefs.logCards ? logRowHeight(true) : listRowHeight.current),
    overscan: 8,
    getItemKey: (index) => `${prefs.logCards ? "card" : "list"}:${rows[index]?.id ?? index}`,
    observeElementRect: (instance, notify) => {
      let previousWidth: number | undefined;
      return observeElementRect(instance, (rect) => {
        if (rect.width !== previousWidth && instance.scrollElement) {
          previousWidth = rect.width;
          const style = getComputedStyle(instance.scrollElement);
          const height = parseFloat(style.getPropertyValue("--log-list-height"));
          listRowHeight.current =
            Number.isFinite(height) && height > 0 ? height : logRowHeight(false);
          // Wrapped rows measured at the old width are no longer valid, even off screen.
          instance.measure();
          instance.elementsCache.forEach(instance.measureElement);
        }
        notify(rect);
      });
    },
  });
  const totalSize = virtual.getTotalSize();
  const firstID = rows[0]?.id;
  const lastID = rows.at(-1)?.id;
  const initialConnection =
    !paused && !logStream.entries.length && logStream.status === "connecting";
  const filtering = !!(term.trim() || level || (regex && input.length));
  const clearPendingEnd = () => {
    pendingEndSize.current = null;
    pendingItemAnchor.current = null;
  };
  const visibleSlotAt = (element: HTMLDivElement, offset: number) => {
    const containerTop = element.getBoundingClientRect().top;
    const rowsInDom = element.querySelectorAll<HTMLElement>("[data-index]");
    let best: { index: number; start: number; size: number } | undefined;
    for (const row of rowsInDom) {
      const index = Number(row.dataset.index);
      if (!Number.isFinite(index)) continue;
      const rect = row.getBoundingClientRect();
      if (rect.bottom > containerTop && (!best || index < best.index)) {
        best = { index, start: offset - (containerTop - rect.top), size: rect.height };
      }
    }
    return best ?? virtual.getVirtualItemForOffset(offset);
  };
  const toggleLogCards = () => {
    readingAnchor.current = null;
    const element = scroll.current;
    pendingAnchor.current = element
      ? captureScrollAnchor<number>({
          metrics: {
            scrollTop: element.scrollTop,
            scrollHeight: element.scrollHeight,
            clientHeight: element.clientHeight,
          },
          endEdge: prefs.ascending,
          followingEnd: followTail.current,
          count: rows.length,
          getId: (index) => rows[index]?.id,
          itemAtOffset: (offset) => visibleSlotAt(element, offset),
        })
      : null;
    change({ logCards: !prefs.logCards });
  };
  useLayoutEffect(() => {
    const modeChanged = previousLogCards.current !== prefs.logCards;
    previousLogCards.current = prefs.logCards;
    let anchor = pendingAnchor.current;
    pendingAnchor.current = null;
    if (!anchor && modeChanged && prefs.ascending && followTail.current) {
      anchor = { kind: "end" };
    }
    if (!anchor) return;

    const element = scroll.current;
    const currentRows = rowsRef.current;
    if (!element || currentRows.length === 0) {
      pendingEndSize.current = null;
      return;
    }

    if (modeChanged) {
      virtual.measure();
    }
    if (anchor.kind === "end") {
      pendingItemAnchor.current = null;
      virtual.scrollToEnd();
      pendingEndSize.current = virtual.getTotalSize();
      const edge =
        prefs.ascending || element.scrollHeight - element.clientHeight <= SCROLL_EDGE_THRESHOLD;
      followTail.current = edge;
      setAtEdge((previous) => (previous === edge ? previous : edge));
      return;
    }

    pendingEndSize.current = null;
    if (anchor.kind === "start") {
      pendingItemAnchor.current = null;
      virtual.scrollToOffset(0);
      const edge =
        !prefs.ascending || element.scrollHeight - element.clientHeight <= SCROLL_EDGE_THRESHOLD;
      followTail.current = edge;
      setAtEdge((previous) => (previous === edge ? previous : edge));
      return;
    }

    const targetIndex = resolveScrollAnchorIndex(anchor, currentRows.length, (id) =>
      currentRows.findIndex((entry) => entry.id === id),
    );
    if (targetIndex >= 0) {
      virtual.scrollToIndex(targetIndex, { align: "start" });
      pendingItemAnchor.current = {
        id: anchor.id,
        fallbackIndex: anchor.fallbackIndex,
        totalSize: virtual.getTotalSize(),
      };
    } else {
      pendingItemAnchor.current = null;
    }
    const edge = isAtScrollEdge(
      {
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
      },
      prefs.ascending,
    );
    followTail.current = edge;
    setAtEdge((previous) => (previous === edge ? previous : edge));
  }, [prefs.logCards, prefs.ascending, virtual]);
  useLayoutEffect(() => {
    if (pendingEndSize.current !== null && totalSize !== pendingEndSize.current) {
      pendingEndSize.current = totalSize;
      virtual.scrollToEnd();
    }
    const itemAnchor = pendingItemAnchor.current;
    if (itemAnchor !== null && totalSize !== itemAnchor.totalSize) {
      itemAnchor.totalSize = totalSize;
      const currentRows = rowsRef.current;
      const targetIndex = resolveScrollAnchorIndex(
        { kind: "item", id: itemAnchor.id, fallbackIndex: itemAnchor.fallbackIndex },
        currentRows.length,
        (id) => currentRows.findIndex((entry) => entry.id === id),
      );
      if (targetIndex >= 0) {
        virtual.scrollToIndex(targetIndex, { align: "start" });
      }
    }
  }, [totalSize, virtual]);
  const prevFirstId = useRef(firstID);
  useLayoutEffect(() => {
    const prepended = prevFirstId.current !== undefined && firstID !== prevFirstId.current;
    prevFirstId.current = firstID;
    const anchor = readingAnchor.current;
    if (
      !prepended ||
      prefs.ascending ||
      paused ||
      followTail.current ||
      pendingAnchor.current ||
      !anchor
    ) {
      return;
    }
    const newIndex = rowsRef.current.findIndex((entry) => entry.id === anchor.id);
    if (newIndex >= 0) {
      const targetStart = virtual.getOffsetForIndex(newIndex, "start")?.[0];
      if (targetStart !== undefined) {
        virtual.scrollToOffset(targetStart + anchor.offsetInItem);
      } else {
        virtual.scrollToIndex(newIndex, { align: "start" });
      }
    }
  }, [firstID, prefs.ascending, paused, virtual]);
  const prevLastId = useRef(lastID);
  useLayoutEffect(() => {
    const idAdvanced = prevLastId.current !== lastID;
    prevLastId.current = lastID;
    if (prefs.ascending && !paused && followTail.current && (rows.length || idAdvanced)) {
      if (rows.length) virtual.scrollToEnd();
    }
  }, [rows.length, lastID, prefs.ascending, paused, virtual]);
  const jumpToLatest = () => {
    readingAnchor.current = null;
    followTail.current = true;
    setAtEdge(true);
    if (prefs.ascending) {
      if (rows.length) {
        pendingEndSize.current = totalSize;
        virtual.scrollToEnd();
      }
    } else {
      pendingEndSize.current = null;
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      scroll.current?.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
    }
  };
  return (
    <BasePage
      full
      className="stream-page logs-page"
      title={t("logs.title")}
      header={
        <PageToolbar spacing="wide" className="logs-toolbar">
          <IconBtn
            label={paused ? t("logs.resume") : t("logs.pause")}
            active={!!paused}
            onClick={() =>
              setPaused(paused ? null : { rows: retained, atTotal: logStream.receivedTotal })
            }
          >
            {paused ? <Play /> : <Pause />}
          </IconBtn>
          <IconBtn
            label={prefs.ascending ? t("logs.sortDesc") : t("logs.sortAsc")}
            onClick={() => {
              const nextAscending = !prefs.ascending;
              readingAnchor.current = null;
              followTail.current = true;
              setAtEdge(true);
              pendingAnchor.current = nextAscending ? { kind: "end" } : { kind: "start" };
              pendingItemAnchor.current = null;
              change({ ascending: nextAscending });
            }}
          >
            <ArrowDownUp className={prefs.ascending ? undefined : "-scale-y-100"} />
          </IconBtn>
          {canOp && (
            <IconBtn
              label={t("logs.clear")}
              onClick={() => {
                void clearBackendLogs(backend).then((ok) => {
                  if (!ok) return;
                  pendingAnchor.current = null;
                  readingAnchor.current = null;
                  pendingEndSize.current = null;
                  pendingItemAnchor.current = null;
                  followTail.current = true;
                  setAtEdge(true);
                  setPaused(null);
                });
              }}
            >
              <Trash2 />
            </IconBtn>
          )}
        </PageToolbar>
      }
    >
      <LogControlsFrame
        search={
          <>
            <Choice
              size="default"
              shape="pill"
              surface="tool"
              className="log-level-choice w-(--log-level-width)"
              aria-label={t("logs.levelLabel")}
              value={level}
              onValueChange={(choice) => change({ level: choice })}
              options={[
                { value: "", label: t("logs.allLevels") },
                ...levels.map((value) => ({
                  value,
                  label: value === "warning" ? "WARN" : value.toUpperCase(),
                })),
              ]}
            />
            <FilterInput
              inputRef={filterInput}
              label={t("logs.filterLabel")}
              testId="log-filter"
              clearLabel={t("logs.clearFilter")}
              placeholder={t("logs.filterPlaceholder")}
              text={term}
              changeText={(text) => {
                pendingAnchor.current = null;
                readingAnchor.current = null;
                pendingEndSize.current = null;
                pendingItemAnchor.current = null;
                setTerm(text);
                followTail.current = true;
                setAtEdge(true);
              }}
              options={flags}
              setOptions={setFlags}
              valid={match.valid}
            />
          </>
        }
        tools={
          <>
            <IconBtn
              size="toolbar"
              active={options}
              label={t("logs.hideRules")}
              data-tooltip-content={t("logs.displayOptions")}
              aria-expanded={options}
              aria-controls={options ? "log-display-options" : undefined}
              onClick={() => setOptions(!options)}
            >
              <SlidersHorizontal size={17} />
            </IconBtn>
            <IconBtn
              size="toolbar"
              label={prefs.logCards ? t("logs.switchToList") : t("logs.switchToCards")}
              onClick={toggleLogCards}
            >
              <LayoutList />
            </IconBtn>
            <IconBtn
              size="toolbar"
              label={t("logs.exportCurrent")}
              onClick={() =>
                download(
                  "logs.json",
                  JSON.stringify(
                    rows.map(({ id, type, payload, time }) => ({ id, type, payload, time })),
                    null,
                    2,
                  ),
                )
              }
            >
              <Download />
            </IconBtn>
          </>
        }
      >
        {!match.valid && (
          <FieldError className="log-search-error">{t("logs.invalidRegex")}</FieldError>
        )}
        {options && (
          <div className="log-options" id="log-display-options">
            <label className="log-options-heading" htmlFor="log-hide-pattern">
              {t("logs.hideRegexLabel")}
            </label>
            <Input
              id="log-hide-pattern"
              maxLength={256}
              value={pattern}
              aria-invalid={!!error}
              aria-describedby="log-hide-pattern-help"
              onChange={(event) => {
                validation.cancel();
                setPattern(event.target.value);
                setError("");
              }}
            />
            <div className="toolbar">
              <Button
                size="sm"
                onClick={async () => {
                  const signal = validation.begin();
                  try {
                    await compile(pattern);
                    if (signal.aborted) return;
                    setError("");
                    change({ expression: pattern, hidden: true });
                  } catch (problem) {
                    if (!signal.aborted) setError(String(problem));
                  }
                }}
              >
                {t("logs.applyHideRules")}
              </Button>
              <label className="log-hide-toggle">
                <Checkbox
                  checked={prefs.hidden}
                  onCheckedChange={(checked) => {
                    validation.cancel();
                    change({ hidden: checked });
                  }}
                />
                {t("logs.hideMatching")}
              </label>
            </div>
            <small id="log-hide-pattern-help">{t("logs.hideRegexHelp")}</small>
            <FieldError>{error}</FieldError>
          </div>
        )}
      </LogControlsFrame>
      <LogResults
        overlay={
          !atEdge && rows.length > 0 ? (
            <Button
              size="sm"
              variant="outline"
              className="log-jump-latest gap-1 shadow-float hover:border-primary-text hover:text-primary-text"
              onClick={jumpToLatest}
            >
              {prefs.ascending ? <ArrowDown size={14} /> : <ArrowUp size={14} />}
              {prefs.ascending ? t("logs.jumpToBottom") : t("logs.jumpToTop")}
            </Button>
          ) : null
        }
        footer={
          <LogStreamFooter
            backend={backend}
            cap={cap}
            pausedAtTotal={paused?.atTotal ?? null}
            filtering={filtering}
            matchedCount={rows.length}
            totalCount={input.length}
          />
        }
        ref={scroll}
        onWheel={clearPendingEnd}
        onPointerDown={clearPendingEnd}
        onTouchStart={clearPendingEnd}
        onKeyDown={clearPendingEnd}
        onScroll={(event) => {
          const element = event.currentTarget;
          const metrics = {
            scrollTop: element.scrollTop,
            scrollHeight: element.scrollHeight,
            clientHeight: element.clientHeight,
          };
          if (
            metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight >
            SCROLL_EDGE_THRESHOLD
          ) {
            pendingEndSize.current = null;
          }
          const edge = isAtScrollEdge(metrics, prefs.ascending);
          followTail.current = edge;
          readingAnchor.current =
            !prefs.ascending && !edge
              ? captureVisibleAnchor({
                  scrollTop: metrics.scrollTop,
                  getId: (index) => rowsRef.current[index]?.id,
                  itemAtOffset: (offset) => virtual.getVirtualItemForOffset(offset),
                })
              : null;
          setAtEdge((previous) => (previous === edge ? previous : edge));
        }}
      >
        {initialConnection ? (
          <LogRowsSkeleton cards={prefs.logCards} />
        ) : rows.length === 0 ? (
          <Empty>
            <span>
              {filtering
                ? t("logs.noMatches")
                : paused || logStream.status === "open"
                  ? t("logs.empty")
                  : t("logs.waitingCore")}
            </span>
            {!filtering && !paused && logStream.status === "open" && (
              <small>{t("logs.emptyHint")}</small>
            )}
          </Empty>
        ) : (
          <div style={{ height: totalSize, position: "relative" }}>
            {virtual.getVirtualItems().map((slot) => {
              const entry = rows[slot.index];
              if (!entry) return null;
              return (
                <LogVirtualRow
                  key={slot.key}
                  id={entry.id}
                  index={slot.index}
                  start={slot.start}
                  time={entry.time}
                  type={entry.type}
                  payload={entry.payload}
                  logCards={prefs.logCards}
                  expression={expression}
                  measureElement={virtual.measureElement}
                  onInspect={inspectLog}
                />
              );
            })}
          </div>
        )}
      </LogResults>
      {selection && (
        <LogDetail selection={selection} fallbackFocus={filterInput} onClose={closeDetail} />
      )}
    </BasePage>
  );
}
