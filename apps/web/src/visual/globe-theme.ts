import type { COBEOptions } from "cobe";
import { useEffect, useState } from "react";
import { subscribeThemeChange } from "@/lib/theme-events";
import type { ColorMode } from "./useGlobeViewState";

export type GlobePaint = Pick<COBEOptions, "baseColor" | "glowColor" | "dark" | "mapBrightness">;

// COBE requires sRGB triples. Resolve the same CSS colors as the map once per theme.
export function globePaint(element: HTMLElement, color: ColorMode): GlobePaint | null {
  const pixel = document.createElement("canvas");
  pixel.width = pixel.height = 1;
  const context = pixel.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  const tokens = getComputedStyle(element);
  const rgb = (token: string): COBEOptions["baseColor"] | null => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = "transparent";
    context.fillStyle = tokens.getPropertyValue(token);
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
    return a ? [r / 255, g / 255, b / 255] : null;
  };
  const water = rgb("--globe-water");
  const land = rgb("--globe-land");
  const ground = rgb("--globe-ground");
  if (!water || !land || !ground) return null;

  const dark = color === "dark" ? 0.75 : 0.1;
  const waterGain = 1.1 - dark;
  const intensity = ([r, g, b]: COBEOptions["baseColor"]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const landGain = (waterGain * intensity(land)) / Math.max(intensity(water), 1 / 255);
  return {
    baseColor: [water[0] / waterGain, water[1] / waterGain, water[2] / waterGain],
    glowColor: ground,
    dark,
    mapBrightness: Math.max(0, (landGain - waterGain) / (2 * dark - 1)),
  };
}

function isRootDark(): boolean {
  return (
    typeof document !== "undefined" &&
    (document.documentElement.dataset.theme === "dark" ||
      document.documentElement.classList.contains("dark"))
  );
}

export function useRootDarkMode(): boolean {
  const [dark, setDark] = useState(isRootDark);
  useEffect(() => {
    const update = () => setDark(isRootDark());
    update();
    return subscribeThemeChange(update);
  }, []);
  return dark;
}
