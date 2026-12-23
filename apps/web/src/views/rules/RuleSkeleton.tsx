import type { ComponentPropsWithRef, ReactNode } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { BasePage } from "@/components/layout/BasePage";
import { Tag } from "@/components/ui/Badge";
import { buttonVariants } from "@/components/ui/Button";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { useI18n } from "@/i18n";
import { qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import { useApp } from "@/lib/queries/context";
import type { Provider } from "@/lib/queries/core";
import { disabledState, type Rule } from "./model";
import "./rules.css";

export type RulePresentation = "list" | "details" | "cards";
export function rulePresentation(options: unknown, selecting = false): RulePresentation {
  const preferences = options as { cards?: boolean; details?: boolean } | undefined;
  return preferences?.cards ? "cards" : preferences?.details || selecting ? "details" : "list";
}
export const ruleRowHeight = (mode: RulePresentation) =>
  mode === "cards" ? 98 : mode === "details" ? 46 : 59;

export function RuleSearchTools({
  mode,
  children,
  loading,
}: {
  mode: RulePresentation;
  children: ReactNode;
  loading?: boolean;
}) {
  return (
    <div
      className="list-search rule-search"
      data-presentation={mode}
      aria-hidden={loading || undefined}
    >
      {children}
    </div>
  );
}

export function RuleLineContent({
  ordinal,
  criterion,
  type,
  policy,
  tools,
}: {
  ordinal: ReactNode;
  criterion: ReactNode;
  type: ReactNode;
  policy: ReactNode;
  tools: ReactNode;
}) {
  return (
    <>
      <span className="rule-ordinal">{ordinal}</span>
      <div className="rule-criterion">
        <span>{criterion}</span>
        <small>{type}</small>
      </div>
      <Tag
        className="rule-policy"
        tone={policy === "DIRECT" ? "success" : policy === "REJECT" ? "danger" : "primary"}
      >
        {policy}
      </Tag>
      <div className="rule-row-tools">{tools}</div>
    </>
  );
}

export function RuleDetailsRow({
  mode,
  ordinal,
  type,
  value,
  target,
  stat,
  actions,
  tips,
  style,
  ...props
}: ComponentPropsWithRef<"div"> & {
  mode: RulePresentation;
  ordinal: ReactNode;
  type: ReactNode;
  value: ReactNode;
  target: ReactNode;
  stat: ReactNode;
  actions: ReactNode;
  tips?: { value?: string; target?: string; stat?: string };
}) {
  return (
    <div
      {...props}
      className={`virtual-row rule-detail-row${mode === "cards" ? " rule-detail-card" : ""}`}
      style={{ height: "auto", minHeight: ruleRowHeight(mode), ...style }}
    >
      <span className="rule-number">{ordinal}</span>
      <span className="rule-type">{type}</span>
      <span className="rule-value" data-tooltip-content={tips?.value}>
        {value}
      </span>
      <span className="rule-target" data-tooltip-content={tips?.target}>
        {target}
      </span>
      <span className="rule-stat" data-tooltip-content={tips?.stat}>
        {stat}
      </span>
      <span className="rule-actions">{actions}</span>
    </div>
  );
}

export function RuleRowsSkeleton({ mode }: { mode: RulePresentation }) {
  const { t } = useI18n();
  const bar = (width: string) => <SkeletonBlock style={{ width }} />;
  return (
    <LoadingSkeleton
      kind={mode === "cards" ? "cards" : "list"}
      label={t("rules.loading")}
      className="rules-loading"
    >
      {["r1", "r2", "r3", "r4", "r5", "r6"].map((rowId, rowPos) =>
        mode === "list" ? (
          <div aria-hidden="true" className="virtual-row rule-line" key={rowId}>
            <RuleLineContent
              ordinal={bar("2ch")}
              criterion={bar(`min(94%, ${(rowPos % 3) * 4 + 12}ch)`)}
              type={bar("9ch")}
              policy={bar("min(80%, 8ch)")}
              tools={
                <span className="rule-copy-placeholder">
                  <SkeletonBlock shape="circle" />
                </span>
              }
            />
          </div>
        ) : (
          <RuleDetailsRow
            aria-hidden="true"
            key={rowId}
            mode={mode}
            ordinal={bar("2ch")}
            type={bar("9ch")}
            value={bar(`min(96%, ${(rowPos % 3) * 4 + 14}ch)`)}
            target={bar("9ch")}
            stat={bar("5ch")}
            actions={<SkeletonBlock shape="rect" className="rule-action-placeholder" />}
          />
        ),
      )}
    </LoadingSkeleton>
  );
}

export function RuleBulkActionShape() {
  const { t } = useI18n();
  return (
    <SkeletonBlock shape="rect" className={buttonVariants({ variant: "outline" })}>
      {t("rules.bulkActions")}
    </SkeletonBlock>
  );
}

export function RulesRouteSkeleton({ options }: { options?: unknown }) {
  const { t } = useI18n();
  const mode = rulePresentation(options);
  const { backend } = useApp();
  const providers = qc.getQueryData<{ providers: Record<string, Provider> }>(
    sourceQueryKey("core", backend, "ruleProviders"),
  );
  const rules = qc.getQueryData<{ rules: Rule[] }>(sourceQueryKey("core", backend, "rules"));
  const providerAction = !providers || Object.keys(providers.providers).length > 0;
  return (
    <BasePage full title={t("rules.title")} className="stream-page rules-page" links loading>
      <div className="rule-sheet card-surface">
        <RuleSearchTools mode={mode} loading>
          <span className="panel-filter min-w-0">
            <SkeletonBlock shape="rect" />
          </span>
          {(providerAction ? ["a1", "a2", "a3", "a4"] : ["a1", "a2", "a3"]).map((slot) => (
            <SkeletonBlock key={slot} className="rule-search-action" shape="rect" />
          ))}
          {mode !== "list" &&
            (!rules ||
              rules.rules.some((rule) => disabledState(rule, backend.kind) !== undefined)) && (
              <RuleBulkActionShape />
            )}
        </RuleSearchTools>
        <ScrollArea className="flex-1" viewportClassName="stream-list">
          <RuleRowsSkeleton mode={mode} />
        </ScrollArea>
      </div>
    </BasePage>
  );
}
