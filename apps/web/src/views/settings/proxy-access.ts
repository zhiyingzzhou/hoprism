import { tr } from "../../i18n/messages.ts";

export const shellOptions = [
  { value: "bash", label: "Bash" },
  { value: "fish", label: "Fish" },
  { value: "nushell", label: "Nushell" },
  { value: "cmd", label: "CMD" },
  { value: "powershell", label: "PowerShell" },
] as const;
export const shells = shellOptions.map((option) => option.value);
export type ProxyShell = (typeof shells)[number];

export const listeners = [
  {
    key: "mixed-port",
    get label() {
      return tr("cfg.listenerMixedPort");
    },
  },
  {
    key: "port",
    get label() {
      return tr("cfg.listenerHttpPort");
    },
  },
  {
    key: "socks-port",
    get label() {
      return tr("cfg.listenerSocksPort");
    },
  },
  {
    key: "redir-port",
    get label() {
      return tr("cfg.listenerRedirPort");
    },
  },
  {
    key: "tproxy-port",
    get label() {
      return tr("cfg.listenerTproxyPort");
    },
  },
] as const;
export function validPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 65535;
}

export function portSummary(config?: Record<string, unknown>) {
  const active = listeners.find(({ key }) => validPort(config?.[key]));
  if (!active)
    return listeners.some(({ key }) => config?.[key] === 0) ? tr("cfg.portDisabled") : "—";
  const value = String(config?.[active.key]);
  return active.key === "mixed-port" ? value : `${active.label} ${value}`;
}

const unspecifiedHosts = new Set(["0.0.0.0", "[::]", "[::ffff:0:0]"]);

function normalizedHost(value: string) {
  const host = value.trim();
  if (!host || /\p{Cc}/u.test(value) || /[\s/\\@?#%]/u.test(host)) return "";
  try {
    if (host.includes(":")) {
      const bracketed = host.startsWith("[") ? host : `[${host}]`;
      if (!/^\[[\da-f:.]+\]$/i.test(bracketed)) return "";
      return new URL(`http://${bracketed}/`).hostname;
    }
    const domain = new URL(`http://${host}/`).hostname;
    if (/^[\d.]+$/.test(domain) && domain !== host) return "";
    const labels = domain.replace(/\.$/, "");
    return labels.length <= 253 &&
      labels.split(".").every((part) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(part))
      ? domain
      : "";
  } catch {
    return "";
  }
}

export function proxyHost(value: string) {
  const host = normalizedHost(value);
  return unspecifiedHosts.has(host) ? "" : host;
}

function loopback(host: string) {
  return /^(?:127(?:\.\d{1,3}){3}|(?:.+\.)?localhost\.?|\[::1\]|\[::ffff:7f[\da-f]{2}:[\da-f]{1,4}\])$/i.test(
    host,
  );
}

const mappingHint = () => tr("cfg.proxyMappingHint");
type ProxyBinding = { url: string; mixedProxyAddress?: string };

export function pacProxyAddress(
  config: Record<string, unknown>,
  binding: ProxyBinding,
  pageHostname: string,
) {
  const mixedPort = validPort(config["mixed-port"]);
  const http = validPort(config.port);
  const port = mixedPort ? config["mixed-port"] : http ? config.port : config["socks-port"];
  if (!validPort(port)) throw Error(tr("cfg.pacProxyAutoFailed"));
  const address = listenerAddress(config, binding, pageHostname, port, true);
  return { proxy: `${mixedPort || http ? "http" : "socks5"}://${address}`, mixedPort };
}

export function mixedProxyAddress(
  config: Record<string, unknown>,
  binding: ProxyBinding,
  pageHostname: string,
) {
  const port = config["mixed-port"];
  if (!validPort(port))
    throw Error(port === 0 ? tr("cfg.mixedPortDisabled") : tr("cfg.mixedPortUnavailable"));
  return listenerAddress(config, binding, pageHostname, port, false);
}

function listenerAddress(
  config: Record<string, unknown>,
  binding: ProxyBinding,
  pageHostname: string,
  port: number,
  forPAC: boolean,
) {
  if (port === config["mixed-port"] && binding.mixedProxyAddress) {
    const match = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/u.exec(binding.mixedProxyAddress);
    const host = match?.[1] ? proxyHost(match[1]) : "";
    if (!host || !validPort(Number(match?.[2]))) throw Error(mappingHint());
    return `${host}:${Number(match?.[2])}`;
  }
  let controller: URL;
  try {
    controller = new URL(binding.url);
  } catch {
    throw Error(mappingHint());
  }
  let host = proxyHost(controller.hostname);
  if (!host || !["http:", "https:"].includes(controller.protocol) || controller.pathname !== "/")
    throw Error(mappingHint());
  // The host gateway is only meaningful inside Docker. Never infer a proxy from a public panel URL.
  if (forPAC && host === "host.docker.internal" && config["allow-lan"] === true) {
    host = proxyHost(pageHostname);
    if (!/^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(host))
      throw Error(mappingHint());
  }
  if (loopback(host)) {
    if (!loopback(pageHostname)) throw Error(mappingHint());
    if (config["allow-lan"] === false) return `127.0.0.1:${port}`;
  } else {
    const serviceName = !host.startsWith("[") && !host.replace(/\.$/, "").includes(".");
    const internalDomain = /\.(?:internal|docker|svc|svc\.cluster\.local|orb\.local)\.?$/i.test(
      host,
    );
    if (serviceName || internalDomain || config["allow-lan"] === false) throw Error(mappingHint());
  }
  const bind = config["bind-address"];
  if (bind != null && bind !== "" && bind !== "*") {
    const boundHost = typeof bind === "string" ? normalizedHost(bind) : "";
    const matchesController = boundHost.replace(/\.$/, "") === host.replace(/\.$/, "");
    if (!matchesController && !unspecifiedHosts.has(boundHost)) throw Error(mappingHint());
  }
  return `${host}:${port}`;
}

export function proxyEnv(shell: ProxyShell, address: string) {
  const http = `http://${address}`;
  switch (shell) {
    case "bash":
      return `export https_proxy=${http} http_proxy=${http} all_proxy=socks5://${address}`;
    case "fish":
      return `set -x http_proxy ${http}; set -x https_proxy ${http}`;
    case "nushell":
      return `load-env { http_proxy: "${http}", https_proxy: "${http}" }`;
    case "cmd":
      return `set http_proxy=${http}\r\nset https_proxy=${http}`;
    case "powershell":
      return `$env:http_proxy="${http}"; $env:https_proxy="${http}"`;
  }
}
