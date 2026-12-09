import { describe, expect, it } from "vite-plus/test";

import { plotterPenPath, plotterRetrace } from "./tackPlotter.logic";

describe("plotterRetrace", () => {
  it("eats the last stroke first", () => {
    const { steps } = plotterRetrace([100, 200], "slow");
    expect(steps[1]?.delay).toBe(0);
    expect(steps[0]?.delay).toBeCloseTo(steps[1]!.duration);
  });
});

describe("plotterPenPath", () => {
  it("joins strokes with pen-up lines only when hops are shown", () => {
    expect(plotterPenPath(["M0 0L5 5", "M9 9L1 1"], true)).toBe("M0 0L5 5L9 9L1 1");
    expect(plotterPenPath(["M0 0L5 5", "M9 9L1 1"], false)).toBe("M0 0L5 5M9 9L1 1");
  });

  it("closes a stroke onto its own start, not the first stroke's", () => {
    expect(plotterPenPath(["M0 0L5 5", "M9 9L1 1L1 9Z"], true)).toBe("M0 0L5 5L9 9L1 1L1 9L9 9");
  });
});
