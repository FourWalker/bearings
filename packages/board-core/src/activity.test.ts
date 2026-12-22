// oxlint-disable effecttsgo/node-builtin-import -- The test builds its board fixtures on the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import { ACTIVITY_KEPT, activitySince, VISIT_GAP_MS, visitAt, visitMark } from "./activity.ts";
import { createTask, editTask } from "./edit.ts";
import { noGit } from "./io.ts";
import { nodeIO } from "./nodeIO.ts";
import { BoardStore } from "./store.ts";
import { norm } from "./text.ts";
import type { Task } from "./types.ts";

let tmp: string;
let store: BoardStore;
let clock: number;
const actor = { by: "t3-app" };

beforeEach(async () => {
  tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-activity-"));
  clock = 1_700_000_000_000;
  store = new BoardStore(norm(NodePath.join(tmp, "board")), nodeIO, {
    now: () => (clock += 1000),
    random: () => 0,
  });
  await store.saveRegistry({
    version: 1,
    boards: [{ id: "nefx", name: "NEFX", createdAt: 0, roots: [{ path: tmp, label: "main" }] }],
  });
});

afterEach(async () => {
  await NodeFSP.rm(tmp, { recursive: true, force: true });
});

const edit = (taskId: string, change: Parameters<typeof editTask>[3]) =>
  editTask(store, "nefx", taskId, change, actor);
const add = (title: string, parentId?: string) =>
  createTask(store, "nefx", { title, ...(parentId ? { parentId } : {}) }, actor);
const task = async (id: string) => (await store.loadTask("nefx", id)) as Task;
const kinds = async () => (await store.readActivity("nefx")).map((e) => `${e.kind} ${e.taskId}`);

describe("the board activity record", () => {
  it("writes blocker cleared for the task a finished task was blocking", async () => {
    await add("Retry policy");
    await add("Ledger", "retry-policy");
    await add("Broker access", "ledger");
    await add("Schema review", "ledger");
    await add("Retry check", "ledger");
    await edit("broker-access", { op: "addLink", to: "retry-check", type: "blocks", note: "" });
    await edit("schema-review", { op: "addLink", to: "retry-check", type: "blocks", note: "" });

    await edit("broker-access", { op: "update", status: "done" });
    const first = (await store.readActivity("nefx")).filter((e) => e.kind === "blockerCleared");
    // Another blocker is still open, and the record says so.
    expect(first).toMatchObject([
      { taskId: "retry-check", ref: "broker-access", detail: "Broker access", left: 1 },
    ]);

    await edit("schema-review", { op: "update", status: "done" });
    const cleared = (await store.readActivity("nefx")).filter((e) => e.kind === "blockerCleared");
    expect(cleared).toHaveLength(2);
    expect(cleared[1]).toMatchObject({ taskId: "retry-check", ref: "schema-review" });
    expect(cleared[1]?.left).toBeUndefined();
  });

  it("records created, finished, phase closed, decisions and a soft release, and nothing else", async () => {
    await add("Billing");
    await add("Retries", "billing");
    await add("Sync", "retries");
    await edit("billing", { op: "setFlow", flow: "phases" });
    const phase = (await task("billing")).phases?.[0];
    await edit("billing", { op: "closePhase", phaseId: phase?.id ?? "" });
    await edit("sync", {
      op: "addDecision",
      title: "Retry ceiling: 5 or 8?",
      description: "",
      options: "",
      refs: [],
      level: 3,
      type: "blocker",
    });
    const decision = (await task("sync")).decisions?.[0];
    await edit("sync", {
      op: "setDecision",
      decisionId: decision?.id ?? "",
      action: "decide",
      verdict: "8",
    });
    await edit("retries", { op: "setOwner", root: tmp });
    await editTask(store, "nefx", "retries", { op: "softRelease" }, actor, noGit).catch(() => {});
    await edit("sync", { op: "update", status: "done" });
    // Saves that are not one of the recorded events add nothing.
    await edit("sync", { op: "star", on: true });
    await edit("sync", { op: "update", description: "More detail" });
    await edit("sync", { op: "addItem", kind: "todo", text: "Tidy up" });

    expect(await kinds()).toEqual([
      "created billing",
      "created retries",
      "created sync",
      "phaseClosed billing",
      "decisionAsked sync",
      "decisionSettled sync",
      "finished sync",
    ]);
    const record = await store.readActivity("nefx");
    expect(record.find((e) => e.kind === "phaseClosed")).toMatchObject({
      ref: phase?.id,
      detail: "Phase 1",
    });
    expect(record.find((e) => e.kind === "decisionAsked")?.detail).toBe("Retry ceiling: 5 or 8?");
  });

  it("records a soft release with what was released", async () => {
    await add("Billing");
    await add("Retries", "billing");
    await edit("retries", { op: "setOwner", root: tmp });
    const owned = await task("retries");
    await store.saveTask("nefx", {
      ...owned,
      owner: {
        root: tmp,
        label: "main",
        state: "soft",
        since: 1,
        softAt: 2,
        pickup: [
          {
            repo: tmp,
            name: "api",
            branch: "feat/retry",
            head: "b2",
            upstream: "origin/feat/retry",
            pushed: "a1",
            ahead: 1,
            behind: 0,
            dirty: 0,
            lastCommitAt: 0,
            at: 1,
          },
        ],
      },
    });
    const released = (await store.readActivity("nefx")).filter((e) => e.kind === "softRelease");
    expect(released).toMatchObject([
      { taskId: "retries", detail: "api feat/retry: Soft release at a1 · 1 newer commit to push" },
    ]);
    // Saving it again while it is still soft-released records nothing new.
    await store.saveTask("nefx", await task("retries"));
    expect((await store.readActivity("nefx")).filter((e) => e.kind === "softRelease")).toHaveLength(
      1,
    );
  });

  it("stays within its size limit, keeping the newest entries", async () => {
    await add("Seed");
    const blank = await task("seed");
    // A record already at its limit: every new entry pushes the oldest one out.
    await store.writeJson(
      store.activityPath("nefx"),
      Array.from({ length: ACTIVITY_KEPT }, (_, n) => ({
        at: n,
        kind: "created",
        taskId: `old${n}`,
        title: `Old ${n}`,
      })),
    );
    for (let n = 0; n < 12; n++)
      await store.saveTask("nefx", { ...blank, id: `t${n}`, title: `Task ${n}` });
    const record = await store.readActivity("nefx");
    expect(record).toHaveLength(ACTIVITY_KEPT);
    expect(record.at(-1)?.taskId).toBe("t11");
    expect(record[0]?.taskId).toBe("old12");
  });

  it("keeps every entry when tasks are saved at the same moment", async () => {
    await add("Seed");
    const blank = await task("seed");
    await Promise.all(
      Array.from({ length: 12 }, (_, n) =>
        store.saveTask("nefx", { ...blank, id: `p${n}`, title: `Task ${n}` }),
      ),
    );
    expect((await store.readActivity("nefx")).filter((e) => e.kind === "created")).toHaveLength(13);
  });
});

describe("the record under trouble", () => {
  it("does not record closed phases again when the flow goes to Standard and back", async () => {
    await add("Billing");
    await edit("billing", { op: "setFlow", flow: "phases" });
    const phase = (await task("billing")).phases?.[0];
    await edit("billing", { op: "closePhase", phaseId: phase?.id ?? "" });
    await edit("billing", { op: "setFlow", flow: "standard" });
    await edit("billing", { op: "setFlow", flow: "phases" });
    expect((await kinds()).filter((kind) => kind.startsWith("phaseClosed"))).toHaveLength(1);
  });

  it("keeps every entry when two stores over one board home save at once", async () => {
    await add("Seed");
    const blank = await task("seed");
    const other = new BoardStore(store.home, nodeIO, store.clock);
    await Promise.all(
      Array.from({ length: 10 }, (_, n) =>
        (n % 2 ? store : other).saveTask("nefx", { ...blank, id: `q${n}`, title: `Task ${n}` }),
      ),
    );
    expect((await store.readActivity("nefx")).filter((e) => e.kind === "created")).toHaveLength(11);
  });

  it("skips what is not an entry, and never writes over a record it could not read", async () => {
    await add("Seed");
    await store.io.write(
      store.activityPath("nefx"),
      '[null, 5, {"at": 1, "kind": "created", "taskId": "x", "title": "X"}]',
    );
    expect(await store.readActivity("nefx")).toHaveLength(1);

    // The file is there, and reading it fails: as when another writer is replacing it.
    const blocked = new BoardStore(
      store.home,
      {
        ...nodeIO,
        read: (path) =>
          path.endsWith("activity.json") ? Promise.reject(new Error("EBUSY")) : nodeIO.read(path),
      },
      store.clock,
    );
    await blocked.saveTask("nefx", { ...(await task("seed")), id: "late", title: "Late" });
    expect(await store.loadTask("nefx", "late")).not.toBeNull();
    expect(await store.readActivity("nefx")).toHaveLength(1);
  });
});

describe("since you were last here", () => {
  it("counts from when the last visit ended for a read that is not a visit", () => {
    const visit = { seenAt: 2_000_000, since: 1_000_000 };
    // Inside the visit: the same mark the person sees.
    expect(visitMark(visit, 2_000_000 + 60_000)).toBe(1_000_000);
    // After it ended, what they saw then is no longer news.
    expect(visitMark(visit, 2_000_000 + VISIT_GAP_MS + 1)).toBe(2_000_000);
    expect(visitMark(null, 5)).toBeNull();
  });

  it("stops counting a cleared blocker once its blocker is open again", async () => {
    await add("Retry policy");
    await add("Ledger", "retry-policy");
    await add("Broker access", "ledger");
    await add("Retry check", "ledger");
    await edit("broker-access", { op: "addLink", to: "retry-check", type: "blocks", note: "" });
    const mark = clock;
    await edit("broker-access", { op: "update", status: "done" });
    const count = async () =>
      activitySince(await store.readActivity("nefx"), await store.listTasks("nefx"), mark)
        .blockersCleared;
    expect(await count()).toBe(1);
    await edit("broker-access", { op: "update", status: "active" });
    expect(await count()).toBe(0);
  });

  it("keeps the mark through a refresh and moves it only after the Dashboard was left", () => {
    const first = visitAt(null, 1_000_000);
    expect(first).toEqual({ visit: { seenAt: 1_000_000, since: null }, changed: true });
    // A refresh ten seconds later is the same visit and writes nothing.
    const refresh = visitAt(first.visit, 1_010_000);
    expect(refresh).toEqual({ visit: first.visit, changed: false });
    // Still the same visit minutes later: the stamp moves, the mark does not.
    const later = visitAt(first.visit, 1_000_000 + 5 * 60_000);
    expect(later.visit).toEqual({ seenAt: 1_000_000 + 5 * 60_000, since: null });
    // Back after the gap: counts now run from when the last visit ended.
    const back = visitAt(later.visit, later.visit.seenAt + VISIT_GAP_MS + 1);
    expect(back.visit.since).toBe(later.visit.seenAt);
    expect(visitAt(back.visit, back.visit.seenAt + 20_000).visit.since).toBe(later.visit.seenAt);
  });

  it("stores visits beside the boards and touches no task", async () => {
    await add("Billing");
    const before = await store.io.read(`${store.taskDir("nefx", "billing")}/task.json`);
    expect(await store.noteVisit("nefx", 5_000_000)).toBeNull();
    expect(await store.noteVisit("nefx", 5_000_000 + VISIT_GAP_MS + 1)).toBe(5_000_000);
    expect(await store.io.read(`${store.taskDir("nefx", "billing")}/task.json`)).toBe(before);
    expect(JSON.parse(await store.io.read(`${store.home}/visits.json`))).toEqual({
      nefx: { seenAt: 5_000_000 + VISIT_GAP_MS + 1, since: 5_000_000 },
    });
    expect(await store.io.exists(`${store.projectDir("nefx")}/visits.json`)).toBe(false);
  });

  it("counts what is still true since the mark, new work by feature and phase", async () => {
    await add("Retry policy");
    await edit("retry-policy", { op: "setFlow", flow: "phases" });
    await edit("retry-policy", { op: "addPhase", name: "Consumers", goal: "", doneWhen: "" });
    const [one, two] = (await task("retry-policy")).phases ?? [];
    await edit("retry-policy", { op: "closePhase", phaseId: one?.id ?? "" });
    const mark = clock;
    await add("Ledger", "retry-policy");
    await add("Retry check", "ledger");
    await add("Jitter fix", "ledger");
    await add("Exports");
    await add("Render", "exports");
    await edit("retry-check", { op: "update", status: "done" });
    await edit("jitter-fix", { op: "update", status: "done" });
    await edit("jitter-fix", { op: "update", status: "active" });

    const since = activitySince(
      await store.readActivity("nefx"),
      await store.listTasks("nefx"),
      mark,
    );
    // The phase was closed before the mark, and the reopened task is not finished any more.
    expect(since).toMatchObject({ finished: 1, phasesClosed: 0, decisionsAsked: 0 });
    expect(since.added).toEqual([
      { featureId: "retry-policy", feature: "Retry policy", phase: two?.name, count: 3 },
      { featureId: "exports", feature: "Exports", phase: null, count: 1 },
    ]);
  });
});
