import { recoveryMessages } from "./recovery.ts";
import type { TranslationDict, TranslationKey } from "./zh-CN.ts";
export type Language = "zh-CN" | "en-US";

export const dictionaries: Partial<Record<Language, TranslationDict>> = {};
const pending: Partial<Record<Language, Promise<void>>> = {};
export function loadLanguage(lang: Language): Promise<void> {
  if (dictionaries[lang]) return Promise.resolve();
  pending[lang] ??= (async () => {
    dictionaries[lang] =
      lang === "en-US" ? (await import("./en-US.ts")).enUS : (await import("./zh-CN.ts")).zhCN;
  })().finally(() => {
    delete pending[lang];
  });
  return pending[lang];
}

export const languageOptions = [
  { value: "zh-CN", label: "简体中文" },
  { value: "en-US", label: "English" },
] as const;

export function resolveLanguage(raw: unknown): Language {
  if (raw === "en-US") return "en-US";
  if (raw === "zh-CN") return "zh-CN";
  if (typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("en")) {
    return "en-US";
  }
  return "zh-CN";
}

// The static renderer and CLI checks generate both languages. The browser
// starts with the server's language hint and loads the other locale on demand.
const initial =
  typeof document === "undefined" ? "zh-CN" : resolveLanguage(document.documentElement.lang);
if (typeof document === "undefined")
  await Promise.all([loadLanguage("zh-CN"), loadLanguage("en-US")]);
else {
  // Keep the server-rendered outline until the first dictionary settles. A rejected
  // promise is rethrown by the provider inside the root recovery boundary.
  await loadLanguage(initial).catch(() => undefined);
}
let activeLanguage = initial;
const languageListeners = new Set<() => void>();
export function subscribeLanguage(listener: () => void) {
  languageListeners.add(listener);
  return () => {
    languageListeners.delete(listener);
  };
}

export function setCurrentLanguage(lang: Language) {
  if (lang === activeLanguage) return;
  activeLanguage = lang;
  for (const listener of languageListeners) listener();
}

export function getCurrentLanguage(): Language {
  return activeLanguage;
}

export function hasTranslation(key: string): key is TranslationKey {
  return Object.hasOwn(dictionaries[getCurrentLanguage()] ?? {}, key);
}

const englishPlural = new Intl.PluralRules("en-US");
export function translate(
  lang: Language,
  key: TranslationKey,
  vars?: Record<string, string | number>,
): string {
  const dict: Partial<TranslationDict> = dictionaries[lang] ?? recoveryMessages[lang];
  const text: unknown = dict?.[key];
  if (typeof text !== "string") {
    return String(key);
  }
  if (!vars) return text;
  return text.replace(
    /\{(\w+)\}(?: \[([^|\]]+)\|([^\]]+)\])?/g,
    (original, key: string, one?: string, other?: string) => {
      const value = vars[key];
      if (value === undefined) return original;
      if (!one) return String(value);
      return `${value} ${englishPlural.select(Number(value)) === "one" ? one : other}`;
    },
  );
}

export function tr(key: TranslationKey, vars?: Record<string, string | number>): string {
  return translate(getCurrentLanguage(), key, vars);
}

const reasonMessages: Record<string, Record<Language, string>> = {
  source_changed: {
    "zh-CN": "控制器来源已更换，请使用更新后的数据重试。",
    "en-US": "Controller source changed; reload updated state and retry.",
  },
  fake_ip: {
    "zh-CN": "目标域名解析到 Fake-IP，未开启允许时已阻止连接。",
    "en-US": "Target resolved to Fake-IP and was blocked by source policy.",
  },
  connect: {
    "zh-CN": "无法连接到远程地址。",
    "en-US": "Failed to connect to remote endpoint.",
  },
  timeout: {
    "zh-CN": "请求超时。",
    "en-US": "Request timed out.",
  },
};

export function localizeProblemReason(
  lang: Language,
  reason: string | undefined,
  fallback = "",
): string {
  if (reason && reasonMessages[reason]) {
    return reasonMessages[reason][lang];
  }
  return fallback;
}

export type { TranslationKey };
