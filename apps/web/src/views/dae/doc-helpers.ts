import { tr } from "../../i18n/messages.ts";

export type NativeDoc = Record<string, unknown>;
export type DaeResourceData = NativeDoc | NativeDoc[];
export type Resources = Record<string, NativeDoc>;

export type DaeOp =
  | "version"
  | "capabilities"
  | "runtime"
  | "outbounds"
  | "memory"
  | "trafficHistory"
  | "memoryHistory"
  | "datapath"
  | "runtimeSettings"
  | "patchRuntime"
  | "groups"
  | "group"
  | "select"
  | "patchGroup"
  | "nodes"
  | "node"
  | "createNode"
  | "deleteNode"
  | "providers"
  | "provider"
  | "refreshProvider"
  | "createProvider"
  | "deleteProvider"
  | "probe"
  | "rules"
  | "trace"
  | "connections"
  | "close"
  | "closeFiltered"
  | "flows"
  | "flow"
  | "dns"
  | "dnsRules"
  | "dnsLog"
  | "dnsCache"
  | "deleteDNS"
  | "deleteDNSName"
  | "flushDNS"
  | "config"
  | "source"
  | "saveSource"
  | "createSource"
  | "validate"
  | "geo"
  | "updateGeo"
  | "reload"
  | "resume"
  | "suspend"
  | "events"
  | "logs";

export type DaeErrorTranslateKey = "dae.error.unexpectedResponse" | "dae.error.invalidListItem";
export type DaeErrorTranslateFn = (key: DaeErrorTranslateKey) => string;

const LIST_CONTAINER_KEYS: Partial<Record<DaeOp, readonly string[]>> = {
  outbounds: ["outbounds"],
  groups: ["groups"],
  nodes: ["nodes"],
  providers: ["providers"],
  rules: ["rules"],
  dnsRules: ["request", "response"],
  connections: ["tcp", "udp"],
  flows: ["flows"],
  dnsLog: ["records"],
  dnsCache: ["entries"],
  geo: ["assets"],
  memoryHistory: ["samples"],
};

export function asDoc(val: unknown): NativeDoc | undefined {
  return val && typeof val === "object" && !Array.isArray(val) ? (val as NativeDoc) : undefined;
}

function assertDocArray(items: unknown, translateFn: DaeErrorTranslateFn): NativeDoc[] {
  if (!Array.isArray(items)) {
    throw new Error(translateFn("dae.error.unexpectedResponse"));
  }
  for (const item of items) {
    if (!asDoc(item)) {
      throw new Error(translateFn("dae.error.invalidListItem"));
    }
  }
  return items as NativeDoc[];
}

/**
 * Decodes an object-shaped dae response, throwing localized errors for unexpected shapes
 * or embedded controller error envelopes.
 */
export function decodeDaeObject(val: unknown, translateFn: DaeErrorTranslateFn = tr): NativeDoc {
  const doc = asDoc(val);
  if (!doc) {
    throw new Error(translateFn("dae.error.unexpectedResponse"));
  }
  const errObj = asDoc(doc.error);
  const hasExplicitError = doc.error != null && doc.error !== false && doc.error !== "";
  if (hasExplicitError || doc.status === "failed") {
    const errText =
      asStr(errObj?.message) ||
      asStr(errObj?.code) ||
      asStr(doc.error) ||
      asStr(doc.message) ||
      asStr(doc.code) ||
      translateFn("dae.error.unexpectedResponse");
    throw new Error(errText);
  }
  return doc;
}

/**
 * Decodes a dae list-resource response which may arrive either as a native JSON array
 * (e.g. /api/v1/groups) or as a paginated/grouped JSON envelope (e.g. /api/v1/providers).
 */
export function decodeDaeListOrObject(
  op: DaeOp,
  val: unknown,
  translateFn: DaeErrorTranslateFn = tr,
): DaeResourceData {
  if (Array.isArray(val)) {
    return assertDocArray(val, translateFn);
  }
  const doc = decodeDaeObject(val, translateFn);
  const fields = LIST_CONTAINER_KEYS[op] ?? [op];
  let matchedContainerField = false;
  for (const field of fields) {
    if (Object.hasOwn(doc, field)) {
      matchedContainerField = true;
      if (doc[field] != null) {
        assertDocArray(doc[field], translateFn);
      }
    }
  }
  if (!matchedContainerField) {
    throw new Error(translateFn("dae.error.unexpectedResponse"));
  }
  return doc;
}

export function asDocList(val: unknown): NativeDoc[] {
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is NativeDoc => Boolean(asDoc(item)));
}

export function asStr(val: unknown): string {
  return typeof val === "string" ? val : typeof val === "number" ? String(val) : "";
}

export function asStrList(val: unknown): string[] {
  return Array.isArray(val) ? val.filter((item): item is string => typeof item === "string") : [];
}

export function asBool(val: unknown): boolean {
  return val === true;
}

export function asNum(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}
