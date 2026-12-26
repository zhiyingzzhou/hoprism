import { tr } from "../i18n/messages.ts";

export const runtimeModes = {
  rule: "app.shortcuts.modeRule",
  global: "app.shortcuts.modeGlobal",
  direct: "app.shortcuts.modeDirect",
} as const;
export const tunShortcut = "tun:toggle";
export const reactivateShortcut = "profiles:reactivate";

const commands = [
  ["sidebar:toggle", "B", "app.shortcuts.sidebarToggle"],
  ["proxies:toggle-manage-hidden-group", "H", "app.shortcuts.proxiesHiddenGroups"],
  ["backend:previous", "P", "app.shortcuts.backendPrev"],
  ["backend:next", "N", "app.shortcuts.backendNext"],
  ...Object.entries(runtimeModes).map(
    ([mode, labelKey]) => [`mode:${mode}`, "", labelKey] as const,
  ),
  [tunShortcut, "", "app.shortcuts.tunToggle"],
  [reactivateShortcut, "", "app.shortcuts.profilesReactivate"],
] as const;

export function shortcutMode(action: string) {
  if (!action.startsWith("mode:")) return;
  const mode = action.slice("mode:".length);
  if (Object.hasOwn(runtimeModes, mode)) return mode as keyof typeof runtimeModes;
}

export function shortcutList(pages: string[], saved: unknown) {
  const custom = saved && typeof saved === "object" ? (saved as Record<string, unknown>) : {};
  return [
    ...commands.map(
      ([action, defaultKey, labelKey]) => [action, defaultKey, tr(labelKey)] as const,
    ),
    ...pages.map((label, index) => [`page:${index + 1}`, String(index + 1), label] as const),
  ].map(([action, defaultKey, label]) => ({
    action,
    label,
    defaultKey,
    key: typeof custom[action] === "string" ? normalizeShortcut(custom[action]) : defaultKey,
  }));
}

const modifiers = ["Ctrl", "Meta", "Alt", "Shift"];
const normalizeKey = (key: string) =>
  key === " " ? "Space" : key.trim().length === 1 ? key.trim().toUpperCase() : key.trim();
export function normalizeShortcut(shortcut: string) {
  const parts = shortcut.split("+").map((part) => part.trim());
  const [penultimate, last] = parts.slice(-2);
  const hasPlusKey =
    penultimate === "" &&
    last === "" &&
    parts.slice(0, -2).every((part) => modifiers.includes(part));
  const key = hasPlusKey ? "+" : parts.find((part) => part && !modifiers.includes(part));
  return key
    ? [...modifiers.filter((modifier) => parts.includes(modifier)), normalizeKey(key)].join("+")
    : "";
}
function physicalKey(event: Pick<KeyboardEvent, "key" | "altKey"> & { code?: string }) {
  if (event.altKey && event.code && !/^[a-zA-Z0-9+ ]$/.test(event.key)) {
    const digit = /^Digit([0-9])$/.exec(event.code);
    if (digit?.[1]) return digit[1];
    const letter = /^Key([A-Z])$/.exec(event.code);
    if (letter?.[1]) return letter[1];
  }
  return event.key;
}

export function workspaceShortcutIndex(
  event: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey"> & { code?: string },
): number | null {
  if (!event.altKey || event.ctrlKey || event.metaKey) return null;
  const codeMatch = event.code ? /^Digit([1-8])$/.exec(event.code) : null;
  if (codeMatch) return Number(codeMatch[1]) - 1;
  if (/^[1-8]$/.test(event.key)) return Number(event.key) - 1;
  return null;
}

export function shortcutForEvent(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & {
    code?: string;
  },
) {
  if (["Control", "Meta", "Alt", "Shift", "Dead", "Process"].includes(event.key)) return "";
  return [
    event.ctrlKey && "Ctrl",
    event.metaKey && "Meta",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    normalizeKey(physicalKey(event)),
  ]
    .filter(Boolean)
    .join("+");
}
