import { expect, it } from "@effect/vitest";

import { cases } from "./cases.ts";
import { grade } from "./grade.ts";

const named = (id: string) => cases.find((fixture) => fixture.id === id)!;
const said = (
  verdict: "done" | "dropped",
  sure: "likely" | "unsure",
  why = "It opens faster.",
) => ({
  verdict,
  sure,
  why,
});

it("fails a finished task that was missed, or explained in code", () => {
  const slow = named("same-work-other-words");
  expect(grade(slow, said("done", "likely"))).toBeNull();
  expect(grade(slow, undefined)).toContain("nothing");
  expect(grade(slow, said("done", "likely", "C1 changes loadCart.ts."))).toContain("developer");
});

it("fails an open task called done, but not one left for the person to look at", () => {
  const android = named("other-platform");
  expect(grade(android, said("done", "likely"))).toContain("open");
  expect(grade(android, said("done", "unsure"))).toBeNull();
  expect(grade(android, undefined)).toBeNull();
});
