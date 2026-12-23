import type { VirtualItem } from "@tanstack/react-virtual";
import { memo } from "react";
import { RuleItem } from "@/components/rules/RuleItem";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { useI18n } from "@/i18n";
import type { Backend } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { historyLatency, latencyLabel, latencyTextClass } from "@/lib/delay";
import { when } from "@/lib/format";
import type { Provider, ProxyNode } from "@/lib/queries/core";
import { cn } from "@/lib/utils";
import { type IndexedRule, identity } from "./model";
import type { Options } from "./RuleOptions";
import { canRefresh } from "./RuleProviders";
import { RuleDetailsRow, type RulePresentation } from "./RuleSkeleton";
import type { sourceEntry } from "./SourceRules";

type SourceChange = NonNullable<ReturnType<typeof sourceEntry>>;

export const RuleVirtualRow = memo(function RuleVirtualRow({
  actionPending,
  backend,
  canOperate = true,
  disabled,
  extended,
  measureElement,
  mode,
  notice,
  onChangeRule,
  onEditSource,
  onRefreshProvider,
  onSelectRule,
  refreshingProvider = false,
  togglingRule = false,
  prefs,
  provider,
  proxies,
  rowCount,
  rule,
  selected,
  selecting,
  slot,
  source,
}: {
  actionPending: boolean;
  backend: Backend;
  canOperate?: boolean;
  disabled: boolean | undefined;
  extended: boolean;
  measureElement: (node: HTMLElement | null) => void;
  mode: RulePresentation;
  notice: (message: string, level?: "success" | "warning" | "error" | "info") => void;
  onChangeRule: (rule: IndexedRule, nextDisabled: boolean) => void;
  onEditSource: (change: SourceChange, removing: boolean) => void;
  onRefreshProvider: (name?: string) => void;
  onSelectRule: (rule: IndexedRule) => void;
  refreshingProvider?: boolean;
  togglingRule?: boolean;
  prefs: Options;
  provider: Provider | undefined;
  proxies: Record<string, ProxyNode>;
  rowCount: number;
  rule: IndexedRule;
  selected: boolean;
  selecting: boolean;
  slot: VirtualItem;
  source: SourceChange | undefined;
}) {
  const { t } = useI18n();
  if (!extended) {
    return (
      <div
        ref={measureElement}
        data-index={slot.index}
        data-rule-index={rule.index}
        className="virtual-row rule-line"
        style={{ transform: `translateY(${slot.start}px)` }}
      >
        <RuleItem
          rule={rule}
          copy={async () => {
            try {
              await copyText(
                source?.original ?? [rule.type, rule.payload, rule.proxy].filter(Boolean).join(","),
              );
              notice(t("rules.copied"));
            } catch {
              notice(t("rules.copyFallback"), "warning");
            }
          }}
          edit={canOperate && source ? () => onEditSource(source, false) : undefined}
          remove={
            canOperate && source && rowCount > 1 ? () => onEditSource(source, true) : undefined
          }
        />
      </div>
    );
  }

  const target = proxies[rule.proxy];
  const member = target?.now ? proxies[target.now] : undefined;
  const delay = historyLatency(member?.history?.at(-1)?.delay, backend.kind);
  const payload = rule.payload || t("rules.allPayload");
  const detail = t("rules.hitDetail", {
    miss: rule.extra?.missCount ?? "—",
    hitAt: when(rule.extra?.hitAt),
    missAt: when(rule.extra?.missAt),
  });

  return (
    <RuleDetailsRow
      data-rule-index={rule.index}
      data-index={slot.index}
      ref={measureElement}
      mode={mode}
      style={{ transform: `translateY(${slot.start}px)` }}
      tips={{ value: payload, target: member?.name ?? rule.proxy, stat: detail }}
      ordinal={
        selecting && disabled !== undefined ? (
          <Checkbox
            aria-label={t("rules.selectRow", { index: rule.index + 1 })}
            checked={selected}
            onCheckedChange={() => onSelectRule(rule)}
          />
        ) : (
          rule.index + 1
        )
      }
      type={rule.type}
      value={
        <>
          {payload}
          {provider && ` · ${t("rules.countLabel", { count: provider.ruleCount ?? "—" })}`}
        </>
      }
      target={
        <>
          {rule.proxy}
          {prefs.node && member && ` → ${member.name}`}
          {prefs.delay && delay.state !== "untested" && (
            <>
              {" · "}
              <span
                className={cn("tabular-nums font-mono", latencyTextClass(delay))}
                data-tooltip-content={"message" in delay ? delay.message : undefined}
              >
                {latencyLabel(delay, true)}
              </span>
            </>
          )}
        </>
      }
      stat={t("rules.hitCount", { count: rule.extra?.hitCount ?? "—" })}
      actions={
        canOperate && (
          <>
            {canRefresh(provider) && (
              <Button
                variant="ghost"
                size="sm"
                className="px-2"
                aria-label={t("rules.updateProviderLabel", { name: rule.payload ?? "" })}
                disabled={refreshingProvider}
                aria-busy={refreshingProvider || undefined}
                onClick={() => onRefreshProvider(rule.payload)}
              >
                {t("rules.update")}
              </Button>
            )}
            {disabled !== undefined && (
              <Button
                variant="ghost"
                size="sm"
                className="px-2"
                disabled={togglingRule || actionPending}
                aria-busy={togglingRule || undefined}
                onClick={() => onChangeRule(rule, !disabled)}
              >
                {disabled ? t("rules.enable") : t("rules.disable")}
              </Button>
            )}
          </>
        )
      }
    />
  );
});

export { identity };
