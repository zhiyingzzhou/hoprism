const REGION_CODE_RE = /^[A-Z]{2}$/;
const displayNamesCache = new Map<string, Intl.DisplayNames | null>();

function regionDisplay(locale: string): Intl.DisplayNames | null {
  if (displayNamesCache.has(locale)) {
    return displayNamesCache.get(locale) ?? null;
  }
  let resolved: Intl.DisplayNames | null = null;
  try {
    resolved = new Intl.DisplayNames([locale], { type: "region" });
  } catch {
    resolved = null;
  }
  displayNamesCache.set(locale, resolved);
  return resolved;
}

/**
 * Normalizes an ISO 3166-1 alpha-2 country/region code and rejects placeholder codes ("XX", "ZZ").
 */
export function normalizeCountryCode(code?: string): string {
  if (!code) return "";
  const upper = code.trim().toUpperCase();
  if (!REGION_CODE_RE.test(upper) || upper === "XX" || upper === "ZZ") return "";
  return upper;
}

/**
 * Converts a two-letter ISO 3166-1 alpha-2 country code into its Unicode flag emoji.
 */
export function countryFlag(code?: string): string {
  const upper = normalizeCountryCode(code);
  if (!upper) return "";
  return String.fromCodePoint(127397 + upper.charCodeAt(0), 127397 + upper.charCodeAt(1));
}

/**
 * Resolves a localized country/region display name via Intl.DisplayNames, falling back cleanly.
 */
export function countryName(code?: string, locale = "zh-CN", fallback?: string): string {
  const upper = normalizeCountryCode(code);
  if (!upper) return fallback?.trim() || "";
  try {
    const resolved = regionDisplay(locale)?.of(upper);
    if (resolved) return resolved;
  } catch {
    /* Intl.DisplayNames may throw on unsupported tags in older runtimes. */
  }
  return fallback?.trim() || upper;
}

export type RegionDisplay = {
  code: string;
  flag: string;
  name: string;
};

/**
 * Builds flag emoji, localized region name, and canonical ISO code for display in UI controls.
 */
export function formatRegion(code?: string, locale = "zh-CN"): RegionDisplay | null {
  const upper = normalizeCountryCode(code);
  if (!upper) return null;
  return {
    code: upper,
    flag: countryFlag(upper),
    name: countryName(upper, locale, upper),
  };
}
