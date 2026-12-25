import type { CodeClaim } from "../../packages/board-core/src/codeMatch.ts";
import type { CodeCheckCase } from "./cases.ts";

/** Why what the check said about a task fails its case; null when it passes. */
export function grade(
  fixture: CodeCheckCase,
  claim: Pick<CodeClaim, "verdict" | "sure" | "why"> | undefined,
): string | null {
  if (fixture.expect === "open")
    return !claim || claim.sure === "unsure" ? null : `says ${claim.verdict}, but it is open`;
  if (claim?.verdict !== fixture.expect)
    return `says ${claim?.verdict ?? "nothing"}, not ${fixture.expect}`;
  return /\b[TC]\d+\b|\.tsx?\b|`/.test(claim.why) ? "the reason is written for a developer" : null;
}
