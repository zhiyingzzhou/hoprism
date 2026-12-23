import { Filter, RefreshCw, SearchCheck, Settings2 } from "lucide-react";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { FieldError } from "@/components/panel/Field";
import { FilterInput } from "@/components/panel/FilterInput";
import { Button, IconBtn } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import type { Provider } from "@/lib/queries/core";
import type { SearchOptions } from "../proxies/search";
import { type IndexedRule, identity } from "./model";
import RuleProviders from "./RuleProviders";
import { RuleBulkActionShape, type RulePresentation, RuleSearchTools } from "./RuleSkeleton";

export type RuleDialogKind = "providers" | "options" | "tester" | null;

const ruleAction = "rule-search-action [&_svg]:size-4.5";

export function RuleToolbar({
  actionPending,
  canToggleAny,
  choices,
  dialog,
  editable,
  extended,
  filter,
  flags,
  isDisabled,
  isFetchingRules,
  matchValid,
  mode,
  onBulkChange,
  onChangeFilter,
  onChangeFlags,
  onRefresh,
  onSelectAll,
  onToggleSelecting,
  providersLoading,
  ruleProviders,
  rulesLoading,
  selecting,
  selectionSize,
  setDialog,
}: {
  actionPending: boolean;
  canToggleAny: boolean;
  choices: IndexedRule[];
  dialog: RuleDialogKind;
  editable: IndexedRule[];
  extended: boolean;
  filter: string;
  flags: SearchOptions;
  isDisabled: (rule: IndexedRule) => boolean | undefined;
  isFetchingRules: boolean;
  matchValid: boolean;
  mode: RulePresentation;
  onBulkChange: (rules: IndexedRule[], disabled: boolean) => void;
  onChangeFilter: (value: string) => void;
  onChangeFlags: (options: SearchOptions) => void;
  onRefresh: () => void;
  onSelectAll: () => void;
  onToggleSelecting: () => void;
  providersLoading: boolean;
  ruleProviders: Record<string, Provider>;
  rulesLoading: boolean;
  selecting: boolean;
  selectionSize: number;
  setDialog: (next: RuleDialogKind) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <RuleSearchTools mode={mode}>
        <FilterInput
          leadingIcon
          label={t("rules.filterLabel")}
          placeholder={t("rules.filterPlaceholder")}
          clearLabel={t("rules.clearFilter")}
          text={filter}
          changeText={onChangeFilter}
          options={flags}
          setOptions={onChangeFlags}
          valid={matchValid}
        />
        {providersLoading ? (
          <SkeletonBlock shape="circle" className="rule-search-action" />
        ) : (
          Object.keys(ruleProviders).length > 0 && (
            <>
              <IconBtn
                size="toolbar"
                className={ruleAction}
                label={t("rules.providersTitle")}
                onClick={() => setDialog("providers")}
              >
                <Filter />
              </IconBtn>
              {dialog === "providers" && (
                <RuleProviders providers={ruleProviders} close={() => setDialog(null)} />
              )}
            </>
          )
        )}
        <IconBtn
          size="toolbar"
          className={ruleAction}
          label={t("rules.testerLabel")}
          onClick={() => setDialog("tester")}
        >
          <SearchCheck />
        </IconBtn>
        <IconBtn
          size="toolbar"
          className={ruleAction}
          label={t("rules.optionsTitle")}
          onClick={() => setDialog("options")}
        >
          <Settings2 />
        </IconBtn>
        <IconBtn
          size="toolbar"
          className={ruleAction}
          label={t("rules.refresh")}
          disabled={isFetchingRules}
          onClick={onRefresh}
        >
          <RefreshCw />
        </IconBtn>
        {!matchValid && <FieldError>{t("rules.invalidRegex")}</FieldError>}
        {extended &&
          (rulesLoading ? (
            <RuleBulkActionShape />
          ) : (
            canToggleAny && (
              <Button variant="outline" aria-pressed={selecting} onClick={onToggleSelecting}>
                {selecting ? t("rules.exitSelect") : t("rules.bulkActions")}
              </Button>
            )
          ))}
      </RuleSearchTools>
      {selecting && (
        <div className="tools rules-bulk-tools">
          <Button
            size="sm"
            variant="outline"
            disabled={!editable.length || actionPending}
            onClick={onSelectAll}
          >
            {t("rules.selectAllMatched")}
          </Button>
          <small>{t("rules.selectedCount", { count: selectionSize })}</small>
          <Button
            size="sm"
            variant="outline"
            disabled={actionPending || !choices.some((rule) => isDisabled(rule) === false)}
            onClick={() => onBulkChange(choices, true)}
          >
            {t("rules.disableSelected")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={actionPending || !choices.some((rule) => isDisabled(rule) === true)}
            onClick={() => onBulkChange(choices, false)}
          >
            {t("rules.enableSelected")}
          </Button>
        </div>
      )}
    </>
  );
}

export { identity };
