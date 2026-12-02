// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import { VISIT_GAP_MS } from "./activity.ts";
import { DASHBOARD_LIMITS, readDashboard } from "./dashboard.ts";
import { createTask, editTask } from "./edit.ts";
import { nodeIO } from "./nodeIO.ts";
import { BoardStore } from "./store.ts";
import { norm } from "./text.ts";
import type { BranchRecord, RepoState, Session, Task } from "./types.ts";

let tmp: string;
let store: BoardStore;
let clock: number;
const actor = { by: "t3-app" };

beforeEach(async () => {
  tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-dashboard-"));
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
const read = (seen = true) => readDashboard(store, "pay", (clock += 1000), seen);

const repo = (fields: Partial<RepoState>): RepoState => ({
  repo: `${tmp}/api`,
  name: "api",
  branch: "feat/retry",
  head: "b2c3d4e",
  upstream: "origin/feat/retry",
  ahead: 0,
  behind: 0,
  dirty: 0,
  lastCommitAt: 0,
  at: clock,
  ...fields,
});
const kept = (fields: Partial<BranchRecord>): BranchRecord => ({
  head: "c3d4e5f",
  subject: "Add the render queue",
  author: "Dev",
  commitAt: 1,
  pushed: "a1b2c3d",
  ahead: 0,
  dirty: 0,
  pr: null,
  workspace: "main",
  checkedAt: clock,
  ...fields,
});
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
  lastPrompt: "fix jitter",
  lastAnswer: "",
  turnStartedAt: 0,
  updatedAt: clock,
  heartbeatAt: clock,
  ...fields,
});

/** Two features: one in Phases flow with a blocked task, one Standard with finished work. */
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
  await add("Exports");
  await add("Render", "exports");
  await add("PDF spike", "render");
}

describe("readDashboard", () => {
  it("says what to continue: the task a thread last reported on, and the other features' work", async () => {
    await seed();
    await store.writeSession("pay", session({ sessionId: "s1", taskId: "jitter-fix" }));
    await store.io.write(
      store.planPath("pay", "jitter-fix"),
      "- [x] A1 Seed\n- [ ] A2 Reseed per consumer\n",
    );
    await patch("pdf-spike", {
      lastAction: {
        text: "Tried headless render",
        sessionId: "s9",
        workspaceLabel: "main",
        at: clock - 5000,
      },
    });
    await patch("jitter-fix", {
      lastAction: {
        text: "Seeded jitter per consumer",
        sessionId: "s1",
        workspaceLabel: "main",
        at: clock,
      },
    });

    const dash = await read();
    expect(dash?.resume).toMatchObject({
      id: "jitter-fix",
      path: [
        { id: "retry-policy", title: "Retry policy" },
        { id: "ledger", title: "Ledger" },
      ],
      phase: { n: 2, of: 2, name: "Consumers" },
      lastAction: { text: "Seeded jitter per consumer", workspaceLabel: "main" },
      next: { id: "A2", text: "Reseed per consumer" },
      chat: { sessionId: "s1", title: "Jitter thread" },
    });
    // The other feature's latest work, with no phase (Standard flow) and no chat on record.
    expect(dash?.also).toMatchObject([{ id: "pdf-spike", phase: null, chat: null, next: null }]);
    expect(dash?.threads.map((chat) => chat.sessionId)).toEqual(["s1"]);
  });

  it("lists what needs attention: a blocker decision, a cleared blocker, a waiting handoff", async () => {
    await seed();
    await edit("jitter-fix", {
      op: "addDecision",
      title: "Retry ceiling: 5 or 8?",
      description: "",
      options: "",
      refs: [],
      level: 1,
      type: "blocker",
    });
    await edit("jitter-fix", {
      op: "addDecision",
      title: "Rename the topic?",
      description: "",
      options: "",
      refs: [],
      level: 3,
      type: "optional",
    });
    await store.io.write(
      store.planPath("pay", "retry-check"),
      "- [ ] A1 Run the integration check\n",
    );
    expect((await read())?.attention.map((row) => row.kind)).toEqual(["decision"]);

    await edit("broker-access", { op: "update", status: "done" });
    await patch("render", {
      owner: {
        root: tmp,
        label: "payments-b",
        state: "soft",
        since: 1,
        softAt: clock,
        pickup: [repo({ pushed: "4e1a9b0", ahead: 1 })],
      },
    });

    const dash = await read();
    expect(dash?.attentionCount).toBe(3);
    expect(dash?.attention).toMatchObject([
      {
        kind: "decision",
        taskId: "retry-policy",
        decision: {
          title: "Retry ceiling: 5 or 8?",
          type: "blocker",
          raisedFrom: { id: "jitter-fix", title: "Jitter fix" },
        },
      },
      {
        kind: "blockerCleared",
        taskId: "retry-check",
        blocker: { id: "broker-access", title: "Broker access" },
        next: { id: "A1", text: "Run the integration check" },
        path: [{ id: "retry-policy" }, { id: "ledger" }],
      },
      {
        kind: "handoff",
        taskId: "render",
        handoff: {
          from: "payments-b",
          released: "api feat/retry: Soft release at 4e1a9b0 · 1 newer commit to push",
        },
      },
    ]);

    // Once the unblocked task is worked on, it is no longer news.
    await edit("retry-check", { op: "toggleStep", step: "A1" });
    expect((await read())?.attention.map((row) => row.kind)).toEqual(["decision", "handoff"]);
  });

  it("says where each feature stands and which branches are not on the remote", async () => {
    await seed();
    await edit("broker-access", { op: "update", status: "done" });
    await patch("jitter-fix", { repoState: [repo({ ahead: 2, dirty: 1 })] });
    await patch("pdf-spike", {
      repoState: [repo({ name: "web", branch: "feat/pdf", head: "c3d4e5f" })],
    });
    await patch("exports", {
      branchRecords: {
        "web\nfeat/pdf": kept({
          ahead: 3,
          pr: { number: 7, title: "PDF", url: "https://x/7", state: "open", target: "main" },
        }),
      },
    });
    await edit("exports", { op: "star", on: true });

    const dash = await read();
    const [retry, exports] = ["retry-policy", "exports"].map((id) =>
      dash?.features.find((feature) => feature.id === id),
    );
    expect(retry).toMatchObject({
      phases: ["closed", "current"],
      phase: { n: 2, name: "Consumers" },
      done: 1,
      total: 3,
      open: [{ id: "retry-check" }, { id: "jitter-fix" }],
      openCount: 2,
      branches: { count: 1, notPushed: 2, uncommitted: 1, prOpen: 0 },
    });
    expect(exports).toMatchObject({
      phases: [],
      phase: null,
      done: 0,
      total: 1,
      open: [{ id: "pdf-spike", title: "PDF spike" }],
      branches: { count: 1, notPushed: 3, uncommitted: 0, prOpen: 1 },
    });
    expect(exports?.starredAt).toBeGreaterThan(0);
    expect(dash?.starred).toMatchObject([{ id: "exports", level: 1, path: [] }]);
    // The kept read wins over the checkpoint for web; api has only its checkpoint.
    expect(dash?.notRemote).toMatchObject([
      {
        feature: "Exports",
        name: "web",
        branch: "feat/pdf",
        source: "read",
        ahead: 3,
        pushed: "a1b2c3d",
      },
      {
        feature: "Retry policy",
        name: "api",
        source: "checkpoint",
        ahead: 2,
        dirty: 1,
        pushed: null,
      },
    ]);
    expect(dash?.since.notPushed).toBe(5);
    expect(dash?.branchesCheckedAt).toBeGreaterThan(0);

    // A merged branch, and one with everything pushed, are not listed.
    await patch("exports", {
      branchRecords: {
        "web\nfeat/pdf": kept({
          ahead: 3,
          pr: { number: 7, title: "PDF", url: "https://x/7", state: "merged", target: "main" },
        }),
      },
    });
    await patch("jitter-fix", { repoState: [repo({ ahead: 0, dirty: 0 })] });
    const after = await read();
    expect(after?.notRemote).toEqual([]);
    expect(after?.since.notPushed).toBe(0);
  });

  it("lists recently finished work with what is on record for it", async () => {
    await seed();
    await patch("pdf-spike", {
      status: "done",
      doneAt: clock,
      repoState: [repo({ name: "web", branch: "feat/pdf" })],
      doneEvidence: {
        repos: [{ repo: `${tmp}/web`, name: "web", branch: "feat/pdf", head: "c3d4e5f", dirty: 0 }],
        files: ["a.ts"],
        check: { id: "c1", command: "vp test", exitCode: 0, at: clock },
        at: clock,
      },
    });
    await patch("exports", { branchRecords: { "web\nfeat/pdf": kept({ ahead: 2 }) } });
    await patch("broker-access", { status: "done", doneAt: clock + 1 });

    const dash = await read();
    expect(dash?.finished).toMatchObject([
      { id: "broker-access", proof: "none", notPushed: null, pr: null, softRelease: null },
      {
        id: "pdf-spike",
        proof: "check-passed",
        notPushed: 2,
        path: [{ id: "exports" }, { id: "render" }],
      },
    ]);
  });

  it("counts what changed since the last visit, and a hidden window is not a visit", async () => {
    await seed();
    const first = await read();
    // No earlier visit: the last day, which holds everything the seed did.
    expect(first?.since).toMatchObject({ first: true, phasesClosed: 1 });
    expect(first?.since.added.map((row) => `${row.feature} · ${row.phase}: ${row.count}`)).toEqual([
      "Retry policy · Consumers: 4",
      "Exports · null: 2",
    ]);

    clock += VISIT_GAP_MS + 1000;
    const left = clock;
    await edit("broker-access", { op: "update", status: "done" });
    // A read from a window nobody is looking at does not end the visit that was left.
    expect((await read(false))?.since).toMatchObject({ first: true });
    const back = await read();
    expect(back?.since).toMatchObject({ first: false, finished: 1, blockersCleared: 1, added: [] });
    expect(back?.since.at).toBeLessThan(left);
    // A refresh in the same visit keeps the counts.
    expect((await read())?.since).toMatchObject({ finished: 1, blockersCleared: 1 });
  });

  it("stays small on a large board and changes no task", async () => {
    await add("Big");
    await add("Module", "big");
    const blank = await task("module");
    // Written straight to disk: 150 saves through the store would each append to the record.
    for (let n = 0; n < 150; n++)
      await store.writeJson(`${store.taskDir("pay", `t${n}`)}/task.json`, {
        ...blank,
        id: `t${n}`,
        title: `Task number ${n} with a fairly long title to weigh the payload`,
        level: 3,
        parentId: "module",
        status: n % 2 ? "done" : "active",
        starredAt: clock,
        decisions: [
          {
            id: `D${n}`,
            title: `Decision ${n}`,
            description: "",
            level: 3,
            raisedFrom: null,
            refs: [],
            options: "",
            verdict: "",
            status: "open",
            at: clock,
          },
        ],
      });
    const files = async () =>
      Promise.all(
        ["big", "module", "t0", "t149"].map((id) =>
          store.io.read(`${store.taskDir("pay", id)}/task.json`),
        ),
      );
    const before = await files();

    const dash = await read();
    expect(dash?.attention).toHaveLength(DASHBOARD_LIMITS.attention);
    expect(dash?.attentionCount).toBe(150);
    expect(dash?.finished).toHaveLength(DASHBOARD_LIMITS.finished);
    expect(dash?.starred).toHaveLength(DASHBOARD_LIMITS.starred);
    expect(dash?.features[0]).toMatchObject({ done: 75, total: 150, openCount: 75 });
    expect(dash?.features[0]?.open).toHaveLength(DASHBOARD_LIMITS.held);
    expect(JSON.stringify(dash).length).toBeLessThan(16_000);
    expect(await files()).toEqual(before);
    expect(await readDashboard(store, "nope", clock, true)).toBeNull();
  });
});
