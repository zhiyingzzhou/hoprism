import { RE2JS } from "re2js";
export type RuntimeRuleInput = {
  type: string;
  payload: string;
  proxy: string;
  disabled?: boolean;
};

export type MatchQuery = {
  domain?: string;
  ip?: string;
  srcIP?: string;
  dstPort?: number;
  srcPort?: number;
  process?: string;
  network?: "tcp" | "udp" | "";
};

export type MatchResult = {
  matchedRule: RuntimeRuleInput | null;
  matchedIndex: number;
  skippedExternalRules: number;
  skippedUnsupportedRules: number;
};

export type EvaluateOptions = {
  backendKind?: string;
};

function parseIPv4(ip: string): number | null {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return null;
  let out = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    out = (out << 8) | n;
  }
  return out >>> 0;
}

function parseIPv6(ip: string): bigint | null {
  const cleaned = ip.trim().toLowerCase().split("%")[0];
  if (!cleaned) return null;
  const halves = cleaned.split("::");
  if (halves.length > 2) return null;
  const expand = (part: string) => (part === "" ? [] : part.split(":"));
  const left = expand(halves[0] ?? "");
  const right = halves.length === 2 ? expand(halves[1] ?? "") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;
  const groups = [...left, ...Array.from({ length: Math.max(0, missing) }, () => "0"), ...right];
  if (groups.length !== 8) return null;
  let out = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out = (out << 16n) | BigInt(parseInt(g, 16));
  }
  return out;
}

export function matchCIDR(ip: string, cidr: string): boolean {
  const [netRaw, prefixRaw] = cidr.trim().split("/");
  if (!netRaw || !prefixRaw || !/^\d+$/.test(prefixRaw)) return false;
  const prefix = Number(prefixRaw);
  const v4Ip = parseIPv4(ip);
  const v4Net = parseIPv4(netRaw);
  if (v4Ip !== null && v4Net !== null) {
    if (prefix < 0 || prefix > 32) return false;
    if (prefix === 0) return true;
    const mask = (~0 << (32 - prefix)) >>> 0;
    return (v4Ip & mask) === (v4Net & mask);
  }
  const v6Ip = parseIPv6(ip);
  const v6Net = parseIPv6(netRaw);
  if (v6Ip !== null && v6Net !== null) {
    if (prefix < 0 || prefix > 128) return false;
    if (prefix === 0) return true;
    const shift = BigInt(128 - prefix);
    return v6Ip >> shift === v6Net >> shift;
  }
  return false;
}

function matchPortSpec(port: number | undefined, spec: string): boolean {
  if (!port || port <= 0) return false;
  for (const seg of spec.split("/")) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    if (trimmed.includes("-")) {
      const [lo, hi] = trimmed.split("-").map(Number);
      if (
        lo !== undefined &&
        hi !== undefined &&
        Number.isFinite(lo) &&
        Number.isFinite(hi) &&
        port >= lo &&
        port <= hi
      )
        return true;
    } else if (Number(trimmed) === port) {
      return true;
    }
  }
  return false;
}

function normalizeRuleType(rawType: string): string {
  return rawType
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

const externalRuleTypes = new Set(["RULESET", "GEOIP", "GEOSITE", "SRCGEOIP", "IPASN", "SRCIPASN"]);
const knownClashRuleTypes = new Set([
  "DOMAIN",
  "DOMAINSUFFIX",
  "DOMAINKEYWORD",
  "DOMAINREGEX",
  "IPCIDR",
  "IPCIDR6",
  "SRCIPCIDR",
  "DSTPORT",
  "SRCPORT",
  "PROCESSNAME",
  "NETWORK",
  "MATCH",
]);

type EvalVerdict = "match" | "no_match" | "external" | "unsupported";

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitArgs(raw: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === "\\" && i + 1 < raw.length) {
        current += ch + raw[++i];
        continue;
      }
      if (ch === quote) quote = null;
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (ch === ",") {
      args.push(stripQuotes(current));
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim() !== "") args.push(stripQuotes(current));
  return args;
}

function matchIPOrCIDR(ip: string, spec: string): boolean {
  if (!ip) return false;
  if (spec.includes("/")) return matchCIDR(ip, spec);
  const v4A = parseIPv4(ip);
  const v4B = parseIPv4(spec);
  if (v4A !== null && v4B !== null) return v4A === v4B;
  const v6A = parseIPv6(ip);
  const v6B = parseIPv6(spec);
  return v6A !== null && v6B !== null && v6A === v6B;
}

const maxRegexPatternLength = 512;
const nestedQuantifierPattern =
  /(?:[+*]|\{\d+,?\d*\})[^)]*(?:\)[+*?]|\)\{\d+,?\d*\})|\([^)]*(?:[+*]|\{\d+,?\d*\})[^)]*\)[+*?{]/;

function safeRegexMatch(pattern: string, input: string): boolean {
  if (!pattern || pattern.length > maxRegexPatternLength) return false;
  if (nestedQuantifierPattern.test(pattern)) return false;
  try {
    return RE2JS.compile(pattern, RE2JS.CASE_INSENSITIVE).test(input);
  } catch {
    return false;
  }
}

function evalHonkPredicate(name: string, argsRaw: string, query: MatchQuery): EvalVerdict {
  const fn = name.toLowerCase();
  const args = splitArgs(argsRaw);
  const domain = query.domain?.trim().toLowerCase() ?? "";
  const ip = query.ip?.trim() ?? "";
  const srcIP = query.srcIP?.trim() ?? "";
  const process = query.process?.trim().toLowerCase() ?? "";
  const network = query.network?.toLowerCase() ?? "";

  switch (fn) {
    case "dip":
    case "sip": {
      const target = fn === "dip" ? ip : srcIP;
      let sawExternal = false;
      for (const arg of args) {
        if (/^geoip:/i.test(arg)) {
          sawExternal = true;
          continue;
        }
        if (matchIPOrCIDR(target, arg)) return "match";
      }
      return sawExternal ? "external" : "no_match";
    }
    case "dport":
    case "sport": {
      const port = fn === "dport" ? query.dstPort : query.srcPort;
      for (const arg of args) {
        if (matchPortSpec(port, arg.replaceAll(":", "-"))) return "match";
      }
      return "no_match";
    }
    case "l4proto":
      return args.some((arg) => network !== "" && arg.toLowerCase() === network)
        ? "match"
        : "no_match";
    case "pname":
      return args.some((arg) => process !== "" && arg.toLowerCase() === process)
        ? "match"
        : "no_match";
    case "domain": {
      let sawExternal = false;
      for (const rawArg of args) {
        const lower = rawArg.toLowerCase();
        if (lower.startsWith("geosite:")) {
          sawExternal = true;
          continue;
        }
        if (!domain) continue;
        if (lower.startsWith("full:")) {
          if (domain === lower.slice(5)) return "match";
        } else if (lower.startsWith("suffix:")) {
          const suffix = lower.slice(7);
          if (domain === suffix || domain.endsWith(`.${suffix}`)) return "match";
        } else if (lower.startsWith("keyword:")) {
          if (domain.includes(lower.slice(8))) return "match";
        } else if (lower.startsWith("regexp:")) {
          if (safeRegexMatch(rawArg.slice(7), domain)) return "match";
        } else if (domain === lower || domain.endsWith(`.${lower}`)) {
          return "match";
        }
      }
      return sawExternal ? "external" : "no_match";
    }
    default:
      return "unsupported";
  }
}

function combineAnd(left: EvalVerdict, right: EvalVerdict): EvalVerdict {
  if (left === "no_match" || right === "no_match") return "no_match";
  if (left === "match" && right === "match") return "match";
  if (left === "unsupported" || right === "unsupported") return "unsupported";
  return "external";
}

function combineOr(left: EvalVerdict, right: EvalVerdict): EvalVerdict {
  if (left === "match" || right === "match") return "match";
  if (left === "no_match" && right === "no_match") return "no_match";
  if (left === "unsupported" || right === "unsupported") return "unsupported";
  return "external";
}

type HonkToken =
  | { kind: "op"; value: "&&" | "||" | "!" | "(" | ")" }
  | { kind: "ident"; value: string }
  | { kind: "call"; name: string; args: string };

function tokenizeHonkExpr(expr: string): HonkToken[] | null {
  const tokens: HonkToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i] ?? "";
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (expr.startsWith("&&", i)) {
      tokens.push({ kind: "op", value: "&&" });
      i += 2;
      continue;
    }
    if (expr.startsWith("||", i)) {
      tokens.push({ kind: "op", value: "||" });
      i += 2;
      continue;
    }
    if (ch === "!" || ch === "(" || ch === ")") {
      tokens.push({ kind: "op", value: ch });
      i++;
      continue;
    }
    if (/[a-zA-Z0-9_-]/.test(ch)) {
      let end = i;
      while (end < expr.length && /[a-zA-Z0-9_-]/.test(expr[end] ?? "")) end++;
      const name = expr.slice(i, end);
      let j = end;
      while (j < expr.length && /\s/.test(expr[j] ?? "")) j++;
      if (expr[j] === "(") {
        let depth = 1;
        let k = j + 1;
        let quote: string | null = null;
        while (k < expr.length && depth > 0) {
          const c = expr[k];
          if (quote) {
            if (c === "\\" && k + 1 < expr.length) {
              k += 2;
              continue;
            }
            if (c === quote) quote = null;
          } else if (c === "'" || c === '"') {
            quote = c;
          } else if (c === "(") {
            depth++;
          } else if (c === ")") {
            depth--;
          }
          k++;
        }
        if (depth !== 0) return null;
        tokens.push({ kind: "call", name, args: expr.slice(j + 1, k - 1) });
        i = k;
        continue;
      }
      tokens.push({ kind: "ident", value: name });
      i = end;
      continue;
    }
    return null;
  }
  return tokens;
}

function isOp(token: HonkToken | undefined, value: "&&" | "||" | "!" | "(" | ")"): boolean {
  return token?.kind === "op" && token.value === value;
}

function evaluateHonkExpression(rawPayload: string, query: MatchQuery): EvalVerdict {
  const expr = rawPayload.replace(/\s*->\s*.*$/, "").trim();
  if (!expr) return "unsupported";
  const tokens = tokenizeHonkExpr(expr);
  if (!tokens?.length) return "unsupported";

  const list = tokens;
  let pos = 0;
  function parseOr(): EvalVerdict {
    let val = parseAnd();
    while (isOp(list[pos], "||")) {
      pos++;
      val = combineOr(val, parseAnd());
    }
    return val;
  }
  function parseAnd(): EvalVerdict {
    let val = parseUnary();
    while (isOp(list[pos], "&&")) {
      pos++;
      val = combineAnd(val, parseUnary());
    }
    return val;
  }
  function parseUnary(): EvalVerdict {
    if (isOp(list[pos], "!")) {
      pos++;
      const inner = parseUnary();
      if (inner === "match") return "no_match";
      if (inner === "no_match") return "match";
      return inner;
    }
    return parsePrimary();
  }
  function parsePrimary(): EvalVerdict {
    const tok = list[pos];
    if (!tok) return "unsupported";
    if (isOp(tok, "(")) {
      pos++;
      const inner = parseOr();
      if (!isOp(list[pos], ")")) {
        return "unsupported";
      }
      pos++;
      return inner;
    }
    if (tok.kind === "ident") {
      pos++;
      return tok.value.toLowerCase() === "fallback" ? "match" : "unsupported";
    }
    if (tok.kind === "call") {
      pos++;
      return evalHonkPredicate(tok.name, tok.args, query);
    }
    return "unsupported";
  }

  const verdict = parseOr();
  return pos === list.length ? verdict : "unsupported";
}

function isHonkLikePayload(payload: string): boolean {
  return (
    payload.includes("->") ||
    /\b(?:dip|sip|dport|sport|domain|l4proto|pname)\s*\(/i.test(payload) ||
    /^\s*fallback\b/i.test(payload)
  );
}

export function evaluateRules(
  rules: RuntimeRuleInput[],
  query: MatchQuery,
  options?: EvaluateOptions,
): MatchResult {
  const domain = query.domain?.trim().toLowerCase() ?? "";
  const ip = query.ip?.trim() ?? "";
  const srcIP = query.srcIP?.trim() ?? "";
  const process = query.process?.trim().toLowerCase() ?? "";
  const network = query.network?.toLowerCase() ?? "";
  let skippedExternalRules = 0;
  let skippedUnsupportedRules = 0;

  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!rule || rule.disabled) continue;
    const norm = normalizeRuleType(rule.type);
    const payload = rule.payload.trim().replace(/,no-resolve$/i, "");

    if (externalRuleTypes.has(norm)) {
      skippedExternalRules++;
      continue;
    }

    if (
      !knownClashRuleTypes.has(norm) &&
      (options?.backendKind === "honk" || isHonkLikePayload(rule.payload))
    ) {
      const verdict = evaluateHonkExpression(rule.payload, query);
      if (verdict === "match") {
        return {
          matchedRule: rule,
          matchedIndex: i,
          skippedExternalRules,
          skippedUnsupportedRules,
        };
      }
      if (verdict === "external") skippedExternalRules++;
      else if (verdict === "unsupported") skippedUnsupportedRules++;
      continue;
    }

    let matched = false;
    switch (norm) {
      case "DOMAIN":
        matched = !!domain && domain === payload.toLowerCase();
        break;
      case "DOMAINSUFFIX": {
        const suffix = payload.toLowerCase();
        matched = !!domain && (domain === suffix || domain.endsWith(`.${suffix}`));
        break;
      }
      case "DOMAINKEYWORD":
        matched = !!domain && domain.includes(payload.toLowerCase());
        break;
      case "DOMAINREGEX":
        matched = !!domain && safeRegexMatch(payload, domain);
        break;
      case "IPCIDR":
      case "IPCIDR6":
        matched = !!ip && matchCIDR(ip, payload);
        break;
      case "SRCIPCIDR":
        matched = !!srcIP && matchCIDR(srcIP, payload);
        break;
      case "DSTPORT":
        matched = matchPortSpec(query.dstPort, payload);
        break;
      case "SRCPORT":
        matched = matchPortSpec(query.srcPort, payload);
        break;
      case "PROCESSNAME":
        matched = !!process && process === payload.toLowerCase();
        break;
      case "NETWORK":
        matched = !!network && network === payload.toLowerCase();
        break;
      case "MATCH":
        matched = true;
        break;
      default:
        skippedUnsupportedRules++;
        continue;
    }

    if (matched) {
      return {
        matchedRule: rule,
        matchedIndex: i,
        skippedExternalRules,
        skippedUnsupportedRules,
      };
    }
  }

  return {
    matchedRule: null,
    matchedIndex: -1,
    skippedExternalRules,
    skippedUnsupportedRules,
  };
}
