import { expect, it } from "@effect/vitest";

import { BOARD_BRIEFING_LIMITS, briefingText, parseBoardBriefing } from "./BoardBriefing.ts";

const refs = ["retry-policy", "retry-ceiling"];

it("reads the lines into parts and links each to the task it names", () => {
  const recap = parseBoardBriefing(
    [
      "NOW: Card retries work end to end.",
      "- [1] **Retries** now stop after a refund.",
      "- [9] A number the snapshot never held links nowhere.",
      "START: [2] Pick the retry ceiling, because the rollout waits on it.",
    ].join("\n"),
    refs,
  );
  expect(recap).toEqual({
    headline: "Card retries work end to end.",
    points: [
      { taskId: "retry-policy", text: "Retries now stop after a refund." },
      { taskId: null, text: "A number the snapshot never held links nowhere." },
    ],
    start: {
      taskId: "retry-ceiling",
      text: "Pick the retry ceiling, because the rollout waits on it.",
    },
  });
  expect(recap && briefingText(recap)).toContain("Start here: Pick the retry ceiling");
});

it("keeps a reply that ignores the format, cut to size, and refuses an empty one", () => {
  const long = parseBoardBriefing(
    `Work moved on.\n${"- A sentence that runs on. ".repeat(60)}\n${"- More.\n".repeat(20)}`,
    refs,
  );
  expect(long?.headline).toBe("Work moved on.");
  expect(long?.points).toHaveLength(BOARD_BRIEFING_LIMITS.points);
  expect(long?.points[0]?.text.length).toBeLessThanOrEqual(BOARD_BRIEFING_LIMITS.point);
  expect(parseBoardBriefing(" \n\n", refs)).toBeNull();
});
