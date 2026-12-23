import { useRef, useState } from "react";
import type { GeoLink } from "./atlas-model";
import type { Camera } from "./globe-geometry";

export type ProjectionMode = "2d" | "3d";
export type ColorMode = "light" | "dark";

export const projections = [
  { value: "3d", label: "3D" },
  { value: "2d", label: "2D" },
] as const;

export const colorOptions = [
  { value: "light", labelKey: "visual.globe.colorLight" },
  { value: "dark", labelKey: "visual.globe.colorDark" },
] as const;

export const emptyLinks: GeoLink[] = [];
export const defaultCamera: Camera = { phi: 0, theta: 0.25 };

export function useGlobeViewState() {
  const [projection, setProjection] = useState<ProjectionMode>("3d");
  const [labels, setLabels] = useState(false);
  const [showLinks, setShowLinks] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [color, setColor] = useState<ColorMode | undefined>();
  const [unsupported, setUnsupported] = useState(false);
  const camera = useRef<Camera | null>(null);
  const userMoved = useRef(false);
  return {
    projection,
    setProjection,
    labels,
    setLabels,
    showLinks,
    setShowLinks,
    rotating,
    setRotating,
    color,
    setColor,
    unsupported,
    setUnsupported,
    camera,
    userMoved,
  };
}

export type GlobeView = ReturnType<typeof useGlobeViewState>;
