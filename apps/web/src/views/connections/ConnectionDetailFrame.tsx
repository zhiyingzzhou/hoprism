import { ArrowDownToLine, ArrowUpFromLine, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { InspectorTabs } from "@/components/panel/RecordInspector";
import { Tag } from "@/components/ui/Badge";
import { useI18n } from "@/i18n";
import parseTraffic from "@/lib/traffic-value";
import { endpointLabel, type FormatOptions, type Sample } from "./model";
import { RelativeTime } from "./RelativeTime";

export type ConnectionDetails = {
  sample: Sample;
  format: FormatOptions;
  live: boolean;
};

export function ConnectionStatus({ live }: { live: boolean }) {
  const { t } = useI18n();
  return (
    <Tag tone={live ? "primary" : "muted"}>
      {live && <span aria-hidden className="size-1.5 rounded-full bg-current" />}
      {live ? t("conn.statusActive") : t("conn.statusClosed")}
    </Tag>
  );
}

function TrafficMetric({
  direction,
  total,
  rate,
}: {
  direction: "down" | "up";
  total?: number;
  rate: number;
}) {
  const { t } = useI18n();
  const isDown = direction === "down";
  const Icon = isDown ? ArrowDownToLine : ArrowUpFromLine;
  return (
    <div className="inspector-metric">
      <div>
        <Icon aria-hidden="true" size={15} />
        {isDown ? t("conn.downloadAmount") : t("conn.uploadAmount")}
      </div>
      <strong>{total == null ? "—" : parseTraffic(total).join(" ")}</strong>
      <small>
        <span className="sr-only">{isDown ? t("conn.downloadSpeed") : t("conn.uploadSpeed")}</span>
        {parseTraffic(rate).join(" ")}/s
      </small>
    </div>
  );
}

function ConnectionDetailFields({
  sample,
  format,
  sourceLabel,
}: Pick<ConnectionDetails, "sample" | "format"> & { sourceLabel: ReactNode }) {
  const { t } = useI18n();
  const { record } = sample;
  const meta = record.metadata;
  const hops = record.chains ?? [];
  const path = format.reverse ? hops : [...hops].reverse();
  const network = [
    ["dst", t("conn.detailDstAddress"), meta.destinationIP || meta.remoteDestination],
    ["dstPort", t("conn.field.destinationPort"), meta.destinationPort],
    [
      "type",
      t("conn.field.type"),
      [meta.type, meta.network?.toUpperCase()].filter(Boolean).join(" / "),
    ],
    [
      "process",
      t("conn.field.process"),
      [meta.process, meta.processPath].filter(Boolean).join(" · "),
    ],
    ["start", t("conn.detailConnectedAt"), record.start && <RelativeTime start={record.start} />],
  ] as const;
  return (
    <>
      <div className="inspector-summary">
        <div className="inspector-host">
          <span>{t("conn.field.host")}</span>
          <h3>
            {endpointLabel(
              meta.host || meta.destinationIP || meta.remoteDestination,
              meta.destinationPort,
            )}
          </h3>
        </div>
        <div className="inspector-traffic">
          <TrafficMetric direction="down" total={record.download} rate={sample.downloadRate} />
          <TrafficMetric direction="up" total={record.upload} rate={sample.uploadRate} />
        </div>
      </div>
      <section className="inspector-section">
        <h3>{t("conn.sectionRoute")}</h3>
        <dl className="inspector-fields">
          <div>
            <dt>{t("conn.field.chain")}</dt>
            <dd>
              {path.length ? (
                <ol className="inspector-path">
                  {(() => {
                    const seen = new Map<string, number>();
                    return path.map((hop, position) => {
                      const count = (seen.get(hop) ?? 0) + 1;
                      seen.set(hop, count);
                      return (
                        <li
                          key={count === 1 ? hop : `${hop}#${count}`}
                          data-outbound={position === (format.reverse ? 0 : path.length - 1)}
                        >
                          {position > 0 && <ChevronRight size={12} aria-hidden="true" />}
                          <span>{hop}</span>
                        </li>
                      );
                    });
                  })()}
                </ol>
              ) : (
                "—"
              )}
            </dd>
          </div>
          <div>
            <dt>{t("conn.field.rule")}</dt>
            <dd>{[record.rule, record.rulePayload].filter(Boolean).join(" · ") || "—"}</dd>
          </div>
        </dl>
      </section>
      <section className="inspector-section">
        <h3>{t("conn.sectionNetwork")}</h3>
        <dl className="inspector-fields inspector-facts">
          <div className="inspector-source">
            <dt>{t("conn.detailSrcAddress")}</dt>
            <dd>
              <span>{endpointLabel(meta.sourceIP, meta.sourcePort)}</span>
              {sourceLabel}
            </dd>
          </div>
          {network.map(([key, label, value]) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd>{value || "—"}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  );
}

type DetailBodyProps = Pick<ConnectionDetails, "sample" | "format"> & {
  sourceLabel: ReactNode;
  raw?: ReactNode;
  actions?: ReactNode;
  loading?: boolean;
};

export function ConnectionDetailBody({
  sample,
  format,
  sourceLabel,
  raw,
  actions,
  loading = false,
}: DetailBodyProps) {
  const { t } = useI18n();
  return (
    <InspectorTabs label={t("conn.detailViewLabel")} raw={raw} actions={actions} loading={loading}>
      <ConnectionDetailFields sample={sample} format={format} sourceLabel={sourceLabel} />
    </InspectorTabs>
  );
}

export function ConnectionDetailSkeleton({
  sample,
  format,
  live,
  smart,
}: ConnectionDetails & { smart: boolean }) {
  const { t } = useI18n();
  return (
    <ConnectionDetailBody
      sample={sample}
      format={format}
      loading
      sourceLabel={
        <LoadingSkeleton
          kind="inline"
          label={t("conn.loadingDetail")}
          className={sample.record.metadata.sourceIP ? "inspector-tag-placeholder" : "sr-only"}
        >
          <SkeletonBlock style={{ width: "7ch" }} />
        </LoadingSkeleton>
      }
      actions={
        live && (
          <>
            {smart && (
              <SkeletonBlock shape="rect" className="connection-detail-action-placeholder" />
            )}
            <SkeletonBlock shape="rect" className="connection-detail-action-placeholder" />
          </>
        )
      }
    />
  );
}
