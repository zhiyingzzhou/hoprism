export const defaultProxyModes = ["rule", "global", "direct"] as const;
export type ClashMode = (typeof defaultProxyModes)[number];
export type ProxyModeConfig = { mode?: string; "mode-list"?: string[] };

function advertisedProxyMode(config: ProxyModeConfig | undefined, requested: string) {
  const modes = config?.["mode-list"];
  if (modes?.includes(requested)) return requested;
  return modes?.find((mode) => mode.toLowerCase() === requested.toLowerCase());
}

export function matchesProxyMode(config: ProxyModeConfig | undefined, requested: string) {
  return config?.mode === (advertisedProxyMode(config, requested) ?? requested);
}

export function standardProxyMode(config: ProxyModeConfig | undefined) {
  const mode = config?.mode;
  if (typeof mode !== "string") return undefined;
  if (!config?.["mode-list"]?.length) {
    return defaultProxyModes.find((name) => name === mode.toLowerCase());
  }
  return defaultProxyModes.find((name) => matchesProxyMode(config, name));
}

export function canSelectProxyMode(config: ProxyModeConfig | undefined, requested: ClashMode) {
  return !config?.["mode-list"]?.length || advertisedProxyMode(config, requested) !== undefined;
}

export function proxyModeChoices(config: ProxyModeConfig) {
  const modes = config["mode-list"]?.length ? config["mode-list"] : defaultProxyModes;
  return [...new Set(config.mode ? [...modes, config.mode] : modes)];
}
