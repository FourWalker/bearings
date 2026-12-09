import { expect, it } from "@effect/vitest";

import { BOARD_BRIEFING_MAX_CHARS, sanitizeBoardBriefing } from "./BoardBriefing.ts";

it("keeps a briefing to one paragraph and cuts a long one at a sentence", () => {
  expect(sanitizeBoardBriefing("  One.\n\nTwo on `feature/x`.  ")).toBe("One. Two on feature/x.");
  const long = sanitizeBoardBriefing("A sentence that runs on. ".repeat(60));
  expect(long.length).toBeLessThanOrEqual(BOARD_BRIEFING_MAX_CHARS);
  expect(long.endsWith("on.")).toBe(true);
});
