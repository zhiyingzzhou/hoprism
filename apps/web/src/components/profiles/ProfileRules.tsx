import { z } from "zod";
import { SequenceField } from "@/components/profiles/SequenceField";
import { Combobox } from "@/components/ui/Combobox";
import { Input } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { type TranslationKey, useI18n } from "@/i18n";
import { tr } from "@/i18n/messages";
import type { Models } from "@/lib/api";

const cidr = z.union([z.cidrv4(), z.cidrv6()]);
const positive = (value: string) => /^\d+$/.test(value) && Number(value) > 0;
const port = (value: string) => positive(value) && Number(value) <= 65535;
type RuleType = {
  name: Models["NativeRuleKind"];
  readonly title: string;
  readonly example?: string;
  noResolve?: boolean;
  valid?: (value: string) => boolean;
};
const rule = (
  name: RuleType["name"],
  titleKey: TranslationKey,
  example?: string | { key: TranslationKey },
  valid?: RuleType["valid"],
  noResolve = false,
): RuleType => ({
  name,
  get title() {
    return `${tr(titleKey)} (${name})`;
  },
  get example() {
    return typeof example === "object" ? tr(example.key) : example;
  },
  valid,
  noResolve,
});
const address = (value: string) => cidr.safeParse(value).success;
const ruleTypes = [
  rule("DOMAIN", "ui.rules.domain", "example.com"),
  rule("DOMAIN-SUFFIX", "ui.rules.domainSuffix", "example.com"),
  rule("DOMAIN-KEYWORD", "ui.rules.domainKeyword", "example"),
  rule("DOMAIN-REGEX", "ui.rules.domainRegex", "example.*"),
  rule("GEOSITE", "ui.rules.geosite", "youtube"),
  rule("GEOIP", "ui.rules.geoip", "CN", undefined, true),
  rule("SRC-GEOIP", "ui.rules.srcGeoip", "CN"),
  rule("IP-ASN", "ui.rules.ipAsn", "13335", positive, true),
  rule("SRC-IP-ASN", "ui.rules.srcIpAsn", "9808", positive),
  rule("IP-CIDR", "ui.rules.ipCidr", "127.0.0.0/8", address, true),
  rule("IP-CIDR6", "ui.rules.ipCidr6", "2620:0:2d0:200::7/32", address, true),
  rule("SRC-IP-CIDR", "ui.rules.srcIpCidr", "192.168.1.201/32", address),
  rule("IP-SUFFIX", "ui.rules.ipSuffix", "8.8.8.8/24", address, true),
  rule("SRC-IP-SUFFIX", "ui.rules.srcIpSuffix", "192.168.1.201/8", address),
  rule("SRC-PORT", "ui.rules.srcPort", "7777", port),
  rule("DST-PORT", "ui.rules.dstPort", "80", port),
  rule("IN-PORT", "ui.rules.inPort", "7897", port),
  rule("DSCP", "ui.rules.dscp", "4"),
  rule("PROCESS-NAME", "ui.rules.processName", "curl"),
  rule("PROCESS-PATH", "ui.rules.processPath", "/usr/bin/wget"),
  rule("PROCESS-NAME-REGEX", "ui.rules.processNameRegex", ".*telegram.*"),
  rule("PROCESS-PATH-REGEX", "ui.rules.processPathRegex", ".*bin/wget"),
  rule("NETWORK", "ui.rules.network", "udp", (value) => ["tcp", "udp"].includes(value)),
  rule("UID", "ui.rules.uid", "1001", positive),
  rule("IN-TYPE", "ui.rules.inType", "SOCKS/HTTP"),
  rule("IN-USER", "ui.rules.inUser", "mihomo"),
  rule("IN-NAME", "ui.rules.inName", "ss"),
  rule("SUB-RULE", "ui.rules.subRule", "(NETWORK,tcp)"),
  rule("RULE-SET", "ui.rules.ruleSet", { key: "ui.rules.ruleSetExample" }, undefined, true),
  rule("AND", "ui.rules.and", "((DOMAIN,baidu.com),(NETWORK,UDP))"),
  rule("OR", "ui.rules.or", "((NETWORK,UDP),(DOMAIN,baidu.com))"),
  rule("NOT", "ui.rules.not", "((DOMAIN,baidu.com))"),
  rule("MATCH", "ui.rules.match"),
];
export const policyLabels: Record<string, string> = {
  get DIRECT() {
    return tr("ui.rules.policyDirect");
  },
  get REJECT() {
    return tr("ui.rules.policyReject");
  },
  get "REJECT-DROP"() {
    return tr("ui.rules.policyRejectDrop");
  },
  get PASS() {
    return tr("ui.rules.policyPass");
  },
};
type RuleDraft = {
  type: RuleType;
  condition: string;
  policy: string;
  noResolve: boolean;
};
const defaultRuleType: RuleType = ruleTypes[0] ?? {
  name: "DOMAIN-SUFFIX",
  get title() {
    return tr("ui.rules.domainSuffixFallback");
  },
  example: "example.com",
  valid: (value) => value.length > 0,
};
export const firstRule: RuleDraft = {
  type: defaultRuleType,
  condition: "",
  policy: "DIRECT",
  noResolve: false,
};
export function ruleText({ type, condition, policy, noResolve }: RuleDraft) {
  const content = condition.trim();
  if (type.example && !content) throw Error(tr("ui.rules.missingCondition"));
  if (type.valid && !type.valid(content))
    throw Error(tr("ui.rules.invalidRule", { name: type.name, example: type.example ?? "" }));
  if (!policy)
    throw Error(
      type.name === "SUB-RULE" ? tr("ui.rules.selectSubRule") : tr("ui.rules.selectPolicy"),
    );
  return [
    type.name,
    ...(type.example ? [content] : []),
    policy,
    ...(type.noResolve && noResolve ? ["no-resolve"] : []),
  ].join(",");
}

export function RuleFields({
  draft,
  change,
  hints,
}: {
  draft: RuleDraft;
  change: (next: RuleDraft) => void;
  hints: Models["RuleHints"];
}) {
  const { t } = useI18n();
  const { type, condition, policy, noResolve } = draft;
  const sub = type.name === "SUB-RULE";
  const ruleMap = new Map(ruleTypes.map((item) => [item.name, item]));
  return (
    <>
      <SequenceField label={t("ui.rules.typeLabel")}>
        {(id) => (
          <Combobox
            id={id}
            options={ruleTypes.map((item) => item.name)}
            value={type.name}
            getLabel={(name) => ruleMap.get(name as RuleType["name"])?.title ?? name}
            onChange={(name) => {
              const next = ruleMap.get(name as RuleType["name"]) ?? defaultRuleType;
              change({
                ...firstRule,
                type: next,
                policy: next.name === "SUB-RULE" ? (hints.subRules[0] ?? "") : "DIRECT",
              });
            }}
          />
        )}
      </SequenceField>
      {type.name === "RULE-SET" ? (
        <SequenceField label={t("ui.rules.contentLabel")}>
          {(id) => (
            <Combobox
              id={id}
              clearable
              value={condition}
              options={hints.ruleSets}
              emptyText={t("ui.rules.noRuleSets")}
              placeholder={t("ui.rules.selectRuleSet")}
              onChange={(next) => change({ ...draft, condition: next })}
            />
          )}
        </SequenceField>
      ) : (
        type.example && (
          <SequenceField label={t("ui.rules.contentLabel")}>
            {(id) => (
              <Input
                id={id}
                placeholder={type.example}
                value={condition}
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="off"
                onChange={(event) => change({ ...draft, condition: event.target.value })}
              />
            )}
          </SequenceField>
        )
      )}
      <SequenceField label={sub ? t("ui.rules.targetSubRule") : t("ui.rules.proxyPolicy")}>
        {(id) => (
          <Combobox
            id={id}
            clearable
            options={
              sub ? hints.subRules : [...new Set([...Object.keys(policyLabels), ...hints.groups])]
            }
            value={policy}
            emptyText={sub ? t("ui.rules.noSubRules") : t("ui.rules.noMatchingGroups")}
            getLabel={(name) => (sub ? name : (policyLabels[name] ?? name))}
            onChange={(next) => change({ ...draft, policy: next })}
          />
        )}
      </SequenceField>
      {type.noResolve && (
        <SequenceField label={t("ui.rules.noResolve")}>
          {(id) => (
            <Switch
              id={id}
              checked={noResolve}
              onCheckedChange={(checked) => change({ ...draft, noResolve: checked })}
            />
          )}
        </SequenceField>
      )}
    </>
  );
}
