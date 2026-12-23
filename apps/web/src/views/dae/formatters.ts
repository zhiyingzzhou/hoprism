import { tr } from "../../i18n/messages.ts";
import { bytes } from "../../lib/format.ts";
import { asDoc, asDocList, asNum, asStr, type DaeOp, type NativeDoc } from "./doc-helpers.ts";

type FormatterTranslateKey =
  | "dae.dnsSectionRequest"
  | "dae.dnsSectionResponse"
  | "dae.recordFallback"
  | "dae.providerNodes"
  | "dae.groupMembers"
  | "dae.outboundSummary";

type TranslateFn = (key: FormatterTranslateKey, vars?: Record<string, string | number>) => string;

const nativeKey: Record<string, string> = {
  dnsCache: "entries",
  dnsLog: "records",
  geo: "assets",
  memoryHistory: "samples",
};

export function entries(
  op: DaeOp,
  data: NativeDoc | NativeDoc[] | undefined,
  translateFn: TranslateFn = tr,
): NativeDoc[] {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  if (op === "connections")
    return [
      ...asDocList(data.tcp).map((entry) => ({
        ...entry,
        network: "tcp",
      })),
      ...asDocList(data.udp).map((entry) => ({
        ...entry,
        network: "udp",
      })),
    ];
  if (op === "dnsRules")
    return [
      ...asDocList(data.request).map((entry) => ({
        ...entry,
        section: translateFn("dae.dnsSectionRequest"),
      })),
      ...asDocList(data.response).map((entry) => ({
        ...entry,
        section: translateFn("dae.dnsSectionResponse"),
      })),
    ];
  return asDocList(data[nativeKey[op] || op]);
}

export function identity(record: NativeDoc, translateFn: TranslateFn = tr) {
  return (
    asStr(record.name) ||
    asStr(record.domain) ||
    asStr(asDoc(record.question)?.name) ||
    asStr(record.expression) ||
    asStr(record.dst) ||
    asStr(asDoc(record.input)?.domain) ||
    asStr(record.message) ||
    asStr(record.kind) ||
    asStr(record.sampled_at) ||
    asStr(record.id) ||
    asStr(record.rule_id) ||
    translateFn("dae.recordFallback")
  );
}

export function caption(op: DaeOp, record: NativeDoc, translateFn: TranslateFn = tr) {
  switch (op) {
    case "runtime":
      return asStr(asDoc(record.lifecycle)?.state) || undefined;
    case "nodes": {
      const firstHealth = asDocList(record.health)[0];
      const latency = asNum(firstHealth?.latency_ms);
      return [asStr(record.protocol), latency != null ? `${latency} ms` : ""]
        .filter(Boolean)
        .join(" · ");
    }
    case "providers":
      return translateFn("dae.providerNodes", {
        status: asStr(record.status) || "—",
        count: asNum(record.node_count) ?? "—",
      });
    case "groups": {
      const policy = asDoc(record.policy);
      return translateFn("dae.groupMembers", {
        policy: asStr(policy?.native) || asStr(policy?.kind) || "—",
        count: asNum(record.member_count) ?? "—",
      });
    }
    case "connections":
    case "flows":
      return [
        asStr(record.network),
        asStr(record.src) || asStr(asDoc(record.input)?.src),
        asStr(record.outbound),
        asStr(record.state),
      ]
        .filter(Boolean)
        .join(" · ");
    case "dnsRules":
    case "rules":
      return [
        asStr(record.section),
        asStr(record.outbound) || asStr(record.action),
        asStr(record.upstream),
        asStr(asDoc(record.source)?.file),
      ]
        .filter(Boolean)
        .join(" · ");
    case "outbounds":
      return translateFn("dae.outboundSummary", {
        count: asNum(record.active_connections) ?? "—",
        downloaded: bytes(asNum(record.download_bytes)),
      });
    case "memoryHistory": {
      const rss = asNum(record.rss_bytes);
      return `RSS ${bytes(rss)}`;
    }
    case "geo":
      return [asStr(record.source_redacted), asStr(record.modified_at)].filter(Boolean).join(" · ");
    default:
      return [
        asStr(record.type),
        asStr(record.status),
        asStr(record.ts) || asStr(record.expires_at),
      ]
        .filter(Boolean)
        .join(" · ");
  }
}

export function recordKeys(op: DaeOp, records: readonly NativeDoc[]): string[] {
  const seen = new Map<string, number>();
  return records.map((record) => {
    const question = asDoc(record.question);
    const input = asDoc(record.input);
    const base =
      [
        op,
        asStr(record.id) ||
          asStr(record.rule_id) ||
          [
            asStr(record.name),
            asStr(record.domain),
            asStr(question?.name),
            asStr(record.expression),
            asStr(record.network),
            asStr(record.src) || asStr(input?.src),
            asStr(record.dst) || asStr(input?.domain),
            asStr(record.section),
            asStr(record.sampled_at),
            asStr(record.ts),
            asStr(record.message),
          ]
            .filter(Boolean)
            .join("\0"),
      ]
        .filter(Boolean)
        .join("\0") || `${op}\0item`;
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    return occurrence ? `${base}#${occurrence}` : base;
  });
}
