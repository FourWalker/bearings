import { describe, expect, it } from "vite-plus/test";

import { NO_BOARD, chipKeys, inlineParts, markdownBlocks, withRecent } from "./tackWidget.logic";

const contexts = [
  { key: NO_BOARD, name: "No board", environment: null },
  { key: "e:a", name: "Bearings", environment: null },
  { key: "e:b", name: "Marketing site", environment: null },
];

describe("chipKeys", () => {
  it("puts No board first and keeps only boards that still exist", () => {
    expect(chipKeys(["e:gone", "e:b", "e:a"], contexts)).toEqual([NO_BOARD, "e:b", "e:a"]);
  });
});

describe("withRecent", () => {
  it("moves a picked board to the front and never records No board", () => {
    expect(withRecent(["e:a", "e:b"], "e:b")).toEqual(["e:b", "e:a"]);
    expect(withRecent(["e:a"], NO_BOARD)).toEqual(["e:a"]);
  });
});

describe("markdownBlocks", () => {
  it("reads paragraphs, lists and fenced code", () => {
    expect(
      markdownBlocks(
        "Two things:\n\n- **One** item\n- `two`\n\n1. first\n2. second\n\n```\nnpm i\n```",
      ),
    ).toEqual([
      { id: "b0", kind: "p", text: "Two things:" },
      {
        id: "b1",
        kind: "ul",
        items: [
          { id: "b1.0", text: "**One** item" },
          { id: "b1.1", text: "`two`" },
        ],
      },
      {
        id: "b2",
        kind: "ol",
        items: [
          { id: "b2.0", text: "first" },
          { id: "b2.1", text: "second" },
        ],
      },
      { id: "b3", kind: "code", text: "npm i" },
    ]);
  });
});

describe("inlineParts", () => {
  it("splits bold and code out of a line", () => {
    expect(inlineParts("Run `vp i` **now**.")).toEqual([
      { at: 0, kind: "text", text: "Run " },
      { at: 4, kind: "code", text: "vp i" },
      { at: 10, kind: "text", text: " " },
      { at: 11, kind: "bold", text: "now" },
      { at: 18, kind: "text", text: "." },
    ]);
  });
});
