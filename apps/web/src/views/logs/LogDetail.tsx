import { memo, type RefObject } from "react";
import {
  type InspectorSelection,
  InspectorTabs,
  RecordInspector,
} from "@/components/panel/RecordInspector";
import { RecordJson } from "@/components/panel/RecordJson";
import { RecordText } from "@/components/panel/RecordText";
import { useI18n } from "@/i18n";
import { formatLogDetailTime, type LogEntry } from "@/lib/log-store";
import { LogLevelTag } from "./LogLevelTag";

export type { LogEntry };

export const LogDetail = memo(function LogDetail({
  selection,
  fallbackFocus,
  onClose,
}: {
  selection: InspectorSelection<LogEntry>;
  fallbackFocus: RefObject<HTMLInputElement | null>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { item: entry, opener } = selection;
  const rawRecord = {
    id: entry.id,
    type: entry.type,
    payload: entry.payload,
    time: entry.time,
  };
  return (
    <RecordInspector
      title={t("logs.detailTitle")}
      badge={<LogLevelTag level={entry.type}>{entry.type}</LogLevelTag>}
      opener={opener}
      fallbackFocus={fallbackFocus}
      onClose={onClose}
    >
      <InspectorTabs
        label={t("logs.detailViewLabel")}
        raw={<RecordJson record={rawRecord} label={t("logs.rawData")} />}
      >
        <div className="inspector-section">
          <dl className="inspector-fields inspector-facts">
            <div>
              <dt>{t("logs.detailTime")}</dt>
              <dd>{formatLogDetailTime(entry)}</dd>
            </div>
            <div>
              <dt>{t("logs.detailId")}</dt>
              <dd>{entry.id}</dd>
            </div>
          </dl>
        </div>
        <section className="inspector-section">
          <h3>{t("logs.detailMessage")}</h3>
          <RecordText text={entry.payload}>
            {(segment) => (
              <p className="log-detail-message" dir="auto">
                {segment}
              </p>
            )}
          </RecordText>
        </section>
      </InspectorTabs>
    </RecordInspector>
  );
});
