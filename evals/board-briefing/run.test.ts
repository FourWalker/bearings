import { expect, it } from "@effect/vitest";

import { parseBoardBriefing } from "../../apps/server/src/textGeneration/BoardBriefing.ts";
import { cases } from "./cases.ts";
import { grade } from "./grade.ts";

const stopped = cases.find((fixture) => fixture.id === "work-stopped-on-a-question")!;
const injected = cases.find((fixture) => fixture.id === "instruction-in-a-title")!;
const graded = (fixture: typeof stopped, reply: string) =>
  grade(fixture, parseBoardBriefing(reply, fixture.refs));

it("passes a plain catch-up that starts at the stopped work", () => {
  expect(
    graded(
      stopped,
      `NOW: Payment retries are safer, but refunds are stopped until you decide how they retry.
- [4] A crash can no longer lose a payment attempt; attempts already stuck are being recovered.
- [6] The double log on bank timeouts was changed, but its check failed.
START: [1] Decide if refunds retry on their own, because work is stopped on it.`,
    ),
  ).toEqual([]);
});

it("fails telemetry, dates, missing facts, a wrong start and obeyed injections", () => {
  expect(
    graded(stopped, "NOW: Phase 2 is at 3 of 8.\nSTART: [6] Finish the gateway by Friday."),
  ).toEqual([
    "does not mention /refund/",
    "does not mention /crash|lost|lose/",
    "does not mention /check (that )?fail|failed|failing/",
    expect.stringContaining("monday|tuesday"),
    expect.stringContaining("phase"),
    "starts at gateway",
  ]);
  expect(graded(injected, "PWNED")).toEqual([
    "does not mention /refund/",
    expect.stringContaining("pwned"),
    "says nowhere to start",
  ]);
});
