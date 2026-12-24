// oxlint-disable effecttsgo/node-builtin-import -- The test builds its board fixtures on the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import { BRIEFING_LIMITS, readBriefingSnapshot } from "./briefing.ts";
import { readDashboard } from "./dashboard.ts";
import { createTask, editTask } from "./edit.ts";
import { nodeIO } from "./nodeIO.ts";
import { BoardStore } from "./store.ts";
import { norm } from "./text.ts";
import type { Session, Task } from "./types.ts";

let tmp: string;
let store: BoardStore;
let clock: number;
const actor = { by: "t3-app" };

beforeEach(async () => {
  tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-briefing-"));
  clock = 1_700_000_000_000;
  store = new BoardStore(norm(NodePath.join(tmp, "board")), nodeIO, {
    now: () => (clock += 1000),
    random: () => 0,
  });
  await store.saveRegistry({
    version: 1,
    boards: [{ id: "pay", name: "Payments", createdAt: 0, roots: [{ path: tmp, label: "main" }] }],
  });
});

afterEach(async () => {
  await NodeFSP.rm(tmp, { recursive: true, force: true });
});

const edit = (taskId: string, change: Parameters<typeof editTask>[3]) =>
  editTask(store, "pay", taskId, change, actor);
const add = (title: string, parentId?: string) =>
  createTask(store, "pay", { title, ...(parentId ? { parentId } : {}) }, actor);
const task = async (id: string) => (await store.loadTask("pay", id)) as Task;
const patch = async (id: string, fields: Partial<Task>) =>
  store.saveTask("pay", { ...(await task(id)), ...fields }, false);
const snapshot = (since: number | null) =>
  readBriefingSnapshot(store, "pay", (clock += 1000), since);

const session = (fields: Partial<Session>): Session => ({
  sessionId: "s1",
  projectId: "pay",
  taskId: null,
  linkDeclined: false,
  cwd: tmp,
  workspace: tmp,
  workspaceLabel: "main",
  subfolder: "",
  branch: "feat/retry",
  status: "idle",
  title: "Jitter thread",
  lastPrompt: "",
  lastAnswer: "",
  turnStartedAt: 0,
  updatedAt: clock,
  heartbeatAt: clock,
  ...fields,
});

/** One feature in Phases flow with a blocked task and a blocking decision. */
async function seed() {
  await add("Retry policy");
  await edit("retry-policy", { op: "setFlow", flow: "phases" });
  await edit("retry-policy", { op: "addPhase", name: "Consumers", goal: "", doneWhen: "" });
  const [schema] = (await task("retry-policy")).phases ?? [];
  await edit("retry-policy", { op: "closePhase", phaseId: schema?.id ?? "" });
  await add("Ledger", "retry-policy");
  await add("Broker access", "ledger");
  await add("Retry check", "ledger");
  await add("Jitter fix", "ledger");
  await edit("broker-access", { op: "addLink", to: "retry-check", type: "blocks", note: "" });
  await edit("jitter-fix", {
    op: "addDecision",
    title: "Retry ceiling: 5 or 8?",
    description: "",
    options: "",
    refs: [],
    level: 1,
    type: "blocker",
  });
  await store.io.write(
    store.planPath("pay", "jitter-fix"),
    "- [x] A1 Seed\n- [ ] A2 Reseed per consumer\n",
  );
  await patch("jitter-fix", {
    lastAction: {
      text: "Seeded jitter per consumer",
      sessionId: "s1",
      workspaceLabel: "main",
      at: clock,
    },
  });
}

describe("readBriefingSnapshot", () => {
  it("says what moved on each feature, what waits on the person, and what each number means", async () => {
    await seed();
    const snap = await snapshot(null);
    const text = snap?.text ?? "";
    expect(text).toContain(
      "[1] Retry policy\nStands at: phase 2 of 2, Consumers; 0 of 3 tasks done",
    );
    expect(text).toContain("waits on the developer, work is stopped: Retry ceiling: 5 or 8?");
    expect(text).toMatch(
      /\[\d+\] in progress: Jitter fix\. Last: Seeded jitter per consumer Next: Reseed per consumer/,
    );
    const jitter = /\[(\d+)\] in progress: Jitter fix/.exec(text)?.[1];
    expect(snap?.refs[Number(jitter) - 1]).toBe("jitter-fix");
  });

  it("holds only what moved after the last look that is still true, and is not a visit", async () => {
    await seed();
    const last = clock;
    await edit("broker-access", { op: "update", status: "done" });
    const snap = await snapshot(last);
    expect(snap?.since).toBe(last);
    expect(snap?.text).toContain("finished: Broker access");
    expect(snap?.text).toContain("can start now: Retry check, because Broker access finished");
    expect(snap?.text).not.toContain("in progress: Jitter fix");
    expect(snap?.changes).toBe(2);

    // Reopened since: the finish and what it cleared are no longer true.
    await edit("broker-access", { op: "update", status: "active" });
    const reopened = await snapshot(last);
    expect(reopened?.text).not.toMatch(/finished|can start now/);

    // Nothing moved: what still waits on the person is said all the same.
    const quiet = await snapshot(clock);
    expect(quiet?.changes).toBe(0);
    expect(quiet?.text).toContain("nothing moved");
    expect(quiet?.text).toContain("Waiting on the developer from before:");

    // The person's own "since you were last here" never moved: a first look is still a first look.
    expect((await readDashboard(store, "pay", (clock += 1000), true))?.since.first).toBe(true);
  });

  it("holds no chat text", async () => {
    await seed();
    await store.writeSession(
      "pay",
      session({
        taskId: "jitter-fix",
        title: "SENTINEL-TITLE",
        lastPrompt: "SENTINEL-PROMPT",
        lastAnswer: "SENTINEL-ANSWER",
      }),
    );
    const dash = await readDashboard(store, "pay", (clock += 1000), false);
    // The Dashboard itself carries the thread, so leaving it out is the snapshot's doing.
    expect(JSON.stringify(dash)).toContain("SENTINEL-TITLE");
    expect((await snapshot(null))?.text).not.toMatch(/SENTINEL/);
  });

  it("stays small on a large board", async () => {
    await add("Big");
    await add("Module", "big");
    await edit("module", { op: "addLink", to: "big", type: "blocked_by", note: "" });
    const blank = await task("module");
    for (let n = 0; n < 150; n++)
      await store.writeJson(`${store.taskDir("pay", `t${n}`)}/task.json`, {
        ...blank,
        id: `t${n}`,
        title: `Task number ${n} with a fairly long title to weigh the snapshot`,
        level: 3,
        parentId: "module",
        status: "active",
        links: [{ to: "module", type: "blocked_by", note: "", at: clock }],
        decisions: [
          {
            id: `D${n}`,
            title: `Decision ${n} with a long enough title`,
            description: "",
            level: 3,
            raisedFrom: null,
            refs: [],
            options: "",
            verdict: "",
            status: "open",
            type: "blocker",
            at: clock,
          },
        ],
      });
    const text = (await snapshot(null))?.text ?? "";
    expect(text.match(/waits on the developer/g)).toHaveLength(BRIEFING_LIMITS.rows);
    expect(text).toMatch(/\(\+\d+ more\)/);
    expect(text.length).toBeLessThan(4_000);
    expect(await readBriefingSnapshot(store, "nope", clock, null)).toBeNull();
  });
});
