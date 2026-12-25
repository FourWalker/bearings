import type { BoardTask, ThreadIssueLink } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { indexBoard } from "./board.logic";
import {
  boardLinesOf,
  coordinatedBy,
  coordinatedRows,
  coordinatorAbove,
  coordinatorNeeds,
} from "./boardThreadLinks.logic";

const link = (key: string, url: string, linkedAt: string, tracker = "board") =>
  ({ tracker, host: "local", scope: "nefx", key, url, title: key, linkedAt }) as ThreadIssueLink;

it("lists a thread's board tasks, the one in hand first, then the latest worked on", () => {
  const issues = [
    link("ledger", "t3board://nefx/ledger?level=2", "2026-11-25T10:00:00.000Z"),
    link("GH-12", "https://github.com/o/r/issues/12", "2026-11-25T12:00:00.000Z", "github"),
    link("refunds", "t3board://nefx/refunds?level=1&hand=1", "2026-11-25T09:00:00.000Z"),
    link("post", "t3board://nefx/post?level=3", "2026-11-25T11:00:00.000Z"),
    // Written before links carried a level.
    link("old", "t3board://nefx/old", "2026-11-24T08:00:00.000Z"),
  ];
  expect(boardLinesOf(issues)).toEqual({
    lines: [
      { key: "refunds", title: "refunds", level: 1, inHand: true },
      { key: "post", title: "post", level: 3, inHand: false },
      { key: "ledger", title: "ledger", level: 2, inHand: false },
    ],
    more: 1,
  });
  expect(boardLinesOf(undefined)).toEqual({ lines: [], more: 0 });
});

it("lists a coordinator's tasks by what they need, each with the thread that does it", () => {
  const task = (id: string, patch: object = {}) =>
    ({
      id,
      parentId: "refunds",
      level: 3,
      status: "active",
      chats: [],
      worked: [],
      decisions: [],
      links: [],
      goal: null,
      steps: { done: 0, total: 0 },
      createdAt: 0,
      starredAt: null,
      coordinator: null,
      ...patch,
    }) as unknown as BoardTask;
  const chat = (id: string, live = "idle", updatedAt = 1) => ({
    sessionId: id,
    threadId: id,
    live,
    updatedAt,
  });
  const index = indexBoard([
    task("refunds", { parentId: null, level: 2, coordinator: "lead", chats: [chat("lead")] }),
    task("api", { status: "done", chats: [chat("t-api")] }),
    task("mail", { chats: [chat("t-mail", "working")] }),
    task("ledger", { chats: [chat("t-ledger"), chat("t-new", "idle", 2)] }),
    task("limits", { decisions: [{ id: "D-1", status: "open", type: "mandatory" }] }),
    task("codes", { chats: [chat("t-codes")], steps: { done: 2, total: 2 } }),
    task("export"),
    task("report", { links: [{ type: "blocked_by", to: "export" }] }),
    task("payouts", { parentId: null, level: 2 }),
  ]);
  const item = coordinatedBy(index, "lead");
  expect(item?.id).toBe("refunds");
  expect(
    coordinatedRows(index, item!).map((row) => [
      row.task.id,
      row.standing,
      row.chat?.threadId ?? null,
    ]),
  ).toEqual([
    ["limits", "decide", null],
    ["mail", "working", "t-mail"],
    ["codes", "built", "t-codes"],
    ["ledger", "idle", "t-new"],
    ["export", "open", null],
    ["report", "waiting", null],
    ["api", "done", "t-api"],
  ]);
  const needs = (coordinating: BoardTask["coordinating"], on = item!) => {
    const { inChat, decisions } = coordinatorNeeds(index, { ...on, coordinating });
    return [inChat, ...decisions.map((open) => `${open.on.id} ${open.decision.id}`)];
  };
  expect(needs("working")).toEqual([null, "limits D-1"]);
  expect(needs("ship")).toEqual(["ship", "limits D-1"]);
  // Its question is the decision listed, unless there is none.
  expect(needs("answer")).toEqual([null, "limits D-1"]);
  expect(needs("answer", index.byId.get("payouts")!)).toEqual(["answer"]);
  expect(coordinatedBy(index, "t-mail")).toBeNull();
  expect(coordinatorAbove(index, index.byId.get("mail")!)?.threadId).toBe("lead");
  expect(coordinatorAbove(index, index.byId.get("payouts")!)).toBeNull();
});
