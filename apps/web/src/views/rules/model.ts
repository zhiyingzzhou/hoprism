import type { components } from "@hoprism/contract";
import { tr } from "../../i18n/messages.ts";

export type Rule = components["schemas"]["Rule"];
export type IndexedRule = Rule & { index: number; searchLower?: string; payloadLower?: string };
export const indexRules = (rules: Rule[]): IndexedRule[] =>
  rules.map((rule, index) => {
    const payload = rule.payload ?? "";
    const payloadLower = payload.toLowerCase();
    return {
      ...rule,
      index: rule.index ?? index,
      payloadLower,
      searchLower: `${rule.type} ${payload} ${rule.proxy}`.toLowerCase(),
    };
  });
export function disabledState(rule: Rule, kind: string) {
  if (kind === "refind") return rule.uuid ? (rule.disabled ?? false) : undefined;
  return rule.extra?.disabled ?? rule.disabled;
}
export const matchKey = (type: string, payload?: string) => `${type}\0${payload ?? ""}`;
export const identity = (rule: IndexedRule) =>
  `${rule.uuid ?? rule.index}\0${rule.type}\0${rule.payload ?? ""}\0${rule.proxy}`;

export function resolveSelection(wanted: IndexedRule[], current: IndexedRule[], kind: string) {
  const available = new Map(current.map((rule) => [identity(rule), rule]));
  return wanted.map((rule) => {
    const found = available.get(identity(rule));
    if (!found || disabledState(found, kind) === undefined) throw Error(tr("rules.staleSelection"));
    return found;
  });
}

export function unambiguousMatches(changed: IndexedRule[], all: IndexedRule[], kind: string) {
  const key = (rule: IndexedRule) =>
    kind === "refind"
      ? matchKey(`${rule.payload ?? ""} => ${rule.proxy}`)
      : matchKey(rule.type, rule.payload);
  const selected = new Set(changed.map(identity));
  const keys = new Set(changed.map(key));
  for (const rule of all) if (!selected.has(identity(rule))) keys.delete(key(rule));
  return keys;
}
