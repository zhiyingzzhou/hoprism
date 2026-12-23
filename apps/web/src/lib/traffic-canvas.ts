export type TrafficSample = { timestamp: number; up: number; down: number };
export type TimeRange = 1 | 5 | 10;
type Colors = { up: string; down: string; grid: string; text: string; fontMono?: string };
export function trafficColors(element: HTMLCanvasElement): Colors {
  const style = getComputedStyle(element);
  const color = (token: string) => {
    const value = style.getPropertyValue(token).trim();
    return value && CSS.supports("color", value) ? value : style.color || "currentColor";
  };
  const fontMono = style.getPropertyValue("--font-mono").trim();
  return {
    up: color("--upload"),
    down: color("--download"),
    grid: color("--border"),
    text: color("--muted-foreground"),
    fontMono: fontMono || undefined,
  };
}
type Point = { horizontal: number; vertical: number };
export const graphPadding = { top: 9, right: 12, bottom: 28, left: 49 };
const pad = (value: number) => String(value).padStart(2, "0");

export function formatTrafficName(timestamp: number) {
  const time = new Date(timestamp);
  return `${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}`;
}
const axisMax = (data: TrafficSample[]) => {
  let peak = 1024;
  for (const { up, down } of data) peak = Math.max(peak, up, down);
  return 2 ** Math.ceil(Math.log2(peak));
};
function positionY(value: number, height: number, max: number) {
  return (
    height - graphPadding.bottom - (value / max) * (height - graphPadding.top - graphPadding.bottom)
  );
}
export function sampleCoordinatesY(
  data: TrafficSample[],
  index: number,
  height: number,
): { up: number; down: number } {
  const max = axisMax(data);
  const sample = data[index];
  if (!sample) {
    const base = height - graphPadding.bottom;
    return { up: base, down: base };
  }
  return {
    up: positionY(sample.up, height, max),
    down: positionY(sample.down, height, max),
  };
}
export type ChartTooltipPlacement = {
  left: number;
  top: number;
  side: "right" | "left";
};
export function computeChartTooltipPosition({
  x,
  y,
  plotWidth,
  plotHeight,
  tooltipWidth,
  tooltipHeight,
  offset = 12,
  padding = 8,
}: {
  x: number;
  y: number;
  plotWidth: number;
  plotHeight: number;
  tooltipWidth: number;
  tooltipHeight: number;
  offset?: number;
  padding?: number;
}): ChartTooltipPlacement {
  const rightLeft = x + offset;
  const leftLeft = x - offset - tooltipWidth;
  const fitsRight = rightLeft + tooltipWidth <= plotWidth - padding;
  const fitsLeft = leftLeft >= padding;
  const side: "right" | "left" = fitsRight
    ? "right"
    : fitsLeft
      ? "left"
      : plotWidth - x >= x
        ? "right"
        : "left";
  const rawLeft = side === "right" ? rightLeft : leftLeft;
  const maxLeft = Math.max(padding, plotWidth - tooltipWidth - padding);
  const left = Math.max(padding, Math.min(rawLeft, maxLeft));

  const minTop = Math.max(padding, graphPadding.top);
  const maxTop = Math.max(minTop, plotHeight - graphPadding.bottom - tooltipHeight - 4);
  const top = Math.max(minTop, Math.min(y - tooltipHeight / 2, maxTop));

  return {
    left: Math.round(left),
    top: Math.round(top),
    side,
  };
}
export function sampleAtTime(data: TrafficSample[], timestamp: number) {
  if (!data.length) return -1;
  let start = 0,
    end = data.length - 1;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    const point = data[middle];
    if (point && point.timestamp < timestamp) start = middle + 1;
    else end = middle;
  }
  const prev = data[start - 1];
  const curr = data[start];
  return prev && curr && timestamp - prev.timestamp < curr.timestamp - timestamp
    ? start - 1
    : start;
}
function unitLabel(value: number) {
  if (!value) return "0";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log2(value) / 10));
  return `${Number((value / 1024 ** index).toPrecision(3))} ${units[index] ?? "TB"}`;
}
function linePath(context: CanvasRenderingContext2D, points: Point[], smooth: boolean) {
  const first = points[0];
  if (!first) return;
  context.beginPath();
  context.moveTo(first.horizontal, first.vertical);
  for (let index = 1; index < points.length; index++) {
    const point = points[index];
    if (!point) continue;
    if (smooth && index + 1 < points.length) {
      const next = points[index + 1];
      if (!next) continue;
      context.quadraticCurveTo(
        point.horizontal,
        point.vertical,
        (point.horizontal + next.horizontal) / 2,
        (point.vertical + next.vertical) / 2,
      );
    } else context.lineTo(point.horizontal, point.vertical);
  }
}
export function drawTrafficGraph(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  data: TrafficSample[],
  colors: Colors,
  minutes: TimeRange,
  style: "bezier" | "line",
) {
  const { left, right, top, bottom } = graphPadding,
    plotWidth = width - left - right,
    floor = height - bottom;
  context.clearRect(0, 0, width, height);
  const lastSample = data[data.length - 1];
  if (!lastSample || plotWidth <= 0 || floor <= top) return;
  const finish = lastSample.timestamp,
    duration = minutes * 60_000,
    begin = finish - duration;
  const scaleTime = (stamp: number) => left + ((stamp - begin) * plotWidth) / duration;
  const max = axisMax(data);
  context.save();
  context.font = `11px ${colors.fontMono || "ui-monospace, SFMono-Regular, monospace"}`;
  context.strokeStyle = colors.grid;
  context.fillStyle = colors.text;
  context.lineWidth = 1;
  context.textBaseline = "middle";
  context.textAlign = "right";
  for (const value of [0, max / 2, max]) {
    const vertical = positionY(value, height, max);
    context.beginPath();
    context.moveTo(left, vertical);
    context.lineTo(width - right, vertical);
    context.stroke();
    context.fillText(unitLabel(value), left - 7, vertical);
  }
  context.setLineDash([2, 3]);
  const naturalTick = (minutes === 1 ? 10 : minutes === 5 ? 30 : 60) * 1000;
  const interval = naturalTick * Math.max(1, Math.ceil((54 * duration) / plotWidth / naturalTick));
  for (let stamp = Math.ceil(begin / interval) * interval; stamp <= finish; stamp += interval) {
    const horizontal = scaleTime(stamp),
      time = formatTrafficName(stamp);
    context.beginPath();
    context.moveTo(horizontal, top);
    context.lineTo(horizontal, floor);
    context.stroke();
    context.textAlign =
      horizontal < left + 20 ? "left" : horizontal > width - right - 20 ? "right" : "center";
    context.fillText(minutes === 1 ? time.slice(3) : time.slice(0, 5), horizontal, floor + 17);
  }
  context.setLineDash([]);
  context.lineWidth = 1.8;
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const series of ["down", "up"] as const) {
    const points = data.map((point) => ({
      horizontal: scaleTime(point.timestamp),
      vertical: positionY(point[series], height, max),
    }));
    const first = points[0],
      last = points[points.length - 1];
    if (!first || !last) continue;
    context.strokeStyle = colors[series];
    if (points.length === 1) {
      context.fillStyle = colors[series];
      context.beginPath();
      context.arc(first.horizontal, first.vertical, 2, 0, Math.PI * 2);
      context.fill();
    } else {
      linePath(context, points, style === "bezier");
      context.stroke();
      if (style === "bezier") {
        context.lineTo(last.horizontal, floor);
        context.lineTo(first.horizontal, floor);
        context.closePath();
        const fill = context.createLinearGradient(0, top, 0, floor);
        fill.addColorStop(0, `color-mix(in srgb, ${colors[series]} 14%, transparent)`);
        fill.addColorStop(1, `color-mix(in srgb, ${colors[series]} 2.5%, transparent)`);
        context.fillStyle = fill;
        context.fill();
      }
    }
  }
  context.restore();
}
