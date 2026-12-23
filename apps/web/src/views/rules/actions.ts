import pLimit from "p-limit";
import { type Backend, qc } from "@/lib/api";
import { sourceQueryKey } from "@/lib/backend-sources";
import { core, invalidateExitIp, type Snapshot } from "@/lib/queries/core";
import { tr } from "../../i18n/messages.ts";
import { closeConnections } from "../connections/actions";
import {
  disabledState,
  type IndexedRule,
  identity,
  indexRules,
  matchKey,
  type Rule,
  resolveSelection,
  unambiguousMatches,
} from "./model";

export async function setRulesDisabled(
  backend: Backend,
  selection: IndexedRule[],
  disabled: boolean,
  disconnect: boolean,
  signal?: AbortSignal,
) {
  const queryKey = sourceQueryKey("core", backend, "rules");
  const read = async () =>
    indexRules((await core<{ rules: Rule[] }>(backend, "rules", {}, signal)).rules);
  let changed = false;
  let synced = false;
  try {
    const current = await read();
    const changes = resolveSelection(selection, current, backend.kind).filter(
      (rule) => disabledState(rule, backend.kind) !== disabled,
    );
    if (!changes.length) return;
    changed = true;
    const snapshot =
      disabled && disconnect ? await core<Snapshot>(backend, "connections", {}, signal) : undefined;
    if (snapshot && snapshot.connections !== null && !Array.isArray(snapshot.connections))
      throw Error(tr("rules.invalidSnapshot"));
    const indexed = changes.filter((rule) => !rule.uuid);
    const limit = pLimit(4);
    const writes = changes
      .filter((rule) => rule.uuid)
      .map((rule) => limit(() => core(backend, "toggleRule", { name: rule.uuid }, signal)));
    if (indexed.length)
      writes.push(
        core(
          backend,
          "disableRules",
          {
            body: Object.fromEntries(indexed.map((rule) => [rule.index, disabled])),
          },
          signal,
        ),
      );
    const replies = await Promise.allSettled(writes);
    const after = await read();
    const byKey = new Map(after.map((rule) => [identity(rule), rule]));
    const confirmed = changes.filter((rule) => {
      const found = byKey.get(identity(rule));
      return found && disabledState(found, backend.kind) === disabled;
    });
    qc.setQueriesData({ queryKey, exact: true }, { rules: after });
    synced = true;
    if (confirmed.length !== changes.length || replies.some((reply) => reply.status === "rejected"))
      throw Error(
        tr("rules.partialVerified", { confirmed: confirmed.length, total: changes.length }),
      );
    if (snapshot?.connections?.length) {
      const keys = unambiguousMatches(confirmed, after, backend.kind);
      const ids = snapshot.connections
        .filter((connection) => keys.has(matchKey(connection.rule ?? "", connection.rulePayload)))
        .map((connection) => connection.id);
      try {
        await closeConnections(backend, ids);
      } catch (error) {
        throw Error(
          tr("rules.disabledPartialDisconnect", {
            reason: error instanceof Error ? error.message : tr("rules.partialDisconnectFallback"),
          }),
        );
      }
    }
  } finally {
    if (!synced) await qc.invalidateQueries({ queryKey });
    if (changed) void invalidateExitIp(backend);
  }
}
