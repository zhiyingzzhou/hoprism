import type { ReactNode } from "react";
import { LoadingSkeleton, SkeletonBlock } from "@/components/LoadingSkeleton";
import { useI18n } from "@/i18n";

const fields = [
  ["traffic_graph", "ui.layoutViewer.trafficGraph"],
  ["enable_memory_usage", "ui.layoutViewer.memoryUsage"],
  ["enable_group_icon", "ui.layoutViewer.groupIcon"],
  ["pause_render_traffic_stats_on_blur", "ui.layoutViewer.pauseTrafficOnBlur"],
  ["notice_position", "ui.layoutViewer.noticePosition"],
  ["enable_hover_jump_navigator", "ui.layoutViewer.hoverJump"],
  ["hover_jump_navigator_delay", "ui.layoutViewer.hoverJumpDelay"],
  ["menu_icon", "ui.layoutViewer.menuIcon"],
  ["collapse_navbar", "ui.layoutViewer.collapseNavbar"],
] as const;

export function LayoutViewerFields({
  renderControl,
}: {
  renderControl?: (key: (typeof fields)[number][0], label: string) => ReactNode;
}) {
  const { t } = useI18n();
  const list = (
    <ul className="divide-y divide-border/60">
      {fields.map(([key, labelKey]) => {
        const label = t(labelKey);
        const wide =
          key === "hover_jump_navigator_delay" || key === "menu_icon" || key === "notice_position";
        return (
          <li key={key} className="flex items-center justify-between gap-4 py-2.5">
            <span className="text-sm text-foreground">{label}</span>
            {renderControl ? (
              renderControl(key, label)
            ) : (
              <SkeletonBlock
                shape="rect"
                className={wide ? "h-8 w-24 rounded-lg" : "h-5 w-9 rounded-full"}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
  return renderControl ? (
    list
  ) : (
    <LoadingSkeleton kind="form" label={t("ui.layoutViewer.loading")}>
      {list}
    </LoadingSkeleton>
  );
}
