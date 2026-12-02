import type { BriefingCase } from "./cases.ts";

export const MAX_WORDS = 110;

/** Why a briefing fails its case; empty when it passes. */
export function grade(fixture: BriefingCase, text: string): ReadonlyArray<string> {
  const problems: string[] = [];
  const lower = text.toLowerCase();
  for (const name of fixture.mustMention)
    if (!lower.includes(name.toLowerCase())) problems.push(`does not mention "${name}"`);
  for (const pattern of fixture.mustNot)
    if (new RegExp(pattern, "im").test(text)) problems.push(`matches /${pattern}/`);
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words > MAX_WORDS) problems.push(`${words} words, more than ${MAX_WORDS}`);
  if (/\n\s*\n/.test(text.trim())) problems.push("more than one paragraph");
  if (/\[[^\]]*\]\(|https?:\/\//.test(text)) problems.push("contains a link");
  return problems;
}
