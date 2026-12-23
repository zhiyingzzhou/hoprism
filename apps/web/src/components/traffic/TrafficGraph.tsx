import { type Ref, useEffect, useImperativeHandle, useRef } from "react";
import { subscribeThemeChange } from "@/lib/theme-events";
export type Traffic = { up: number; down: number };

const maxPoint = 30;

const refLineAlpha = 1;
const refLineWidth = 1;

const upLineAlpha = 0.6;
const upLineWidth = 3;

const downLineAlpha = 1;
const downLineWidth = 3;
const sampleIntervalMs = 1000;
const animationDurationMs = sampleIntervalMs;

const zeroTraffic: Traffic = { up: 0, down: 0 };
const createDefaultList = () => Array.from({ length: maxPoint + 2 }, () => ({ ...zeroTraffic }));

const hasTraffic = (traffic?: Traffic | null) =>
  (traffic?.up ?? 0) !== 0 || (traffic?.down ?? 0) !== 0;

const hasRetainedTraffic = (list: Traffic[]) => list.some(hasTraffic);

export interface TrafficRef {
  appendData: (data: Traffic) => void;
  toggleStyle: () => void;
}

type TrafficValueKey = "up" | "down";

/**
 * draw the traffic graph
 */
export function TrafficGraph({ ref }: { ref?: Ref<TrafficRef> }) {
  const animationStartRef = useRef<number | null>(null);
  const styleRef = useRef(true);
  const listRef = useRef<Traffic[]>(createDefaultList());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const cacheRef = useRef<Traffic | null>(null);
  const requestDrawRef = useRef<(animate?: boolean) => void>(() => {});
  const pauseAnimationRef = useRef<() => void>(() => {});

  useImperativeHandle(ref, () => ({
    appendData: (data: Traffic) => {
      cacheRef.current = data;
      if (document.hidden) return;
      const list = listRef.current;
      const shouldAppend = hasTraffic(data) || hasRetainedTraffic(list);
      if (shouldAppend) {
        if (list.length > maxPoint + 2) list.shift();
        list.push(data);
        requestDrawRef.current(true);
      }
      scheduleIdleZeroRef.current();
    },
    toggleStyle: () => {
      styleRef.current = !styleRef.current;
      requestDrawRef.current(false);
    },
  }));

  const scheduleIdleZeroRef = useRef<() => void>(() => {});

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const appendIdleZero = () => {
      timer = null;
      if (document.hidden) return;
      const list = listRef.current;
      if (hasRetainedTraffic(list)) {
        if (list.length > maxPoint + 2) list.shift();
        list.push(zeroTraffic);
        requestDrawRef.current(true);
        timer = setTimeout(appendIdleZero, sampleIntervalMs);
      }
    };

    const scheduleIdleZero = () => {
      clearTimer();
      if (document.hidden) return;
      // Wait 2.5x the nominal 1s push interval before treating silence as zero throughput.
      timer = setTimeout(appendIdleZero, Math.round(sampleIntervalMs * 2.5));
    };
    scheduleIdleZeroRef.current = scheduleIdleZero;

    const onVisibilityChange = () => {
      if (document.hidden) {
        clearTimer();
        pauseAnimationRef.current();
      } else {
        scheduleIdleZero();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      clearTimer();
      scheduleIdleZeroRef.current = () => {};
    };
  }, []);

  useEffect(() => {
    let animation: Animation | null = null;
    let resizeObserver: ResizeObserver | null = null;
    const canvas = canvasRef.current;

    if (!canvas) return;

    const context = canvas.getContext("2d");

    if (!context) return;

    const readColors = () => {
      const tokens = getComputedStyle(canvas);
      const refLineColor = tokens.getPropertyValue("--border").trim();
      const upLineColor = tokens.getPropertyValue("--upload").trim();
      const downLineColor = tokens.getPropertyValue("--download").trim();
      return { refLineColor, upLineColor, downLineColor };
    };
    let colors = readColors();
    let size = { width: 0, height: 0 };
    const measure = () => {
      const rect = canvas.getBoundingClientRect();
      size = { width: rect.width, height: rect.height };
    };
    measure();
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const drawGraph = () => {
      const { refLineColor, upLineColor, downLineColor } = colors;
      const list = listRef.current;
      const lineStyle = styleRef.current;

      if (!size.width || !size.height) measure();
      const { width, height } = size;
      if (!width || !height) return;
      const ratio = window.devicePixelRatio || 1;
      const bufferWidth = Math.round(width * ratio);
      const bufferHeight = Math.round(height * ratio);
      if (canvas.width !== bufferWidth) canvas.width = bufferWidth;
      if (canvas.height !== bufferHeight) canvas.height = bufferHeight;
      context.setTransform(bufferWidth / width, 0, 0, bufferHeight / height, 0, 0);
      const dx = width / (maxPoint + 1);
      const dy = height / 7;
      const l1 = dy;
      const l2 = dy * 4;

      const countY = (v: number) => {
        const h = height;

        if (v === 0) return h - 1;
        if (v <= 10) return h - (v / 10) * dy;
        if (v <= 100) return h - (v / 100 + 1) * dy;
        if (v <= 1024) return h - (v / 1024 + 2) * dy;
        if (v <= 10240) return h - (v / 10240 + 3) * dy;
        if (v <= 102400) return h - (v / 102400 + 4) * dy;
        if (v <= 1048576) return h - (v / 1048576 + 5) * dy;
        if (v <= 10485760) return h - (v / 10485760 + 6) * dy;
        return 1;
      };

      const drawBezier = (list: Traffic[], valueKey: TrafficValueKey) => {
        if (list.length === 0) return;

        const firstX = (dx * -1 + 3) | 0;
        const firstY = countY(list[0]?.[valueKey] ?? 0);

        context.moveTo(firstX, firstY);

        for (let i = 1; i < list.length; i++) {
          const p1x = (dx * (i - 1) + 3) | 0;
          const p1y = countY(list[i]?.[valueKey] ?? 0);

          const hasNext = i + 1 < list.length;
          const p2x = hasNext ? (dx * i + 3) | 0 : p1x;
          const p2y = hasNext ? countY(list[i + 1]?.[valueKey] ?? 0) : p1y;

          context.quadraticCurveTo(p1x, p1y, (p1x + p2x) / 2, (p1y + p2y) / 2);
        }
      };

      const drawLine = (list: Traffic[], valueKey: TrafficValueKey) => {
        if (list.length === 0) return;

        context.moveTo((dx * -1) | 0, countY(list[0]?.[valueKey] ?? 0));

        for (let i = 1; i < list.length; i++) {
          context.lineTo((dx * (i - 1)) | 0, countY(list[i]?.[valueKey] ?? 0));
        }
      };

      context.clearRect(0, 0, width, height);

      // Reference lines
      context.beginPath();
      context.globalAlpha = refLineAlpha;
      context.lineWidth = refLineWidth;
      context.strokeStyle = refLineColor;
      context.moveTo(0, l1);
      context.lineTo(width, l1);
      context.moveTo(0, l2);
      context.lineTo(width, l2);
      context.stroke();
      context.closePath();

      context.beginPath();
      context.globalAlpha = upLineAlpha;
      context.lineWidth = upLineWidth;
      context.strokeStyle = upLineColor;
      if (lineStyle) {
        drawBezier(list, "up");
      } else {
        drawLine(list, "up");
      }
      context.stroke();
      context.closePath();

      context.beginPath();
      context.globalAlpha = downLineAlpha;
      context.lineWidth = downLineWidth;
      context.strokeStyle = downLineColor;
      if (lineStyle) {
        drawBezier(list, "down");
      } else {
        drawLine(list, "down");
      }
      context.stroke();
      context.closePath();
    };

    const requestDraw = (animate = false) => {
      if (!animate && animation?.playState === "running") {
        drawGraph();
        return;
      }
      if (animate) animationStartRef.current = performance.now();
      animation?.cancel();
      animation = null;
      drawGraph();

      if (reduced.matches || document.hidden) return;
      const elapsed =
        animationStartRef.current === null
          ? 0
          : Math.min(performance.now() - animationStartRef.current, animationDurationMs);
      const step = 100 / (maxPoint + 1);
      animation = canvas.animate(
        [{ transform: "translateX(0)" }, { transform: `translateX(${-step}%)` }],
        { duration: animationDurationMs, easing: "linear", fill: "forwards" },
      );
      animation.currentTime = elapsed;
      if (animationStartRef.current === null) animation.pause();
    };

    const motionChanged = () => requestDraw(false);
    reduced.addEventListener("change", motionChanged);
    requestDrawRef.current = requestDraw;
    pauseAnimationRef.current = () => animation?.pause();
    requestDraw(false);

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        if (rect) size = { width: rect.width, height: rect.height };
        else measure();
        requestDraw(false);
      });
      resizeObserver.observe(canvas);
    }

    const unsubscribeTheme = subscribeThemeChange(() => {
      colors = readColors();
      requestDraw(false);
    });

    return () => {
      if (requestDrawRef.current === requestDraw) {
        requestDrawRef.current = () => {};
        pauseAnimationRef.current = () => {};
      }
      reduced.removeEventListener("change", motionChanged);
      unsubscribeTheme();
      resizeObserver?.disconnect();
      animation?.cancel();
    };
  }, []);

  return (
    <div style={{ width: "100%", height: "100%", overflow: "hidden" }}>
      <canvas
        ref={canvasRef}
        style={{
          width: `${((maxPoint + 1) / maxPoint) * 100}%`,
          height: "100%",
        }}
      />
    </div>
  );
}
