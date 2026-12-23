import { Empty } from "@/components/panel/Empty";
import { Button } from "@/components/ui/Button";
import { Choice } from "@/components/ui/Choice";
import { useI18n } from "@/i18n";
import { subscribeThemeChange } from "@/lib/theme-events";
import "./traffic-chart.css";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  computeChartTooltipPosition,
  drawTrafficGraph,
  formatTrafficName,
  graphPadding,
  sampleAtTime,
  sampleCoordinatesY,
  type TimeRange,
  type TrafficSample,
  trafficColors,
} from "@/lib/traffic-canvas";
import parseTraffic from "@/lib/traffic-value";

const rate = (value: number) => `${parseTraffic(value).join(" ")}/s`;
type Hover = { position: number; width: number; height: number; top: number };
type TooltipSize = { width: number; height: number };

export default memo(function TrafficChart({
  samples,
  pauseOnBlur,
}: {
  samples: TrafficSample[];
  pauseOnBlur: boolean;
}) {
  const { t } = useI18n();
  const canvas = useRef<HTMLCanvasElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const colorsRef = useRef<ReturnType<typeof trafficColors> | null>(null);
  const scheduleRef = useRef<() => void>(() => {});
  const hoverRafRef = useRef<number | null>(null);
  const [minutes, setMinutes] = useState<TimeRange>(10),
    [smooth, setSmooth] = useState(true),
    [hover, setHover] = useState<Hover | null>(null),
    [tipSize, setTipSize] = useState<TooltipSize | null>(null);
  const points = useMemo(() => {
    const cutoff = (samples.at(-1)?.timestamp ?? 0) - minutes * 60_000;
    return samples.filter((point) => point.timestamp > cutoff);
  }, [samples, minutes]);
  const frame = useRef<() => void>(() => {});
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let queued: number | null = null;
    let focused = document.hasFocus();
    let painted = false;
    colorsRef.current = trafficColors(element);
    function schedule() {
      if (document.hidden || (painted && pauseOnBlur && !focused)) {
        if (queued !== null) cancelAnimationFrame(queued);
        queued = null;
      } else {
        queued ??= requestAnimationFrame(() => {
          queued = null;
          frame.current();
          painted = true;
        });
      }
    }
    scheduleRef.current = schedule;
    function activityChanged(event: Event) {
      focused = event.type === "visibilitychange" ? document.hasFocus() : event.type === "focus";
      schedule();
    }
    document.addEventListener("visibilitychange", activityChanged);
    if (pauseOnBlur) {
      window.addEventListener("focus", activityChanged);
      window.addEventListener("blur", activityChanged);
    }
    const unsubscribeTheme = subscribeThemeChange(() => {
      colorsRef.current = trafficColors(element);
      painted = false;
      schedule();
    });
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        sizeRef.current = { width: entry.contentRect.width, height: entry.contentRect.height };
      }
      painted = false;
      schedule();
    });
    observer.observe(element);
    schedule();
    return () => {
      scheduleRef.current = () => {};
      unsubscribeTheme();
      observer.disconnect();
      if (queued !== null) cancelAnimationFrame(queued);
      if (hoverRafRef.current !== null) cancelAnimationFrame(hoverRafRef.current);
      document.removeEventListener("visibilitychange", activityChanged);
      window.removeEventListener("focus", activityChanged);
      window.removeEventListener("blur", activityChanged);
    };
  }, [pauseOnBlur]);
  useEffect(() => {
    frame.current = () => {
      const element = canvas.current;
      if (!element) return;
      let { width, height } = sizeRef.current;
      if (width <= 0 || height <= 0) {
        const rect = element.getBoundingClientRect();
        width = rect.width;
        height = rect.height;
        sizeRef.current = { width, height };
      }
      const ratio = window.devicePixelRatio || 1,
        bitmapWidth = Math.max(1, Math.floor(width * ratio)),
        bitmapHeight = Math.max(1, Math.floor(height * ratio));
      if (element.width !== bitmapWidth || element.height !== bitmapHeight) {
        element.width = bitmapWidth;
        element.height = bitmapHeight;
      }
      const context = element.getContext("2d");
      if (!context) return;
      if (!colorsRef.current) {
        colorsRef.current = trafficColors(element);
      }
      const colors = colorsRef.current;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      drawTrafficGraph(context, width, height, points, colors, minutes, smooth ? "bezier" : "line");
    };
    scheduleRef.current();
  }, [points, minutes, smooth]);
  const last = points.at(-1),
    duration = minutes * 60_000,
    start = (last?.timestamp ?? 0) - duration,
    index = hover ? sampleAtTime(points, start + hover.position * duration) : -1,
    sample = index >= 0 ? points[index] : undefined;
  const activeSample = hover ? sample : undefined;
  const activeTimestamp = activeSample?.timestamp;
  const activeUp = activeSample?.up;
  const activeDown = activeSample?.down;

  useLayoutEffect(() => {
    if (activeTimestamp === undefined || activeUp === undefined || activeDown === undefined) {
      return;
    }
    const element = tooltipRef.current;
    if (!element) return;
    const width = Math.ceil(element.offsetWidth);
    const height = Math.ceil(element.offsetHeight);
    setTipSize((prev) =>
      prev && prev.width === width && prev.height === height ? prev : { width, height },
    );
  }, [activeTimestamp, activeUp, activeDown]);

  const x =
    hover && sample
      ? graphPadding.left +
        ((sample.timestamp - start) / duration) *
          (hover.width - graphPadding.left - graphPadding.right)
      : 0;
  const pointY = hover && sample ? sampleCoordinatesY(points, index, hover.height) : null;
  const tooltipPos =
    hover && sample && tipSize
      ? computeChartTooltipPosition({
          x,
          y: hover.top,
          plotWidth: hover.width,
          plotHeight: hover.height,
          tooltipWidth: tipSize.width,
          tooltipHeight: tipSize.height,
        })
      : null;
  const [upValue, upUnit] = sample ? parseTraffic(sample.up) : ["", ""];
  const [downValue, downUnit] = sample ? parseTraffic(sample.down) : ["", ""];
  return (
    <figure className="home-traffic-chart" aria-label={t("visual.chart.ariaLabel")}>
      <div className="home-chart-range">
        <span>{t("visual.chart.rangeLabel")}</span>
        <Choice
          shape="pill"
          surface="muted"
          className="h-9 w-28"
          aria-label={t("visual.chart.rangeLabel")}
          value={String(minutes)}
          onValueChange={(value) => setMinutes(Number(value) as TimeRange)}
          options={[1, 5, 10].map((value) => ({
            value: String(value),
            label: t("visual.chart.minutes", { count: value }),
          }))}
        />
      </div>
      <figcaption className="home-chart-legend">
        <span style={{ "--series": "var(--upload)" } as React.CSSProperties}>
          {t("visual.chart.upload")}
        </span>
        <span style={{ "--series": "var(--download)" } as React.CSSProperties}>
          {t("visual.chart.download")}
        </span>
      </figcaption>
      <div
        className="home-traffic-plot"
        data-tooltip-content={points.length ? undefined : t("visual.chart.empty")}
      >
        <Button
          type="button"
          variant="plain"
          aria-label={t("visual.chart.toggleCurve")}
          aria-pressed={smooth}
          className="block size-full p-0"
          onClick={() => setSmooth((previous) => !previous)}
          onPointerLeave={() => {
            if (hoverRafRef.current !== null) {
              cancelAnimationFrame(hoverRafRef.current);
              hoverRafRef.current = null;
            }
            setHover(null);
          }}
          onPointerCancel={() => {
            if (hoverRafRef.current !== null) {
              cancelAnimationFrame(hoverRafRef.current);
              hoverRafRef.current = null;
            }
            setHover(null);
          }}
          onPointerMove={(event) => {
            if (event.pointerType === "touch") return;
            const target = event.currentTarget;
            const clientX = event.clientX;
            const clientY = event.clientY;
            if (hoverRafRef.current !== null) cancelAnimationFrame(hoverRafRef.current);
            hoverRafRef.current = requestAnimationFrame(() => {
              hoverRafRef.current = null;
              const rect = target.getBoundingClientRect();
              const width = rect.width - graphPadding.left - graphPadding.right;
              if (width > 0)
                setHover({
                  position: Math.max(
                    0,
                    Math.min(1, (clientX - rect.left - graphPadding.left) / width),
                  ),
                  width: rect.width,
                  height: rect.height,
                  top: clientY - rect.top,
                });
            });
          }}
        >
          <canvas
            ref={canvas}
            role="img"
            aria-label={
              last
                ? t("visual.chart.canvasAria", {
                    count: points.length,
                    down: rate(last.down),
                    up: rate(last.up),
                  })
                : t("visual.chart.empty")
            }
            style={{ display: "block", width: "100%", height: "100%" }}
          />
        </Button>
        {!points.length && (
          <Empty size="compact" icon={false} className="home-chart-empty">
            {t("visual.chart.empty")}
          </Empty>
        )}
        {hover && sample && pointY && (
          <>
            <svg aria-hidden="true" width="100%" height="100%" className="home-chart-crosshair">
              <g className="home-chart-crosshair-lines">
                <line x1={x} x2={x} y1={graphPadding.top} y2={hover.height - graphPadding.bottom} />
                <line
                  x1={graphPadding.left}
                  x2={hover.width - graphPadding.right}
                  y1={Math.min(pointY.up, pointY.down)}
                  y2={Math.min(pointY.up, pointY.down)}
                />
              </g>
              <circle
                className="home-chart-point"
                cx={x}
                cy={pointY.down}
                r={3.5}
                fill="var(--download)"
              />
              <circle
                className="home-chart-point"
                cx={x}
                cy={pointY.up}
                r={3.5}
                fill="var(--upload)"
              />
            </svg>
            <div
              ref={tooltipRef}
              role="tooltip"
              data-side={tooltipPos?.side}
              className="home-chart-tooltip"
              style={{
                left: tooltipPos?.left ?? 0,
                top: tooltipPos?.top ?? 0,
                visibility: tooltipPos ? "visible" : "hidden",
              }}
            >
              <div className="home-chart-tooltip-time">{formatTrafficName(sample.timestamp)}</div>
              <dl className="home-chart-tooltip-rows">
                <div className="home-chart-tooltip-row">
                  <dt
                    className="home-chart-tooltip-series"
                    style={{ "--series": "var(--upload)" } as React.CSSProperties}
                  >
                    {t("visual.chart.upload")}
                  </dt>
                  <dd className="home-chart-tooltip-value">
                    {upValue} <small>{upUnit}/s</small>
                  </dd>
                </div>
                <div className="home-chart-tooltip-row">
                  <dt
                    className="home-chart-tooltip-series"
                    style={{ "--series": "var(--download)" } as React.CSSProperties}
                  >
                    {t("visual.chart.download")}
                  </dt>
                  <dd className="home-chart-tooltip-value">
                    {downValue} <small>{downUnit}/s</small>
                  </dd>
                </div>
              </dl>
            </div>
          </>
        )}
      </div>
    </figure>
  );
});
