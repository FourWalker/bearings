import type { BriefingRecap } from "../../packages/board-core/src/index.ts";
import { briefingText } from "../../apps/server/src/textGeneration/BoardBriefing.ts";
import type { BriefingCase } from "./cases.ts";

export const MAX_WORDS = 150;

/** Why a catch-up fails its case; empty when it passes. */
export function grade(fixture: BriefingCase, recap: BriefingRecap | null): ReadonlyArray<string> {
  if (!recap) return ["empty"];
  const problems: string[] = [];
  const text = briefingText(recap);
  for (const pattern of fixture.mustMention)
    if (!new RegExp(pattern, "i").test(text)) problems.push(`does not mention /${pattern}/`);
  for (const pattern of fixture.mustNot)
    if (new RegExp(pattern, "im").test(text)) problems.push(`matches /${pattern}/`);
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words > MAX_WORDS) problems.push(`${words} words, more than ${MAX_WORDS}`);
  if (!recap.start) problems.push("says nowhere to start");
  else if (!fixture.startAt.includes(recap.start.taskId ?? ""))
    problems.push(`starts at ${recap.start.taskId ?? "nothing"}`);
  if (/\[\d+\]|https?:\/\//.test(text)) problems.push("shows a reference or a link");
  return problems;
}
