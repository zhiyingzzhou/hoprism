import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { accentForeground, accentHover, accentText, palettes } from "@/lib/theme";
import { type Models, qc } from "./api";
import { readDeviceSetting, readDeviceValue, writeDeviceValue } from "./device-settings";
import { noticePosition } from "./preferences";
import { resolveSkin } from "./skins";
import { notifyThemeChange } from "./theme-events";
import { fontOptions, hexColor, themeFields, validFontFamily } from "./theme-fields";
import { useMediaQuery } from "./useMediaQuery";

const colorTokens = [
  ...themeFields.flatMap(({ tokens }) => tokens),
  "--primary-foreground",
  "--primary-hover",
  "--primary-text",
  "--highlight-foreground",
  "--highlight-text",
];

function resolvePersonalization(current: Models["Preferences"]) {
  const font = fontOptions.find((option) => option.value === current.font)?.value ?? "system";
  const family =
    font === "custom" && validFontFamily(current.font_family) ? current.font_family.trim() : "";
  const variables: Record<string, string> = {};
  const light: Record<string, string> = {};
  const dark: Record<string, string> = {};
  for (const { key, slot, tokens } of themeFields) {
    const value = current[key];
    if (typeof value !== "string" || !hexColor.test(value)) continue;
    for (const token of tokens) {
      variables[token] = value;
      if (slot === "foreground" || slot === "muted") {
        light[token] = accentText(value, "light");
        dark[token] = accentText(value, "dark");
      }
    }
    if (slot === "primary" || slot === "secondary") {
      const prefix = tokens[0];
      variables[`${prefix}-foreground`] = accentForeground(value);
      light[`${prefix}-text`] = accentText(value, "light");
      dark[`${prefix}-text`] = accentText(value, "dark");
    }
    if (slot === "primary") variables["--primary-hover"] = accentHover(value);
  }
  return { font, family, variables, byTheme: { light, dark } };
}

export function usePanelMode(theme: Models["Preferences"]["theme"]) {
  const darkSystem = useMediaQuery("(prefers-color-scheme: dark)");
  return theme === "dark" || (theme !== "light" && darkSystem) ? "dark" : "light";
}

// The server owns the preference. The boot script reads the device copy before React loads.
export function initialShellAppearance(): Models["Preferences"] {
  const root = typeof document !== "undefined" ? document.documentElement : null;
  const storedTheme = readDeviceValue("hoprism.shellTheme");
  const storedSkin = readDeviceValue("hoprism.shellSkin");
  const storedCustom = readDeviceSetting("hoprism.shellPersonalization") as {
    font?: unknown;
    family?: unknown;
    variables?: Record<string, unknown>;
  } | null;
  const rawTheme =
    storedTheme === "light" || storedTheme === "dark"
      ? storedTheme
      : storedTheme === null && root?.dataset.theme
        ? "system"
        : root?.dataset.theme;
  const rawSkin = storedSkin ?? root?.dataset.skin;
  const rawFont = typeof storedCustom?.font === "string" ? storedCustom.font : root?.dataset.font;
  const rawFamily =
    typeof storedCustom?.family === "string"
      ? storedCustom.family
      : (root?.style.getPropertyValue("--font-sans-custom") ?? "");
  return {
    skin: rawSkin === "classic" || rawSkin === "flow" ? rawSkin : undefined,
    theme:
      rawTheme === "light" || rawTheme === "dark" || rawTheme === "system" ? rawTheme : undefined,
    font:
      rawFont === "system" ||
      rawFont === "sans" ||
      rawFont === "serif" ||
      rawFont === "mono" ||
      rawFont === "custom"
        ? rawFont
        : undefined,
    font_family: rawFamily,
    ...Object.fromEntries(
      themeFields.map(({ key, tokens }) => {
        const storedVar = storedCustom?.variables?.[tokens[0]];
        return [
          key,
          typeof storedVar === "string"
            ? storedVar
            : (root?.style.getPropertyValue(tokens[0]) ?? ""),
        ];
      }),
    ),
  };
}

export function usePanelAppearance(prefs: Models["Preferences"] | undefined) {
  const [initial] = useState<Models["Preferences"]>(initialShellAppearance);
  const current = prefs ?? initial;
  const { theme } = current;
  const skin = resolveSkin(current.skin);
  const mode = usePanelMode(theme);
  const position = noticePosition(current.notice_position);
  const personalization = useMemo(() => resolvePersonalization(current), [current]);
  useLayoutEffect(() => {
    document.documentElement.dataset.noticePosition = position;
  }, [position]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    let changed = false;
    if (root.dataset.skin !== skin) {
      root.dataset.skin = skin;
      changed = true;
    }
    if (root.dataset.theme !== mode) {
      root.dataset.theme = mode;
      changed = true;
    }
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const targetColor = palettes[skin][mode].background;
    if (meta && meta.content !== targetColor) meta.content = targetColor;
    if (changed) notifyThemeChange();
  }, [skin, mode]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const { font, family, variables, byTheme } = personalization;
    let changed = false;
    if (root.dataset.font !== font) {
      root.dataset.font = font;
      changed = true;
    }
    for (const token of colorTokens) {
      const next = byTheme[mode][token] ?? variables[token] ?? "";
      const prev = root.style.getPropertyValue(token);
      if (prev !== next) {
        if (next) root.style.setProperty(token, next);
        else root.style.removeProperty(token);
        changed = true;
      }
    }
    const prevFamily = root.style.getPropertyValue("--font-sans-custom");
    if (prevFamily !== family) {
      if (family) root.style.setProperty("--font-sans-custom", family);
      else root.style.removeProperty("--font-sans-custom");
      changed = true;
    }
    if (changed) notifyThemeChange();
  }, [mode, personalization]);

  const ready = !!prefs;
  useEffect(() => {
    if (!ready) return;
    const nextTheme = theme === "light" || theme === "dark" ? theme : null;
    const nextPersonalization =
      Object.keys(personalization.variables).length || personalization.font !== "system"
        ? JSON.stringify(personalization)
        : null;
    if (readDeviceValue("hoprism.shellSkin") !== skin) {
      writeDeviceValue("hoprism.shellSkin", skin);
    }
    if (readDeviceValue("hoprism.shellTheme") !== nextTheme) {
      writeDeviceValue("hoprism.shellTheme", nextTheme);
    }
    if (readDeviceValue("hoprism.shellPersonalization") !== nextPersonalization) {
      writeDeviceValue("hoprism.shellPersonalization", nextPersonalization);
    }
  }, [ready, skin, theme, personalization]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (
        event.key === "hoprism.shellSkin" ||
        event.key === "hoprism.shellTheme" ||
        event.key === "hoprism.shellPersonalization"
      )
        void qc.invalidateQueries({ queryKey: ["settings"] });
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
}
