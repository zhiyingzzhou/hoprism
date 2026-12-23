import type { ChangeEvent } from "react";
import { policyLabels } from "@/components/profiles/ProfileRules";
import { SequenceField } from "@/components/profiles/SequenceField";
import { Combobox, MultiCombobox } from "@/components/ui/Combobox";
import { Input, InputUnit } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { useI18n } from "@/i18n";

export const initialGroup: Record<string, unknown> = {
  type: "select",
  name: "",
  interval: 300,
  timeout: 5000,
  "max-failed-times": 5,
  lazy: true,
};
const strategyKeys = {
  select: "ui.groupFields.strategySelect",
  "url-test": "ui.groupFields.strategyUrlTest",
  fallback: "ui.groupFields.strategyFallback",
  "load-balance": "ui.groupFields.strategyLoadBalance",
} as const;
const protocolTypes =
  "Direct Reject RejectDrop Compatible Pass Dns Shadowsocks ShadowsocksR Snell Socks5 Http Vmess Vless Trojan Hysteria Hysteria2 WireGuard Tuic Mieru Masque AnyTLS Sudoku Relay Selector Fallback URLTest LoadBalance Ssh".split(
    " ",
  );
const fields = [
  ["name", "ui.groupFields.name"],
  ["icon", "ui.groupFields.icon"],
  ["proxies", "ui.groupFields.proxies"],
  ["use", "ui.groupFields.use"],
  ["url", "ui.groupFields.url"],
  ["expected-status", "ui.groupFields.expectedStatus"],
  ["interval", "ui.groupFields.interval", "ui.groupFields.unitSeconds"],
  ["timeout", "ui.groupFields.timeout", "ui.groupFields.unitMs"],
  ["max-failed-times", "ui.groupFields.maxFailedTimes", "ui.groupFields.unitTimes"],
  ["interface-name", "ui.groupFields.interfaceName"],
  ["routing-mark", "ui.groupFields.routingMark", null],
  ["filter", "ui.groupFields.filter"],
  ["exclude-filter", "ui.groupFields.excludeFilter"],
  ["exclude-type", "ui.groupFields.excludeType"],
] as const;
const switches = {
  "include-all": "ui.groupFields.includeAll",
  "include-all-proxies": "ui.groupFields.includeAllProxies",
  "include-all-providers": "ui.groupFields.includeAllProviders",
  lazy: "ui.groupFields.lazy",
  "disable-udp": "ui.groupFields.disableUdp",
  hidden: "ui.groupFields.hidden",
} as const;

export function GroupFields({
  group,
  change,
  policies,
  providers,
}: {
  group: Record<string, unknown>;
  change: (next: Record<string, unknown>) => void;
  policies: string[];
  providers: string[];
}) {
  const { t } = useI18n();
  const set = (key: string, value: unknown) => change({ ...group, [key]: value });
  return (
    <>
      <SequenceField label={t("ui.groupFields.type")}>
        {(id) => (
          <Combobox
            id={id}
            options={Object.keys(strategyKeys)}
            value={String(group.type ?? "select")}
            getLabel={(name) =>
              name in strategyKeys ? t(strategyKeys[name as keyof typeof strategyKeys]) : name
            }
            onChange={(type) => set("type", type)}
          />
        )}
      </SequenceField>
      {fields.map(([key, labelKey, unitKey]) => {
        const label = t(labelKey);
        const unit = unitKey ? t(unitKey) : unitKey === null ? "" : undefined;
        if (key === "use" || key === "proxies" || key === "exclude-type") {
          const excluded = key === "exclude-type";
          const selected = excluded
            ? String(group[key] ?? "")
                .split("|")
                .filter(Boolean)
            : ((group[key] as string[] | undefined) ?? []);
          return (
            <SequenceField key={key} label={label}>
              {(id) => (
                <MultiCombobox
                  id={id}
                  options={excluded ? protocolTypes : key === "use" ? providers : policies}
                  value={selected}
                  emptyText={t("ui.common.noOptions")}
                  getLabel={(name) => (key === "proxies" ? (policyLabels[name] ?? name) : name)}
                  onChange={(values) => set(key, excluded ? values.join("|") : values)}
                />
              )}
            </SequenceField>
          );
        }
        return (
          <SequenceField key={key} label={label}>
            {(id) => {
              const inputProps = {
                id,
                autoComplete: "off",
                required: key === "name",
                placeholder:
                  key === "url"
                    ? "http://cp.cloudflare.com/generate_204"
                    : key === "expected-status"
                      ? "*"
                      : undefined,
                type: unit !== undefined ? "number" : "text",
                min: unit !== undefined ? 0 : undefined,
                step: unit !== undefined ? 1 : undefined,
                value: group[key] === undefined || group[key] === null ? "" : String(group[key]),
                onChange: (event: ChangeEvent<HTMLInputElement>) =>
                  set(
                    key,
                    event.target.value === ""
                      ? undefined
                      : unit === undefined
                        ? event.target.value
                        : Number(event.target.value),
                  ),
              };
              return unit ? <InputUnit unit={unit} {...inputProps} /> : <Input {...inputProps} />;
            }}
          </SequenceField>
        );
      })}
      {Object.entries(switches).map(([key, labelKey]) => (
        <SequenceField key={key} label={t(labelKey)}>
          {(id) => (
            <Switch
              id={id}
              checked={group[key] === true}
              onCheckedChange={(checked) => set(key, checked)}
            />
          )}
        </SequenceField>
      ))}
    </>
  );
}
