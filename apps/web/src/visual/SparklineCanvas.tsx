import { useEffect, useEffectEvent, useRef } from "react";
import { subscribeThemeChange } from "@/lib/theme-events";

type SparklineProps = {
  values: (number | null)[];
  ariaLabel: string;
  colorVar?: string;
  className?: string;
};

function isSample(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function SparklineCanvas({
  values,
  ariaLabel,
  colorVar = "--primary-text",
  className,
}: SparklineProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const colorRef = useRef<string | null>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const rafRef = useRef<number | null>(null);

  const readColor = useEffectEvent((canvas: HTMLCanvasElement) => {
    const style = getComputedStyle(canvas);
    const next = style.getPropertyValue(colorVar).trim() || style.color;
    colorRef.current = next;
    return next;
  });

  const draw = useEffectEvent(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let { width, height } = sizeRef.current;
    if (width <= 0 || height <= 0) {
      const rect = canvas.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
      sizeRef.current = { width, height };
    }
    if (width <= 0 || height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.max(1, Math.round(width * dpr));
    const pixelHeight = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    let peak = 0;
    let validCount = 0;
    for (const item of values) {
      if (isSample(item)) {
        validCount++;
        if (item > peak) peak = item;
      }
    }
    if (validCount === 0) {
      ctx.restore();
      return;
    }

    const padLeft = 2;
    const padRight = 2;
    const padTop = 7;
    const padBottom = 3;
    const plotW = Math.max(1, width - padLeft - padRight);
    const plotH = Math.max(1, height - padTop - padBottom);
    const floor = height - padBottom;
    const maxVal = peak > 0 ? peak : 1;
    const color = colorRef.current ?? readColor(canvas);

    const xFor = (index: number) =>
      values.length <= 1 ? padLeft + plotW / 2 : padLeft + (index / (values.length - 1)) * plotW;
    const yFor = (val: number) => floor - (val / maxVal) * plotH;

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    let start = -1;
    for (let index = 0; index <= values.length; index++) {
      const item = values[index];
      if (isSample(item)) {
        if (start < 0) {
          start = index;
          ctx.beginPath();
          ctx.moveTo(xFor(index), yFor(item));
        } else {
          ctx.lineTo(xFor(index), yFor(item));
        }
        continue;
      }
      if (start < 0) continue;
      if (index === start + 1) {
        ctx.beginPath();
        ctx.arc(xFor(start), yFor(values[start] ?? 0), 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.stroke();
        ctx.lineTo(xFor(index - 1), floor);
        ctx.lineTo(xFor(start), floor);
        ctx.closePath();
        ctx.globalAlpha = 0.12;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      start = -1;
    }
    ctx.restore();
  });

  const scheduleDraw = useEffectEvent(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      draw();
    });
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        sizeRef.current = { width: entry.contentRect.width, height: entry.contentRect.height };
      }
      scheduleDraw();
    });
    resize.observe(canvas);
    const unsubscribeTheme = subscribeThemeChange(() => {
      readColor(canvas);
      scheduleDraw();
    });
    readColor(canvas);
    draw();
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      resize.disconnect();
      unsubscribeTheme();
    };
  }, []);

  const lastDrawKey = useRef({ values, colorVar });
  useEffect(() => {
    if (lastDrawKey.current.values !== values || lastDrawKey.current.colorVar !== colorVar) {
      if (lastDrawKey.current.colorVar !== colorVar && canvasRef.current) {
        readColor(canvasRef.current);
      }
      lastDrawKey.current = { values, colorVar };
      scheduleDraw();
    }
  }, [values, colorVar]);

  return <canvas ref={canvasRef} role="img" aria-label={ariaLabel} className={className} />;
}
