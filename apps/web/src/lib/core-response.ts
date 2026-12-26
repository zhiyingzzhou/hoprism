import type { Backend, Models } from "./api";

type CoreOp = Models["CoreRequest"]["op"];

function objectValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validCoreResponse(kind: Backend["kind"], op: CoreOp, result: unknown) {
  if (kind === "dae") return result == null || Array.isArray(result) || objectValue(result);
  if (result == null)
    return ![
      "proxies",
      "providers",
      "ruleProviders",
      "rules",
      "config",
      "connections",
      "closeBatch",
      "version",
      "dns",
      "delay",
      "providerDelay",
      "groupDelay",
    ].includes(op);
  if (!objectValue(result)) return false;
  switch (op) {
    case "proxies":
      return objectValue(result.proxies) && Object.values(result.proxies).every(objectValue);
    case "providers":
    case "ruleProviders":
      return objectValue(result.providers) && Object.values(result.providers).every(objectValue);
    case "rules":
      return Array.isArray(result.rules) && result.rules.every(objectValue);
    case "closeBatch":
      return [result.closed, result.missing, result.failed].every(
        (count) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0,
      );
    case "connections":
      return (
        result.connections === null ||
        (Array.isArray(result.connections) && result.connections.every(objectValue))
      );
    case "delay":
    case "providerDelay":
      return result.delay === undefined || Number.isFinite(result.delay);
    case "groupDelay":
      return Object.values(result).every(Number.isFinite);
    case "version":
      return result.version === undefined || typeof result.version === "string";
    case "dns":
      return (
        result.Answer == null || (Array.isArray(result.Answer) && result.Answer.every(objectValue))
      );
    case "patch":
      return result.config === undefined || objectValue(result.config);
    default:
      return true;
  }
}
