import { useQuery } from "@tanstack/react-query";
import type { TranslationKey } from "@/i18n";
import { api, type Models, value } from "@/lib/api";
import { sourceQueryKey, sourceRequest } from "@/lib/backend-sources";
import { useApp } from "@/lib/queries/context";

const BILIBILI_CN_PROBE_ID = "哔哩哔哩大陆"; // i18n-wire-id: legacy media.go probe name
const BILIBILI_HKMOTW_PROBE_ID = "哔哩哔哩港澳台"; // i18n-wire-id: legacy media.go probe name

export const services: Record<string, string> = {
  [BILIBILI_CN_PROBE_ID]: "bilibili",
  [BILIBILI_HKMOTW_PROBE_ID]: "bilibili",
  "Bahamut Anime": "bahamut",
  "ChatGPT Web": "openai",
  Claude: "claude",
  "Disney+": "disney",
  Gemini: "gemini",
  "Muse AI": "muse",
  Netflix: "netflix",
  "Prime Video": "prime",
  Spotify: "spotify",
  TikTok: "tiktok",
  "YouTube Premium": "youtube",
};
const serviceLabelKeys: Record<string, TranslationKey> = {
  [BILIBILI_CN_PROBE_ID]: "unlock.service.bilibiliCn",
  [BILIBILI_HKMOTW_PROBE_ID]: "unlock.service.bilibiliHkMoTw",
};
export function unlockServiceLabel(name: string, t: (key: TranslationKey) => string): string {
  const key = serviceLabelKeys[name];
  return key ? t(key) : name;
}
const ranks = new Map(Object.keys(services).map((name, index) => [name, index]));
export function compareServices(left: Models["UnlockItem"], right: Models["UnlockItem"]) {
  return (
    (ranks.get(left.name) ?? Infinity) - (ranks.get(right.name) ?? Infinity) ||
    left.name.localeCompare(right.name)
  );
}

export function useUnlockItems(enabled = true) {
  const { backend } = useApp();
  return useQuery({
    enabled,
    queryKey: sourceQueryKey("unlock", backend),
    queryFn: ({ signal }) =>
      value(api.GET("/backends/{backend}/unlock", { ...sourceRequest(backend), signal })),
  });
}
