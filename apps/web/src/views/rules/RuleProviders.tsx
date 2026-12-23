import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { RefreshCw, Search } from "lucide-react";
import { useState } from "react";
import { Tag } from "@/components/ui/Badge";
import { Button, IconBtn } from "@/components/ui/Button";
import {
  DialogBody,
  DialogFooter,
  DialogFrame,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { useDialogPull } from "@/lib/useDialogPull";
import "dayjs/locale/zh-cn";
import "dayjs/locale/en";
import { Empty } from "@/components/panel/Empty";
import { SearchInput } from "@/components/panel/FilterInput";
import { useI18n } from "@/i18n";
import { when } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import type { Provider } from "@/lib/queries/core";
import { useProviderRefresh } from "../proxies/useProviderRefresh";

dayjs.extend(relativeTime);
export const canRefresh = (provider?: Provider) =>
  !!provider?.vehicleType && provider.vehicleType.toLowerCase() !== "inline";
export default function RuleProviders({
  providers,
  close,
}: {
  providers: Record<string, Provider>;
  close: () => void;
}) {
  const { t, language } = useI18n();
  const { backend } = useApp();
  const { canOperate } = usePermissions();
  const canOp = canOperate(backend.id);
  const [filter, setFilter] = useState<string | null>(null),
    { busy, update } = useProviderRefresh("rule");
  const term = filter?.trim().toLowerCase() ?? "";
  const pull = useDialogPull(close);
  const matches = Object.entries(providers)
    .filter(
      ([name, item]) =>
        !term || [name, item.behavior, item.vehicleType].join(" ").toLowerCase().includes(term),
    )
    .sort(([left], [right]) => left.localeCompare(right));
  const available = matches
    .filter(([name, item]) => canRefresh(item) && !busy.has(name))
    .map(([name]) => name);
  return (
    <DialogFrame
      open
      onClose={close}
      contentRef={pull}
      aria-describedby={undefined}
      className="max-h-[min(88dvh,46rem)]"
    >
      <DialogHeader className="flex-row items-center gap-2 text-start">
        <DialogTitle className="min-w-0 flex-1">{t("rules.providersTitle")}</DialogTitle>
        <IconBtn
          label={t("rules.filterProviders")}
          aria-expanded={filter !== null}
          onClick={() => setFilter(filter === null ? "" : null)}
        >
          <Search />
        </IconBtn>
        {canOp && (
          <Button size="sm" disabled={!available.length} onClick={() => void update(available)}>
            {term ? t("rules.updateMatched") : t("rules.updateAll")}
          </Button>
        )}
      </DialogHeader>
      <DialogBody
        className="gap-0 py-1"
        viewportProps={{ role: "region", "aria-label": t("rules.providersList") }}
      >
        {filter !== null && (
          <SearchInput
            wrapperClassName="mb-3"
            autoFocus
            aria-label={t("rules.filterProviders")}
            placeholder={t("rules.filterProvidersPlaceholder")}
            value={filter}
            onChangeText={setFilter}
          />
        )}
        <ul className="grid content-start gap-2">
          {matches.map(([name, item]) => (
            <li
              key={name}
              data-rule-provider={name}
              className="surface-inset flex items-center gap-3 px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span
                    className="max-w-full truncate text-sm font-medium"
                    data-tooltip-content={name}
                  >
                    {name}
                  </span>
                  <Tag aria-label={t("rules.countLabel", { count: item.ruleCount ?? "—" })}>
                    {item.ruleCount ?? "—"}
                  </Tag>
                  <span
                    className="text-xs text-muted-foreground"
                    data-tooltip-content={when(item.updatedAt)}
                  >
                    {t("rules.updatedAt", {
                      time:
                        item.updatedAt && dayjs(item.updatedAt).isValid()
                          ? dayjs(item.updatedAt)
                              .locale(language === "en-US" ? "en" : "zh-cn")
                              .fromNow()
                          : "—",
                    })}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {[item.vehicleType, item.behavior].filter(Boolean).map((value) => (
                    <Tag key={String(value)}>{value}</Tag>
                  ))}
                </div>
              </div>
              {canOp && canRefresh(item) && (
                <IconBtn
                  label={t("rules.update")}
                  disabled={busy.has(name)}
                  aria-busy={busy.has(name)}
                  onClick={() => void update([name])}
                >
                  <RefreshCw className={busy.has(name) ? "motion-safe:animate-spin" : undefined} />
                </IconBtn>
              )}
            </li>
          ))}
        </ul>
        {!matches.length && <Empty>{t("rules.noMatchingProviders")}</Empty>}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={close}>
          {t("rules.close")}
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}
