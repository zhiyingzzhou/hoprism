import { type ComponentPropsWithRef, type CSSProperties, memo, type ReactNode } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { BasePage, PageToolbar } from "@/components/layout/BasePage";
import StreamStatus from "@/components/StreamStatus";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { readDeviceSetting } from "@/lib/device-settings";
import { LogLevelTag } from "./LogLevelTag";
import "./logs.css";

export const logPreferencesKey = "hoprism.logs.v3";
export function loadLogPreferences() {
  const stored = (readDeviceSetting(logPreferencesKey) ??
    readDeviceSetting("hoprism.live.v2") ??
    {}) as {
    logCards?: boolean;
    expression?: string;
    hidden?: boolean;
    ascending?: boolean;
    level?: string;
  };
  return {
    logCards: stored.logCards === true,
    expression: typeof stored.expression === "string" ? stored.expression.slice(0, 256) : "",
    hidden: stored.hidden !== false,
    ascending: stored.ascending !== false,
    level: typeof stored.level === "string" ? stored.level : "",
  };
}

export const logRowHeight = (cards: boolean) => (cards ? 56 : 40);
export const logRowClass = (cards: boolean) =>
  `virtual-row log-entry ${cards ? "log-card" : "log-item"}`;

export function LogControlsFrame({
  search,
  tools,
  children,
  loading,
}: {
  search: ReactNode;
  tools: ReactNode;
  children?: ReactNode;
  loading?: boolean;
}) {
  return (
    <div className="log-controls" aria-hidden={loading || undefined}>
      <div className="log-search">{search}</div>
      <div className="toolbar log-options-tools">{tools}</div>
      {children}
    </div>
  );
}

const logRowSizes = {
  "--log-row-height": `${logRowHeight(false)}px`,
  "--log-stacked-height": `${logRowHeight(true)}px`,
} as CSSProperties;

export function LogResults({
  footer,
  overlay,
  children,
  ref,
  onScroll,
  onWheel,
  onPointerDown,
  onTouchStart,
  onKeyDown,
}: Pick<
  ComponentPropsWithRef<"div">,
  "ref" | "children" | "onScroll" | "onWheel" | "onPointerDown" | "onTouchStart" | "onKeyDown"
> & {
  footer: ReactNode;
  overlay?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="log-results card-surface" style={logRowSizes}>
      <ScrollArea
        className="flex-1"
        viewportRef={ref}
        viewportClassName="stream-list"
        contentClassName="log-result-content"
        viewportProps={{
          role: "region",
          "aria-label": t("logs.listRegion"),
          tabIndex: ref ? 0 : undefined,
          onScroll,
          onWheel,
          onPointerDown,
          onTouchStart,
          onKeyDown,
        }}
      >
        {children}
      </ScrollArea>
      {overlay}
      {footer}
    </div>
  );
}

export const LogRowContent = memo(function LogRowContent({
  time,
  type,
  payload,
  level,
}: {
  time: ReactNode;
  type: ReactNode;
  payload: ReactNode;
  level?: string;
}) {
  return (
    <>
      <span className="log-meta">
        <span className="log-time">{time}</span>
        <LogLevelTag level={level}>{type}</LogLevelTag>
      </span>
      <span className="log-payload">{payload}</span>
    </>
  );
});

export function LogRowsSkeleton({ cards }: { cards: boolean }) {
  const { t } = useI18n();
  const bar = (width: string) => <SkeletonBlock style={{ width }} />;
  return (
    <LoadingSkeleton
      kind={cards ? "cards" : "list"}
      label={t("logs.connectingStream")}
      className="log-loading"
    >
      {["l1", "l2", "l3", "l4", "l5", "l6"].map((rowId, rowPos) => (
        <div aria-hidden="true" key={rowId} className={logRowClass(cards)}>
          <LogRowContent
            time={bar("9ch")}
            type={bar("5ch")}
            payload={bar(`${(rowPos % 3) * 14 + 41}%`)}
          />
        </div>
      ))}
    </LoadingSkeleton>
  );
}

export function LogsRouteSkeleton() {
  const { t } = useI18n();
  const { logCards } = loadLogPreferences();
  return (
    <BasePage
      full
      title={t("logs.title")}
      className="stream-page logs-page logs-route-loading"
      header={
        <PageToolbar spacing="wide" className="logs-toolbar" aria-hidden="true">
          <SkeletonBlock shape="circle" className="logs-route-icon" />
          <SkeletonBlock shape="circle" className="logs-route-icon" />
          <SkeletonBlock shape="circle" className="logs-route-icon" />
        </PageToolbar>
      }
    >
      <LogControlsFrame
        loading
        search={
          <>
            <SkeletonBlock shape="rect" className="log-level-choice" />
            <SkeletonBlock shape="rect" className="panel-filter" />
          </>
        }
        tools={
          <>
            <SkeletonBlock shape="circle" />
            <SkeletonBlock shape="circle" />
            <SkeletonBlock shape="circle" />
          </>
        }
      />
      <LogResults
        footer={
          <StreamStatus status="connecting" paused={false}>
            <SkeletonBlock style={{ width: "6ch" }} />
          </StreamStatus>
        }
      >
        <LogRowsSkeleton cards={logCards} />
      </LogResults>
    </BasePage>
  );
}
