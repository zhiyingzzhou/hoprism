import { type Document, isAlias, isMap, parseDocument } from "yaml";
import { tr } from "../../i18n/messages.ts";

export type DnsField = {
  name: string;
  label: string;
  kind: "list" | "text" | "map" | "flag" | readonly string[];
  hint?: string;
  example?: string;
};

export const dnsSections: { label: string; fields: DnsField[] }[] = [
  {
    get label() {
      return tr("cfg.dnsSecSettings");
    },
    fields: [
      {
        name: "enable",
        get label() {
          return tr("cfg.dnsEnable");
        },
        kind: "flag",
      },
      {
        name: "listen",
        get label() {
          return tr("cfg.dnsListen");
        },
        kind: "text",
        example: ":53",
      },
      {
        name: "enhanced-mode",
        get label() {
          return tr("cfg.dnsEnhancedMode");
        },
        kind: ["fake-ip", "redir-host"],
      },
      {
        name: "fake-ip-range",
        get label() {
          return tr("cfg.dnsFakeIpRange");
        },
        kind: "text",
        example: "198.18.0.1/16",
      },
      {
        name: "fake-ip-range6",
        get label() {
          return tr("cfg.dnsFakeIpRange6");
        },
        kind: "text",
        example: "fdfe:dcba:9876::1/64",
      },
      {
        name: "fake-ip-filter-mode",
        get label() {
          return tr("cfg.dnsFakeIpFilterMode");
        },
        kind: ["blacklist", "whitelist"],
      },
      {
        name: "ipv6",
        label: "IPv6",
        kind: "flag",
        get hint() {
          return tr("cfg.dnsIpv6Hint");
        },
      },
      {
        name: "prefer-h3",
        get label() {
          return tr("cfg.dnsPreferH3");
        },
        kind: "flag",
        get hint() {
          return tr("cfg.dnsPreferH3Hint");
        },
      },
      {
        name: "respect-rules",
        get label() {
          return tr("cfg.dnsRespectRules");
        },
        kind: "flag",
        get hint() {
          return tr("cfg.dnsRespectRulesHint");
        },
      },
      {
        name: "use-hosts",
        get label() {
          return tr("cfg.dnsUseHosts");
        },
        kind: "flag",
        get hint() {
          return tr("cfg.dnsUseHostsHint");
        },
      },
      {
        name: "use-system-hosts",
        get label() {
          return tr("cfg.dnsUseSystemHosts");
        },
        kind: "flag",
        get hint() {
          return tr("cfg.dnsUseSystemHostsHint");
        },
      },
      {
        name: "direct-nameserver-follow-policy",
        get label() {
          return tr("cfg.dnsDirectNsFollowPolicy");
        },
        kind: "flag",
        get hint() {
          return tr("cfg.dnsDirectNsFollowPolicyHint");
        },
      },
      {
        name: "default-nameserver",
        get label() {
          return tr("cfg.dnsDefaultNameserver");
        },
        kind: "list",
        get hint() {
          return tr("cfg.dnsDefaultNameserverHint");
        },
        example: "system, 223.6.6.6, 8.8.8.8",
      },
      {
        name: "nameserver",
        get label() {
          return tr("cfg.dnsNameserver");
        },
        kind: "list",
        get hint() {
          return tr("cfg.dnsNameserverHint");
        },
        example: "8.8.8.8, https://doh.pub/dns-query, https://dns.alidns.com/dns-query",
      },
      {
        name: "fallback",
        get label() {
          return tr("cfg.dnsFallback");
        },
        kind: "list",
        get hint() {
          return tr("cfg.dnsFallbackHint");
        },
        example: "https://dns.alidns.com/dns-query, https://dns.google/dns-query",
      },
      {
        name: "proxy-server-nameserver",
        get label() {
          return tr("cfg.dnsProxyServerNs");
        },
        kind: "list",
        get hint() {
          return tr("cfg.dnsProxyServerNsHint");
        },
        example: "https://doh.pub/dns-query, https://dns.alidns.com/dns-query",
      },
      {
        name: "direct-nameserver",
        get label() {
          return tr("cfg.dnsDirectNs");
        },
        kind: "list",
        get hint() {
          return tr("cfg.dnsDirectNsHint");
        },
        example: "system, 223.6.6.6",
      },
      {
        name: "fake-ip-filter",
        get label() {
          return tr("cfg.dnsFakeIpFilter");
        },
        kind: "list",
        get hint() {
          return tr("cfg.dnsFakeIpFilterHint");
        },
        example: "*.lan, *.local, localhost.ptlogin2.qq.com",
      },
      {
        name: "nameserver-policy",
        get label() {
          return tr("cfg.dnsNameserverPolicy");
        },
        kind: "map",
        get hint() {
          return tr("cfg.dnsNameserverPolicyHint");
        },
        example:
          "+.arpa=10.0.0.1, rule-set:cn=https://doh.pub/dns-query;https://dns.alidns.com/dns-query",
      },
    ],
  },
  {
    get label() {
      return tr("cfg.dnsSecFallbackFilter");
    },
    fields: [
      {
        name: "fallback-filter.geoip",
        get label() {
          return tr("cfg.dnsGeoipFilter");
        },
        kind: "flag",
        get hint() {
          return tr("cfg.dnsGeoipFilterHint");
        },
      },
      {
        name: "fallback-filter.geoip-code",
        get label() {
          return tr("cfg.dnsGeoipCode");
        },
        kind: "text",
        example: "CN",
      },
      {
        name: "fallback-filter.ipcidr",
        get label() {
          return tr("cfg.dnsFallbackIpCidr");
        },
        kind: "list",
        get hint() {
          return tr("cfg.dnsFallbackIpCidrHint");
        },
        example: "240.0.0.0/4, 127.0.0.1/8",
      },
      {
        name: "fallback-filter.domain",
        get label() {
          return tr("cfg.dnsFallbackDomain");
        },
        kind: "list",
        get hint() {
          return tr("cfg.dnsFallbackDomainHint");
        },
        example: "+.google.com, +.facebook.com, +.youtube.com",
      },
    ],
  },
  {
    get label() {
      return tr("cfg.dnsSecHosts");
    },
    fields: [
      {
        name: "hosts",
        label: "Hosts",
        kind: "map",
        get hint() {
          return tr("cfg.dnsHostsHint");
        },
        example: "*.clash.dev=127.0.0.1, alpha.clash.dev=::1, test.com=1.1.1.1;2.2.2.2",
      },
    ],
  },
];

const fields = dnsSections.flatMap((section) => section.fields);
const fieldPath = (field: DnsField) =>
  field.name === "hosts" ? ["hosts"] : ["dns", ...field.name.split(".")];

export function readDnsDocument(content: string): Document {
  if (content.length > 65536 || new TextEncoder().encode(content).length > 65536)
    throw Error(tr("cfg.dnsTooLarge"));
  const document: Document = parseDocument(content);
  if (document.errors.length) throw document.errors[0];
  if (document.contents === null) {
    document.contents = document.createNode({});
  } else {
    if (!isMap(document.contents)) throw Error(tr("cfg.dnsNeedsMapping"));
    for (const { key, value } of document.contents.items) {
      const target = isAlias(value) ? value.resolve(document) : value;
      if (!["dns", "hosts"].includes(String(key)) || !isMap(target))
        throw Error(tr("cfg.dnsAllowedTopKeys"));
    }
  }
  return document;
}

export function dnsFormValues(content: string): Record<string, string> {
  const model = readDnsDocument(content).toJS();
  return Object.fromEntries(
    fields.map((field) => {
      const value = fieldPath(field).reduce((object, key) => object?.[key], model);
      if (value == null) return [field.name, ""];
      if (field.kind === "map") {
        return [
          field.name,
          Object.entries(value)
            .map(
              ([domain, servers]) =>
                `${domain}=${Array.isArray(servers) ? servers.join(";") : servers}`,
            )
            .join(", "),
        ];
      }
      const separator =
        field.name === "fake-ip-filter" && model.dns?.["fake-ip-filter-mode"] === "rule"
          ? "\n"
          : ", ";
      return [field.name, Array.isArray(value) ? value.join(separator) : String(value)];
    }),
  );
}

export function parseDnsFormValues(content: string): {
  values: Record<string, string>;
  error: Error | null;
} {
  try {
    return { values: dnsFormValues(content), error: null };
  } catch (problem) {
    return {
      values: {},
      error: problem instanceof Error ? problem : new Error(String(problem)),
    };
  }
}

function dnsTargets(raw: string, field: DnsField): Map<string, string | string[]> {
  const targets = new Map<string, string | string[]>();
  const separator = /[,\n]/g;
  let cursor = 0;
  while (cursor < raw.length) {
    const assignment = raw.indexOf("=", cursor);
    separator.lastIndex = assignment + 1;
    const end = separator.exec(raw)?.index ?? raw.length;
    const domain = raw.slice(cursor, assignment).trim();
    const servers = raw
      .slice(assignment + 1, end)
      .split(";")
      .map((server) => server.trim());
    if (assignment < 0 || !domain || domain.includes("\n") || servers.some((server) => !server))
      throw Error(tr("cfg.dnsMapFormatError", { label: field.label }));
    if (targets.has(domain))
      throw Error(tr("cfg.dnsMapDuplicateDomain", { label: field.label, domain }));
    targets.set(domain, servers.length === 1 ? (servers[0] ?? "") : servers);
    cursor = end + 1;
  }
  return targets;
}

export function writeDnsFields(content: string, edits: Record<string, string>): string {
  if (!Object.keys(edits).length) return content;
  const document = readDnsDocument(content);
  const filterMode = edits["fake-ip-filter-mode"] ?? document.getIn(["dns", "fake-ip-filter-mode"]);
  for (const field of fields) {
    if (!Object.hasOwn(edits, field.name)) continue;
    const raw = (edits[field.name] ?? "").trim();
    const path = fieldPath(field);
    if (!raw) {
      document.deleteIn(path);
      for (let depth = path.length - 1; depth > 0; depth--) {
        const parent = path.slice(0, depth);
        const map = document.getIn(parent, true);
        if (!isMap(map) || map.items.length) break;
        document.deleteIn(parent);
      }
    } else if (field.kind === "map") {
      document.setIn(path, document.createNode(dnsTargets(raw, field)));
    } else if (field.kind === "list") {
      const separator =
        field.name === "fake-ip-filter" && filterMode === "rule" ? /\r?\n/ : /[,\n]/;
      const entries = raw
        .split(separator)
        .map((entry) => entry.trim())
        .filter(Boolean);
      document.setIn(path, document.createNode(entries));
    } else {
      document.setIn(path, field.kind === "flag" ? raw === "true" : raw);
    }
  }
  return isMap(document.contents) && !document.contents.items.length ? "" : document.toString();
}
