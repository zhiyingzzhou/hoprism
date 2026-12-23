import { ArrowDown, ArrowUp } from "lucide-react";
import type { ComponentPropsWithRef, CSSProperties, ReactNode, Ref } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { BasePage } from "@/components/layout/BasePage";
import { Segmented } from "@/components/panel/Segmented";
import { buttonVariants } from "@/components/ui/Button";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import type { ScrollAnchor } from "@/lib/scroll-anchor";
import type { Field } from "./model";
import { columnSizes, type Layout, loadLayout, maxWidth, minWidth } from "./preferences";
import "./connections.css";

export const connectionTableRowHeight = 48;
export const connectionListRowHeight = 64;
export const connectionGroupRowHeight = connectionTableRowHeight;
export const connectionCardLines = (layout: Layout) => layout.lines.filter((line) => line.length);
export const connectionCardHeight = (lineCount: number) =>
  Math.max(connectionTableRowHeight, 16 + lineCount * 24);
export const connectionColumnSize = (layout: Layout, field: Field, index: number) =>
  layout.wide ? (index === 0 ? 300 : 175) : (columnSizes[field] ?? 128);

const viewportLabelKeys = {
  table: "conn.viewportTable",
  list: "conn.viewportList",
  cards: "conn.viewportCards",
} as const;
const rowSizes = {
  "--connection-table-row-height": `${connectionTableRowHeight}px`,
  "--connection-list-row-height": `${connectionListRowHeight}px`,
} as CSSProperties;

export type ConnectionScrollAnchor = ScrollAnchor<string>;
export type ConnectionScrollHandle = {
  captureAnchor: () => ConnectionScrollAnchor | null;
};

export function ConnectionWindow({
  view,
  scrollRef,
  onScroll,
  onWheel,
  onPointerDown,
  onTouchStart,
  onKeyDown,
  children,
}: Pick<
  ComponentPropsWithRef<"div">,
  "onScroll" | "onWheel" | "onPointerDown" | "onTouchStart" | "onKeyDown"
> & {
  view: keyof typeof viewportLabelKeys;
  scrollRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <ScrollArea
      className="flex-1"
      style={rowSizes}
      axis={view === "table" ? "both" : "vertical"}
      viewportRef={scrollRef}
      viewportClassName={`table-window connection-${view}`}
      viewportProps={{
        role: "region",
        "aria-label": t(viewportLabelKeys[view]),
        tabIndex: scrollRef ? 0 : undefined,
        onScroll,
        onWheel,
        onPointerDown,
        onTouchStart,
        onKeyDown,
      }}
    >
      {children}
    </ScrollArea>
  );
}

export function ConnectionToolbar({
  download,
  upload,
  actions,
}: {
  download: ReactNode;
  upload: ReactNode;
  actions: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="connection-toolbar">
      <div className="connection-totals">
        <span>
          <ArrowDown aria-hidden />
          <span className="sr-only">{t("conn.downloadAmount")}: </span>
          {download}
        </span>
        <span>
          <ArrowUp aria-hidden />
          <span className="sr-only">{t("conn.uploadAmount")}: </span>
          {upload}
        </span>
      </div>
      <div className="connection-header-actions">{actions}</div>
    </div>
  );
}

export function ConnectionStatusTabs({
  history,
  active,
  closed,
  onChange,
}: {
  history: boolean;
  active?: number;
  closed?: number;
  onChange?: (view: "active" | "closed") => void;
}) {
  const { t } = useI18n();
  const count = (value?: number) => (
    <span className="font-mono tabular-nums" aria-hidden>
      {value ?? "—"}
    </span>
  );
  return (
    <Segmented
      size="sm"
      aria-label={t("conn.statusLabel")}
      value={history ? "closed" : "active"}
      onChange={(view) => onChange?.(view)}
      options={[
        {
          value: "active",
          label: (
            <>
              {t("conn.tabActive")} {count(active)}
            </>
          ),
        },
        {
          value: "closed",
          label: (
            <>
              {t("conn.statusClosed")} {count(closed)}
            </>
          ),
        },
      ]}
    />
  );
}

export function ConnectionTableFrame({
  totalWidth,
  rowCount,
  gridTemplateColumns,
  header,
  children,
  scrollRef,
}: {
  totalWidth: number;
  rowCount?: number;
  gridTemplateColumns: string;
  header: ReactNode;
  children: ReactNode;
  scrollRef?: Ref<HTMLDivElement>;
}) {
  return (
    <ConnectionWindow view="table" scrollRef={scrollRef}>
      <table
        aria-rowcount={rowCount}
        className="block w-full text-left"
        style={{ minWidth: totalWidth }}
      >
        <thead className="contents">
          <tr
            aria-rowindex={1}
            className="table-line table-head connection-head"
            style={{ gridTemplateColumns }}
          >
            {header}
          </tr>
        </thead>
        {children}
      </table>
    </ConnectionWindow>
  );
}

export function ConnectionCardTools({
  choice,
  expand,
  loading,
}: {
  choice: ReactNode;
  expand?: ReactNode;
  loading?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="tools connection-card-tools" aria-hidden={loading || undefined}>
      {loading ? (
        <span className="field-inline">
          {t("conn.groupCards")} {choice}
        </span>
      ) : (
        <span className="field-inline">
          {t("conn.groupCards")} {choice}
        </span>
      )}
      {expand}
    </div>
  );
}

export function ConnectionListRow({ children, ...props }: ComponentPropsWithRef<"div">) {
  return (
    <div {...props} className="connection-row">
      {children}
    </div>
  );
}

export function ConnectionListContent({ title, tags }: { title: ReactNode; tags: ReactNode }) {
  return (
    <>
      <div className="truncate">{title}</div>
      <span className="connection-tags">{tags}</span>
    </>
  );
}

export function ConnectionCardContent({
  lines,
  content,
}: {
  lines: Field[][];
  content: (line: Field[], index: number) => ReactNode;
}) {
  const seen = new Map<string, number>();
  return lines.map((line, linePos) => {
    const base = line.join(",") || "empty";
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return (
      <span key={count === 1 ? base : `${base}#${count}`} className="truncate">
        {content(line, linePos)}
      </span>
    );
  });
}

function TablePlaceholder({ layout }: { layout: Layout }) {
  const widths = layout.columns.map((field, index) =>
    Math.min(
      maxWidth,
      Math.max(minWidth, layout.widths[field] ?? connectionColumnSize(layout, field, index)),
    ),
  );
  const gridTemplateColumns = widths.map((width) => `${width}px`).join(" ");
  const cells = (header: boolean, row = 0) =>
    layout.columns.map((field, index) => {
      const Cell = header ? "th" : "td";
      return (
        <Cell key={field} data-column={field}>
          <SkeletonBlock
            style={{
              width: header
                ? `${index === 0 ? 4 : 3}ch`
                : `${((row + index) % 3) * 10 + (index === 0 ? 53 : 41)}%`,
            }}
          />
        </Cell>
      );
    });
  return (
    <ConnectionTableFrame
      totalWidth={widths.reduce((sum, width) => sum + width, 0)}
      gridTemplateColumns={gridTemplateColumns}
      header={cells(true)}
    >
      <tbody className="block">
        {["r1", "r2", "r3", "r4", "r5", "r6", "r7"].map((rowId, rowPos) => (
          <tr className="table-line virtual-row" key={rowId} style={{ gridTemplateColumns }}>
            {cells(false, rowPos)}
          </tr>
        ))}
      </tbody>
    </ConnectionTableFrame>
  );
}

export function ConnectionResultsSkeleton({ layout, closed }: { layout: Layout; closed: boolean }) {
  const { t } = useI18n();
  const lines = connectionCardLines(layout);
  const rowHeight = layout.group ? connectionGroupRowHeight : connectionCardHeight(lines.length);
  return (
    <LoadingSkeleton
      kind={layout.cards ? "cards" : "list"}
      label={t("conn.loadingSnapshot")}
      className="connection-loading"
    >
      {layout.cards ? (
        <>
          <ConnectionCardTools
            loading
            choice={<SkeletonBlock shape="rect" className="connection-loading-choice" />}
            expand={
              layout.group ? (
                <SkeletonBlock shape="rect" className="connection-loading-choice" />
              ) : undefined
            }
          />
          <ConnectionWindow view="cards">
            {["c1", "c2", "c3", "c4", "c5", "c6"].map((cardId) => (
              <div
                className={`virtual-row ${layout.group ? "connection-group" : "connection-card"}`}
                key={cardId}
                style={{ height: rowHeight }}
              >
                {layout.group ? (
                  <>
                    <SkeletonBlock shape="circle" style={{ width: 12, height: 12 }} />
                    <b>
                      <SkeletonBlock style={{ width: "min(36vw, 16ch)" }} />
                    </b>
                    <small>
                      <SkeletonBlock style={{ width: "4ch" }} />
                    </small>
                  </>
                ) : (
                  <ConnectionCardContent
                    lines={lines}
                    content={(line, lineIndex) => (
                      <SkeletonBlock
                        style={{
                          width: `min(${lineIndex ? 71 : 61}%, ${line.length * 10 + 11}ch)`,
                        }}
                      />
                    )}
                  />
                )}
              </div>
            ))}
          </ConnectionWindow>
        </>
      ) : layout.list ? (
        <ConnectionWindow view="list">
          {["l1", "l2", "l3", "l4", "l5", "l6"].map((rowId, rowPos) => (
            <ConnectionListRow aria-hidden="true" key={rowId}>
              <div className="connection-row-content">
                <ConnectionListContent
                  title={<SkeletonBlock style={{ width: `min(${rowPos % 2 ? 47 : 66}%, 28ch)` }} />}
                  tags={[
                    { id: "t1", width: 27 },
                    { id: "t2", width: 34 },
                    { id: "t3", width: 45 },
                    { id: "t4", width: 53 },
                    { id: "t5", width: 45 },
                  ].map((tag) => (
                    <span key={tag.id} style={{ width: tag.width }}>
                      <SkeletonBlock />
                    </span>
                  ))}
                />
              </div>
              {!closed && <SkeletonBlock shape="circle" className="connection-loading-close" />}
            </ConnectionListRow>
          ))}
        </ConnectionWindow>
      ) : (
        <TablePlaceholder layout={layout} />
      )}
    </LoadingSkeleton>
  );
}

export function ConnectionsRouteSkeleton({
  history = false,
  filtered = false,
}: {
  history?: boolean;
  filtered?: boolean;
}) {
  const { t } = useI18n();
  const layout = loadLayout();
  const block = (width: CSSProperties["width"], height: CSSProperties["height"] = 32) => (
    <SkeletonBlock shape="rect" style={{ width, height }} />
  );
  return (
    <BasePage
      full
      title={t("conn.title")}
      className="stream-page connections-page connection-route-loading"
      header={
        <ConnectionToolbar
          download={<SkeletonBlock>0 B</SkeletonBlock>}
          upload={<SkeletonBlock>0 B</SkeletonBlock>}
          actions={
            <>
              <SkeletonBlock shape="circle" className="size-8" />
              <SkeletonBlock shape="circle" className="size-8" />
              <SkeletonBlock shape="circle" className="size-8" />
              {!history && (
                <SkeletonBlock
                  shape="rect"
                  className={buttonVariants({ size: "sm", variant: "destructive" })}
                >
                  {filtered ? t("conn.closeMatched") : t("conn.closeAll")}
                </SkeletonBlock>
              )}
            </>
          }
        />
      }
    >
      <div className="list-search connection-search" aria-hidden="true">
        <div className="connection-count" inert>
          <ConnectionStatusTabs history={history} />
        </div>
        {(layout.cards || layout.list) && (
          <span className="connection-order">{block(120, 40)}</span>
        )}
        <span className="panel-filter">{block("100%", 40)}</span>
        {!layout.list && <span className="connection-config">{block(40, 40)}</span>}
      </div>
      {filtered && (
        <div className="stream-info" aria-hidden="true">
          <span className="quiet-dot" />
          <span>{t("conn.connectingStream")}</span>
          <span>
            <SkeletonBlock style={{ width: "8ch" }} />
          </span>
        </div>
      )}
      <div className="connection-results">
        <ConnectionResultsSkeleton layout={layout} closed={history} />
      </div>
    </BasePage>
  );
}
