import { Activity, Globe, Stethoscope } from "lucide-react";
import { Segmented } from "@/components/panel/Segmented";
import { useI18n } from "@/i18n";

const views = [
  ["traffic", "home.traffic.tabTraffic", Activity],
  ["atlas", "home.traffic.tabAtlas", Globe],
  ["insights", "home.traffic.tabInsights", Stethoscope],
] as const;
export type TrafficView = (typeof views)[number][0];

export function HomeTrafficTabs({
  value = "traffic",
  onChange,
}: {
  value?: TrafficView;
  onChange?: (view: TrafficView) => void;
}) {
  const { t } = useI18n();
  const tabs = (
    <Segmented
      aria-label={t("home.traffic.tabsAria")}
      value={value}
      onChange={(view) => onChange?.(view)}
      size="sm"
      options={views.map(([value, labelKey, icon]) => ({
        value,
        icon,
        label: <span className="max-sm:sr-only">{t(labelKey)}</span>,
      }))}
    />
  );
  return onChange ? (
    tabs
  ) : (
    <div inert aria-hidden="true" className="home-control-placeholder">
      {tabs}
    </div>
  );
}
