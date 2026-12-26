import { memo, useId } from "react";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { useI18n } from "@/i18n";
import { bytes } from "@/lib/format";
import type { Profile } from "@/lib/queries/profiles";
import { subscriptionQuota } from "@/lib/subscription-quota";
import { ProviderNotes } from "./proxies/ProviderNotes";
import type { quotaFallback, RuntimeSource } from "./proxies/sources";

const tickSteps = Array.from({ length: 21 }, (_, step) => step);
const ticks = tickSteps.map((step) => {
  const angle = Math.PI * (1 - step / 20);
  const major = step % 5 === 0;
  const end = major ? 98 : 95;
  return (
    <line
      key={`tick-${step}`}
      x1={100 + 92 * Math.cos(angle)}
      y1={96 - 92 * Math.sin(angle)}
      x2={100 + end * Math.cos(angle)}
      y2={96 - end * Math.sin(angle)}
      stroke={major ? "var(--muted-foreground)" : "var(--border)"}
      strokeWidth={major ? 1.2 : 1}
    />
  );
});
const arc = "M 20 96 A 80 80 0 0 1 180 96";

export const SubscriptionGauge = memo(function SubscriptionGauge({
  profile,
  fallback,
  loading = false,
  error,
}: {
  profile?: Pick<Profile, "name" | "usage"> & { notes?: RuntimeSource["notes"] };
  fallback?: ReturnType<typeof quotaFallback>;
  loading?: boolean;
  error?: Error | null;
}) {
  const { t } = useI18n();
  const hatch = useId();
  const { used, total, percent } = subscriptionQuota(profile?.usage);
  const notes =
    !loading &&
    !error &&
    (fallback === "sources.noQuota" || (!fallback && profile?.notes?.amount)) &&
    profile?.notes;
  const message = error
    ? t("home.gauge.loadError")
    : fallback
      ? t(fallback)
      : !profile
        ? t("home.gauge.noProfile")
        : undefined;
  return (
    <section className="quota-gauge" aria-label={t("home.gauge.title")} aria-busy={loading}>
      <div className="quota-heading">
        <h3 className="eyebrow">{t("home.gauge.title")}</h3>
        {profile ? (
          <span className="truncate" data-tooltip-content={profile.name}>
            {profile.name}
          </span>
        ) : (
          loading && <SkeletonBlock className="w-16">—</SkeletonBlock>
        )}
      </div>
      {notes ? (
        <div className="my-auto py-4 text-center">
          {!notes.amount && <p>{t("sources.noQuota")}</p>}
          <ProviderNotes notes={notes} stacked />
        </div>
      ) : (
        <>
          <div className="quota-dial">
            <svg viewBox="0 0 200 112" aria-hidden>
              <defs>
                <pattern
                  id={hatch}
                  width="5"
                  height="5"
                  patternUnits="userSpaceOnUse"
                  patternTransform="rotate(45)"
                >
                  <rect width="5" height="5" fill="var(--muted)" />
                  <path d="M0 0v5" stroke="var(--border)" strokeWidth="2" />
                </pattern>
              </defs>
              {ticks}
              <path d={arc} fill="none" stroke={`url(#${hatch})`} strokeWidth="18" />
              {percent !== undefined && !message && (
                <path
                  data-quota-arc
                  d={arc}
                  pathLength="100"
                  fill="none"
                  stroke="var(--highlight)"
                  strokeWidth="18"
                  strokeDasharray={`${Math.min(percent, 100)} 100`}
                />
              )}
            </svg>
            <div className="quota-reading">
              {loading ? (
                <SkeletonBlock style={{ width: "4ch", height: "1em", marginInline: "auto" }} />
              ) : percent !== undefined && !message ? (
                <>
                  {Number(percent.toFixed(1))}
                  <small>%</small>
                </>
              ) : (
                "—"
              )}
              <span className="eyebrow">{t("home.gauge.used")}</span>
            </div>
          </div>
          <p>
            {loading ? (
              <SkeletonBlock style={{ width: "13ch", height: "1lh", marginInline: "auto" }} />
            ) : (
              (message ??
              `${used === undefined ? t("home.profile.usageMissing") : bytes(used)} / ${total === undefined ? t("home.profile.totalMissing") : bytes(total)}`)
            )}
          </p>
        </>
      )}
    </section>
  );
});
