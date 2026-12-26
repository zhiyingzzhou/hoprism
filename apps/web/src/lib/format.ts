import { getCurrentLanguage, type Language, translate } from "../i18n/messages.ts";

export function bytes(n?: number) {
  if (n == null || !Number.isFinite(n)) return "—";
  const unit = Math.min(4, Math.max(0, Math.floor(Math.log(Math.max(1, n)) / Math.log(1024))));
  return `${(n / 1024 ** unit).toLocaleString(getCurrentLanguage(), { maximumFractionDigits: unit ? 1 : 0 })} ${["B", "KB", "MB", "GB", "TB"][unit]}`;
}

export function download(name: string, content: string | Blob, type = "application/json") {
  const url = URL.createObjectURL(
    content instanceof Blob ? content : new Blob([content], { type }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const when = (time?: string, locale: string = getCurrentLanguage()) => {
  if (!time) return "—";
  const date = new Date(time);
  return Number.isNaN(date.getTime())
    ? time
    : date.toLocaleString(locale, { hour12: locale !== "zh-CN" });
};

export function formatUptime(
  startedAt?: string,
  nowMs = Date.now(),
  locale: string = getCurrentLanguage(),
): string {
  if (!startedAt) return "—";
  const parsed = Date.parse(startedAt);
  if (Number.isNaN(parsed)) return "—";
  const lang: Language = locale === "en-US" ? "en-US" : "zh-CN";
  const totalMinutes = Math.floor(Math.max(0, nowMs - parsed) / 60_000);
  if (totalMinutes < 1) return translate(lang, "app.format.uptimeLt1m");
  if (totalMinutes < 60) return translate(lang, "app.format.uptimeMin", { count: totalMinutes });
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalMinutes < 1440) {
    const minutes = totalMinutes % 60;
    return minutes
      ? translate(lang, "app.format.uptimeHourMin", { hours: totalHours, minutes })
      : translate(lang, "app.format.uptimeHour", { count: totalHours });
  }
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours
    ? translate(lang, "app.format.uptimeDayHour", { days, hours })
    : translate(lang, "app.format.uptimeDay", { count: days });
}

export function formatRelativePast(
  timestamp?: string,
  nowMs = Date.now(),
  locale: string = getCurrentLanguage(),
): string {
  if (!timestamp) return "—";
  const parsed = Date.parse(timestamp);
  if (Number.isNaN(parsed)) return "—";
  const lang: Language = locale === "en-US" ? "en-US" : "zh-CN";
  const totalMinutes = Math.floor(Math.max(0, nowMs - parsed) / 60_000);
  if (totalMinutes < 1) return translate(lang, "app.format.relativeJustNow");
  if (totalMinutes < 60)
    return translate(lang, "app.format.relativeMinAgo", { count: totalMinutes });
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 24) return translate(lang, "app.format.relativeHourAgo", { count: totalHours });
  const days = Math.floor(totalHours / 24);
  return translate(lang, "app.format.relativeDayAgo", { count: days });
}

export function formatNumber(value: number) {
  return value.toLocaleString(getCurrentLanguage());
}
export function formatClock(value: Date) {
  return value.toLocaleTimeString(getCurrentLanguage(), { hour12: false });
}
export function commandShortcut(key = "K") {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
    ? `⌘ ${key}`
    : `Ctrl + ${key}`;
}
