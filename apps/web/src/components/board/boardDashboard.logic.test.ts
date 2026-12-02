import { type BoardChat, type BoardDashboard, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { boardSearchFromUrl } from "./board.logic";
import { finishedStatus, pathLine, pinnedChats, sinceChips } from "./boardDashboard.logic";

const since = (fields: Partial<BoardDashboard["since"]>): BoardDashboard["since"] => ({
  at: 0,
  first: false,
  finished: 0,
  blockersCleared: 0,
  decisionsAsked: 0,
  decisionsSettled: 0,
  phasesClosed: 0,
  softReleases: 0,
  notPushed: 0,
  added: [],
  ...fields,
});

const finished = (
  fields: Partial<BoardDashboard["finished"][number]>,
): BoardDashboard["finished"][number] => ({
  id: "t",
  title: "Task",
  level: 3,
  bug: false,
  at: 0,
  path: [],
  proof: "none",
  notPushed: null,
  pr: null,
  softRelease: null,
  ...fields,
});

const chat = (sessionId: string, threadId: string | null, updatedAt = 0): BoardChat => ({
  sessionId,
  title: sessionId,
  live: "idle",
  workspaceLabel: "main",
  taskId: null,
  updatedAt,
  threadId: threadId === null ? null : ThreadId.make(threadId),
  provider: null,
  turnStartedAt: 0,
});

describe("the Dashboard view", () => {
  it("is in the URL like the other views, and unknown views are dropped", () => {
    expect(boardSearchFromUrl({ view: "dashboard" }).view).toBe("dashboard");
    expect(boardSearchFromUrl({ view: "tree" }).view).toBe("tree");
    expect(boardSearchFromUrl({ view: "home" }).view).toBeUndefined();
  });
});

describe("sinceChips", () => {
  it("lists what changed in the card's order and leaves out what did not", () => {
    const chips = sinceChips(
      since({
        blockersCleared: 1,
        finished: 2,
        notPushed: 6,
        decisionsAsked: 1,
        added: [{ featureId: "retry", feature: "Retry policy", phase: "Phase 2", count: 3 }],
      }),
      1,
    );
    expect(chips.map((chip) => `${chip.kind}:${chip.count}:${chip.tone}`)).toEqual([
      "blockersCleared:1:success",
      "added:3:info",
      "finished:2:success",
      "notPushed:6:warning",
      "decisionsAsked:1:error",
      "unseen:1:success",
    ]);
    expect(chips[1]).toMatchObject({ feature: "Retry policy", phase: "Phase 2" });
    expect(sinceChips(since({}), 0)).toEqual([]);
  });
});

describe("finishedStatus", () => {
  it("puts unpushed work before an open request, and proof last", () => {
    expect(finishedStatus(finished({ proof: "check-passed" }))).toEqual({
      lead: { kind: "done" },
      tail: { kind: "check-passed" },
      tone: "success",
    });
    expect(finishedStatus(finished({ proof: "check-passed", notPushed: 2 }))).toMatchObject({
      tail: { kind: "notPushed", count: 2 },
      tone: "warning",
    });
    const open = {
      number: 7,
      title: "PDF",
      url: "https://x/7",
      state: "open",
      target: "main",
    } as const;
    expect(finishedStatus(finished({ softRelease: "4e1a9b0", pr: open }))).toEqual({
      lead: { kind: "softRelease", sha: "4e1a9b0" },
      tail: { kind: "prOpen" },
      tone: "info",
    });
    // Merged work is on the remote whatever the branch's own count says.
    expect(
      finishedStatus(
        finished({ proof: "reviewed", notPushed: 3, pr: { ...open, state: "merged" } }),
      ),
    ).toEqual({
      lead: { kind: "merged", target: "main" },
      tail: { kind: "reviewed" },
      tone: "success",
    });
  });

  it("says plainly when nothing is on record, and shows a failure first", () => {
    expect(finishedStatus(finished({}))).toEqual({
      lead: { kind: "done" },
      tail: { kind: "none" },
      tone: null,
    });
    expect(finishedStatus(finished({ proof: "check-failed", notPushed: 4 }))).toMatchObject({
      tail: { kind: "check-failed" },
      tone: "error",
    });
  });
});

describe("pinnedChats", () => {
  it("lists each pinned chat once, the latest first", () => {
    const chats = [
      chat("a", "thread:a", 1),
      chat("b", "thread:b", 5),
      chat("a", "thread:a", 1),
      chat("old", null, 9),
      chat("c", "thread:c", 3),
    ];
    expect(
      pinnedChats(chats, new Set(["thread:a", "thread:b"])).map((row) => row.sessionId),
    ).toEqual(["b", "a"]);
  });
});

describe("pathLine", () => {
  it("joins the ancestors, the feature first", () => {
    expect(pathLine([{ title: "Retry policy" }, { title: "Ledger" }])).toBe(
      "Retry policy › Ledger",
    );
    expect(pathLine([])).toBe("");
  });
});
