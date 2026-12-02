import { expect, it } from "vite-plus/test";

import { briefingSegments } from "./boardBriefing.logic";

it("bolds the titles the model marked and keeps the rest as plain text", () => {
  expect(briefingSegments("**Retry policy** is in Phase 2. **Fraud signals** started.")).toEqual([
    { at: 2, text: "Retry policy", bold: true },
    { at: 16, text: " is in Phase 2. ", bold: false },
    { at: 34, text: "Fraud signals", bold: true },
    { at: 49, text: " started.", bold: false },
  ]);
  expect(briefingSegments("No marks, and a lone ** stays.")).toEqual([
    { at: 0, text: "No marks, and a lone ** stays.", bold: false },
  ]);
});
