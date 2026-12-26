import { CircleCheck, Pin } from "lucide-react";
import { memo, type Ref } from "react";
import { DelayBadge } from "@/components/panel/DelayBadge";
import { HelpButton } from "@/components/panel/PanelTooltip";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import { failureDetails, type Latency, untested } from "@/lib/delay";
import type { ProxyNode } from "@/lib/queries/core";
import { cn } from "@/lib/utils";
import { presetNodes } from "@/views/proxies/members";

const protocols = ["udp", "xudp", "tfo", "mptcp", "smux"] as const;
type Props = {
  name: string;
  node?: ProxyNode;
  sourceLabel?: string;
  selected: boolean;
  hopNumber?: number;
  showType: boolean;
  busy: boolean;
  ambiguous: boolean;
  delayValue?: Latency;
  mini?: boolean;
  fixed?: boolean;
  selectable?: boolean;
  selectRef?: Ref<HTMLButtonElement>;
  onSelect: () => void;
  onDelay?: () => void;
};

export const ProxyItem = memo(function ProxyItem({
  name,
  node,
  sourceLabel,
  selected,
  hopNumber,
  showType,
  busy,
  ambiguous,
  delayValue = untested,
  mini = false,
  fixed = false,
  selectable = true,
  selectRef,
  onSelect,
  onDelay,
}: Props) {
  const { t } = useI18n();
  const isPreset = presetNodes.has(name),
    isTestable = !!node && !!onDelay && !ambiguous && !isPreset;
  const badges = [
    node?.type ??
      sourceLabel ??
      (ambiguous ? t("ui.proxyItem.multipleSources") : t("ui.proxyItem.unresolved")),
    ...protocols.filter((protocol) => node?.[protocol]).map((protocol) => protocol.toUpperCase()),
  ];
  const details = failureDetails(delayValue);
  const hasDelay = !isPreset && !!onDelay;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: card container handles context menu shortcut for latency test
    <div
      className={cn(
        "group relative min-w-0 self-start rounded-2xl motion-safe:transition-transform motion-safe:hover:-translate-y-px",
        selected
          ? "bg-primary text-primary-foreground shadow-pop"
          : "bg-card text-foreground outline-1 -outline-offset-1 outline-border hover:outline-foreground/20 classic:shadow-(--shadow-card) classic:outline-0",
      )}
      data-mini={mini || undefined}
      data-selected={selected || undefined}
      onContextMenu={(event) => {
        if (busy || !isTestable || delayValue.state === "testing") return;
        if (event.target instanceof Element && event.target.closest("[data-icon-btn]")) return;
        event.preventDefault();
        onDelay?.();
      }}
    >
      <Button
        variant="plain"
        type="button"
        ref={selectRef}
        className={cn(
          "flex h-10 w-full min-w-0 items-center gap-2 rounded-[inherit] px-3.5 py-1.5 text-start text-inherit motion-safe:active:scale-[0.98]",
          selected && "focus-visible:outline-current",
          mini && "h-14 flex-col items-stretch justify-center gap-1",
          hasDelay && (details ? "pr-20 pointer-coarse:pr-24" : "pr-14"),
        )}
        focus="inset"
        data-member={name}
        aria-pressed={selected}
        disabled={!selectable || (!node && !sourceLabel)}
        onClick={onSelect}
      >
        <span
          className="flex min-w-0 items-center gap-1.5 text-sm font-medium"
          data-tooltip-content={name}
        >
          <span className="truncate">
            {name}
            {!mini && showType && node?.now && ` - ${node.now}`}
          </span>
          {selected &&
            (hopNumber !== undefined ? (
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary-foreground font-mono text-2xs font-semibold text-primary">
                <span className="sr-only">{t("ui.proxyItem.hopNumber", { hop: hopNumber })}</span>
                <span aria-hidden>{hopNumber}</span>
              </span>
            ) : (
              <CircleCheck className="size-4 shrink-0" aria-hidden />
            ))}
        </span>
        {showType && (
          <span
            className={cn(
              "flex min-w-0 shrink-0 items-center gap-1.5 overflow-hidden text-xs leading-4 whitespace-nowrap [&>*]:truncate [&_small]:text-[inherit]",
              !mini && "max-w-3/5",
              !selected && "text-muted-foreground",
            )}
            data-tooltip-content={badges.join(" · ")}
          >
            {mini && node?.now && <span>{node.now}</span>}
            {badges.map((badge) => (
              <small key={badge}>{badge}</small>
            ))}
          </span>
        )}
      </Button>
      {fixed && (
        <span className="proxy-fixed" data-tooltip-content={t("ui.proxyItem.pinnedHint")}>
          <Pin className="size-2.5" strokeWidth={2.25} aria-hidden />
        </span>
      )}
      {hasDelay && (
        <div className="absolute top-1/2 right-2.5 flex -translate-y-1/2 items-center gap-1">
          <DelayBadge
            value={delayValue}
            className={cn(
              "the-check pointer-coarse:min-h-9 pointer-coarse:min-w-9 justify-center",
              selected && "text-inherit focus-visible:ring-current",
            )}
            action={{
              label: t("ui.proxyItem.testAction", { name }),
              hint: ambiguous
                ? t("ui.proxyItem.ambiguousHint")
                : (details ?? t("ui.proxyItem.testDelayHint")),
              disabled: busy || !isTestable,
              run: onDelay,
            }}
          />
          {details && (
            <HelpButton inline label={t("app.delay.details", { name })}>
              {details}
            </HelpButton>
          )}
        </div>
      )}
    </div>
  );
});
