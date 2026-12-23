import type { components } from "@hoprism/contract";
import { getCurrentLanguage, type Language, tr } from "../../i18n/messages.ts";

export type Connection = components["schemas"]["Connection"];
type Snapshot = components["schemas"]["Snapshot"];
export type DeltaSnapshot = {
  delta: true;
  seq?: number;
  reset?: boolean;
  uploadTotal?: number;
  downloadTotal?: number;
  connections?: Connection[] | null;
  updated?: [string, number, number][];
  removed?: string[];
};
export type StreamSnapshot = Snapshot | DeltaSnapshot;
export type Sample = {
  record: Connection;
  downloadRate: number;
  uploadRate: number;
  startMs: number;
  chainFwd?: string;
  chainRev?: string;
  searchBlobLower?: string;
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

function validConnection(record: unknown): record is Connection {
  if (!record || typeof record !== "object") return false;
  const r = record as Connection;
  return (
    typeof r.id === "string" &&
    r.id.length > 0 &&
    typeof r.metadata === "object" &&
    r.metadata !== null &&
    !Array.isArray(r.metadata)
  );
}

function buildChainStrings(chains: string[] | undefined): [string, string] {
  if (!chains || chains.length === 0) return ["", ""];
  if (chains.length === 1) {
    const only = chains[0] ?? "";
    return [only, only];
  }
  const rev = chains.join(" → ");
  let fwd = "";
  for (let i = chains.length - 1; i >= 0; i--) {
    if (i < chains.length - 1) fwd += " → ";
    fwd += chains[i] ?? "";
  }
  return [fwd, rev];
}

function buildSearchBlobLower(record: Connection): string {
  const meta = record.metadata;
  const parts: (string | number)[] = [
    record.id,
    record.rule ?? "",
    record.rulePayload ?? "",
    meta.host ?? "",
    meta.sniffHost ?? "",
    meta.destinationIP ?? "",
    meta.sourceIP ?? "",
    meta.sourcePort ?? "",
    meta.destinationPort ?? "",
    meta.process ?? "",
    meta.processPath ?? "",
    meta.network ?? "",
    meta.type ?? "",
    meta.inboundUser ?? "",
    meta.remoteDestination ?? "",
  ];
  if (record.chains) {
    for (let i = 0; i < record.chains.length; i++) parts.push(record.chains[i] ?? "");
  }
  if (Array.isArray(meta.destinationGeoIP)) {
    for (let i = 0; i < meta.destinationGeoIP.length; i++) {
      parts.push(meta.destinationGeoIP[i] ?? "");
    }
  }
  return parts.join("\0").toLowerCase();
}

function makeSample(
  record: Connection,
  downloadRate: number,
  uploadRate: number,
  prevSample?: Sample,
): Sample {
  const sameMeta = prevSample?.record === record;
  const sameStart =
    sameMeta || (prevSample !== undefined && prevSample.record.start === record.start);
  const chains = sameMeta
    ? ([prevSample.chainFwd ?? "", prevSample.chainRev ?? ""] as const)
    : buildChainStrings(record.chains);
  return {
    record,
    downloadRate,
    uploadRate,
    startMs: sameStart ? prevSample.startMs : Date.parse(record.start ?? "") || 0,
    chainFwd: chains[0],
    chainRev: chains[1],
    searchBlobLower:
      prevSample?.searchBlobLower && sameMeta
        ? prevSample.searchBlobLower
        : buildSearchBlobLower(record),
  };
}

function isDeltaSnapshot(snapshot: StreamSnapshot): snapshot is DeltaSnapshot {
  return (snapshot as DeltaSnapshot).delta === true;
}

export function receiveSnapshot(
  previous: History,
  snapshot: StreamSnapshot,
  now = performance.now(),
): History {
  if (!snapshot) return previous;
  if (isDeltaSnapshot(snapshot)) {
    const elapsed = previous.timestamp === null ? 0 : (now - previous.timestamp) / 1000;
    const uploadTotal = snapshot.uploadTotal ?? previous.uploadTotal;
    const downloadTotal = snapshot.downloadTotal ?? previous.downloadTotal;
    if (snapshot.connections === null) {
      const departed =
        previous.active.length > historyLimit
          ? previous.active.slice(0, historyLimit)
          : previous.active;
      return {
        active: [],
        closed: departed.length
          ? [...departed, ...previous.closed.slice(0, historyLimit - departed.length)]
          : previous.closed,
        byId: new Map(),
        timestamp: now,
        uploadTotal,
        downloadTotal,
      };
    }

    const isReset = snapshot.reset === true;
    const byId = isReset ? new Map<string, Sample>() : new Map(previous.byId);
    const updatedIds = new Set<string>();
    const departed: Sample[] = [];

    if (Array.isArray(snapshot.connections)) {
      for (const record of snapshot.connections) {
        if (!validConnection(record)) continue;
        const prevSample = previous.byId.get(record.id);
        const before = prevSample?.record;
        const dl =
          before && elapsed > 0
            ? Math.max(0, (record.download ?? 0) - (before.download ?? 0)) / elapsed
            : 0;
        const ul =
          before && elapsed > 0
            ? Math.max(0, (record.upload ?? 0) - (before.upload ?? 0)) / elapsed
            : 0;
        if (
          prevSample &&
          prevSample.downloadRate === dl &&
          prevSample.uploadRate === ul &&
          prevSample.record.upload === record.upload &&
          prevSample.record.download === record.download &&
          prevSample.record.start === record.start &&
          prevSample.record.rule === record.rule &&
          prevSample.record.rulePayload === record.rulePayload &&
          prevSample.record.metadata.destinationGeoIP === record.metadata.destinationGeoIP
        ) {
          byId.set(record.id, prevSample);
        } else {
          byId.set(record.id, makeSample(record, dl, ul, prevSample));
        }
        updatedIds.add(record.id);
      }
    }

    if (!isReset && Array.isArray(snapshot.updated)) {
      for (const tuple of snapshot.updated) {
        if (!Array.isArray(tuple) || typeof tuple[0] !== "string") continue;
        const id = tuple[0];
        const prevSample = byId.get(id);
        if (!prevSample) continue;
        const up = typeof tuple[1] === "number" ? tuple[1] : (prevSample.record.upload ?? 0);
        const down = typeof tuple[2] === "number" ? tuple[2] : (prevSample.record.download ?? 0);
        const dl =
          elapsed > 0 ? Math.max(0, down - (prevSample.record.download ?? 0)) / elapsed : 0;
        const ul = elapsed > 0 ? Math.max(0, up - (prevSample.record.upload ?? 0)) / elapsed : 0;
        const nextRecord: Connection = {
          ...prevSample.record,
          upload: up,
          download: down,
        };
        byId.set(id, {
          record: nextRecord,
          downloadRate: dl,
          uploadRate: ul,
          startMs: prevSample.startMs,
          chainFwd: prevSample.chainFwd,
          chainRev: prevSample.chainRev,
          searchBlobLower: prevSample.searchBlobLower,
        });
        updatedIds.add(id);
      }
    }

    if (!isReset && elapsed > 0) {
      for (const [id, sample] of byId) {
        if (!updatedIds.has(id) && (sample.downloadRate !== 0 || sample.uploadRate !== 0)) {
          byId.set(id, {
            ...sample,
            downloadRate: 0,
            uploadRate: 0,
          });
        }
      }
    }

    if (isReset) {
      for (const sample of previous.active) {
        if (!byId.has(sample.record.id)) departed.push(sample);
        if (departed.length === historyLimit) break;
      }
    } else if (Array.isArray(snapshot.removed)) {
      for (const id of snapshot.removed) {
        if (typeof id !== "string") continue;
        const old = byId.get(id);
        if (old) {
          byId.delete(id);
          if (departed.length < historyLimit) departed.push(old);
        }
      }
    }

    return {
      active: Array.from(byId.values()),
      closed: departed.length
        ? [...departed, ...previous.closed.slice(0, historyLimit - departed.length)]
        : previous.closed,
      byId,
      timestamp: now,
      uploadTotal,
      downloadTotal,
    };
  }

  if (snapshot.connections !== null && !Array.isArray(snapshot.connections)) return previous;
  const elapsed = previous.timestamp === null ? 0 : (now - previous.timestamp) / 1000;
  const byId = new Map<string, Sample>();
  for (const record of snapshot.connections ?? []) {
    if (!validConnection(record)) continue;
    const prevSample = previous.byId.get(record.id);
    const before = prevSample?.record;
    const dl =
      before && elapsed > 0
        ? Math.max(0, (record.download ?? 0) - (before.download ?? 0)) / elapsed
        : 0;
    const ul =
      before && elapsed > 0
        ? Math.max(0, (record.upload ?? 0) - (before.upload ?? 0)) / elapsed
        : 0;
    if (
      prevSample &&
      prevSample.downloadRate === dl &&
      prevSample.uploadRate === ul &&
      before?.upload === record.upload &&
      before?.download === record.download &&
      before?.start === record.start &&
      before?.rule === record.rule &&
      before?.rulePayload === record.rulePayload &&
      before?.metadata.host === record.metadata.host &&
      before?.metadata.destinationIP === record.metadata.destinationIP &&
      before?.metadata.destinationGeoIP === record.metadata.destinationGeoIP
    ) {
      byId.set(record.id, prevSample);
    } else {
      byId.set(record.id, makeSample(record, dl, ul, prevSample));
    }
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
      return (
        (reverse ? sample.chainRev : sample.chainFwd) ??
        (reverse ? record.chains : record.chains?.slice().reverse())?.join(" → ") ??
        ""
      );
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
  sample: Sample,
  labels: Record<string, string>,
  term: string,
  predicate?: (text: string) => boolean,
): boolean {
  if (!predicate && sample.searchBlobLower !== undefined) {
    if (sample.searchBlobLower.includes(term)) return true;
    const label = labels[sample.record.metadata.sourceIP ?? ""];
    return label ? label.toLowerCase().includes(term) : false;
  }
  const { record } = sample;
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

const numericSortFields = new Set<Field>(["start", "up", "down", "dlSpeed", "ulSpeed"]);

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
    ? samples.filter((sample) => matchesSample(sample, options.labels, term, predicate))
    : samples;
  if (sort) {
    const sign = direction === "desc" ? -1 : 1;
    const isNumeric = numericSortFields.has(sort);
    if (isNumeric) {
      const len = result.length;
      const values = new Float64Array(len);
      const order = new Int32Array(len);
      for (let i = 0; i < len; i++) {
        const s = result[i] as Sample;
        values[i] = Number(fieldValue(s, sort, options));
        order[i] = i;
      }
      order.sort((a, b) => {
        const diff = (values[a] as number) - (values[b] as number);
        if (diff !== 0) return sign * diff;
        const sa = result[a] as Sample;
        const sb = result[b] as Sample;
        if (sa.startMs !== sb.startMs) return sb.startMs - sa.startMs;
        return sa.record.id < sb.record.id ? -1 : sa.record.id > sb.record.id ? 1 : 0;
      });
      const out = new Array<Sample>(len);
      for (let i = 0; i < len; i++) out[i] = result[order[i] as number] as Sample;
      result = out;
    } else {
      const len = result.length;
      const strValues = new Array<string>(len);
      const unique = new Set<string>();
      for (let i = 0; i < len; i++) {
        const v = String(fieldValue(result[i] as Sample, sort, options));
        strValues[i] = v;
        unique.add(v);
      }
      const cmp = getTextComparator();
      const sortedUnique = Array.from(unique).sort((a, b) => cmp.compare(a, b));
      const rankByValue = new Map<string, number>();
      for (let i = 0; i < sortedUnique.length; i++) {
        rankByValue.set(sortedUnique[i] as string, i);
      }
      const ranks = new Int32Array(len);
      const order = new Int32Array(len);
      for (let i = 0; i < len; i++) {
        ranks[i] = rankByValue.get(strValues[i] as string) ?? 0;
        order[i] = i;
      }
      order.sort((a, b) => {
        const diff = (ranks[a] as number) - (ranks[b] as number);
        if (diff !== 0) return sign * diff;
        const sa = result[a] as Sample;
        const sb = result[b] as Sample;
        if (sa.startMs !== sb.startMs) return sb.startMs - sa.startMs;
        return sa.record.id < sb.record.id ? -1 : sa.record.id > sb.record.id ? 1 : 0;
      });
      const out = new Array<Sample>(len);
      for (let i = 0; i < len; i++) out[i] = result[order[i] as number] as Sample;
      result = out;
    }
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
