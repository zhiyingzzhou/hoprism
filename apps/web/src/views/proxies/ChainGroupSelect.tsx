import { useId } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/Select";
import { useI18n } from "@/i18n";
import type { ProxyNode } from "@/lib/queries/core";

export function ChainGroupSelect({
  groups,
  proxies,
  value,
  onValueChange,
  disabled,
}: {
  groups: string[];
  proxies: Record<string, ProxyNode>;
  value: string;
  onValueChange: (group: string) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const valueId = useId();
  return (
    <Select value={value} onValueChange={onValueChange} disabled={disabled || groups.length === 0}>
      <SelectTrigger
        size="sm"
        shape="pill"
        surface="muted"
        className="chain-group-select text-xs"
        aria-label={t("chain.selectRule")}
        aria-describedby={value ? valueId : undefined}
      >
        <SelectValue id={valueId} placeholder={t("chain.selectRule")}>
          {value || undefined}
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        position="popper"
        align="end"
        collisionPadding={8}
        className="chain-group-options"
      >
        {value && (
          <>
            <SelectItem value="">{t("chain.clearSelection")}</SelectItem>
            <SelectSeparator />
          </>
        )}
        {groups.map((name) => {
          const proxy = proxies[name];
          const detail = [
            proxy?.type,
            proxy?.all && t("chain.nodeCount", { count: proxy.all.length }),
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <SelectItem
              key={name}
              value={name}
              textValue={name}
              aria-description={detail || undefined}
            >
              <span className="grid min-w-0">
                <span className="font-medium">
                  <span className="sr-only">{t("chain.groupPrefix")} </span>
                  {name}
                </span>
                {detail && (
                  <span aria-hidden="true" className="text-xs text-muted-foreground">
                    {detail}
                  </span>
                )}
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
