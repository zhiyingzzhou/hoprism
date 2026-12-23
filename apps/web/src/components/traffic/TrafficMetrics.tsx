import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpFromLine, Cpu, Link2 } from "lucide-react";
import type { CSSProperties } from "react";
import { SkeletonBlock } from "@/components/LoadingSkeleton";
import { type Tile, tileOrder, tiles } from "@/lib/preferences";
import parseTraffic from "@/lib/traffic-value";

const styles = {
  UPLOAD: [ArrowUp, "upload"],
  DOWNLOAD: [ArrowDown, "download"],
  CONNECTIONS: [Link2, "success"],
  UPLOADED: [ArrowUpFromLine, "upload"],
  DOWNLOADED: [ArrowDownToLine, "download"],
  MEMORY: [Cpu, "memory"],
} as const;

export function TrafficMetrics({
  values = {},
  pending,
  order,
  hidden,
  memory,
}: {
  values?: Partial<Record<Tile, number | undefined>>;
  pending?: true | Partial<Record<Tile, boolean>>;
  order: unknown;
  hidden: unknown;
  memory: boolean;
}) {
  return (
    <div className="home-metrics">
      {tileOrder(order)
        .filter(
          (key) =>
            (key !== "MEMORY" || memory) && (!Array.isArray(hidden) || !hidden.includes(key)),
        )
        .map((key) => {
          const [Icon, tone] = styles[key],
            raw = values[key];
          const waiting = raw === undefined && (pending === true || pending?.[key]);
          const [value, unit] =
            raw === undefined
              ? ["—", ""]
              : key === "CONNECTIONS"
                ? [String(raw), ""]
                : parseTraffic(raw);
          return (
            <div
              key={key}
              className="home-metric"
              data-traffic-metric={key}
              style={
                {
                  "--metric-tone": `var(--${waiting ? "muted-foreground" : tone})`,
                } as CSSProperties
              }
            >
              <span className="home-metric-icon">
                <Icon size={18} aria-hidden />
              </span>
              <div className="min-w-0">
                <h2>{tiles[key]}</h2>
                <div className="home-metric-value">
                  {waiting ? <SkeletonBlock style={{ width: "4ch", height: "1lh" }} /> : value}
                  {unit && (
                    <small>
                      {unit}
                      {key === "UPLOAD" || key === "DOWNLOAD" ? "/s" : ""}
                    </small>
                  )}
                </div>
              </div>
            </div>
          );
        })}
    </div>
  );
}
