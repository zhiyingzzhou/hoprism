import type { components } from "@hoprism/contract";
import { getCurrentLanguage, type Language, tr } from "../../i18n/messages.ts";

export type Connection = components["schemas"]["Connection"];
type Snapshot = components["schemas"]["Snapshot"];
export type Sample = {
  record: Connection;
  downloadRate: number;
  uploadRate: number;
  startMs: number;
};
export type History = {
  active: Sample[];
  closed: Sample[];
  byId: Map<string, Sample>;
  timestamp: number | null;
  uploadTotal?: number;
  downloadTotal?: number;
};
export const initialHistory = (): History => ({
  active: [],
  closed: [],
  byId: new Map(),
  timestamp: null,
});
export const historyLimit = 1000;

export function receiveSnapshot(
  previous: History,
  snapshot: Snapshot,
  now = performance.now(),
): History {
  if (!snapshot || (snapshot.connections !== null && !Array.isArray(snapshot.connections)))
    return previous;
  const elapsed = previous.timestamp === null ? 0 : (now - previous.timestamp) / 1000;
  const byId = new Map<string, Sample>();
  for (const record of snapshot.connections ?? []) {
    if (
      typeof record?.id !== "string" ||
      !record.id ||
      typeof record.metadata !== "object" ||
      !record.metadata ||
      Array.isArray(record.metadata)
    )
      continue;
    const prevSample = previous.byId.get(record.id);
    const before = prevSample?.record;
    const speed = (direction: "upload" | "download") =>
      before && elapsed > 0
        ? Math.max(0, (record[direction] ?? 0) - (before[direction] ?? 0)) / elapsed
        : 0;
    byId.set(record.id, {
      record,
      downloadRate: speed("download"),
      uploadRate: speed("upload"),
      startMs:
        prevSample && before?.start === record.start
          ? prevSample.startMs
          : Date.parse(record.start ?? "") || 0,
    });
  }
  if (snapshot.connections?.length && !byId.size) return previous;
  const departed: Sample[] = [];
  for (const sample of previous.active) {
    if (!byId.has(sample.record.id)) departed.push(sample);
    if (departed.length === historyLimit) break;
  }
  return {
    active: Array.from(byId.values()),
    closed: departed.length
      ? [...departed, ...previous.closed.slice(0, historyLimit - departed.length)]
      : previous.closed,
    byId,
    timestamp: now,
    uploadTotal: snapshot.uploadTotal,
    downloadTotal: snapshot.downloadTotal,
  };
}

export function endpointLabel(host?: string, port?: string | number) {
  if (!host) return "—";
  if (!port) return host;
  return `${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${port}`;
}

const fieldLabelKeys = {
  host: "conn.field.host",
  chain: "conn.field.chain",
  rule: "conn.field.rule",
  network: "conn.field.network",
  dlSpeed: "conn.field.dlSpeed",
  ulSpeed: "conn.field.ulSpeed",
  down: "conn.field.down",
  up: "conn.field.up",
  src: "conn.field.src",
  process: "conn.field.process",
  dst: "conn.field.dst",
  ports: "conn.field.ports",
  payload: "conn.field.payload",
  geo: "conn.field.geo",
  start: "conn.field.start",
  type: "conn.field.type",
  outbound: "conn.field.outbound",
  sourcePort: "conn.field.sourcePort",
  destinationPort: "conn.field.destinationPort",
  sniffHost: "conn.field.sniffHost",
  destinationType: "conn.field.destinationType",
  remote: "conn.field.remote",
  user: "conn.field.user",
} as const;
export type Field = keyof typeof fieldLabelKeys;
export type FieldLabelKey = (typeof fieldLabelKeys)[Field];
export const fields = Object.keys(fieldLabelKeys) as Field[];
export const isField = (value: unknown): value is Field =>
  typeof value === "string" && Object.hasOwn(fieldLabelKeys, value);
export function fieldLabel(field: Field, translateFn: (key: FieldLabelKey) => string = tr): string {
  return translateFn(fieldLabelKeys[field]);
}
export type FormatOptions = {
  reverse: boolean;
  labels: Record<string, string>;
};
const numberFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
});
const timeFormatters = new Map<Language, Intl.DateTimeFormat>();
function getLocalTimeFormatter() {
  const lang = getCurrentLanguage();
  let fmt = timeFormatters.get(lang);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(lang, {
      dateStyle: "short",
      timeStyle: "medium",
      hour12: false,
    });
    timeFormatters.set(lang, fmt);
  }
  return fmt;
}
const textComparators = new Map<Language, Intl.Collator>();
function getTextComparator() {
  const lang = getCurrentLanguage();
  let cmp = textComparators.get(lang);
  if (!cmp) {
    cmp = new Intl.Collator(lang, {
      numeric: true,
      sensitivity: "base",
    });
    textComparators.set(lang, cmp);
  }
  return cmp;
}
export function fieldValue(
  sample: Sample,
  key: Field,
  { reverse, labels }: FormatOptions,
): string | number {
  const { record } = sample,
    meta = record.metadata;
  switch (key) {
    case "host":
      return meta.host || meta.destinationIP || "";
    case "chain":
      return (reverse ? record.chains : record.chains?.slice().reverse())?.join(" → ") ?? "";
    case "outbound":
      return record.chains?.[0] ?? "";
    case "type":
      return meta.type ?? "";
    case "rule":
      return record.rule ?? "";
    case "payload":
      return record.rulePayload ?? "";
    case "network":
      return meta.network?.toUpperCase() ?? "";
    case "down":
      return record.download ?? 0;
    case "up":
      return record.upload ?? 0;
    case "dlSpeed":
      return sample.downloadRate;
    case "ulSpeed":
      return sample.uploadRate;
    case "start":
      return sample.startMs;
    case "src": {
      const address = meta.sourceIP || "";
      return labels[address] ? `${labels[address]} · ${address}` : address;
    }
    case "process":
      return meta.process || meta.processPath || "";
    case "dst":
      return meta.destinationIP ?? "";
    case "geo":
      return Array.isArray(meta.destinationGeoIP)
        ? meta.destinationGeoIP.join(", ")
        : (meta.destinationGeoIP ?? "");
    case "ports":
      return `${meta.sourcePort || "—"} → ${meta.destinationPort || "—"}`;
    case "sourcePort":
      return String(meta.sourcePort ?? "");
    case "destinationPort":
      return String(meta.destinationPort ?? "");
    case "destinationType": {
      const address =
        (record.chains?.[0] === "DIRECT" && meta.remoteDestination) ||
        meta.destinationIP ||
        meta.host;
      if (!address) return "";
      if (address.includes(":")) return "IPv6";
      return /^(\d{1,3}\.){3}\d{1,3}$/.test(address) &&
        address.split(".").every((part) => Number(part) <= 255)
        ? "IPv4"
        : "FQDN";
    }
    case "sniffHost":
      return meta.sniffHost ?? "";
    case "user":
      return meta.inboundUser ?? "";
    case "remote":
      return meta.remoteDestination ?? "";
  }
}
export function naturalDirection(field: Field) {
  return ["start", "up", "down", "dlSpeed", "ulSpeed"].includes(field) ? "desc" : "asc";
}
export function displayValue(sample: Sample, key: Field, options: FormatOptions) {
  const value = fieldValue(sample, key, options);
  if (typeof value === "string") return value || "—";
  if (key === "start") return value ? getLocalTimeFormatter().format(value) : "—";
  const unit = Math.min(4, Math.floor(Math.log(Math.max(1, value)) / Math.log(1024)));
  return `${numberFormat.format(value / 1024 ** unit)} ${["B", "KB", "MB", "GB", "TB"][unit]}${key === "dlSpeed" || key === "ulSpeed" ? "/s" : ""}`;
}
function matchesSample(
  record: Connection,
  labels: Record<string, string>,
  term: string,
  predicate?: (text: string) => boolean,
): boolean {
  const check = (value: string | number | null | undefined) =>
    value != null &&
    (predicate ? predicate(String(value)) : String(value).toLowerCase().includes(term));
  const meta = record.metadata;
  if (
    check(record.id) ||
    check(record.rule) ||
    check(record.rulePayload) ||
    check(meta.host) ||
    check(meta.sniffHost) ||
    check(meta.destinationIP) ||
    check(meta.sourceIP) ||
    check(meta.sourcePort) ||
    check(meta.destinationPort) ||
    check(meta.process) ||
    check(meta.processPath) ||
    check(meta.network) ||
    check(meta.type) ||
    check(meta.inboundUser) ||
    check(meta.remoteDestination) ||
    check(labels[meta.sourceIP ?? ""])
  ) {
    return true;
  }
  if (record.chains) {
    for (const chain of record.chains) {
      if (check(chain)) return true;
    }
  }
  if (Array.isArray(meta.destinationGeoIP)) {
    for (const cc of meta.destinationGeoIP) {
      if (check(cc)) return true;
    }
  }
  return false;
}

export function querySamples(
  samples: Sample[],
  filter: string,
  sort: Field | "",
  direction: "asc" | "desc",
  options: FormatOptions,
  predicate?: (text: string) => boolean,
) {
  const term = filter.trim().toLowerCase();
  let result = term
    ? samples.filter(({ record }) => matchesSample(record, options.labels, term, predicate))
    : samples;
  if (sort) {
    const indexed = result.map((sample) => ({
      sample,
      value: fieldValue(sample, sort, options),
    }));
    const sign = direction === "desc" ? -1 : 1;
    indexed.sort(
      (left, right) =>
        sign *
          (typeof left.value === "number" && typeof right.value === "number"
            ? left.value - right.value
            : getTextComparator().compare(String(left.value), String(right.value))) ||
        right.sample.startMs - left.sample.startMs ||
        left.sample.record.id.localeCompare(right.sample.record.id),
    );
    result = indexed.map((entry) => entry.sample);
  }
  return result;
}
export function applyConnectionOrder(
  samples: Sample[],
  frozenRank: ReadonlyMap<string, number> | null,
): Sample[] {
  if (!frozenRank) return samples;
  const known: Sample[] = [];
  const added: Sample[] = [];
  for (const sample of samples) {
    if (frozenRank.has(sample.record.id)) known.push(sample);
    else added.push(sample);
  }
  known.sort(
    (left, right) => (frozenRank.get(left.record.id) ?? 0) - (frozenRank.get(right.record.id) ?? 0),
  );
  return [...known, ...added];
}
export type Group = { key: string; items: Sample[] };
export function groupSamples(samples: Sample[], field: Field | "", options: FormatOptions) {
  const groups = new Map<string, Group>();
  if (field)
    for (const sample of samples) {
      const key = displayValue(sample, field, options);
      const existing = groups.get(key);
      if (existing) existing.items.push(sample);
      else groups.set(key, { key, items: [sample] });
    }
  return Array.from(groups.values());
}
