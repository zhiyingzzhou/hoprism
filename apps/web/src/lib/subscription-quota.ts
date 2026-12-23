import type { Profile } from "@/lib/queries/profiles";

/** Subscription-Userinfo can omit each counter independently. */
export function subscriptionQuota(usage: Profile["usage"]) {
  const { upload, download, total } = usage ?? {};
  const used = upload !== undefined && download !== undefined ? upload + download : undefined;
  const percent =
    used !== undefined && total !== undefined && total > 0 ? (used / total) * 100 : undefined;
  return { used, total, percent };
}
