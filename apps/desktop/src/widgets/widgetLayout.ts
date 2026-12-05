import type {
  DesktopWidgetKind,
  DesktopWidgetPlacement,
  DesktopWidgetPosition,
} from "@t3tools/contracts";

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const MARGIN = 16;
const MIN_SIZE = 24;
export const MAX_WIDGET_SIZE = { width: 480, height: 760 } as const;

/** The quarter of its display the widget's centre is in: it grows away from those edges. */
export function placementOf(bounds: Rect, workArea: Rect): DesktopWidgetPlacement {
  return {
    right: bounds.x + bounds.width / 2 > workArea.x + workArea.width / 2,
    up: bounds.y + bounds.height / 2 > workArea.y + workArea.height / 2,
  };
}

/** The new bounds for a content size, keeping the edges the widget is anchored to in place. */
export function anchoredBounds(
  current: Rect,
  size: { readonly width: number; readonly height: number },
  placement: DesktopWidgetPlacement,
  workArea: Rect,
): Rect {
  const width = Math.round(Math.min(Math.max(size.width, MIN_SIZE), MAX_WIDGET_SIZE.width));
  const height = Math.round(Math.min(Math.max(size.height, MIN_SIZE), MAX_WIDGET_SIZE.height));
  const x = placement.right ? current.x + current.width - width : current.x;
  const y = placement.up ? current.y + current.height - height : current.y;
  return {
    x: clamp(x, workArea.x, workArea.x + workArea.width - width),
    y: clamp(y, workArea.y, workArea.y + workArea.height - height),
    width,
    height,
  };
}

/**
 * Where a widget opens: where it was left if that is still on a display, else the status widget
 * at the top right and Tack at the bottom right of the primary display.
 */
export function initialBounds(
  kind: DesktopWidgetKind,
  saved: DesktopWidgetPosition | null,
  size: { readonly width: number; readonly height: number },
  workAreas: ReadonlyArray<Rect>,
  primary: Rect,
): Rect {
  if (saved !== null) {
    const fits = workAreas.some(
      (area) =>
        saved.x >= area.x &&
        saved.y >= area.y &&
        saved.x + MIN_SIZE <= area.x + area.width &&
        saved.y + MIN_SIZE <= area.y + area.height,
    );
    if (fits) return { x: Math.round(saved.x), y: Math.round(saved.y), ...size };
  }
  return {
    x: primary.x + primary.width - size.width - MARGIN,
    y: kind === "tack" ? primary.y + primary.height - size.height - MARGIN : primary.y + MARGIN,
    ...size,
  };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}
