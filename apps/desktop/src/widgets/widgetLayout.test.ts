import { describe, expect, it } from "vite-plus/test";

import { anchoredBounds, initialBounds, placementOf } from "./widgetLayout.ts";

const screen = { x: 0, y: 0, width: 1920, height: 1040 };

describe("placementOf", () => {
  it("names the quarter of the display the widget sits in", () => {
    expect(placementOf({ x: 1600, y: 20, width: 260, height: 40 }, screen)).toEqual({
      right: true,
      up: false,
    });
    expect(placementOf({ x: 20, y: 980, width: 260, height: 40 }, screen)).toEqual({
      right: false,
      up: true,
    });
  });
});

describe("anchoredBounds", () => {
  it("keeps the top right corner in place when it grows at the top right", () => {
    const next = anchoredBounds(
      { x: 1640, y: 16, width: 260, height: 40 },
      { width: 360, height: 400 },
      { right: true, up: false },
      screen,
    );
    expect(next).toEqual({ x: 1540, y: 16, width: 360, height: 400 });
  });

  it("grows upward when docked low, and stays on the display", () => {
    const next = anchoredBounds(
      { x: 1640, y: 990, width: 260, height: 40 },
      { width: 360, height: 400 },
      { right: true, up: true },
      screen,
    );
    expect(next).toEqual({ x: 1540, y: 630, width: 360, height: 400 });
  });
});

describe("initialBounds", () => {
  const size = { width: 260, height: 48 };

  it("opens where it was left when that is still on a display", () => {
    expect(initialBounds("status", { x: 100, y: 200 }, size, [screen], screen)).toMatchObject({
      x: 100,
      y: 200,
    });
  });

  it("falls back to the top right for status and bottom right for Tack", () => {
    expect(initialBounds("status", { x: 5000, y: 5000 }, size, [screen], screen)).toMatchObject({
      x: 1644,
      y: 16,
    });
    expect(initialBounds("tack", null, size, [screen], screen)).toMatchObject({
      x: 1644,
      y: 976,
    });
  });
});
