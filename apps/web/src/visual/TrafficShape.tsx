import { SkeletonBlock } from "@/components/LoadingSkeleton";
import "./traffic-chart.css";

export function TrafficShape() {
  return (
    <figure aria-hidden="true" className="home-traffic-chart">
      <div className="home-chart-range">
        <SkeletonBlock style={{ width: "5ch" }} />
        <SkeletonBlock shape="rect" style={{ width: 112, height: 36 }} />
      </div>
      <div className="home-chart-legend">
        <SkeletonBlock style={{ width: "3ch" }} />
        <SkeletonBlock style={{ width: "3ch" }} />
      </div>
      <div className="home-traffic-plot">
        <SkeletonBlock shape="rect" style={{ height: "100%" }} />
      </div>
    </figure>
  );
}
