import {
  CheckCircle2,
  CircleHelp,
  CircleX,
  Clock3,
  Globe,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import gemini from "@/assets/test/gemini.svg";
import marks from "@/assets/test/service-marks.svg?url";
import youtube from "@/assets/test/youtube.svg";
import { Tag } from "@/components/ui/Badge";
import { IconBtn } from "@/components/ui/Button";
import { type TranslationKey, useI18n } from "@/i18n";
import type { Models } from "@/lib/api";
import { when } from "@/lib/format";
import { services, unlockServiceLabel } from "./services";
import { UnlockCardFrame } from "./UnlockCardFrame";

const imageMarks: Partial<Record<string, string>> = { gemini, youtube };
const labelKeys = {
  Pending: "unlock.status.pending",
  Yes: "unlock.status.yes",
  No: "unlock.status.no",
  Failed: "unlock.status.failed",
  Risky: "unlock.status.risky",
  Soon: "unlock.status.soon",
  Completed: "unlock.status.completed",
  Blocked: "unlock.status.blocked",
  "Disallowed ISP": "unlock.status.disallowedIsp",
  "Originals Only": "unlock.status.originalsOnly",
  "No (IP Banned By Disney+)": "unlock.status.disneyBanned",
  "Unsupported Country/Region": "unlock.status.unsupportedRegion",
  "Failed (Network Connection)": "unlock.status.failedNetwork",
  "Failed (Timeout)": "unlock.status.failedTimeout",
} as const;
type UnlockStatusKey = keyof typeof labelKeys;
const styles = {
  success: { badge: "success", Icon: CheckCircle2 },
  error: { badge: "danger", Icon: CircleX },
  warning: { badge: "warning", Icon: CircleHelp },
  info: { badge: "primary", Icon: CheckCircle2 },
  default: { badge: "muted", Icon: CircleHelp },
} as const;
const statusIcons = new Map([
  ["Failed", TriangleAlert],
  ["Pending", Clock3],
  ["Soon", Clock3],
]);
const detailKeys: Record<string, TranslationKey> = {
  "Service Not Available": "unlock.detail.serviceNotAvailable",
  "Invalid Compliance Response": "unlock.detail.invalidCompliance",
  "Edge Probe Invalid": "unlock.detail.edgeProbeInvalid",
  "Read Response Failed": "unlock.detail.readResponseFailed",
  "Invalid Playback Response": "unlock.detail.invalidPlayback",
  "Device Verification Failed": "unlock.detail.deviceVerificationFailed",
  "Invalid Device Response": "unlock.detail.invalidDevice",
  "CDN Probe Timeout": "unlock.detail.cdnTimeout",
  "CDN Probe Connection Failed": "unlock.detail.cdnConnFailed",
  "CDN Probe Invalid Response": "unlock.detail.cdnInvalidResp",
  "CDN Probe No Nodes": "unlock.detail.cdnNoNodes",
  "Cannot extract assertion": "unlock.detail.cannotExtractAssertion",
  "Cannot read token response": "unlock.detail.cannotReadToken",
  "Invalid GraphQL Response": "unlock.detail.invalidGraphql",
  "Invalid Region Response": "unlock.detail.invalidRegion",
};

function formatDetail(rawDetail: string | undefined, t: ReturnType<typeof useI18n>["t"]) {
  if (!rawDetail) return undefined;
  const exact = detailKeys[rawDetail];
  if (exact) return t(exact);
  const playback = /^Playback Error (-?\d+)$/.exec(rawDetail);
  if (playback?.[1]) return t("unlock.detail.playbackError", { code: playback[1] });
  const cdnHttp = /^CDN Probe HTTP (\d+)$/.exec(rawDetail);
  if (cdnHttp?.[1]) return t("unlock.detail.cdnHttp", { status: cdnHttp[1] });
  const refreshToken = /^Cannot extract refresh token: (\d+)$/.exec(rawDetail);
  if (refreshToken?.[1]) {
    return t("unlock.detail.cannotExtractRefreshToken", { status: refreshToken[1] });
  }
  return rawDetail;
}

function statusInfo(status: string, t: ReturnType<typeof useI18n>["t"]) {
  const match = /^(Yes|No|Failed)\s+\((.+)\)$/.exec(status);
  const key = match?.[1] ?? status;
  const tone =
    key === "Yes"
      ? "success"
      : ["No", "Failed", "Unsupported Country/Region", "Disallowed ISP", "Blocked"].includes(key)
        ? "error"
        : ["Soon", "Risky", "Originals Only"].includes(key)
          ? "warning"
          : key === "Completed"
            ? "info"
            : "default";
  const { badge, Icon } = styles[tone];
  const exactKey = status in labelKeys ? labelKeys[status as UnlockStatusKey] : undefined;
  const baseKey = key in labelKeys ? labelKeys[key as UnlockStatusKey] : undefined;
  return {
    tone,
    badge,
    Icon: statusIcons.get(key) ?? Icon,
    label: exactKey ? t(exactKey) : baseKey ? t(baseKey) : status,
    detail: exactKey ? undefined : formatDetail(match?.[2], t),
  };
}

export function UnlockCard({
  item,
  busy,
  disabled,
  test,
}: {
  item: Models["UnlockItem"];
  busy: boolean;
  disabled: boolean;
  test: () => void;
}) {
  const { t, language } = useI18n();
  const mark = services[item.name],
    displayName = unlockServiceLabel(item.name, t),
    { tone, badge, Icon, label, detail } = statusInfo(item.status, t);
  const image = mark ? imageMarks[mark] : undefined;
  return (
    <UnlockCardFrame
      name={displayName}
      tone={busy ? "default" : tone}
      busy={busy}
      title={displayName}
      icon={
        image ? (
          <img src={image} className="unlock-mark" alt="" />
        ) : mark ? (
          <svg className={`unlock-mark mark-${mark}`} aria-hidden>
            <use href={`${marks}#${mark}`} />
          </svg>
        ) : (
          <Globe className="unlock-mark" aria-hidden />
        )
      }
      action={
        <IconBtn
          size="compact"
          className="unlock-retest"
          label={t("unlock.testItemAria", { name: displayName })}
          disabled={disabled || busy}
          onClick={test}
        >
          <RefreshCw aria-hidden className={busy ? "motion-safe:animate-spin" : undefined} />
        </IconBtn>
      }
      status={
        busy ? (
          <Tag>
            <LoaderCircle className="size-3 motion-safe:animate-spin" aria-hidden />
            {t("unlock.checking")}
          </Tag>
        ) : (
          <>
            <Tag tone={badge}>
              <Icon size={12} aria-hidden />
              {label}
            </Tag>
            {item.region && (
              <Tag>{item.region.replace(/^(\p{Regional_Indicator}{2})(?=\S)/u, "$1 ")}</Tag>
            )}
            {detail && (
              <span className="text-xs text-muted-foreground wrap-anywhere">{detail}</span>
            )}
          </>
        )
      }
      timestamp={item.check_time ? when(item.check_time, language) : undefined}
    />
  );
}
