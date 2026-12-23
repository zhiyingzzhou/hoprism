import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowUp } from "lucide-react";
import { lazy, useCallback, useDeferredValue, useMemo, useRef, useState } from "react";
import { useConfirmation } from "@/components/Confirmation";
import { BasePage } from "@/components/layout/BasePage";
import { PageLoader } from "@/components/PageLoader";
import { Empty, Issue } from "@/components/panel/Empty";
import { IconBtn } from "@/components/ui/Button";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { formatNumber } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { useAction, useApp } from "@/lib/queries/context";
import { type Provider, type ProxyNode, useCore } from "@/lib/queries/core";
import { useStateInfo } from "@/lib/queries/profiles";
import { useSettings } from "@/lib/queries/settings";
import { useKeyedTasks, useViewSignal } from "@/lib/useRequestController";
import { type SearchOptions, useSearchMatcher } from "./proxies/search";
import { useProviderRefresh } from "./proxies/useProviderRefresh";
import { setRulesDisabled } from "./rules/actions";
import { disabledState, type IndexedRule, identity, indexRules, type Rule } from "./rules/model";
import RuleOptions, { defaultOptions, type Options } from "./rules/RuleOptions";
import { RuleRowsSkeleton, rulePresentation, ruleRowHeight } from "./rules/RuleSkeleton";
import { type RuleDialogKind, RuleToolbar } from "./rules/RuleToolbar";
import { RuleVirtualRow } from "./rules/RuleVirtualRow";
import { RuleChangeDialog, sourceEntry, useRuleSource } from "./rules/SourceRules";

const RuleTesterDialog = lazy(() =>
  import("./rules/RuleTesterDialog").then((m) => ({ default: m.RuleTesterDialog })),
);

const emptyProxies: Record<string, ProxyNode> = {};

export default function Rules() {
  const { t } = useI18n();
  const ask = useConfirmation();
  const { backend, notice } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const action = useAction();
  const viewSignal = useViewSignal(backend.sourceVersion);
  const providerRefresh = useProviderRefresh("rule");
  const toggling = useKeyedTasks();
  const togglingRules = toggling.pending;
  const settings = useSettings();
  const rules = useCore<{ rules: Rule[] }>("rules");
  const proxies = useCore<{ proxies: Record<string, ProxyNode> }>("proxies");
  const providers = useCore<{ providers: Record<string, Provider> }>("ruleProviders");
  const ruleOptions = settings.data?.ruleOptions as Partial<Options> | undefined;
  const prefs = useMemo<Options>(
    () => ({
      ...defaultOptions,
      ...ruleOptions,
    }),
    [ruleOptions],
  );

  const [filter, setFilter] = useState("");
  const [flags, setFlags] = useState<SearchOptions>({});
  const [scrolled, setScrolled] = useState(false);
  const [dialog, setDialog] = useState<RuleDialogKind>(null);
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<Map<string, IndexedRule>>(() => new Map());

  const rows = useMemo(() => indexRules(rules.data?.rules ?? []), [rules.data]);
  const isDisabled = (rule: Rule) => disabledState(rule, backend.kind);
  const ruleProviders = providers.data?.providers ?? {};
  const active = useStateInfo();
  const [editing, setEditing] = useState<{
    change: NonNullable<ReturnType<typeof sourceEntry>>;
    removing: boolean;
  } | null>(null);

  const deferredFilter = useDeferredValue(filter);
  const mode = rulePresentation(prefs, selecting);
  const extended = mode !== "list";
  const sources = useRuleSource(!extended && !!active.data?.profile);
  const match = useSearchMatcher(deferredFilter, flags);
  const plainFilter =
    !flags.regex && !flags.matchCase && !flags.wholeWord ? deferredFilter.toLowerCase() : null;
  const filtered = useMemo(
    () =>
      deferredFilter
        ? plainFilter !== null
          ? rows.filter((rule) =>
              extended
                ? (
                    rule.searchLower ??
                    `${rule.type} ${rule.payload ?? ""} ${rule.proxy}`.toLowerCase()
                  ).includes(plainFilter)
                : (rule.payloadLower ?? (rule.payload ?? "").toLowerCase()).includes(plainFilter),
            )
          : rows.filter((rule) =>
              match.test(
                extended ? [rule.type, rule.payload, rule.proxy].join(" ") : (rule.payload ?? ""),
              ),
            )
        : rows,
    [deferredFilter, plainFilter, rows, match, extended],
  );
  const editable = useMemo(
    () => filtered.filter((rule) => disabledState(rule, backend.kind) !== undefined),
    [filtered, backend.kind],
  );
  const canToggleAny = useMemo(
    () => canOp && rows.some((rule) => disabledState(rule, backend.kind) !== undefined),
    [canOp, rows, backend.kind],
  );
  const choices = [...selection.values()];
  const scroll = useRef<HTMLDivElement>(null);
  const rowHeight = ruleRowHeight(mode);
  const virtual = useVirtualizer({
    count: filtered.length,
    estimateSize: () => rowHeight,
    getScrollElement: () => scroll.current,
    getItemKey: (index) => {
      const rule = filtered[index];
      return rule ? `${rowHeight}:${identity(rule)}` : index;
    },
    overscan: 8,
  });

  async function change(targetRules: IndexedRule[], disabled: boolean, bulk = false) {
    if (!targetRules.length) return;
    if (
      (bulk || (disabled && prefs.disconnect)) &&
      !(await ask({
        message: disabled
          ? prefs.disconnect
            ? t("rules.confirmDisableDisconnect", { count: targetRules.length })
            : t("rules.confirmDisable", { count: targetRules.length })
          : t("rules.confirmEnable", { count: targetRules.length }),
        tone: disabled ? "destructive" : "default",
      }))
    )
      return;
    if (bulk) {
      action.mutate({
        run: async () => {
          await setRulesDisabled(backend, targetRules, disabled, prefs.disconnect);
          setSelection(new Map());
        },
        keys: [],
        success: t("rules.statusConfirmed"),
      });
      return;
    }
    const target = targetRules[0];
    if (!target) return;
    const key = identity(target);
    const signal = viewSignal();
    toggling.run(key, async () => {
      try {
        await setRulesDisabled(backend, [target], disabled, prefs.disconnect, signal);
      } catch (error: unknown) {
        if (signal.aborted || (error instanceof Error && error.name === "AbortError")) return;
        notice(error instanceof Error ? error.message : t("rules.toggleFailed"), "error");
      }
    });
  }

  const changeRef = useRef(change);
  changeRef.current = change;
  const onChangeRule = useCallback((targetRule: IndexedRule, nextDisabled: boolean) => {
    void changeRef.current([targetRule], nextDisabled);
  }, []);
  const onEditSource = useCallback(
    (entry: NonNullable<ReturnType<typeof sourceEntry>>, removing: boolean) => {
      setEditing({ change: entry, removing });
    },
    [],
  );
  const providerRefreshRef = useRef(providerRefresh);
  providerRefreshRef.current = providerRefresh;
  const onRefreshProvider = useCallback((name?: string) => {
    if (name) void providerRefreshRef.current.update([name]);
  }, []);
  const select = useCallback((rule: IndexedRule) => {
    setSelection((previous) => {
      const next = new Map(previous);
      const key = identity(rule);
      if (!next.delete(key)) next.set(key, rule);
      return next;
    });
  }, []);

  function scrollToTop() {
    scroll.current?.scrollTo({ top: 0, behavior: "instant" });
  }

  return (
    <BasePage
      full
      className="stream-page rules-page"
      title={t("rules.title")}
      subtitle={rules.data && t("rules.totalCount", { count: formatNumber(rows.length) })}
      links
    >
      <div className="rule-sheet card-surface">
        <Issue error={rules.error || providers.error || sources.error} />
        <RuleToolbar
          actionPending={action.isPending}
          canToggleAny={canToggleAny}
          choices={choices}
          dialog={dialog}
          editable={editable}
          extended={extended}
          filter={filter}
          flags={flags}
          isDisabled={isDisabled}
          isFetchingRules={rules.isFetching}
          matchValid={match.valid}
          mode={mode}
          onBulkChange={(targetRules, disabled) => void change(targetRules, disabled, true)}
          onChangeFilter={(value) => {
            setFilter(value);
            setSelection(new Map());
            scrollToTop();
          }}
          onChangeFlags={(options) => {
            setFlags(options);
            setSelection(new Map());
            scrollToTop();
          }}
          onRefresh={() => {
            void rules.refetch();
            void providers.refetch();
            void proxies.refetch();
            void active.refetch();
            if (backend.managed && active.data?.profile) void sources.refetch();
          }}
          onSelectAll={() => setSelection(new Map(editable.map((rule) => [identity(rule), rule])))}
          onToggleSelecting={() => {
            setSelecting(!selecting);
            setSelection(new Map());
          }}
          providersLoading={providers.isLoading}
          ruleProviders={ruleProviders}
          rulesLoading={rules.isLoading}
          selecting={selecting}
          selectionSize={selection.size}
          setDialog={setDialog}
        />
        <ScrollArea
          className="flex-1"
          viewportRef={scroll}
          viewportClassName="stream-list"
          viewportProps={{ onScroll: (event) => setScrolled(event.currentTarget.scrollTop > 100) }}
        >
          <div style={{ position: "relative", height: virtual.getTotalSize() }}>
            {virtual.getVirtualItems().map((slot) => {
              const rule = filtered[slot.index];
              if (!rule) return null;
              const source =
                !extended && sources.data?.profile === active.data?.profile
                  ? sourceEntry(sources.data, rule, rows.length)
                  : undefined;
              const provider =
                extended && rule.type === "RuleSet" && rule.payload
                  ? ruleProviders[rule.payload]
                  : undefined;

              return (
                <RuleVirtualRow
                  key={extended ? slot.key.toString() : slot.key}
                  actionPending={action.isPending}
                  backend={backend}
                  canOperate={canOp}
                  disabled={isDisabled(rule)}
                  extended={extended}
                  measureElement={virtual.measureElement}
                  mode={mode}
                  notice={notice}
                  onChangeRule={onChangeRule}
                  onEditSource={onEditSource}
                  onRefreshProvider={onRefreshProvider}
                  refreshingProvider={Boolean(
                    provider && rule.payload && providerRefresh.busy.has(rule.payload),
                  )}
                  togglingRule={togglingRules.has(identity(rule))}
                  onSelectRule={select}
                  prefs={prefs}
                  provider={provider}
                  proxies={proxies.data?.proxies ?? emptyProxies}
                  rowCount={rows.length}
                  rule={rule}
                  selected={selection.has(identity(rule))}
                  selecting={selecting}
                  slot={slot}
                  source={source}
                />
              );
            })}
          </div>
          {!rules.data && rules.isLoading ? (
            <RuleRowsSkeleton mode={mode} />
          ) : (
            !filtered.length &&
            !rules.error && (
              <Empty>
                {rules.fetchStatus === "paused"
                  ? t("rules.offline")
                  : filter
                    ? t("rules.noMatches")
                    : t("rules.empty")}
              </Empty>
            )
          )}
        </ScrollArea>
        {scrolled && (
          <IconBtn className="scroll-top-btn" label={t("rules.scrollTop")} onClick={scrollToTop}>
            <ArrowUp />
          </IconBtn>
        )}
      </div>
      {editing && (
        <RuleChangeDialog
          change={editing.change}
          removing={editing.removing}
          close={() => setEditing(null)}
        />
      )}
      {dialog === "tester" && (
        <PageLoader fallback={null}>
          <RuleTesterDialog rules={rows} close={() => setDialog(null)} />
        </PageLoader>
      )}
      {dialog === "options" && (
        <RuleOptions
          preferences={prefs}
          close={() => setDialog(null)}
          startBatch={
            canOp && rows.some((rule) => isDisabled(rule) !== undefined) && !extended
              ? () => {
                  setDialog(null);
                  setSelecting(true);
                  setSelection(new Map());
                }
              : undefined
          }
        />
      )}
    </BasePage>
  );
}
