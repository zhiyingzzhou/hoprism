export const TOOLTIP_GAP = 8;
export const VIEWPORT_PADDING = 8;

export type TipSide = "top" | "bottom" | "left" | "right";

export type TipCoords = {
  top: number;
  left: number;
  side: TipSide;
};

type AnchorBox = Pick<DOMRect, "top" | "right" | "bottom" | "left" | "width" | "height">;
type TipSize = Pick<DOMRect, "width" | "height">;
type ViewportSize = { width: number; height: number };

function clampCoord(value: number, size: number, viewport: number) {
  return Math.max(
    VIEWPORT_PADDING,
    Math.min(value, Math.max(VIEWPORT_PADDING, viewport - size - VIEWPORT_PADDING)),
  );
}

export function parseTooltipSide(value: string | null): TipSide {
  return value === "bottom" || value === "left" || value === "right" ? value : "top";
}

function placeAlongAxis(
  anchorStart: number,
  anchorEnd: number,
  tipSize: number,
  viewportSize: number,
  preferAfter: boolean,
) {
  const before = anchorStart - tipSize - TOOLTIP_GAP;
  const after = anchorEnd + TOOLTIP_GAP;
  if (preferAfter) {
    const flip =
      after + tipSize > viewportSize - VIEWPORT_PADDING &&
      (before >= VIEWPORT_PADDING || anchorStart > viewportSize - anchorEnd);
    return { coord: flip ? before : after, after: !flip };
  }
  const flip =
    before < VIEWPORT_PADDING &&
    (after + tipSize <= viewportSize - VIEWPORT_PADDING || viewportSize - anchorEnd > anchorStart);
  return { coord: flip ? after : before, after: flip };
}

export function computeTooltipPosition(
  anchor: AnchorBox,
  tip: TipSize,
  viewport: ViewportSize,
  preferred: TipSide = "top",
): TipCoords {
  if (preferred === "left" || preferred === "right") {
    const horizontal = placeAlongAxis(
      anchor.left,
      anchor.right,
      tip.width,
      viewport.width,
      preferred === "right",
    );
    const rawTop = anchor.top + anchor.height / 2 - tip.height / 2;
    return {
      top: clampCoord(rawTop, tip.height, viewport.height),
      left: clampCoord(horizontal.coord, tip.width, viewport.width),
      side: horizontal.after ? "right" : "left",
    };
  }
  const vertical = placeAlongAxis(
    anchor.top,
    anchor.bottom,
    tip.height,
    viewport.height,
    preferred === "bottom",
  );
  const rawLeft = anchor.left + anchor.width / 2 - tip.width / 2;
  return {
    top: clampCoord(vertical.coord, tip.height, viewport.height),
    left: clampCoord(rawLeft, tip.width, viewport.width),
    side: vertical.after ? "bottom" : "top",
  };
}
