import type { components } from "@hoprism/contract";
import { tr } from "../../i18n/messages.ts";

export type Rule = components["schemas"]["Rule"];
export type IndexedRule = Rule & { index: number };
export const indexRules = (rules: Rule[]): IndexedRule[] =>
  rules.map((rule, index) => ({ ...rule, index: rule.index ?? index }));
export function disabledState(rule: Rule, kind: string) {
  if (kind === "refind") return rule.uuid ? (rule.disabled ?? false) : undefined;
  return rule.extra?.disabled ?? rule.disabled;
}
export const matchKey = (type: string, payload?: string) => JSON.stringify([type, payload ?? ""]);
export const identity = (rule: IndexedRule) =>
  JSON.stringify([rule.uuid ?? rule.index, rule.type, rule.payload ?? "", rule.proxy]);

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
