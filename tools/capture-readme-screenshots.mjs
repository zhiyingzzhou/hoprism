import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { chromium } from "@playwright/test";
import { WebSocketServer } from "ws";

const root = path.resolve(import.meta.dirname, "..");
const dist = path.join(root, "apps/web/dist");
const output = path.join(root, "docs/assets/screenshots");
const baseTime = new Date("2026-12-19T14:30:00Z");
const stamp = (seconds = 0) => new Date(+baseTime + seconds * 1000).toISOString();
const gb = (value) => Math.round(value * 1024 ** 3);
const mb = (value) => Math.round(value * 1024 ** 2);

const unlockServices = [
  "哔哩哔哩大陆",
  "哔哩哔哩港澳台",
  "Bahamut Anime",
  "ChatGPT Web",
  "Claude",
  "Disney+",
  "Gemini",
  "Muse AI",
  "Netflix",
  "Prime Video",
  "Spotify",
  "TikTok",
  "YouTube Premium",
];

// Realistic latency distribution spanning green (<250ms), blue (250-399ms), and amber (>=400ms).
// All Chinese labels are 100% localized and kept short so zero cards truncate with ellipsis.
const nodeSpecs = [
  ["🇭🇰", "香港 HK-01 · IEPL", "Hong Kong 01 · IEPL", "Trojan", 32],
  ["🇭🇰", "香港 HK-02 · BGP", "Hong Kong 02 · BGP", "VLESS", 41],
  ["🇹🇼", "台湾 TW-01 · HiNet", "Taiwan 01 · HiNet", "Shadowsocks", 47],
  ["🇯🇵", "东京 JP-01 · IIJ", "Tokyo 01 · IIJ", "Hysteria2", 56],
  ["🇯🇵", "大阪 JP-02 · 软银", "Osaka 02 · BBTEC", "VLESS", 64],
  ["🇸🇬", "新加坡 SG-01", "Singapore 01", "Trojan", 68],
  ["🇰🇷", "首尔 KR-01", "Seoul 01", "Shadowsocks", 79],
  ["🇺🇸", "圣何塞 US-01 · GIA", "San Jose 01 · GIA", "VLESS", 138],
  ["🇺🇸", "洛杉矶 US-02 · 家宽", "Los Angeles 02", "WireGuard", 154],
  ["🇨🇦", "温哥华 CA-01", "Vancouver 01", "VLESS", 162],
  ["🇬🇧", "伦敦 UK-01", "London 01", "Trojan", 218],
  ["🇩🇪", "法兰克福 DE-01", "Frankfurt 01", "Hysteria2", 276],
  ["🇳🇱", "阿姆斯特丹 NL-01", "Amsterdam 01", "Shadowsocks", 324],
  ["🇫🇷", "巴黎 FR-01", "Paris 01", "Trojan", 438],
  // Secondary subscription (Aperture Global)
  ["🇭🇰", "香港 HK-03 · 中转", "Hong Kong 03", "Trojan", 38],
  ["🇯🇵", "东京 JP-03 · 专线", "Tokyo 03", "VLESS", 61],
  ["🇸🇬", "新加坡 SG-02 · 中转", "Singapore 02", "Hysteria2", 73],
  ["🇺🇸", "洛杉矶 US-03", "Los Angeles 03", "Shadowsocks", 146],
  ["🇩🇪", "法兰克福 DE-02", "Frankfurt 02", "Trojan", 268],
  ["🇦🇺", "悉尼 AU-01", "Sydney 01", "VLESS", 184],
  // Self-hosted landing nodes (used for multi-hop exit chains)
  ["🇺🇸", "西雅图 US-04 · 家宽", "Seattle 04 · Home", "WireGuard", 159],
  ["🇯🇵", "东京 JP-04 · 家宽", "Tokyo 04 · Home", "WireGuard", 72],
  ["🇸🇬", "新加坡 SG-03 · VPS", "Singapore 03 · VPS", "VLESS", 85],
  ["🇩🇪", "法兰克福 DE-03 · VPS", "Frankfurt 03 · VPS", "Trojan", 284],
  ["🇺🇸", "圣何塞 US-05", "San Jose 05", "VLESS", 151],
];

function trafficSample(index) {
  const x = index / 59;
  const peak =
    Math.exp(-((x - 0.28) ** 2) / 0.012) * 11 + Math.exp(-((x - 0.76) ** 2) / 0.018) * 13;
  const jitter = Math.sin(index * 2.17) * 1.3 + Math.cos(index * 0.74) * 1.5;
  return {
    down: mb(index === 59 ? 14.6 : Math.max(4.2, Math.min(21.8, 6.5 + peak + jitter))),
    up: mb(index === 59 ? 1.3 : 1.4 + Math.sin(index * 0.39) * 0.7 + Math.cos(index * 1.73) * 0.3),
  };
}
const trafficHistory = Array.from({ length: 60 }, (_, index) => trafficSample(index));

// 24 distinct realistic hosts with authentic macOS/Linux process paths.
const connectionTemplates = [
  ["api.openai.com", "US", "DomainSuffix", "openai.com", 2, "ChatGPT", "/usr/local/bin/chatgpt"],
  ["github.com", "US", "GeoSite", "github", 4, "Google Chrome", "/usr/bin/google-chrome"],
  ["claude.ai", "US", "DomainSuffix", "claude.ai", 2, "Claude", "/usr/local/bin/claude"],
  ["rr3---sn-ogueln7z.googlevideo.com", "JP", "GeoSite", "youtube", 3, "Safari", "/usr/bin/safari"],
  ["registry.npmjs.org", "DE", "RuleSet", "developers", 4, "node", "/usr/local/bin/node"],
  [
    "api.github.com",
    "SG",
    "GeoSite",
    "github",
    4,
    "Code",
    "/Applications/Visual Studio Code.app/Contents/MacOS/Electron",
  ],
  [
    "gateway.discord.gg",
    "HK",
    "Match",
    "",
    0,
    "Discord",
    "/Applications/Discord.app/Contents/MacOS/Discord",
  ],
  ["cdn.jsdelivr.net", "TW", "Match", "", 0, "Google Chrome", "/usr/bin/google-chrome"],
  [
    "hub.docker.com",
    "US",
    "RuleSet",
    "developers",
    4,
    "Docker",
    "/Applications/Docker.app/Contents/MacOS/Docker",
  ],
  [
    "generativelanguage.googleapis.com",
    "US",
    "RuleSet",
    "ai-services",
    2,
    "Code",
    "/Applications/Visual Studio Code.app/Contents/MacOS/Electron",
  ],
  [
    "store.steampowered.com",
    "NL",
    "Match",
    "",
    0,
    "Steam",
    "/Applications/Steam.app/Contents/MacOS/steam_osx",
  ],
  ["icloud.com", "CN", "GeoIP", "CN", -1, "Safari", "/usr/bin/safari"],
  ["www.netflix.com", "JP", "RuleSet", "streaming", 3, "Safari", "/usr/bin/safari"],
  ["cdn.openai.com", "US", "DomainSuffix", "openai.com", 2, "ChatGPT", "/usr/local/bin/chatgpt"],
  ["raw.githubusercontent.com", "US", "GeoSite", "github", 4, "git", "/usr/bin/git"],
  [
    "api.anthropic.com",
    "US",
    "DomainSuffix",
    "anthropic.com",
    2,
    "Claude",
    "/usr/local/bin/claude",
  ],
  [
    "open.spotify.com",
    "HK",
    "RuleSet",
    "streaming",
    3,
    "Spotify",
    "/Applications/Spotify.app/Contents/MacOS/Spotify",
  ],
  [
    "ghcr.io",
    "US",
    "RuleSet",
    "developers",
    4,
    "Docker",
    "/Applications/Docker.app/Contents/MacOS/Docker",
  ],
  ["fonts.googleapis.com", "JP", "GeoSite", "google", 0, "Google Chrome", "/usr/bin/google-chrome"],
  ["linear.app", "US", "Match", "", 0, "Linear", "/Applications/Linear.app/Contents/MacOS/Linear"],
  ["slack.com", "SG", "Match", "", 0, "Slack", "/Applications/Slack.app/Contents/MacOS/Slack"],
  ["pypi.org", "DE", "RuleSet", "developers", 4, "python3", "/usr/bin/python3"],
  ["assets.apple.com", "HK", "GeoSite", "apple", -1, "Safari", "/usr/bin/safari"],
  ["api.figma.com", "US", "Match", "", 0, "Figma", "/Applications/Figma.app/Contents/MacOS/Figma"],
  ["video.twimg.com", "JP", "GeoSite", "twitter", 3, "Google Chrome", "/usr/bin/google-chrome"],
  ["cdn.cloudflare.net", "SG", "Match", "", 0, "node", "/usr/local/bin/node"],
  ["s3.amazonaws.com", "US", "Match", "", 0, "curl", "/usr/bin/curl"],
  ["repo.maven.apache.org", "DE", "RuleSet", "developers", 4, "java", "/usr/bin/java"],
];

// Atlas routes intentionally avoid putting CN/HK/TW next to each other so labels never collide.
// Origin SG -> relays HK & JP -> destinations US, DE, AU, JP, HK produces crisp global arcs.
const atlasTemplates = [
  ["api.openai.com", "US", "DomainSuffix", "openai.com", 2, "ChatGPT", "/usr/local/bin/chatgpt"],
  ["claude.ai", "US", "DomainSuffix", "claude.ai", 2, "Claude", "/usr/local/bin/claude"],
  [
    "generativelanguage.googleapis.com",
    "US",
    "RuleSet",
    "ai-services",
    2,
    "Code",
    "/Applications/Visual Studio Code.app/Contents/MacOS/Electron",
  ],
  ["github.com", "US", "GeoSite", "github", 4, "Google Chrome", "/usr/bin/google-chrome"],
  ["registry.npmjs.org", "DE", "RuleSet", "developers", 4, "node", "/usr/local/bin/node"],
  ["pypi.org", "DE", "RuleSet", "developers", 4, "python3", "/usr/bin/python3"],
  ["www.netflix.com", "JP", "RuleSet", "streaming", 3, "Safari", "/usr/bin/safari"],
  ["rr3---sn-ogueln7z.googlevideo.com", "JP", "GeoSite", "youtube", 3, "Safari", "/usr/bin/safari"],
  [
    "gateway.discord.gg",
    "HK",
    "Match",
    "",
    0,
    "Discord",
    "/Applications/Discord.app/Contents/MacOS/Discord",
  ],
  [
    "open.spotify.com",
    "HK",
    "RuleSet",
    "streaming",
    3,
    "Spotify",
    "/Applications/Spotify.app/Contents/MacOS/Spotify",
  ],
  ["cdn.sydney.edge.net", "AU", "Match", "", 0, "Google Chrome", "/usr/bin/google-chrome"],
  [
    "hub.docker.com",
    "US",
    "RuleSet",
    "developers",
    4,
    "Docker",
    "/Applications/Docker.app/Contents/MacOS/Docker",
  ],
];

function buildDataset(language, theme, scene) {
  const atlas = scene === "atlas-3d";
  const zh = language === "zh-CN";
  const local = (cn, en) => (zh ? cn : en);
  const groups = local(
    ["节点选择", "自动测速", "AI 服务", "流媒体", "开发与代码"],
    ["Proxy Select", "Auto Fastest", "AI Services", "Streaming", "Dev & GitHub"],
  );
  const nodes = nodeSpecs.map(([flag, cn, en, type, delay]) => ({
    name: `${flag} ${local(cn, en)}`,
    type,
    alive: true,
    udp: true,
    history: [{ delay, time: stamp(-60) }],
  }));
  const names = nodes.map((item) => item.name);
  const proxies = Object.fromEntries(nodes.map((node) => [node.name, node]));
  for (const name of ["DIRECT", "REJECT"]) {
    proxies[name] = {
      name,
      type: name === "DIRECT" ? "Direct" : "Reject",
      alive: true,
      history: [],
    };
  }
  const members = [
    names.slice(0, 14),
    names.slice(0, 8),
    [names[0], names[3], names[5], names[7], names[8]],
    [names[3], names[4], names[5], names[7], names[8]],
    [names[5], names[0], names[3], names[7]],
  ];
  groups.forEach((name, i) => {
    proxies[name] = {
      name,
      type: i === 1 ? "URLTest" : "Selector",
      now: names[[0, 0, 8, 3, 5][i]],
      all: members[i],
      alive: true,
      history: [{ delay: [32, 32, 154, 56, 68][i], time: stamp(-60) }],
    };
  });
  proxies.GLOBAL = {
    name: "GLOBAL",
    type: "Selector",
    now: groups[0],
    all: [...groups, ...names.slice(0, 14), "DIRECT"],
    alive: true,
  };
  const usage = (upload, download, total, days) => ({
    upload: gb(upload),
    download: gb(download),
    total: gb(total),
    expire: Math.floor(+baseTime / 1000) + days * 86400,
  });
  const profile = (id, name, nodeNames, remote, desc, quota, host) => ({
    id,
    name,
    nodes: nodeNames,
    groups: remote ? groups : [],
    remote,
    desc,
    updated: stamp(-4380),
    nextUpdate: remote ? stamp(17220) : undefined,
    interval: 360,
    status: "ok",
    autoUpdate: remote,
    host,
    usage: quota,
  });
  const profiles = [
    profile(
      "prof-cloudrelay",
      "CloudRelay Pro",
      [...names.slice(0, 8), ...names.slice(9, 14), names[24]],
      true,
      local("日常主力 · 亚太专线", "Primary · Asia-Pacific transit"),
      usage(48.2, 294.4, 500, 19),
      "sub.cloudrelay.net",
    ),
    profile(
      "prof-aperture",
      "Aperture Global",
      [...names.slice(14, 20), ...names.slice(3, 7)],
      true,
      local("备用全球网络", "Secondary global network"),
      usage(12.6, 75.8, 300, 27),
      "sub.aperture.net",
    ),
    profile(
      "prof-landing",
      local("自建落地节点", "Self-Hosted Landing"),
      [names[8], ...names.slice(20, 24)],
      false,
      local("家宽与 VPS 落地", "Residential and VPS exits"),
    ),
  ];

  // Compact diff so DNS changes, new WireGuard node, and all 4 AI rules fit inside the dialog.
  const currentYaml = `dns:\n  enable: true\n  enhanced-mode: redir-host\n  nameserver:\n    - 223.5.5.5\nproxies:\n  - name: ${names[0]}\n    type: trojan\nrules:\n  - GEOSITE,github,${groups[4]}\n  - MATCH,${groups[0]}\n`;
  const candidateYaml = `dns:\n  enable: true\n  enhanced-mode: fake-ip\n  nameserver:\n    - https://dns.google/dns-query\nproxies:\n  - name: ${names[0]}\n    type: trojan\n  - name: ${names[8]}\n    type: wireguard\n    server: 203.0.113.88\nrules:\n  - DOMAIN-SUFFIX,openai.com,${groups[2]}\n  - DOMAIN-SUFFIX,claude.ai,${groups[2]}\n  - DOMAIN-SUFFIX,gemini.google.com,${groups[2]}\n  - RULE-SET,ai-services,${groups[2]}\n  - GEOSITE,github,${groups[4]}\n  - MATCH,${groups[0]}\n`;
  const unifiedDiff = `--- current.yaml\n+++ candidate.yaml\n@@ -1,10 +1,17 @@\n dns:\n   enable: true\n-  enhanced-mode: redir-host\n+  enhanced-mode: fake-ip\n   nameserver:\n-    - 223.5.5.5\n+    - https://dns.google/dns-query\n proxies:\n   - name: ${names[0]}\n     type: trojan\n+  - name: ${names[8]}\n+    type: wireguard\n+    server: 203.0.113.88\n rules:\n+  - DOMAIN-SUFFIX,openai.com,${groups[2]}\n+  - DOMAIN-SUFFIX,claude.ai,${groups[2]}\n+  - DOMAIN-SUFFIX,gemini.google.com,${groups[2]}\n+  - RULE-SET,ai-services,${groups[2]}\n   - GEOSITE,github,${groups[4]}\n   - MATCH,${groups[0]}\n`;

  // 3-hop cross-subscription chain: HK transit -> JP relay -> self-hosted US residential exit.
  const state = {
    version: "rev-12",
    syncStatus: "in-sync",
    hasBaseline: true,
    pendingChanges: false,
    profile: profiles[0].id,
    group: groups[2],
    hops: [
      { profile: profiles[0].id, node: names[0] },
      { profile: profiles[0].id, node: names[3] },
      { profile: profiles[2].id, node: names[8] },
    ],
    previous: currentYaml,
    applied: currentYaml,
  };

  const makeConnection = (tpl, i, closed = false) => {
    const [host, region, rule, rulePayload, group, process, processPath] = tpl;
    const source = atlas ? "SG" : ["SG", "HK", "JP", "TW"][i % 4];
    const relay = group === -1 ? undefined : [atlas ? (region === "JP" ? "JP" : "HK") : "HK"];
    const leaf = proxies[groups[group]]?.now;
    return {
      id: closed ? `closed-${i + 1}` : `connection-${i + 1}`,
      metadata: {
        host,
        sourceIP: `192.168.50.${[12, 24, 31][i % 3]}`,
        destinationIP: `${["198.51.100", "203.0.113", "192.0.2"][i % 3]}.${10 + i}`,
        sourcePort: String(50142 + i * 17),
        destinationPort: "443",
        network: i % 7 === 3 ? "udp" : "tcp",
        type: i % 3 === 0 ? "Tun" : "HTTPS",
        process,
        processPath,
        sourceGeoIP: [source],
        destinationGeoIP: [region],
        relayGeoIP: relay,
        dnsMode: "fake-ip",
      },
      chains:
        group === -1
          ? ["DIRECT"]
          : group === 2
            ? [names[8], names[3], names[0], groups[2]]
            : [leaf, groups[group]],
      rule,
      rulePayload,
      start: stamp(-25 - i * 19),
      upload: Math.round(12392 + (i % 9) * 38402 + i * 761),
      download: Math.round(104522 + (i % 7) ** 2 * 174091 + i * 7137),
    };
  };

  const activeTemplates = atlas ? atlasTemplates : connectionTemplates;
  const activeConnections = Array.from({ length: 46 }, (_, i) =>
    makeConnection(activeTemplates[i % activeTemplates.length], i, false),
  );
  // 8 short-lived connections included on tick 0 and dropped on tick 1 so the UI shows 8 closed.
  const shortLivedConnections = Array.from({ length: 8 }, (_, i) =>
    makeConnection(connectionTemplates[(i + 14) % connectionTemplates.length], i + 46, true),
  );

  const initialSnapshot = {
    connections: [...activeConnections, ...shortLivedConnections],
    connectionCount: activeConnections.length + shortLivedConnections.length,
    uploadTotal: 2_480_343_040,
    downloadTotal: 15_912_853_504,
  };
  const steadySnapshot = {
    connections: activeConnections,
    connectionCount: activeConnections.length,
    uploadTotal: 2_480_343_040,
    downloadTotal: 15_912_853_504,
  };

  const backends = [
    {
      id: "primary",
      name: local("软路由 · Mihomo", "Home Router · Mihomo"),
      kind: "mihomo",
      managed: true,
      removable: false,
      autoRestoreOnRestart: true,
      sourceVersion: "demo-primary-1",
    },
    {
      id: "tokyo",
      name: local("东京边缘 · reF1nd", "Tokyo Edge · reF1nd"),
      kind: "ref1nd",
      managed: true,
      removable: true,
      autoRestoreOnRestart: true,
      sourceVersion: "demo-tokyo-1",
    },
    {
      id: "nas",
      name: local("NAS 网关 · dae", "NAS Gateway · dae"),
      kind: "dae",
      managed: false,
      removable: true,
      sourceVersion: "demo-nas-1",
    },
  ];
  const overview = backends.map((item, i) => ({
    ...item,
    reachable: true,
    latencyMs: [4, 38, 8][i],
    coreVersion: ["v1.19.33", "v1.12.0", "v0.9.0"][i],
    mode: "rule",
    syncStatus: "in-sync",
    pendingChanges: false,
    profileCount: [3, 2, 0][i],
    expiringSoonCount: 0,
    refreshErrorCount: 0,
  }));
  const settings = {
    skin: "classic",
    theme,
    language,
    traffic_graph: true,
    enable_memory_usage: true,
    pause_render_traffic_stats_on_blur: false,
    enable_group_icon: true,
    homeCards: {
      profile: true,
      proxy: true,
      network: true,
      mode: true,
      traffic: true,
      test: true,
      ip: true,
      clashinfo: true,
      systeminfo: true,
      fleet: false,
      history: false,
    },
    proxy_layout_column: 2,
    twoColumnProxyGroup: true,
  };
  const config = {
    mode: "rule",
    "mixed-port": 7890,
    "allow-lan": true,
    ipv6: true,
    "log-level": "info",
    tun: { enable: true, stack: "mixed", device: "utun3" },
  };
  const ip = {
    ip: "198.51.100.42",
    country_code: "HK",
    country: local("中国香港", "Hong Kong"),
    region: local("香港", "Hong Kong"),
    city: local("香港", "Hong Kong"),
    organization: "CloudRelay Transit Ltd",
    asn: 13335,
    asn_organization: "CloudRelay Transit Ltd",
    longitude: 114.17,
    latitude: 22.32,
    timezone: "Asia/Hong_Kong",
  };
  const preview = {
    currentYaml,
    candidateYaml,
    unifiedDiff,
    truncated: false,
    summary: {
      addedLines: 9,
      removedLines: 2,
      proxiesDelta: 1,
      groupsDelta: 0,
      rulesDelta: 4,
      dnsChanged: true,
      unifiedDelayChanged: false,
    },
  };

  // Consistent with routing story:
  // - AI Services (ChatGPT, Claude, Gemini, Muse AI) -> US (Yes)
  // - Streaming (Disney+, YouTube Premium, Prime Video) -> JP (Yes); Netflix -> JP (Originals Only)
  // - Spotify & Bilibili HK/MO/TW -> HK (Yes); Bahamut -> TW (Yes); TikTok -> US (Yes)
  // - Bilibili Mainland -> Unsupported Country/Region
  const unlockMap = {
    哔哩哔哩大陆: { status: "Unsupported Country/Region", region: null, offset: -5 },
    哔哩哔哩港澳台: { status: "Yes", region: "HK", offset: -4 },
    "Bahamut Anime": { status: "Yes", region: "TW", offset: -6 },
    "ChatGPT Web": { status: "Yes", region: "US", offset: -3 },
    Claude: { status: "Yes", region: "US", offset: -2 },
    "Disney+": { status: "Yes", region: "JP", offset: -4 },
    Gemini: { status: "Yes", region: "US", offset: -1 },
    "Muse AI": { status: "Yes", region: "US", offset: -3 },
    Netflix: { status: "Originals Only", region: "JP", offset: -5 },
    "Prime Video": { status: "Yes", region: "JP", offset: -2 },
    Spotify: { status: "Yes", region: "HK", offset: -4 },
    TikTok: { status: "Yes", region: "US", offset: -1 },
    "YouTube Premium": { status: "Yes", region: "JP", offset: 0 },
  };
  const unlock = (name) => {
    const entry = unlockMap[name] ?? { status: "Yes", region: "HK", offset: 0 };
    return {
      name,
      status: entry.status,
      region: entry.region,
      check_time: stamp(entry.offset),
    };
  };

  return {
    groups,
    names,
    profiles,
    proxies,
    state,
    initialSnapshot,
    steadySnapshot,
    backends,
    overview,
    settings,
    config,
    ip,
    preview,
    unlock,
  };
}

const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".txt": "text/plain",
};

function coreResponse(data, body) {
  switch (body.op) {
    case "version":
      return { version: "v1.19.33", meta: true };
    case "config":
      return data.config;
    case "proxies":
      return { proxies: data.proxies };
    case "providers":
    case "ruleProviders":
      return { providers: {} };
    case "rules":
      return {
        rules: data.steadySnapshot.connections
          .slice(0, 12)
          .map(({ rule, rulePayload, chains }) => ({
            type: rule,
            payload: rulePayload,
            proxy: chains.at(-1),
          })),
      };
    case "connections":
      return data.steadySnapshot;
    case "delay": {
      const website = [
        ["apple.com", 58],
        ["github.com", 64],
        ["google.com", 72],
        ["youtube.com", 81],
      ].find(([host]) => body.query?.url?.includes(host));
      return { delay: website?.[1] ?? data.proxies[body.name]?.history?.at(-1)?.delay ?? 68 };
    }
    case "providerDelay":
      return { delay: 68 };
    case "groupDelay":
      return Object.fromEntries(
        (data.proxies[body.name]?.all ?? []).map((name) => [
          name,
          data.proxies[name]?.history?.at(-1)?.delay ?? 68,
        ]),
      );
    case "select":
      if (data.proxies[body.name]) data.proxies[body.name].now = body.member;
      return null;
    case "patch":
      Object.assign(data.config, body.body ?? body.config ?? {});
      return { config: data.config, connectionCleanupFailed: false };
    case "capabilities":
      return {};
    default:
      throw new Error(`Unexpected core operation: ${body.op}`);
  }
}

function apiResponse(data, method, pathname, body) {
  const global = {
    "/health": { status: "ok" },
    "/auth/session": {
      setupRequired: false,
      authenticated: true,
      user: {
        id: "u-admin",
        username: "admin",
        displayName: "Admin",
        role: "admin",
        backendScope: "all",
        defaultPermission: "operate",
        backendPermissions: {},
      },
    },
    "/workspace": {
      suggestedUrl: "http://192.168.50.1:9090",
      trustedSourceHosts: ["sub.cloudrelay.net", "sub.aperture.net"],
      fakeIPHosts: [],
    },
    "/backends": data.backends,
    "/backends/overview": data.overview,
    "/system-info": {
      osInfo: "Debian 13",
      platform: "linux",
      arch: "arm64",
      runtimeMode: "container",
      startedAt: stamp(-864000),
      lastBackupAt: stamp(-7200),
      version: "v0.1.0",
      backendCount: 3,
      userCount: 1,
      dbSizeBytes: mb(12),
    },
    "/system/update": {
      currentVersion: "0.1.0",
      latestVersion: "0.1.0",
      hasUpdate: false,
      checkSucceeded: true,
      channel: "stable",
      deployment: "container",
      updateMode: "docker-compose",
      restartMode: "manual",
      updateSupported: false,
      cached: true,
      lastCheckedAt: stamp(-1800),
      build: {
        version: "0.1.0",
        commit: "release",
        buildTime: stamp(-86400),
        buildType: "release",
        platform: "linux",
        arch: "arm64",
      },
    },
    "/system/update/status": { rollbackVersions: [] },
    "/geoip": {
      source: "embedded",
      countries: 249,
      ipv4Ranges: 112638,
      ipv6Ranges: 35296,
      sizeBytes: mb(8),
      sha256: "0".repeat(64),
      defaultIpv4Url: "https://example.invalid/geoip-v4",
      defaultIpv6Url: "https://example.invalid/geoip-v6",
    },
    "/panel-snapshots": [],
    "/webdav": { enabled: false, hasPassword: false },
  };
  if (pathname === "/settings") {
    if (method === "PATCH") Object.assign(data.settings, body);
    return data.settings;
  }
  if (Object.hasOwn(global, pathname)) return global[pathname];
  const match = /^\/backends\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!match) throw new Error(`Unexpected API: ${method} ${pathname}`);
  const [, id, endpoint = ""] = match;
  const backend = data.backends.find((item) => item.id === id);
  if (!backend) throw new Error(`Unknown backend: ${id}`);
  switch (endpoint) {
    case "":
      return { ...backend, url: "http://192.168.50.1:9090" };
    case "/core":
      return coreResponse(data, body);
    case "/profiles":
      return data.profiles;
    case "/state":
      return data.state;
    case "/state/preview":
      return data.preview;
    case "/ip-info":
      return data.ip;
    case "/unlock":
      return method === "POST"
        ? data.unlock(body.name)
        : unlockServices.map((name) => ({ name, status: "Untested" }));
    case "/tun":
      return { enabled: true, availability: "ready", settingsAvailable: true, message: "" };
    case "/profile-settings":
      return {
        profileId: data.profiles[0].id,
        profileName: data.profiles[0].name,
        version: data.state.version,
        dns: { enabled: false, content: "" },
        dnsNeedsConfirmation: false,
        dnsPolicyChanged: false,
      };
    case "/enhancements":
      return { merge: "", script: "" };
    case "/enhancements/console":
    case "/revisions":
    case "/backups":
    case "/webdav/backups":
      return [];
    case "/proxy-group-order":
      return data.groups;
    default:
      throw new Error(`Unexpected backend API: ${method} ${pathname}`);
  }
}

async function startMockServer(data, errors, deferTraffic) {
  const waitingTraffic = new Set();
  let replayStarted = !deferTraffic;
  const server = createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, "http://localhost");
      if (pathname === "/__capture/traffic" && req.method === "POST") {
        replayStarted = true;
        for (const start of waitingTraffic) start();
        waitingTraffic.clear();
        res.writeHead(204);
        res.end();
        return;
      }
      if (pathname.startsWith("/api/")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
        const result = apiResponse(data, req.method, pathname.slice(4), body);
        res.writeHead(result === null ? 204 : 200, { "content-type": "application/json" });
        res.end(result === null ? undefined : JSON.stringify(result));
        return;
      }
      let file = path.resolve(dist, `.${decodeURIComponent(pathname)}`);
      if (!file.startsWith(`${dist}${path.sep}`) || !(await stat(file).catch(() => null))?.isFile())
        file = path.join(dist, "index.html");
      res.writeHead(200, {
        "content-type": mime[path.extname(file)] ?? "application/octet-stream",
        "cache-control": "no-store",
      });
      res.end(await readFile(file));
    } catch (error) {
      errors.push(error.message);
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket, req) => {
    const url = new URL(req.url, "http://localhost");
    const topic = url.pathname.split("/").at(-1);
    let timer;
    const send = (value) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(value));
    };
    if (topic === "traffic") {
      let index = 0;
      const next = () => {
        if (socket.readyState !== socket.OPEN) return;
        const sample =
          index < trafficHistory.length
            ? trafficHistory[index++]
            : trafficHistory[trafficHistory.length - 1];
        send(sample);
        if (socket.readyState === socket.OPEN) {
          timer = setTimeout(next, 95);
        }
      };
      if (replayStarted) next();
      else {
        send(trafficHistory[0]);
        waitingTraffic.add(next);
        socket.on("close", () => waitingTraffic.delete(next));
      }
    } else if (topic === "connections") {
      const summary = url.searchParams.has("summary");
      let tick = 0;
      const frame = () => {
        // Tick 0 includes 8 short-lived connections; tick 1+ drops them so UI records 8 closed.
        const source =
          !summary && tick === 0
            ? data.initialSnapshot.connections
            : data.steadySnapshot.connections;
        const connections = source.map((record, index) => ({
          ...record,
          upload: record.upload + tick * (1480 + (index % 7) * 3290),
          download: record.download + tick * (28672 + (index % 8) ** 2 * 19456),
        }));
        send(summary ? data.steadySnapshot : { ...data.steadySnapshot, connections });
        tick++;
      };
      frame();
      timer = setInterval(frame, 800);
    } else if (topic === "memory") {
      send({ inuse: 71_722_598, oslimit: 0 });
    } else if (topic === "logs") {
      send({
        type: "info",
        payload: "[TCP] 192.168.50.12 → api.openai.com:443 match DomainSuffix(openai.com)",
      });
    } else {
      errors.push(`Unexpected stream: ${topic}`);
    }
    socket.on("close", () => clearTimeout(timer));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    async close() {
      for (const socket of sockets.clients) socket.terminate();
      await new Promise((resolve) => sockets.close(resolve));
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function encodeWebp(encoderPage, pngBuffer, width, height, quality) {
  const base64 = pngBuffer.toString("base64");
  const encoded = await encoderPage.evaluate(
    async ({ data, targetWidth, targetHeight, q }) => {
      const binary = atob(data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = document.createElement("canvas");
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
      bitmap.close();
      return canvas.toDataURL("image/webp", q).split(",")[1];
    },
    { data: base64, targetWidth: width, targetHeight: height, q: quality },
  );
  return Buffer.from(encoded, "base64");
}

const scenes = [
  ["overview", "/"],
  ["proxies", "/proxies"],
  ["chains", "/proxies?chain=1"],
  ["profiles-diff", "/profile"],
  ["connections", "/connections"],
  ["mobile-overview", "/"],
  ["mobile-proxies", "/proxies"],
  ["mobile-connections", "/connections"],
  ["atlas-3d", "/"],
  ["unlock", "/unlock"],
  ["backends", "/settings?tab=backends"],
];

async function captureScene(browser, encoderPage, language, theme, scene, route) {
  const data = buildDataset(language, theme, scene);
  const errors = [];
  const zh = language === "zh-CN";
  const mobile = scene.startsWith("mobile-");
  const width = mobile ? 390 : 1440;
  const height = mobile ? 844 : 900;
  const replay = scene === "overview";
  const sparklineReplay = !mobile;
  const home = route === "/";
  const local = (cn, en) => (zh ? cn : en);
  const server = await startMockServer(data, errors, replay);
  const dir = path.join(output, zh ? "zh" : "en", theme);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${scene}.webp`);

  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    isMobile: mobile,
    hasTouch: mobile,
    locale: language,
    timezoneId: zh ? "Asia/Shanghai" : "UTC",
    colorScheme: theme,
    reducedMotion: "reduce",
  });

  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });

    await page.addInitScript(
      ({ replayMode, sparkline, sceneName, groupName, isHome }) => {
        const RealDate = Date;
        const base = Date.parse("2026-12-19T14:30:00Z");
        let time = replayMode ? base - 590000 : base;
        function ScreenshotDate(...args) {
          if (!new.target) return new RealDate(time).toString();
          return Reflect.construct(RealDate, args.length ? args : [time], new.target);
        }
        Object.setPrototypeOf(ScreenshotDate, RealDate);
        ScreenshotDate.prototype = RealDate.prototype;
        ScreenshotDate.now = () => time;
        window.Date = ScreenshotDate;

        // Track incoming traffic samples for deterministic chart rendering.
        window.__captureTrafficSamples = 0;
        if (replayMode) {
          const RealSocket = WebSocket;
          let trafficSocket;
          window.WebSocket = class extends RealSocket {
            constructor(...args) {
              super(...args);
              if (
                !trafficSocket &&
                new URL(args[0], location.href).pathname.endsWith("/stream/traffic")
              ) {
                trafficSocket = this;
                this.addEventListener("message", () => {
                  if (!window.__captureReplayEnabled || window.__captureTrafficSamples >= 60)
                    return;
                  const index = window.__captureTrafficSamples++;
                  time = base - (59 - index) * 10000;
                });
              }
            }
          };
        }

        // Gently accelerate only the 1s sidebar TrafficGraph poll in non-mobile screenshot captures
        // so the bottom-left mini sparkline shows a lively live waveform instead of a flat line.
        if (sparkline) {
          const realSetTimeout = window.setTimeout.bind(window);
          window.setTimeout = (fn, delay, ...rest) => {
            const ms = delay === 1000 ? 110 : delay;
            return realSetTimeout(fn, ms, ...rest);
          };
        }

        if (sceneName === "connections") {
          localStorage.setItem(
            "hoprism.connections.v3",
            JSON.stringify({
              columns: ["host", "geo", "rule", "down", "dlSpeed", "chain"],
              widths: { host: 185, geo: 164, rule: 126, down: 112, dlSpeed: 148, chain: 240 },
            }),
          );
        }
        if (isHome) {
          localStorage.setItem(`hoprism.home.group.primary`, JSON.stringify({ name: groupName }));
        }
      },
      {
        replayMode: replay,
        sparkline: sparklineReplay,
        sceneName: scene,
        groupName: data.groups[0],
        isHome: home,
      },
    );

    await page.goto(`${server.origin}${route}`, { waitUntil: "domcontentloaded" });

    const waitSettled = async () => {
      await page.waitForFunction(
        () =>
          document.documentElement.dataset.skin === "classic" &&
          Boolean(document.querySelector(".shell:not(.boot-placeholder) .page-shell")) &&
          ![
            ...document.querySelectorAll("[data-skeleton], .loading-skeleton, [aria-busy=true]"),
          ].some(
            (el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0,
          ),
        undefined,
        { timeout: 15000 },
      );
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((resolve) => setTimeout(resolve, 250));
      });
    };

    await waitSettled();

    if (replay) {
      await page.waitForSelector(".home-traffic-plot canvas");
      await page.evaluate(() => {
        window.__captureReplayEnabled = true;
      });
      await page.evaluate(async () => {
        const res = await fetch("/__capture/traffic", { method: "POST" });
        if (!res.ok) throw new Error("Failed to start traffic replay");
      });
    }

    if (home && !mobile && scene !== "atlas-3d") {
      await page.getByRole("button", { name: local("测试全部", "Test All") }).click();
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll(".home-site-result")]
            .map((el) => el.textContent.trim())
            .join(" ") === "58 ms 64 ms 72 ms 81 ms",
        undefined,
        { timeout: 10000 },
      );
      await page.getByRole("button", { name: local("显示 IP 地址", "Show IP address") }).click();
    }

    switch (scene) {
      case "overview":
      case "mobile-overview":
      case "mobile-proxies":
      case "backends":
        break;
      case "proxies":
        for (const name of [data.groups[0], data.groups[1], data.groups[3]]) {
          const btn = page.locator(
            `[data-proxy-header=${JSON.stringify(name)}] .proxy-group-label`,
          );
          if ((await btn.getAttribute("aria-expanded")) !== "true") await btn.click();
        }
        break;
      case "chains": {
        await page
          .getByRole("button", { name: local("我明白，开启", "I understand, enable") })
          .click();
        await page.waitForSelector(".chain-source");
        await page.locator(".chain-source", { hasText: data.profiles[2].name }).click();
        await page.waitForFunction(
          (node) => document.querySelector(".chain-card")?.textContent?.includes(node),
          data.names[8],
        );
        break;
      }
      case "profiles-diff":
        await page
          .getByRole("button", { name: local("CloudRelay Pro 菜单", "CloudRelay Pro menu") })
          .click();
        await page
          .getByRole("menuitem", { name: local("预览发布变更", "Preview Diff") })
          .click()
          .catch(async () => {
            await page.getByText(local("预览发布变更", "Preview Publish Diff")).first().click();
          });
        await page.waitForSelector("[role=dialog]");
        break;
      case "connections":
        await page.waitForSelector('[data-connection-id] td button[tabindex="0"]');
        await page.locator('[data-connection-id] td button[tabindex="0"]').first().click();
        await page.waitForSelector("[role=dialog]");
        await page.waitForFunction(
          () =>
            [
              ...document.querySelectorAll('[data-connection-id] [data-column="dlSpeed"] button'),
            ].some((el) => !/^0(?:\.0+)? B\/s$/.test(el.textContent.trim())),
          undefined,
          { timeout: 6000 },
        );
        break;
      case "mobile-connections":
        await page.getByRole("button", { name: local("切换到列表", "Switch to list") }).click();
        await page.waitForSelector(".connection-row-content");
        await page.waitForFunction(
          () => {
            const text = [...document.querySelectorAll('[role="radio"], [role="tab"], button')]
              .map((el) => el.textContent?.trim() ?? "")
              .join(" | ");
            return /(?:活跃|Active)\s*46/.test(text) && /(?:已关闭|Closed)\s*8/.test(text);
          },
          undefined,
          { timeout: 6000 },
        );
        await page.waitForTimeout(200);
        break;
      case "atlas-3d": {
        await page
          .getByRole("radio", { name: local("拓扑 / 地球", "Topology / Globe") })
          .or(page.getByRole("button", { name: local("拓扑 / 地球", "Topology / Globe") }))
          .first()
          .click();
        await page
          .locator(".atlas-content")
          .getByRole("radio", { name: local("地球", "Globe") })
          .or(page.locator(".atlas-content").getByRole("button", { name: local("地球", "Globe") }))
          .first()
          .click();
        const linksSwitch = page
          .locator(".atlas-content")
          .getByRole("switch", { name: local("显示链路", "Show links") });
        await linksSwitch.waitFor({ state: "visible", timeout: 15000 });
        await linksSwitch.click();
        // Expand the globe into the large full-focus route atlas dialog.
        await page
          .locator(".atlas-content")
          .getByRole("button", { name: local("展开路由地图", "Expand route atlas") })
          .click();
        await page.waitForSelector(".atlas-dialog .globe-sphere canvas", { timeout: 15000 });
        await page.waitForFunction(
          () => {
            const canvas = document.querySelector(".atlas-dialog .globe-sphere canvas");
            return (
              canvas &&
              canvas.width > 0 &&
              canvas.height > 0 &&
              !document.querySelector(".atlas-dialog .globe-fallback")
            );
          },
          undefined,
          { timeout: 15000 },
        );
        await page
          .locator(".atlas-dialog")
          .getByRole("button", { name: local("显示地区标签", "Show region labels") })
          .click();
        // Center hemisphere between Asia, Australia, and trans-Pacific / Europe arcs.
        const canvas = page.locator(".atlas-dialog .globe-sphere canvas");
        await canvas.focus();
        for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("ArrowUp");
        break;
      }
      case "unlock":
        await page.getByRole("button", { name: local("测试全部", "Test All") }).click();
        await page.waitForFunction(
          () => {
            const btns = [...document.querySelectorAll(".unlock-retest")];
            return btns.length === 13 && btns.every((el) => !el.disabled);
          },
          undefined,
          { timeout: 10000 },
        );
        break;
      default:
        throw new Error(`Unknown scene: ${scene}`);
    }

    if (replay) {
      await page.waitForFunction(() => window.__captureTrafficSamples >= 60, undefined, {
        timeout: 15000,
      });
    } else if (sparklineReplay) {
      // Allow sidebar mini sparkline to accumulate a smooth wavy curve.
      await page.waitForTimeout(2200);
    }

    await waitSettled();

    // Ensure native 100% scale, no active focus ring, and scroll top for clean framing.
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const viewport = document.querySelector(".page-scroll");
      if (viewport) viewport.scrollTop = 0;
    });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(150);

    const check = await page.evaluate(
      ({ isMobile, expectedTheme, expectedLanguage }) => {
        const doc = document.documentElement;
        const notices = [
          ...document.querySelectorAll(
            ".issue, .panel-notice, [data-slot=notice][data-tone=error]",
          ),
        ]
          .filter((el) => el.getBoundingClientRect().width > 0)
          .map((el) => el.textContent?.trim());
        return {
          theme: doc.dataset.theme,
          skin: doc.dataset.skin,
          language: doc.lang,
          overflow: isMobile && doc.scrollWidth > doc.clientWidth,
          notices,
          expectedTheme,
          expectedLanguage,
        };
      },
      { isMobile: mobile, expectedTheme: theme, expectedLanguage: language },
    );

    if (
      check.overflow ||
      check.theme !== theme ||
      check.skin !== "classic" ||
      check.language !== language ||
      check.notices.length > 0 ||
      errors.length > 0
    ) {
      throw new Error(
        `Acceptance failed for ${language}/${theme}/${scene}: ${JSON.stringify({ check, errors })}`,
      );
    }

    const png = await page.screenshot({ type: "png", animations: "disabled" });
    const webp = await encodeWebp(
      encoderPage,
      png,
      mobile ? 780 : 1920,
      mobile ? 1688 : 1200,
      mobile ? 0.88 : 0.9,
    );
    await writeFile(file, webp);
    console.log(`✓ ${path.relative(root, file)} (${(webp.length / 1024).toFixed(1)} KB)`);
  } finally {
    await context.close();
    await server.close();
  }
}

await stat(path.join(dist, "index.html"));

const browser = await chromium.launch({
  channel: "chromium",
  args: [
    "--use-gl=angle",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
    "--disable-background-networking",
  ],
});

try {
  const encoderContext = await browser.newContext();
  const encoderPage = await encoderContext.newPage();
  const failures = [];

  for (const language of ["zh-CN", "en-US"]) {
    if (
      process.env.SCREENSHOT_LANGUAGE &&
      !process.env.SCREENSHOT_LANGUAGE.split(",").includes(language)
    )
      continue;
    for (const theme of ["light", "dark"]) {
      if (process.env.SCREENSHOT_THEME && !process.env.SCREENSHOT_THEME.split(",").includes(theme))
        continue;
      for (const [scene, route] of scenes) {
        if (
          process.env.SCREENSHOT_SCENE &&
          !process.env.SCREENSHOT_SCENE.split(",").includes(scene)
        )
          continue;
        try {
          await captureScene(browser, encoderPage, language, theme, scene, route);
        } catch (error) {
          console.error(`✗ ${language}/${theme}/${scene}: ${error.message}`);
          failures.push(`${language}/${theme}/${scene}: ${error.message}`);
        }
      }
    }
  }

  await encoderContext.close();
  if (failures.length) {
    throw new Error(
      `Screenshot capture finished with ${failures.length} failure(s):\n${failures.join("\n")}`,
    );
  }
} finally {
  await browser.close();
}
