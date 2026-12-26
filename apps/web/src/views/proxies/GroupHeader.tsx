import { useDraggable, useDroppable } from "@dnd-kit/core";
import {
  ArrowDownAZ,
  ArrowDownWideNarrow,
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Eye,
  EyeOff,
  Gauge,
  Layers,
  Link,
  ListFilter,
  Search,
  SearchX,
  Unlink,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { FieldError } from "@/components/panel/Field";
import { FilterInput as NodeSearchBox } from "@/components/panel/FilterInput";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useI18n } from "@/i18n";
import { type GroupHead, validTestURL } from "./group-model";
import type { Node } from "./members";

function Block({
  scope,
  part,
  children,
}: {
  scope: string;
  part: "tools" | "name";
  children: ReactNode;
}) {
  const id = `${scope}:${part}`,
    data = { scope, part };
  const drag = useDraggable({ id, data }),
    drop = useDroppable({ id, data });
  const { setNodeRef: dragRef } = drag,
    { setNodeRef: dropRef } = drop;
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      dragRef(element);
      dropRef(element);
    },
    [dragRef, dropRef],
  );
  return (
    <div
      className={`proxy-header-${part}`}
      data-dragging={drag.isDragging || undefined}
      data-drop={(drop.isOver && !drag.isDragging) || undefined}
      ref={ref}
      {...drag.listeners}
    >
      {children}
    </div>
  );
}

type Props = {
  group: Node;
  head: GroupHead;
  left: boolean;
  sticky: boolean;
  icon?: string;
  showIcon: boolean;
  iconSize: number;
  iconMargin: number;
  valid: boolean;
  customUrl: string;
  placeholder: string;
  busy: boolean;
  patch: (changes: Partial<GroupHead>) => void;
  locate: () => void;
  orderStale?: boolean;
  resort?: () => void;
  measure: (url?: string) => void;
  saveUrl: (value: string) => void;
  toggle: () => void;
  extra?: ReactNode;
};
export function GroupHeader({
  group,
  head,
  left,
  sticky,
  icon,
  showIcon,
  iconSize,
  iconMargin,
  valid,
  customUrl,
  placeholder,
  busy,
  patch,
  locate,
  orderStale = false,
  resort,
  measure,
  saveUrl,
  toggle,
  extra,
}: Props) {
  const { t } = useI18n();
  const scope = useId(),
    input = useRef<HTMLInputElement>(null),
    sortButton = useRef<HTMLButtonElement>(null),
    [draft, setDraft] = useState<string | null>(null);
  const url = draft ?? customUrl;
  useEffect(() => {
    if (draft !== null && draft.trim() === customUrl) setDraft(null);
  }, [draft, customUrl]);
  useEffect(() => {
    if (
      head.input &&
      document.activeElement?.closest("[data-proxy-header]")?.getAttribute("data-proxy-header") ===
        group.name
    )
      input.current?.focus();
  }, [head.input, group.name]);
  const openInput = (kind: "filter" | "url") => {
    if (kind === "filter" && !head.open) patch({ open: true, input: "filter" });
    else patch({ input: head.input === kind ? null : kind });
    if (head.input !== kind) requestAnimationFrame(() => input.current?.focus());
  };
  const tool = (label: string, icon: ReactNode, action: () => void, disabled = false) => (
    <IconBtn bare label={label} disabled={disabled} onClick={action}>
      {icon}
    </IconBtn>
  );
  const count = (
    <Tag
      className="proxy-count h-6 min-w-7 justify-center text-xs font-semibold"
      data-tooltip-content={t("proxyView.nodeCountTooltip")}
    >
      {group.all?.length ?? 0}
    </Tag>
  );
  const test = () => {
    if (busy) return;
    if (!validTestURL(url)) {
      patch({ input: "url" });
      requestAnimationFrame(() => input.current?.focus());
      return;
    }
    patch({
      open: true,
      ...(url.trim() && head.input !== "filter" ? { input: "url" as const } : {}),
    });
    measure(url.trim() || placeholder);
  };
  const name = (
    <Block key="name" scope={scope} part="name">
      <h2 className="min-w-0">
        <Button
          type="button"
          variant="plain"
          focus="inset"
          className="proxy-group-label"
          style={{ gap: iconMargin }}
          aria-labelledby={`${scope}-name`}
          aria-describedby={`${scope}-description`}
          aria-expanded={head.open}
          onClick={toggle}
          onContextMenu={(event) => {
            event.preventDefault();
            test();
          }}
        >
          {icon ? (
            <img
              src={icon}
              alt=""
              width={iconSize}
              height={iconSize}
              loading="lazy"
              referrerPolicy="no-referrer"
            />
          ) : showIcon ? (
            <span className="proxy-group-symbol" style={{ width: iconSize, height: iconSize }}>
              <Layers aria-hidden size={Math.round(iconSize * 0.5)} />
            </span>
          ) : null}
          <span className="proxy-group-caption">
            <span
              id={`${scope}-name`}
              className="block truncate text-sm font-semibold leading-snug text-foreground"
            >
              {group.name}
            </span>
            <span id={`${scope}-description`} className="proxy-group-subtitle">
              <Tag tone="primary">{group.type}</Tag>
              <span data-tooltip-content={group.now}>{group.now}</span>
            </span>
          </span>
        </Button>
      </h2>
    </Block>
  );
  const editor = head.input && (
    // biome-ignore lint/a11y/noStaticElementInteractions: stops pointer drag propagation from embedded input
    <div
      className="proxy-head-input"
      onMouseDown={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
    >
      {head.input === "filter" ? (
        <>
          <NodeSearchBox
            inputRef={input}
            text={head.filter}
            changeText={(filter) => patch({ filter })}
            options={head.flags}
            setOptions={(flags) => patch({ flags })}
            valid={valid}
          />
          {!valid && <FieldError>{t("proxies.invalidRegex")}</FieldError>}
        </>
      ) : (
        <>
          <Input
            ref={input}
            autoComplete="off"
            placeholder={placeholder}
            value={url}
            aria-invalid={!validTestURL(url) || undefined}
            aria-label={t("proxyView.customTestUrlLabel")}
            className="h-8 rounded-lg px-2 py-1 text-sm"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") input.current?.blur();
            }}
            onBlur={() => {
              if (draft !== null && validTestURL(draft) && draft.trim() !== customUrl)
                saveUrl(draft.trim());
            }}
          />
          {!validTestURL(url) && <FieldError>{t("proxyView.invalidTestUrl")}</FieldError>}
        </>
      )}
    </div>
  );
  const methods = ["original", "delay", "name"] as const,
    sortIndex = methods.indexOf(head.sort);
  const sortIcons = {
    original: <ListFilter size={16} />,
    delay: <ArrowDownWideNarrow size={16} />,
    name: <ArrowDownAZ size={16} />,
  } as const;
  const sortLabels = {
    original: t("proxyView.sortOriginal"),
    delay: t("proxyView.sortDelay"),
    name: t("proxyView.sortName"),
  } as const;
  const tools = (
    <Block key="tools" scope={scope} part="tools">
      {left && count}
      {tool(t("proxyView.locateCurrent"), <Crosshair size={16} />, locate, !group.now)}
      {tool(t("proxyView.latencyTest"), <Gauge size={16} />, test, busy)}
      <IconBtn
        ref={sortButton}
        bare
        label={sortLabels[head.sort]}
        onClick={() => patch({ open: true, sort: methods[(sortIndex + 1) % 3] })}
      >
        {sortIcons[head.sort]}
      </IconBtn>
      {orderStale && head.open && head.sort === "delay" && resort && (
        <IconBtn
          bare
          className="proxy-resort-btn"
          label={t("proxyView.resortDelay")}
          onClick={() => {
            if (document.activeElement?.closest(".proxy-resort-btn")) sortButton.current?.focus();
            resort();
          }}
        >
          <ArrowUpDown size={16} aria-hidden />
        </IconBtn>
      )}
      {tool(
        t("proxyView.latencyTestUrl"),
        head.input === "url" ? <Link size={16} /> : <Unlink size={16} />,
        () => openInput("url"),
      )}
      {tool(
        t(head.showType ? "proxyView.hideDetails" : "proxyView.showDetails"),
        head.showType ? <Eye size={16} /> : <EyeOff size={16} />,
        () => patch({ open: true, showType: !head.showType }),
      )}
      {tool(
        t("proxyView.filterNodes"),
        head.input === "filter" ? <SearchX size={16} /> : <Search size={16} />,
        () => openInput("filter"),
      )}
      {extra}
      {!left && count}
    </Block>
  );
  return (
    <div className="proxy-header-wrap">
      <div
        className="proxy-header [&_button:disabled]:pointer-events-auto [&_button:disabled]:cursor-not-allowed"
        data-proxy-header={group.name}
        data-tools-side={left ? "left" : "right"}
        data-open={head.open || undefined}
        data-editing={head.input ?? undefined}
        data-sticky={(sticky && head.open) || undefined}
      >
        {name}
        {editor}
        {tools}
        {tool(
          t(head.open ? "proxyView.collapseGroup" : "proxyView.expandGroup"),
          head.open ? <ChevronUp size={16} /> : <ChevronDown size={16} />,
          toggle,
        )}
      </div>
    </div>
  );
}
