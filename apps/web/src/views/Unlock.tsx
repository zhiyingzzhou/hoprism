import pLimit from "p-limit";
import { useEffect, useRef, useState } from "react";
import { Issue } from "@/components/panel/Empty";
import { UnlockEmpty } from "@/components/panel/ProxyEmpty";
import { useI18n } from "@/i18n";
import { api, type Models, value } from "@/lib/api";
import { sourceRequest } from "@/lib/backend-sources";
import { readDeviceSetting, writeDeviceValue } from "@/lib/device-settings";
import { usePermissions } from "@/lib/permissions";
import { useApp } from "@/lib/queries/context";
import { compareServices, useUnlockItems } from "./unlock/services";
import { UnlockCard } from "./unlock/UnlockCard";
import { UnlockPage } from "./unlock/UnlockPage";
import { UnlockSkeleton } from "./unlock/UnlockSkeleton";

type Item = Models["UnlockItem"];
const resultVersion = 5;

function previousResults(key: string, version?: string): Record<string, Item> {
  const saved = readDeviceSetting(key) as {
    sourceVersion?: string;
    resultVersion?: number;
    results?: unknown;
  } | null;
  if (saved?.resultVersion !== resultVersion || saved?.sourceVersion !== version) return {};
  const stored = saved.results;
  return Object.fromEntries(
    Object.entries(stored && typeof stored === "object" ? stored : {}).filter(
      ([name, item]) =>
        item?.name === name &&
        typeof item.status === "string" &&
        (item.check_time == null || typeof item.check_time === "string") &&
        (item.region == null || typeof item.region === "string"),
    ),
  );
}

export default function Unlock() {
  const { t } = useI18n();
  const { backend, notice } = useApp(),
    { canOperate } = usePermissions(),
    canOp = canOperate(backend.id),
    cache = `hoprism.unlock.${backend.id}`;
  const [results, setResults] = useState(() => previousResults(cache, backend.sourceVersion));
  const latest = useRef(results),
    pending = useRef(new Set<string>()),
    active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState<string[]>([]),
    [testingAll, setTestingAll] = useState(false),
    [errors, setErrors] = useState<Record<string, Error>>({});
  const [limit] = useState(() => pLimit(4));
  const defaults = useUnlockItems();
  const checks = (defaults.data ?? [])
    .map((item) => results[item.name] ?? item)
    .sort(compareServices);
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    return () => controller.abort();
  }, []);
  async function test(requested: string[], all = false) {
    const signal = active.current?.signal;
    if (!signal || signal.aborted || (all && pending.current.size)) return;
    const names = requested.filter((name) => !pending.current.has(name));
    if (!names.length) return;
    for (const name of names) pending.current.add(name);
    setBusy([...pending.current]);
    if (all) {
      setTestingAll(true);
      setErrors({});
    } else {
      setErrors((previous) => {
        const next = { ...previous };
        let changed = false;
        for (const name of names) {
          if (Object.hasOwn(next, name)) {
            delete next[name];
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    }
    await Promise.all(
      names.map((name) =>
        limit(async () => {
          if (signal.aborted) return;
          try {
            const item = await value(
              api.POST("/backends/{backend}/unlock", {
                ...sourceRequest(backend),
                body: { name },
                signal,
              }),
            );
            if (signal.aborted) return;
            latest.current = { ...latest.current, [name]: item };
            setResults(latest.current);
            setErrors((previous) => {
              if (!Object.hasOwn(previous, name)) return previous;
              const next = { ...previous };
              delete next[name];
              return next;
            });
            const saved = {
              sourceVersion: backend.sourceVersion,
              resultVersion,
              results: latest.current,
            };
            if (!writeDeviceValue(cache, JSON.stringify(saved)))
              notice(t("unlock.storageWarning"), "warning");
          } catch (problem) {
            if (!signal.aborted) {
              setErrors((previous) => ({ ...previous, [name]: problem as Error }));
            }
          } finally {
            pending.current.delete(name);
            if (!signal.aborted) setBusy([...pending.current]);
          }
        }),
      ),
    );
    if (all && !signal.aborted) setTestingAll(false);
  }
  return (
    <UnlockPage
      busy={testingAll}
      testAll={
        canOp && checks.length && !busy.length
          ? () =>
              void test(
                checks.map((item) => item.name),
                true,
              )
          : undefined
      }
    >
      <Issue error={defaults.error || Object.values(errors).at(-1) || null} />
      {defaults.isLoading ? (
        <UnlockSkeleton />
      ) : !defaults.error && !checks.length ? (
        <UnlockEmpty />
      ) : (
        <div className="flow-card-grid unlock-grid">
          {checks.map((item) => (
            <UnlockCard
              key={item.name}
              item={item}
              busy={busy.includes(item.name)}
              disabled={!canOp || testingAll}
              test={() => void test([item.name])}
            />
          ))}
        </div>
      )}
    </UnlockPage>
  );
}
