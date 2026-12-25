import type { BoardChat, BoardTask } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { type BoardAttention, indexBoard } from "./board.logic";
import { catchUpOf, featureGroups, pinnedChats } from "./catchUp.logic";

const HOUR = 3_600_000;
const NOW = 100 * 24 * HOUR;
const LEFT = NOW - 26 * HOUR;

const task = (id: string, patch: Partial<BoardTask> = {}): BoardTask => ({
  id,
  title: id,
  description: "",
  status: "active",
  level: 1,
  parentId: null,
  kind: "feature",
  bug: false,
  mainService: null,
  services: [],
  lastAction: null,
  lastActionAt: 0,
  doneAt: null,
  starredAt: null,
  next: null,
  steps: { done: 0, total: 0 },
  chats: [],
  worked: [],
  items: [],
  decisions: [],
  links: [],
  owner: null,
  createdAt: 0,
  updatedAt: 0,
  ownerRoot: null,
  goal: null,
  evidence: null,
  doneNote: null,
  ...patch,
});
const leaf = (id: string, patch: Partial<BoardTask> = {}) =>
  task(id, { level: 3, kind: null, parentId: "retries", ...patch });
const worked = (at: number): Partial<BoardTask> => ({
  lastAction: { text: "did it", at, workspaceLabel: "main", sessionId: "s" },
  lastActionAt: at,
});
const done = (at: number): Partial<BoardTask> => ({ ...worked(at), status: "done", doneAt: at });
const chat = (sessionId: string, live: BoardChat["live"] = "idle"): BoardChat => ({
  sessionId,
  title: sessionId,
  live,
  workspaceLabel: "main",
  taskId: null,
  updatedAt: NOW - HOUR,
  threadId: `t-${sessionId}` as BoardChat["threadId"],
  provider: null,
  turnStartedAt: NOW - HOUR,
});
const decision = (id: string, patch: Partial<BoardTask["decisions"][number]> = {}) => ({
  id,
  title: `${id}?`,
  status: "open" as const,
  type: "blocker" as const,
  level: 1 as const,
  raisedFrom: null,
  r: null,
  ...patch,
});
const read = (tasks: BoardTask[], attention?: BoardAttention, unlinked: BoardChat[] = []) => {
  const got = catchUpOf({
    index: indexBoard(tasks, attention === undefined ? {} : { attention }),
    unlinked,
    goals: [],
    since: LEFT,
    now: NOW,
  });
  return {
    needs: got.needs.map((row) => `${row.kind}:${row.title}`),
    moving: got.moving.map((row) => `${row.state}:${row.title}`),
    quiet: got.quiet.map((row) => row.title),
    done: got.done.map((group) => [group.feature.id, ...group.tasks.map((t) => t.id)]),
    earlier: got.doneEarlier,
    added: got.added.map((t) => t.id),
  };
};

describe("catchUpOf", () => {
  it("puts each item in one list: what needs the person, then what moves, then what is done", () => {
    expect(
      read(
        [
          task("retries", {
            ...worked(NOW - HOUR),
            decisions: [decision("refunds", { raisedFrom: { id: "declined", title: "declined" } })],
          }),
          // Its work is stopped on the feature's decision, so it is not listed as moving too.
          leaf("declined", worked(NOW - HOUR)),
          leaf("asks", { ...worked(NOW - HOUR), chats: [chat("q")] }),
          leaf("busy", { chats: [chat("w", "working")] }),
          leaf("replied", { chats: [chat("r")] }),
          leaf("recover", worked(NOW - 2 * HOUR)),
          leaf("old", worked(NOW - 9 * 24 * HOUR)),
          leaf("attempts", done(NOW - 3 * HOUR)),
          leaf("alerts", { links: [{ to: "attempts", type: "blocked_by", note: "" }] }),
          leaf("before", done(LEFT - HOUR)),
          leaf("idea", { createdAt: NOW - HOUR }),
        ],
        new Map([
          ["q", { kind: "needs", why: "question" }],
          ["r", { kind: "finished", at: NOW - HOUR }],
        ]),
      ),
    ).toEqual({
      needs: ["question:asks", "decision:refunds?"],
      moving: ["working:busy", "reply:replied", "ready:alerts", "idle:recover"],
      quiet: ["old"],
      done: [["retries", "attempts"]],
      earlier: false,
      added: ["idea"],
    });
  });

  it("lets tasks speak for their module, and new tasks fold into a new module", () => {
    expect(
      read([
        task("retries", worked(NOW - HOUR)),
        task("ledger", { level: 2, parentId: "retries", ...done(NOW - HOUR) }),
        leaf("write", { parentId: "ledger", ...done(NOW - 2 * HOUR) }),
        task("portal", { level: 2, parentId: "retries", createdAt: NOW - HOUR }),
        leaf("upload", { parentId: "portal", createdAt: NOW - HOUR }),
      ]),
    ).toMatchObject({
      moving: ["idle:retries"],
      done: [["retries", "write"]],
      added: ["portal"],
    });
  });

  it("shows the latest finished work when nothing finished since, and says so", () => {
    expect(read([task("retries"), leaf("a", done(LEFT - HOUR))])).toMatchObject({
      done: [["retries", "a"]],
      earlier: true,
    });
  });

  it("does not count work closed as not needed as done", () => {
    const dropped = leaf("a", { ...done(NOW - HOUR), dropped: "The bank has its own." });
    expect(read([task("retries"), dropped]).done).toEqual([]);
    const row = featureGroups(indexBoard([task("retries"), dropped, leaf("b")]), NOW).moving[0];
    expect(row?.standing).toMatchObject({ done: 0, total: 1 });
  });

  it("lists a thread on no task", () => {
    expect(read([], undefined, [chat("loose", "working")]).moving).toEqual(["working:loose"]);
  });

  it("lists a coordinator's yes and question until the person answers in its thread", () => {
    const led = (coordinating: BoardTask["coordinating"]) =>
      read([
        task("retries"),
        task("refunds", {
          level: 2,
          parentId: "retries",
          chats: [chat("lead")],
          coordinator: "lead",
          coordinating,
        }),
      ]).needs;
    expect(led("ship")).toEqual(["ship:refunds"]);
    expect(led("answer")).toEqual(["question:refunds"]);
    expect(led("working")).toEqual([]);
  });

  it("asks to close a phase once everything in it is done", () => {
    const phases = [{ id: "p1", name: "Design", goal: "", doneWhen: "" }];
    const feature = task("retries", { flow: "phases", phases });
    expect(read([feature, leaf("a", { ...done(NOW - HOUR), phaseId: "p1" })]).needs).toEqual([
      "closePhase:Design",
    ]);
    expect(read([feature, leaf("a", { phaseId: "p1" })]).needs).toEqual([]);
  });
});

it("groups features by how alive they are and counts only the tasks that hold no others", () => {
  const groups = featureGroups(
    indexBoard([
      task("live"),
      task("mod", { level: 2, parentId: "live" }),
      leaf("a", { parentId: "mod", ...done(NOW - HOUR) }),
      leaf("b", { parentId: "mod" }),
      task("still", worked(NOW - 9 * 24 * HOUR)),
      task("held", { status: "paused" }),
      task("shipped", done(NOW - HOUR)),
    ]),
    NOW,
  );
  expect(Object.values(groups).map((rows) => rows.map((row) => row.task.id))).toEqual([
    ["live"],
    ["still"],
    ["held"],
    ["shipped"],
  ]);
  expect(groups.moving[0]?.standing).toMatchObject({ state: "idle", done: 1, total: 2 });
});

it("lists each pinned thread once, the latest first", () => {
  const older = { ...chat("a"), updatedAt: 1 };
  expect(
    pinnedChats([older, chat("b"), chat("b"), chat("c")], new Set(["t-a", "t-b"])).map(
      (row) => row.sessionId,
    ),
  ).toEqual(["b", "a"]);
});
