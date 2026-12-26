import pLimit from "p-limit";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Backend, type Models, qc } from "@/lib/api";
import { sourceHeaders, sourceQueryKey } from "@/lib/backend-sources";
import {
  historyLatency,
  type Latency,
  latencyFailure,
  latestLatency,
  testingLatency,
} from "@/lib/delay";
import { core, type Provider, type ProxyNode } from "@/lib/queries/core";
import { tr } from "../../i18n/messages.ts";
import { delayTarget, presetNodes, providerIndex, resolveMember } from "./members";

type Source = { group?: string; provider?: string; url?: string };
export function useProbeSettings(settings: Models["Preferences"], scope: string) {
  const groups = useMemo<Record<string, string>>(
    () =>
      Object.assign(
        Object.create(null),
        settings.groupTestUrls,
        (settings.groupTestUrlsByScope as Record<string, Record<string, string>> | undefined)?.[
          scope
        ],
      ),
    [settings.groupTestUrls, settings.groupTestUrlsByScope, scope],
  );
  return {
    groups,
    url: String(settings.testUrl || "http://cp.cloudflare.com/generate_204"),
    timeout: String(Number(settings.testTimeout) || 10000),
  };
}
type Options = {
  backend: Backend;
  scope: string;
  url: string;
  timeout: string;
  groups: Record<string, string>;
  nodes: Record<string, ProxyNode>;
  providers: Record<string, Provider>;
};
function lastProbe(node: ProxyNode | undefined, target: string) {
  return (node?.extra ? node.extra[target]?.history : node?.history)?.at(-1);
}
function trimResults(next: Record<string, Latency>) {
  const keys = Object.keys(next);
  if (keys.length > 10000) {
    for (const oldest of keys.slice(0, keys.length - 10000)) delete next[oldest];
  }
  return next;
}
function trimProbeTokens(tokens: Map<string, number>) {
  while (tokens.size > 10000) {
    const first = tokens.keys().next();
    if (first.done) break;
    tokens.delete(first.value);
  }
}
export function useLatency({ backend, scope, url, timeout, groups, nodes, providers }: Options) {
  const [results, setResults] = useState<Record<string, Latency>>({}),
    [progress, setProgress] = useState(""),
    [groupRevisions, setGroupRevisions] = useState<Record<string, number>>({}),
    [testingGroups, setTestingGroups] = useState<Record<string, number>>({});
  const lifetime = useRef<AbortController | null>(null);
  function getLifetime() {
    if (!lifetime.current) lifetime.current = new AbortController();
    return lifetime.current;
  }
  const progressOwner = useRef<symbol | null>(null);
  const inFlightNodes = useRef(new Set<string>());
  const probeTokens = useRef(new Map<string, number>());
  const nextToken = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: changing backend scope invalidates every in-flight probe.
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    inFlightNodes.current.clear();
    probeTokens.current.clear();
    setResults({});
    setProgress("");
    setGroupRevisions({});
    setTestingGroups({});
    return () => controller.abort();
  }, [scope]);
  function record(signal: AbortSignal, batch: Record<string, Latency>) {
    if (signal.aborted) return;
    const checkedAt = Date.now();
    setResults((previous) => {
      const next = { ...previous };
      for (const [id, value] of Object.entries(batch)) next[id] = { ...value, checkedAt };
      return trimResults(next);
    });
  }
  const address = useCallback(
    ({ group, provider, url: override }: Source) =>
      override ??
      ((group && (groups[group]?.trim() || nodes[group]?.testUrl)) ||
        (provider && providers[provider]?.testUrl) ||
        url),
    [groups, nodes, providers, url],
  );
  const index = useMemo(() => providerIndex(providers), [providers]);
  const member = useCallback((name: string) => resolveMember(name, nodes, index), [nodes, index]);
  const testable = useCallback(
    (name: string) =>
      (backend.kind === "honk" || !presetNodes.has(name)) &&
      !!delayTarget(backend.kind, name, nodes),
    [backend.kind, nodes],
  );
  const key = useCallback(
    (name: string, source: Source, target = address(source)) => {
      const provider =
        source.provider ?? (nodes[name] ? nodes[name]["provider-name"] : member(name).provider);
      return `${scope}\0${provider ?? ""}\0${name}\0${target}`;
    },
    [nodes, member, address, scope],
  );
  const delay = useCallback(
    (name: string, source: Source = {}, node = member(name).node): Latency => {
      const target = address(source);
      let sample = lastProbe(node, target);
      // The existing proxy poll can be newer than the provider dialog's snapshot.
      if (source.provider && nodes[name]?.["provider-name"] === source.provider) {
        const live = lastProbe(nodes[name], target);
        if (live && (!sample || Date.parse(live.time) > (Date.parse(sample.time) || 0)))
          sample = live;
      }
      const result = latestLatency(results[key(name, source, target)], sample, backend.kind);
      return "message" in result ? { ...result, target } : result;
    },
    [key, results, address, member, nodes, backend.kind],
  );
  const groupRevision = useCallback((name: string) => groupRevisions[name] ?? 0, [groupRevisions]);
  const isGroupTesting = useCallback(
    (name: string) => (testingGroups[name] ?? 0) > 0,
    [testingGroups],
  );
  async function readDelay(name: string, source: Source, signal: AbortSignal) {
    signal.throwIfAborted();
    const resolved = member(name);
    if (!source.provider && resolved.ambiguous) throw Error(tr("proxyView.latencyAmbiguousNode"));
    const provider = source.provider ?? resolved.provider;
    const target = delayTarget(backend.kind, name, nodes);
    if (!target) throw Error(tr("proxyView.latencyUnsupportedNode"));
    const response = await core<{ delay: number }>(
      backend,
      provider ? "providerDelay" : "delay",
      {
        name: provider ?? target,
        member: provider ? name : undefined,
        query: { url: address(source), timeout },
      },
      signal,
    );
    const measured = historyLatency(response?.delay, backend.kind);
    if (measured.state !== "measured") throw Error(tr("proxyView.latencyInvalidResponse"));
    return measured;
  }
  async function testNode(name: string, source: Source = {}) {
    const id = key(name, source);
    if (inFlightNodes.current.has(id)) return;
    const { signal } = getLifetime();
    inFlightNodes.current.add(id);
    const token = ++nextToken.current;
    probeTokens.current.set(id, token);
    const previousReading = delay(name, source);
    if (!signal.aborted) {
      setResults((previous) => {
        if (probeTokens.current.get(id) !== token) return previous;
        return trimResults({ ...previous, [id]: testingLatency(previousReading) });
      });
    }
    try {
      const measured = await readDelay(name, source, signal);
      if (!signal.aborted && probeTokens.current.get(id) === token) {
        record(signal, { [id]: measured });
      }
    } catch (error) {
      if (signal.aborted) return;
      if (probeTokens.current.get(id) === token) {
        record(signal, { [id]: latencyFailure(error) });
      }
      throw error;
    } finally {
      inFlightNodes.current.delete(id);
    }
  }
  async function testGroup(name: string, mode: string, override?: string, caller?: AbortSignal) {
    const view = getLifetime().signal;
    const signal = caller ? AbortSignal.any([view, caller]) : view;
    const batchId = Symbol(name);
    const pendingEntries = new Map<
      string,
      { entry: Latency; hadPrior: boolean; prior?: Latency }
    >();
    const memberTokens = new Map<string, number>();
    let markedTesting = false,
      changed = false;
    signal.throwIfAborted();
    function commitGroupBatch(batch: Record<string, Latency>, final: boolean) {
      if (signal.aborted) return;
      const filtered: Record<string, Latency> = {};
      for (const [id, entry] of Object.entries(batch)) {
        if (probeTokens.current.get(id) === memberTokens.get(id)) filtered[id] = entry;
      }
      if (Object.keys(filtered).length) {
        changed = true;
        record(signal, filtered);
      }
      if (final && changed) {
        setGroupRevisions((previous) => ({ ...previous, [name]: (previous[name] ?? 0) + 1 }));
      }
    }
    try {
      const source: Source = { group: name, url: override },
        query = { url: address(source), timeout };
      const members = [...new Set(nodes[name]?.all ?? [])].filter(
          (item) => testable(item) && member(item).node,
        ),
        limit = pLimit(4);
      if (!members.length) throw Error(tr("proxyView.latencyEmptyGroup"));
      markedTesting = true;
      setTestingGroups((previous) => ({ ...previous, [name]: (previous[name] ?? 0) + 1 }));
      const fallbacks = new Map<string, Latency>();
      for (const item of members) {
        const id = key(item, source);
        const token = ++nextToken.current;
        probeTokens.current.set(id, token);
        memberTokens.set(id, token);
        fallbacks.set(id, delay(item, source));
      }
      if (!signal.aborted) {
        trimProbeTokens(probeTokens.current);
        setResults((previous) => {
          const next = { ...previous };
          for (const [id, fallback] of fallbacks) {
            if (probeTokens.current.get(id) !== memberTokens.get(id)) continue;
            const hadPrior = Object.hasOwn(previous, id);
            const prior = previous[id];
            const entry = testingLatency(fallback);
            pendingEntries.set(id, { entry, hadPrior, prior });
            next[id] = entry;
          }
          return trimResults(next);
        });
      }
      const updates: Record<string, Latency> = {};
      let pendingDelta: Record<string, Latency> = {};
      let completed = 0,
        lastUpdate = 0;
      if (mode === "core" && !(backend.kind === "honk" && name === "GLOBAL")) {
        try {
          const measured = await core<Record<string, number>>(
            backend,
            "groupDelay",
            { name, query },
            signal,
          );
          for (const item of members)
            updates[key(item, source)] =
              measured && Object.hasOwn(measured, item)
                ? historyLatency(measured[item], backend.kind)
                : { state: "error", message: tr("proxyView.latencyMissingResult") };
        } catch (error) {
          if (signal.aborted) return;
          for (const item of members) updates[key(item, source)] = latencyFailure(error);
          throw error;
        } finally {
          commitGroupBatch(updates, true);
          if (!signal.aborted)
            await qc.invalidateQueries({ queryKey: sourceQueryKey("core", backend, "proxies") });
        }
      } else {
        const targets: { key: string; name: string; provider?: string }[] = [];
        const fallbackMembers: string[] = [];
        const targetKeys = new Set<string>();
        const targetUrl = address(source);
        const timeoutMs = Math.max(1, Math.min(60000, Math.round(Number(timeout) || 10000)));
        for (const item of members) {
          const resolved = member(item);
          const provider = source.provider ?? resolved.provider;
          const targetName = provider ? item : delayTarget(backend.kind, item, nodes);
          if ((!source.provider && resolved.ambiguous) || !targetName) {
            fallbackMembers.push(item);
            continue;
          }
          const id = key(item, source);
          if (!targetKeys.has(id)) {
            targetKeys.add(id);
            targets.push(
              provider ? { key: id, name: item, provider } : { key: id, name: targetName },
            );
          }
        }

        const runFallback = async (list: string[]) => {
          await Promise.all(
            list.map((item) =>
              limit(async () => {
                const id = key(item, source);
                try {
                  const value = await readDelay(item, source, signal);
                  updates[id] = value;
                  pendingDelta[id] = value;
                } catch (error) {
                  const failure = latencyFailure(error);
                  updates[id] = failure;
                  pendingDelta[id] = failure;
                } finally {
                  completed++;
                  const now = performance.now();
                  if (!signal.aborted && (completed === members.length || now - lastUpdate > 150)) {
                    lastUpdate = now;
                    progressOwner.current = batchId;
                    setProgress(`${name}: ${completed}/${members.length}`);
                    const batch = pendingDelta;
                    pendingDelta = {};
                    commitGroupBatch(batch, false);
                  }
                }
              }),
            ),
          );
        };

        let streamed = false,
          interrupted = false;
        if (targets.length > 0 && typeof fetch === "function") {
          try {
            const headers: Record<string, string> = {
              "Content-Type": "application/json",
              Accept: "application/x-ndjson, application/json",
              ...(sourceHeaders(backend) as Record<string, string> | undefined),
            };
            const response = await fetch(`/api/backends/${encodeURIComponent(backend.id)}/delays`, {
              method: "POST",
              headers,
              credentials: "same-origin",
              body: JSON.stringify({ url: targetUrl, timeout: timeoutMs, targets }),
              signal,
            });
            if (response.ok && response.body) {
              streamed = true;
              const reader = response.body.getReader();
              const decoder = new TextDecoder();
              let buf = "";
              const consumeLine = (line: string) => {
                const trimmed = line.trim();
                if (!trimmed) return;
                const chunk = JSON.parse(trimmed) as {
                  results?: Record<string, { delay?: number; error?: string; timeout?: boolean }>;
                };
                if (!chunk.results) return;
                for (const [id, entry] of Object.entries(chunk.results)) {
                  let nextLatency: Latency;
                  if (entry.timeout) {
                    nextLatency = {
                      state: "timeout",
                      message: entry.error || tr("proxyView.latencyInvalidResponse"),
                    };
                  } else if (entry.error) {
                    nextLatency = { state: "error", message: entry.error };
                  } else {
                    const measured = historyLatency(entry.delay, backend.kind);
                    nextLatency =
                      measured.state === "measured"
                        ? measured
                        : { state: "error", message: tr("proxyView.latencyInvalidResponse") };
                  }
                  updates[id] = nextLatency;
                  pendingDelta[id] = nextLatency;
                  completed++;
                }
                const now = performance.now();
                if (!signal.aborted && (completed >= members.length || now - lastUpdate > 150)) {
                  lastUpdate = now;
                  progressOwner.current = batchId;
                  setProgress(`${name}: ${Math.min(completed, members.length)}/${members.length}`);
                  const batch = pendingDelta;
                  pendingDelta = {};
                  commitGroupBatch(batch, false);
                }
              };
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                let nl = buf.indexOf("\n");
                while (nl !== -1) {
                  consumeLine(buf.slice(0, nl));
                  buf = buf.slice(nl + 1);
                  nl = buf.indexOf("\n");
                }
              }
              buf += decoder.decode();
              if (buf.trim()) consumeLine(buf);
            }
          } catch {
            if (signal.aborted) return;
            // Never replay a partially received batch as single requests.
            interrupted = streamed;
          }
        }
        if (!interrupted) await runFallback(streamed ? fallbackMembers : members);
        for (const id of memberTokens.keys()) {
          if (Object.hasOwn(updates, id)) continue;
          updates[id] = { state: "error", message: tr("proxyView.latencyMissingResult") };
          pendingDelta[id] = updates[id];
        }
        commitGroupBatch(pendingDelta, true);
        if (!signal.aborted && !interrupted)
          await qc.invalidateQueries({ queryKey: sourceQueryKey("core", backend, "proxies") });
      }
      if (signal.aborted) return;
      const values = Object.values(updates),
        timeouts = values.filter((result) => result.state === "timeout").length,
        errors = values.filter((result) => result.state === "error").length;
      if (timeouts || errors)
        throw Error(
          tr("proxyView.latencyGroupSummary", {
            name,
            succeeded: members.length - timeouts - errors,
            total: members.length,
            errors,
            timeouts,
          }),
        );
    } finally {
      if (!view.aborted && markedTesting) {
        setTestingGroups((previous) => {
          const remaining = (previous[name] ?? 0) - 1;
          if (remaining > 0) return { ...previous, [name]: remaining };
          if (!Object.hasOwn(previous, name)) return previous;
          const next = { ...previous };
          delete next[name];
          return next;
        });
      }
      if (!view.aborted && progressOwner.current === batchId) {
        progressOwner.current = null;
        setProgress("");
      }
      if (!view.aborted && signal.aborted) {
        setResults((previous) => {
          const next = { ...previous };
          let changed = false;
          for (const [id, pending] of pendingEntries) {
            if (next[id] !== pending.entry) continue;
            changed = true;
            if (pending.hadPrior && pending.prior !== undefined) next[id] = pending.prior;
            else delete next[id];
          }
          return changed ? next : previous;
        });
      }
    }
  }
  return {
    member,
    testable,
    delay,
    probeKey: key,
    progress,
    groupRevision,
    isGroupTesting,
    testNode,
    testGroup,
  };
}
export type ProxyLatency = ReturnType<typeof useLatency>;
