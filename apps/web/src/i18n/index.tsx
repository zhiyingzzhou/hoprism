import dayjs from "dayjs";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import "dayjs/locale/zh-cn";
import "dayjs/locale/en";
import {
  dictionaries,
  getCurrentLanguage,
  type Language,
  loadLanguage,
  localizeProblemReason,
  resolveLanguage,
  setCurrentLanguage,
  subscribeLanguage,
  type TranslationKey,
  translate,
} from "./messages.ts";

type I18nCtxValue = {
  language: Language;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  localizeReason: (reason: string | undefined, fallback?: string) => string;
};

const I18nContext = createContext<I18nCtxValue>({
  language: getCurrentLanguage(),
  t: (key, vars) => translate(getCurrentLanguage(), key, vars),
  localizeReason: (reason, fallback) =>
    localizeProblemReason(getCurrentLanguage(), reason, fallback),
});

export function usePanelLanguage(requested: Language) {
  const language = useSyncExternalStore(subscribeLanguage, getCurrentLanguage, getCurrentLanguage);
  useLayoutEffect(() => {
    let current = true;
    let retry: number | undefined;
    let backoff = 1500;
    const activate = () => {
      if (!current) return;
      dayjs.locale(requested === "en-US" ? "en" : "zh-cn");
      document.documentElement.lang = requested;
      setCurrentLanguage(requested);
    };
    const load = () => {
      window.clearTimeout(retry);
      window.removeEventListener("online", load);
      void loadLanguage(requested).then(activate, () => {
        if (!current) return;
        window.addEventListener("online", load, { once: true });
        if (navigator.onLine) {
          retry = window.setTimeout(load, backoff);
          backoff = Math.min(backoff * 2, 30000);
        }
      });
    };
    load();
    return () => {
      current = false;
      window.clearTimeout(retry);
      window.removeEventListener("online", load);
    };
  }, [requested]);
  return language;
}

export function I18nProvider({ language, children }: { language: Language; children?: ReactNode }) {
  if (!dictionaries[language]) throw Error("Dictionary unavailable");
  const value = useMemo<I18nCtxValue>(
    () => ({
      language,
      t: (key, vars) => translate(language, key, vars),
      localizeReason: (reason, fallback) => localizeProblemReason(language, reason, fallback),
    }),
    [language],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}

export { type Language, resolveLanguage, type TranslationKey };
