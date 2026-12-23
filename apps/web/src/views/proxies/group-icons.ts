import type { Models } from "@/lib/api";

export function isStoredIcon(source: string) {
  return /^\/api\/group-icons\/[0-9a-f]{64}$/.test(source);
}

export function remoteIconURL(source: string) {
  if (!/^https?:\/\//i.test(source)) return undefined;
  try {
    const url = new URL(source);
    return url.username || url.password ? undefined : url.href;
  } catch {
    return undefined;
  }
}

export function iconSource(icon: unknown) {
  if (typeof icon !== "string") return undefined;
  const source = icon.trim();
  if (source.startsWith("<svg"))
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
  if (/^data:image\/(?:png|gif|jpeg|webp|svg\+xml)[;,]/i.test(source)) return source;
  return remoteIconURL(source);
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const dimension = (value: unknown, min: number, max: number, fallback: number) =>
  Number.isInteger(value) && Number(value) >= min && Number(value) <= max
    ? Number(value)
    : fallback;
export function groupIcons(prefs: Models["Preferences"], backend: string) {
  const mappings: Record<string, string> = Object.create(null);
  for (const [group, source] of Object.entries(record(record(prefs.proxyGroupIcons)[backend]))) {
    if (typeof source !== "string") continue;
    const icon = isStoredIcon(source) ? source : remoteIconURL(source);
    if (icon) mappings[group] = icon;
  }
  return {
    mappings,
    size: dimension(prefs.proxyGroupIconSize, 12, 48, 32),
    margin: dimension(prefs.proxyGroupIconMargin, 0, 24, 12),
  };
}
