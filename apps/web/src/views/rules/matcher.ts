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

function compileSafeRegex(pattern: string): RE2JS | null {
  if (!pattern || pattern.length > maxRegexPatternLength) return null;
  if (nestedQuantifierPattern.test(pattern)) return null;
  try {
    return RE2JS.compile(pattern, RE2JS.CASE_INSENSITIVE);
  } catch {
    return null;
  }
}

function safeRegexMatch(pattern: string, input: string): boolean {
  const compiled = compileSafeRegex(pattern);
  return compiled ? compiled.test(input) : false;
}

type CIDR4 = { addr: number; prefix: number };
type CIDR6 = { addr: bigint; prefix: number };

function parseCIDR4(cidr: string): CIDR4 | null {
  const [netRaw, prefixRaw] = cidr.trim().split("/");
  if (!netRaw || !prefixRaw || !/^\d+$/.test(prefixRaw)) return null;
  const prefix = Number(prefixRaw);
  if (prefix < 0 || prefix > 32) return null;
  const addr = parseIPv4(netRaw);
  if (addr === null) return null;
  return { addr, prefix };
}

function parseCIDR6(cidr: string): CIDR6 | null {
  const [netRaw, prefixRaw] = cidr.trim().split("/");
  if (!netRaw || !prefixRaw || !/^\d+$/.test(prefixRaw)) return null;
  const prefix = Number(prefixRaw);
  if (prefix < 0 || prefix > 128) return null;
  const addr = parseIPv6(netRaw);
  if (addr === null) return null;
  return { addr, prefix };
}

type TrieNode = {
  minIndex: number;
  zero: TrieNode | null;
  one: TrieNode | null;
};

function createTrieNode(): TrieNode {
  return { minIndex: INF, zero: null, one: null };
}

const INF = 0x7fffffff;

class IPv4RadixTrie {
  root: TrieNode | null = null;
  insert(addr: number, prefix: number, index: number) {
    if (!this.root) this.root = createTrieNode();
    let node = this.root;
    for (let bit = 31; bit >= 32 - prefix; bit--) {
      if ((addr >>> bit) & 1) {
        if (!node.one) node.one = createTrieNode();
        node = node.one;
      } else {
        if (!node.zero) node.zero = createTrieNode();
        node = node.zero;
      }
    }
    if (index < node.minIndex) node.minIndex = index;
  }
  match(addr: number, bestLimit: number): number {
    let node = this.root;
    let best = bestLimit;
    if (!node) return best;
    if (node.minIndex < best) best = node.minIndex;
    for (let bit = 31; bit >= 0; bit--) {
      node = (addr >>> bit) & 1 ? node.one : node.zero;
      if (!node) break;
      if (node.minIndex < best) best = node.minIndex;
    }
    return best;
  }
}

class IPv6RadixTrie {
  root: TrieNode | null = null;
  insert(addr: bigint, prefix: number, index: number) {
    if (!this.root) this.root = createTrieNode();
    let node = this.root;
    for (let bit = 127; bit >= 128 - prefix; bit--) {
      const b = (addr >> BigInt(bit)) & 1n;
      if (b === 1n) {
        if (!node.one) node.one = createTrieNode();
        node = node.one;
      } else {
        if (!node.zero) node.zero = createTrieNode();
        node = node.zero;
      }
    }
    if (index < node.minIndex) node.minIndex = index;
  }
  match(addr: bigint, bestLimit: number): number {
    let node = this.root;
    let best = bestLimit;
    if (!node) return best;
    if (node.minIndex < best) best = node.minIndex;
    for (let bit = 127; bit >= 0; bit--) {
      const b = (addr >> BigInt(bit)) & 1n;
      node = b === 1n ? node.one : node.zero;
      if (!node) break;
      if (node.minIndex < best) best = node.minIndex;
    }
    return best;
  }
}

function fillPortTable(table: Int32Array, spec: string, index: number) {
  for (const seg of spec.split("/")) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    if (trimmed.includes("-")) {
      const [lo, hi] = trimmed.split("-").map(Number);
      if (lo === undefined || hi === undefined || !Number.isFinite(lo) || !Number.isFinite(hi))
        continue;
      const start = Math.max(1, Math.ceil(lo));
      const end = Math.min(65535, Math.floor(hi));
      for (let p = start; p <= end; p++) {
        if (index < (table[p] as number)) table[p] = index;
      }
    } else {
      const p = Number(trimmed);
      if (Number.isInteger(p) && p >= 1 && p <= 65535 && index < (table[p] as number)) {
        table[p] = index;
      }
    }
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

function isHonkLikePayload(payload: string): boolean {
  return (
    payload.includes("->") ||
    /\b(?:dip|sip|dport|sport|domain|l4proto|pname)\s*\(/i.test(payload) ||
    /^\s*fallback\b/i.test(payload)
  );
}

type FallbackEntry =
  | { kind: "regex"; index: number; regex: RE2JS }
  | { kind: "honk"; index: number; ast: HonkNode };

type HonkNode =
  | { kind: "or"; left: HonkNode; right: HonkNode }
  | { kind: "and"; left: HonkNode; right: HonkNode }
  | { kind: "not"; inner: HonkNode }
  | { kind: "fallback" }
  | { kind: "call"; fn: string; args: string[] }
  | { kind: "unsupported" };

function parseHonkAST(rawPayload: string): HonkNode {
  const expr = rawPayload.replace(/\s*->\s*.*$/, "").trim();
  if (!expr) return { kind: "unsupported" };
  const tokens = tokenizeHonkExpr(expr);
  if (!tokens?.length) return { kind: "unsupported" };
  const list = tokens;
  let pos = 0;
  function parseOr(): HonkNode {
    let val = parseAnd();
    while (isOp(list[pos], "||")) {
      pos++;
      val = { kind: "or", left: val, right: parseAnd() };
    }
    return val;
  }
  function parseAnd(): HonkNode {
    let val = parseUnary();
    while (isOp(list[pos], "&&")) {
      pos++;
      val = { kind: "and", left: val, right: parseUnary() };
    }
    return val;
  }
  function parseUnary(): HonkNode {
    if (isOp(list[pos], "!")) {
      pos++;
      return { kind: "not", inner: parseUnary() };
    }
    return parsePrimary();
  }
  function parsePrimary(): HonkNode {
    const tok = list[pos];
    if (!tok) return { kind: "unsupported" };
    if (isOp(tok, "(")) {
      pos++;
      const inner = parseOr();
      if (!isOp(list[pos], ")")) return { kind: "unsupported" };
      pos++;
      return inner;
    }
    if (tok.kind === "ident") {
      pos++;
      return tok.value.toLowerCase() === "fallback"
        ? { kind: "fallback" }
        : { kind: "unsupported" };
    }
    if (tok.kind === "call") {
      pos++;
      return { kind: "call", fn: tok.name.toLowerCase(), args: splitArgs(tok.args) };
    }
    return { kind: "unsupported" };
  }
  const node = parseOr();
  return pos === list.length ? node : { kind: "unsupported" };
}

function evalHonkAST(
  node: HonkNode,
  domain: string,
  ip: string,
  srcIP: string,
  process: string,
  network: string,
  dstPort: number | undefined,
  srcPort: number | undefined,
): EvalVerdict {
  switch (node.kind) {
    case "fallback":
      return "match";
    case "unsupported":
      return "unsupported";
    case "not": {
      const inner = evalHonkAST(node.inner, domain, ip, srcIP, process, network, dstPort, srcPort);
      if (inner === "match") return "no_match";
      if (inner === "no_match") return "match";
      return inner;
    }
    case "or": {
      const left = evalHonkAST(node.left, domain, ip, srcIP, process, network, dstPort, srcPort);
      if (left === "match") return "match";
      return combineOr(
        left,
        evalHonkAST(node.right, domain, ip, srcIP, process, network, dstPort, srcPort),
      );
    }
    case "and": {
      const left = evalHonkAST(node.left, domain, ip, srcIP, process, network, dstPort, srcPort);
      if (left === "no_match") return "no_match";
      return combineAnd(
        left,
        evalHonkAST(node.right, domain, ip, srcIP, process, network, dstPort, srcPort),
      );
    }
    case "call": {
      switch (node.fn) {
        case "dip":
        case "sip": {
          const target = node.fn === "dip" ? ip : srcIP;
          let sawExternal = false;
          for (const arg of node.args) {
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
          const port = node.fn === "dport" ? dstPort : srcPort;
          for (const arg of node.args) {
            if (matchPortSpec(port, arg.replaceAll(":", "-"))) return "match";
          }
          return "no_match";
        }
        case "l4proto":
          return node.args.some((arg) => network !== "" && arg.toLowerCase() === network)
            ? "match"
            : "no_match";
        case "pname":
          return node.args.some((arg) => process !== "" && arg.toLowerCase() === process)
            ? "match"
            : "no_match";
        case "domain": {
          let sawExternal = false;
          for (const rawArg of node.args) {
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
  }
}

type KeywordEntry = { kw: string; index: number };

export type CompiledRuleMatcher = {
  match: (query: MatchQuery) => MatchResult;
};

export function compileRuleMatcher(
  rules: RuntimeRuleInput[],
  options?: EvaluateOptions,
): CompiledRuleMatcher {
  const exactDomain = new Map<string, number>();
  const domainSuffix = new Map<string, number>();
  const kw3Gram = new Map<string, KeywordEntry[]>();
  const kwShort: KeywordEntry[] = [];
  const ip4Trie = new IPv4RadixTrie();
  const ip6Trie = new IPv6RadixTrie();
  const srcIp4Trie = new IPv4RadixTrie();
  const srcIp6Trie = new IPv6RadixTrie();
  const dstPortTable = new Int32Array(65536).fill(INF);
  const srcPortTable = new Int32Array(65536).fill(INF);
  const processMap = new Map<string, number>();
  const networkMap = new Map<string, number>();
  const fallback: FallbackEntry[] = [];
  const extPrefix = new Uint32Array(rules.length + 1);
  const unsupPrefix = new Uint32Array(rules.length + 1);
  let hasDstPort = false;
  let hasSrcPort = false;
  let firstMatch = INF;
  const isHonkBackend = options?.backendKind === "honk";

  for (let i = 0; i < rules.length; i++) {
    let ext = extPrefix[i] as number;
    let unsup = unsupPrefix[i] as number;
    const rule = rules[i];
    if (!rule || rule.disabled) {
      extPrefix[i + 1] = ext;
      unsupPrefix[i + 1] = unsup;
      continue;
    }
    const norm = normalizeRuleType(rule.type);
    const payload = rule.payload.trim().replace(/,no-resolve$/i, "");

    if (externalRuleTypes.has(norm)) {
      ext++;
      extPrefix[i + 1] = ext;
      unsupPrefix[i + 1] = unsup;
      continue;
    }

    if (!knownClashRuleTypes.has(norm) && (isHonkBackend || isHonkLikePayload(rule.payload))) {
      fallback.push({ kind: "honk", index: i, ast: parseHonkAST(rule.payload) });
      extPrefix[i + 1] = ext;
      unsupPrefix[i + 1] = unsup;
      continue;
    }

    switch (norm) {
      case "DOMAIN": {
        const key = payload.toLowerCase();
        if (key && !exactDomain.has(key)) exactDomain.set(key, i);
        break;
      }
      case "DOMAINSUFFIX": {
        const key = payload.toLowerCase();
        if (key && !domainSuffix.has(key)) domainSuffix.set(key, i);
        break;
      }
      case "DOMAINKEYWORD": {
        const kw = payload.toLowerCase();
        if (!kw) {
          if (i < firstMatch) firstMatch = i;
        } else if (kw.length < 3) {
          kwShort.push({ kw, index: i });
        } else {
          const gram = kw.slice(0, 3);
          let list = kw3Gram.get(gram);
          if (!list) {
            list = [];
            kw3Gram.set(gram, list);
          }
          list.push({ kw, index: i });
        }
        break;
      }
      case "DOMAINREGEX": {
        const regex = compileSafeRegex(payload);
        if (regex) fallback.push({ kind: "regex", index: i, regex });
        break;
      }
      case "IPCIDR":
      case "IPCIDR6": {
        const v4 = parseCIDR4(payload);
        if (v4) {
          ip4Trie.insert(v4.addr, v4.prefix, i);
        } else {
          const v6 = parseCIDR6(payload);
          if (v6) ip6Trie.insert(v6.addr, v6.prefix, i);
        }
        break;
      }
      case "SRCIPCIDR": {
        const v4 = parseCIDR4(payload);
        if (v4) {
          srcIp4Trie.insert(v4.addr, v4.prefix, i);
        } else {
          const v6 = parseCIDR6(payload);
          if (v6) srcIp6Trie.insert(v6.addr, v6.prefix, i);
        }
        break;
      }
      case "DSTPORT":
        hasDstPort = true;
        fillPortTable(dstPortTable, payload, i);
        break;
      case "SRCPORT":
        hasSrcPort = true;
        fillPortTable(srcPortTable, payload, i);
        break;
      case "PROCESSNAME": {
        const key = payload.toLowerCase();
        if (key && !processMap.has(key)) processMap.set(key, i);
        break;
      }
      case "NETWORK": {
        const key = payload.toLowerCase();
        if (key && !networkMap.has(key)) networkMap.set(key, i);
        break;
      }
      case "MATCH":
        if (i < firstMatch) firstMatch = i;
        break;
      default:
        unsup++;
        break;
    }

    extPrefix[i + 1] = ext;
    unsupPrefix[i + 1] = unsup;
  }

  return {
    match(query: MatchQuery): MatchResult {
      const domain = query.domain?.trim().toLowerCase() ?? "";
      const ip = query.ip?.trim() ?? "";
      const srcIP = query.srcIP?.trim() ?? "";
      const process = query.process?.trim().toLowerCase() ?? "";
      const network = query.network?.toLowerCase() ?? "";
      const dstPort = query.dstPort;
      const srcPort = query.srcPort;

      let best = firstMatch;

      if (domain) {
        const exact = exactDomain.get(domain);
        if (exact !== undefined && exact < best) best = exact;

        if (domainSuffix.size > 0) {
          const full = domainSuffix.get(domain);
          if (full !== undefined && full < best) best = full;
          let dot = domain.indexOf(".");
          while (dot !== -1) {
            const sub = domain.slice(dot + 1);
            const idx = domainSuffix.get(sub);
            if (idx !== undefined && idx < best) best = idx;
            dot = domain.indexOf(".", dot + 1);
          }
        }

        if (kwShort.length > 0) {
          for (let k = 0; k < kwShort.length; k++) {
            const entry = kwShort[k] as KeywordEntry;
            if (entry.index >= best) break;
            if (domain.includes(entry.kw)) {
              best = entry.index;
              break;
            }
          }
        }

        if (kw3Gram.size > 0 && domain.length >= 3) {
          for (let pos = 0; pos <= domain.length - 3; pos++) {
            const list = kw3Gram.get(domain.slice(pos, pos + 3));
            if (!list) continue;
            for (let k = 0; k < list.length; k++) {
              const entry = list[k] as KeywordEntry;
              if (entry.index >= best) break;
              if (domain.includes(entry.kw)) {
                best = entry.index;
                break;
              }
            }
          }
        }
      }

      if (ip) {
        const v4 = parseIPv4(ip);
        if (v4 !== null) {
          if (ip4Trie.root) best = ip4Trie.match(v4, best);
        } else {
          const v6 = parseIPv6(ip);
          if (v6 !== null && ip6Trie.root) best = ip6Trie.match(v6, best);
        }
      }

      if (srcIP) {
        const v4 = parseIPv4(srcIP);
        if (v4 !== null) {
          if (srcIp4Trie.root) best = srcIp4Trie.match(v4, best);
        } else {
          const v6 = parseIPv6(srcIP);
          if (v6 !== null && srcIp6Trie.root) best = srcIp6Trie.match(v6, best);
        }
      }

      if (hasDstPort && dstPort && dstPort >= 1 && dstPort <= 65535 && Number.isInteger(dstPort)) {
        const idx = dstPortTable[dstPort] as number;
        if (idx < best) best = idx;
      }

      if (hasSrcPort && srcPort && srcPort >= 1 && srcPort <= 65535 && Number.isInteger(srcPort)) {
        const idx = srcPortTable[srcPort] as number;
        if (idx < best) best = idx;
      }

      if (process) {
        const idx = processMap.get(process);
        if (idx !== undefined && idx < best) best = idx;
      }

      if (network) {
        const idx = networkMap.get(network);
        if (idx !== undefined && idx < best) best = idx;
      }

      let dynExt = 0;
      let dynUnsup = 0;
      for (let k = 0; k < fallback.length; k++) {
        const entry = fallback[k] as FallbackEntry;
        if (entry.index >= best) break;
        if (entry.kind === "regex") {
          if (domain && entry.regex.test(domain)) {
            best = entry.index;
            break;
          }
        } else {
          const verdict = evalHonkAST(
            entry.ast,
            domain,
            ip,
            srcIP,
            process,
            network,
            dstPort,
            srcPort,
          );
          if (verdict === "match") {
            best = entry.index;
            break;
          }
          if (verdict === "external") dynExt++;
          else if (verdict === "unsupported") dynUnsup++;
        }
      }

      const limit = best === INF ? rules.length : best;
      const skippedExternalRules = (extPrefix[limit] as number) + dynExt;
      const skippedUnsupportedRules = (unsupPrefix[limit] as number) + dynUnsup;
      if (best === INF) {
        return {
          matchedRule: null,
          matchedIndex: -1,
          skippedExternalRules,
          skippedUnsupportedRules,
        };
      }
      return {
        matchedRule: rules[best] ?? null,
        matchedIndex: best,
        skippedExternalRules,
        skippedUnsupportedRules,
      };
    },
  };
}

const matcherCache = new WeakMap<RuntimeRuleInput[], Map<string, CompiledRuleMatcher>>();

export function evaluateRules(
  rules: RuntimeRuleInput[],
  query: MatchQuery,
  options?: EvaluateOptions,
): MatchResult {
  const kindKey = options?.backendKind ?? "";
  let byKind = matcherCache.get(rules);
  let compiled = byKind?.get(kindKey);
  if (!compiled) {
    compiled = compileRuleMatcher(rules, options);
    if (!byKind) {
      byKind = new Map();
      matcherCache.set(rules, byKind);
    }
    byKind.set(kindKey, compiled);
  }
  return compiled.match(query);
}
