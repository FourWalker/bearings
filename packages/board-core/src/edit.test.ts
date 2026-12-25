// oxlint-disable effecttsgo/node-builtin-import -- The test builds its board fixtures on the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import {
  addDecision,
  BoardEditError,
  createBoard,
  createTask,
  editBoard,
  editTask,
  looksSecret,
  setSlot,
} from "./edit.ts";
import { noteBranches, softReleaseLine } from "./branch.ts";
import { noGit } from "./io.ts";
import { currentPhase, phaseProgress } from "./phase.ts";
import { nodeIO } from "./nodeIO.ts";
import { nextStep } from "./plan.ts";
import { BoardStore } from "./store.ts";
import { norm } from "./text.ts";
import type { Task } from "./types.ts";
import { readBoardView, readTaskDetail } from "./view.ts";

let tmp: string;
let store: BoardStore;
const actor = { by: "t3-app" };

beforeEach(async () => {
  tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-edit-"));
  let t = 1_700_000_000_000;
  store = new BoardStore(norm(NodePath.join(tmp, "board")), nodeIO, {
    now: () => (t += 1000),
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
const task = async (id: string) => (await store.loadTask("nefx", id)) as Task;
const plan = (id: string) => store.readText(store.planPath("nefx", id));

describe("editTask", () => {
  it("creates a linked bug fix next to a level-three task and keeps its service tags", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    await createTask(
      store,
      "nefx",
      { title: "Refunds", parentId: "billing", services: ["ledger"] },
      actor,
    );
    // A new item starts with its parent's services.
    await createTask(store, "nefx", { title: "Sync", parentId: "refunds" }, actor);
    expect((await task("sync")).services).toEqual(["ledger"]);
    await createTask(
      store,
      "nefx",
      {
        title: "Retries",
        parentId: "refunds",
        services: ["ledger"],
        mainService: "api",
      },
      actor,
    );
    await edit("retries", { op: "update", status: "done" });
    const { createdId } = await edit("retries", { op: "reportBug", title: "Fix retries" });
    expect(await task(createdId!)).toMatchObject({
      parentId: "refunds",
      level: 3,
      bug: true,
      services: ["ledger", "api"],
      links: [{ type: "fixes", to: "retries" }],
    });
    expect((await task("retries")).status).toBe("done");
  });

  it("keeps what others saved while a thread finishes a task", async () => {
    await createTask(
      store,
      "nefx",
      { title: "Billing", plan: "## Phase A\n- [ ] S1: Api\n- [ ] S2: Emails\n" },
      actor,
    );
    const parentId = "billing";
    await createTask(store, "nefx", { title: "Api", parentId, fromStep: "S1" }, actor);
    await createTask(store, "nefx", { title: "Emails", parentId, fromStep: "S2" }, actor);
    const filed = await addDecision(store, "nefx", await task("api"), { title: "Bank?" }, actor);
    const decisionId = filed.decision.id;
    await edit("api", { op: "addItem", kind: "todo", text: "Drop me" });
    const itemId = (await task("api")).items[0]!.id;

    // The thread holds the task it read while git answers; the person works on it meanwhile.
    const held = await task("api");
    await edit("api", { op: "setDecision", decisionId, action: "decide", verdict: "BDO" });
    await edit("api", { op: "deleteItem", itemId });
    await edit("api", { op: "addItem", kind: "todo", text: "Call them" });
    held.status = "done";
    held.files = ["/w/api.ts"];
    await store.saveTask("nefx", held);
    expect(await task("api")).toMatchObject({
      status: "done",
      files: ["/w/api.ts"],
      decisions: [{ status: "decided", verdict: "BDO" }],
      items: [{ text: "Call them" }],
    });
    // What it holds is up to date too, so a second save of it takes nothing back.
    expect(held.items).toHaveLength(1);

    // Subtasks finished at once, each through its own store, tick their own steps of one plan.
    const window = new BoardStore(store.home, nodeIO);
    await edit("api", { op: "update", status: "active" });
    await Promise.all([
      edit("api", { op: "update", status: "done" }),
      edit("api", { op: "star", on: true }),
      editTask(window, "nefx", "emails", { op: "update", status: "done" }, actor),
      editBoard(window, "nefx", { op: "rename", name: "Payments" }),
      editBoard(store, "nefx", { op: "saveRules", rules: "Small commits" }),
    ]);
    expect(await plan("billing")).not.toContain("[ ]");
    expect(await task("api")).toMatchObject({ status: "done", starredAt: expect.any(Number) });
    expect((await store.loadRegistry()).boards).toMatchObject([
      { name: "Payments", rules: "Small commits" },
    ]);
  });

  it("allocates distinct board-wide numbers for concurrent recommendations, including one owner", async () => {
    const billing = await createTask(store, "nefx", { title: "Billing" }, actor);
    const refunds = await createTask(
      store,
      "nefx",
      { title: "Refunds", parentId: billing.id },
      actor,
    );
    const peer = new BoardStore(store.home, nodeIO, store.clock);
    const results = await Promise.all([
      addDecision(
        store,
        "nefx",
        billing,
        { title: "Existing register", recommendation: { r: "R7" } },
        actor,
      ),
      addDecision(
        peer,
        "nefx",
        refunds,
        { title: "New check", level: 1, recommendation: {} },
        actor,
      ),
      addDecision(store, "nefx", refunds, { title: "New option", recommendation: {} }, actor),
    ]);
    expect(results.map(({ decision }) => decision.rec?.r)).toEqual(["R7", "R8", "R9"]);
    expect((await task(billing.id)).decisions?.map((decision) => decision.rec?.r)).toEqual([
      "R7",
      "R8",
    ]);
    await expect(
      addDecision(
        peer,
        "nefx",
        refunds,
        { title: "Duplicate", recommendation: { r: "R7" } },
        actor,
      ),
    ).rejects.toThrow("R7 is already");
  });
  it("keeps a feature's or module's instructions within the cap, never a secret, and clears on empty", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    await createTask(store, "nefx", { title: "Refunds", parentId: "billing" }, actor);
    await createTask(store, "nefx", { title: "Sync", parentId: "refunds" }, actor);
    await edit("refunds", { op: "saveInstructions", text: "  Run the ledger tests first.  " });
    expect((await task("refunds")).instructions).toBe("Run the ledger tests first.");
    await expect(edit("sync", { op: "saveInstructions", text: "x" })).rejects.toThrow(
      "feature or module",
    );
    await expect(
      edit("billing", { op: "saveInstructions", text: "a".repeat(801) }),
    ).rejects.toThrow("800 characters");
    await expect(
      edit("billing", {
        op: "saveInstructions",
        text: "Use ghp_abcdefghijklmnopqrstuvwxyz0123456789AB",
      }),
    ).rejects.toThrow("secret");
    expect((await task("billing")).instructions).toBeUndefined();
    await edit("refunds", { op: "saveInstructions", text: " " });
    expect((await task("refunds")).instructions).toBeUndefined();
  });

  it("keeps a feature's flow and phase records, and a removed phase's children move back one", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    await createTask(store, "nefx", { title: "Refunds", parentId: "billing" }, actor);
    await createTask(store, "nefx", { title: "Ledger", parentId: "billing" }, actor);
    const viewed = async (id: string) =>
      (await readBoardView(store, "nefx", 0))?.tasks.find((t) => t.id === id);

    // An existing item loads as Standard with no phases and no migration.
    expect(await viewed("billing")).toMatchObject({ flow: "standard", phases: [], phaseId: null });

    for (const name of ["Design", "Build", "Rollout"])
      await edit("billing", { op: "addPhase", name, goal: `${name} goal`, doneWhen: "checked" });
    await edit("billing", { op: "setFlow", flow: "phases" });
    const [design, build, rollout] = (await task("billing")).phases ?? [];
    if (!design || !build || !rollout) throw new Error("three phases expected");
    for (const [kid, phase] of [
      ["refunds", build],
      ["ledger", build],
    ] as const)
      await store.saveTask("nefx", { ...(await task(kid)), phaseId: phase.id });

    // A rename and a reorder keep each record's identity.
    await edit("billing", { op: "updatePhase", phaseId: build.id, name: "Migrate" });
    await edit("billing", { op: "movePhase", phaseId: rollout.id, to: 0 });
    const shown = await viewed("billing");
    expect(shown?.flow).toBe("phases");
    expect(shown?.phases.map((p) => [p.id, p.name])).toEqual([
      [rollout.id, "Rollout"],
      [design.id, "Design"],
      [build.id, "Migrate"],
    ]);
    expect((await viewed("refunds"))?.phaseId).toBe(build.id);

    await expect(edit("billing", { op: "movePhase", phaseId: build.id, to: 3 })).rejects.toThrow(
      "from 1 to 3",
    );
    await expect(edit("billing", { op: "addPhase", name: " " })).rejects.toThrow("needs a name");
    await createTask(store, "nefx", { title: "Backoff", parentId: "refunds" }, actor);
    await expect(edit("backoff", { op: "setFlow", flow: "phases" })).rejects.toThrow(
      "feature or module",
    );

    // Removing "Migrate" sends its children to the phase before it.
    const { message } = await edit("billing", { op: "removePhase", phaseId: build.id });
    expect(message).toBe('Phase "Migrate" removed. 2 moved to "Design".');
    expect((await task("refunds")).phaseId).toBe(design.id);
    // The first phase's children go to the next one; the last phase's children to none.
    await edit("billing", { op: "movePhase", phaseId: design.id, to: 0 });
    await edit("billing", { op: "removePhase", phaseId: design.id });
    expect((await task("ledger")).phaseId).toBe(rollout.id);
    await edit("billing", { op: "removePhase", phaseId: rollout.id });
    expect((await task("ledger")).phaseId).toBeUndefined();

    // Back to Standard keeps the records, so switching again restores them.
    await edit("billing", { op: "addPhase", name: "Again" });
    await edit("billing", { op: "setFlow", flow: "standard" });
    expect(await task("billing")).toMatchObject({ phases: [{ name: "Again" }] });
    expect((await task("billing")).flow).toBeUndefined();

    // Phases flow with no phase yet starts "Phase 1" holding every child.
    await createTask(store, "nefx", { title: "Payouts" }, actor);
    const ledger = await createTask(store, "nefx", { title: "Ledger", parentId: "payouts" }, actor);
    await edit("payouts", { op: "setFlow", flow: "phases" });
    const [first] = (await task("payouts")).phases ?? [];
    expect(first?.name).toBe("Phase 1");
    expect((await task(ledger.id)).phaseId).toBe(first?.id);
  });

  it("gives new work a home phase and re-picks it when the work moves", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    for (const name of ["Design", "Build", "Rollout"])
      await edit("billing", { op: "addPhase", name });
    await edit("billing", { op: "setFlow", flow: "phases" });
    const [design, build, rollout] = (await task("billing")).phases ?? [];
    if (!design || !build || !rollout) throw new Error("three phases expected");

    // At the feature level: the current phase, or one the person picks by id, name or number.
    await edit("billing", { op: "createChild", title: "Schema" });
    expect((await task("schema")).phaseId).toBe(design.id);
    await edit("billing", { op: "createChild", title: "Ledger", phaseId: build.id });
    expect((await task("ledger")).phaseId).toBe(build.id);
    await createTask(
      store,
      "nefx",
      { title: "Docs", parentId: "billing", phase: "phase 3" },
      actor,
    );
    expect((await task("docs")).phaseId).toBe(rollout.id);
    await expect(
      createTask(store, "nefx", { title: "Nope", parentId: "billing", phase: "Launch" }, actor),
    ).rejects.toThrow('no phase "Launch". Its phases: 1 Design, 2 Build, 3 Rollout');

    // Found during Phase 2 work (a thread on a task in the Build module): it lands in Build.
    await createTask(store, "nefx", { title: "Posting", parentId: "ledger" }, actor);
    await createTask(
      store,
      "nefx",
      { title: "Bug in totals", parentId: "billing", foundDuring: "posting" },
      actor,
    );
    expect((await task("bug-in-totals")).phaseId).toBe(build.id);
    await edit("posting", { op: "update", status: "done" });
    await edit("posting", { op: "reportBug", title: "Fix posting" });
    // The fix is a sibling under Ledger, a Standard module: no phase there.
    expect((await task("fix-posting")).phaseId).toBeUndefined();
    // Starting work in a later phase leaves the current phase alone.
    expect((await task("billing")).phases?.every((p) => !p.closedAt)).toBe(true);

    // Moved to another phase, out of every phase, and to a parent without phases.
    await edit("schema", { op: "setPhase", phaseId: "Rollout" });
    expect((await task("schema")).phaseId).toBe(rollout.id);
    await expect(edit("schema", { op: "setPhase", phaseId: "nope" })).rejects.toThrow(
      "no such phase",
    );
    await edit("schema", { op: "setPhase", phaseId: "" });
    expect((await task("schema")).phaseId).toBeUndefined();
    await expect(edit("posting", { op: "setPhase", phaseId: "1" })).rejects.toThrow(
      "Standard flow",
    );
    await createTask(store, "nefx", { title: "Payouts" }, actor);
    await edit("ledger", { op: "move", parentId: "payouts" });
    expect((await task("ledger")).phaseId).toBeUndefined();
    await edit("ledger", { op: "move", parentId: "billing" });
    expect((await task("ledger")).phaseId).toBe(design.id);
  });

  it("keeps the current phase until the owner closes it, and a closed phase reopens", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    for (const name of ["Schema", "Consumers", "Rollout"])
      await edit("billing", { op: "addPhase", name });
    await edit("billing", { op: "setFlow", flow: "phases" });
    const [schema, consumers, rollout] = (await task("billing")).phases ?? [];
    if (!schema || !consumers || !rollout) throw new Error("three phases expected");
    await edit("billing", { op: "createChild", title: "Fields" });
    await edit("billing", { op: "createChild", title: "Contract" });
    await edit("billing", { op: "createChild", title: "Migrate", phaseId: consumers.id });
    await createTask(store, "nefx", { title: "Retry loop", parentId: "migrate" }, actor);
    await createTask(store, "nefx", { title: "Metrics", parentId: "migrate" }, actor);
    await edit("billing", { op: "createChild", title: "Flags", phaseId: rollout.id });
    const progress = async () =>
      phaseProgress(await task("billing"), await store.listTasks("nefx")).map((p) => ({
        name: p.phase.name,
        standing: p.standing,
        done: `${p.done}/${p.total}`,
        open: p.open.map((k) => k.id),
        early: p.early.map((k) => k.id),
      }));

    // The last task finishing does not close the phase.
    await edit("fields", { op: "update", status: "done" });
    await edit("contract", { op: "update", status: "done" });
    // Work in Phase 3 leaves Phase 1 current; it shows as early work.
    await edit("flags", { op: "update", status: "done" });
    expect(await progress()).toEqual([
      { name: "Schema", standing: "current", done: "2/2", open: [], early: [] },
      {
        name: "Consumers",
        standing: "next",
        done: "0/2",
        open: ["metrics", "retry-loop"],
        early: [],
      },
      { name: "Rollout", standing: "later", done: "1/1", open: [], early: ["flags"] },
    ]);
    expect(currentPhase(await task("billing"))?.id).toBe(schema.id);

    // Closing keeps open tasks in it and open; the next phase becomes current.
    await edit("contract", { op: "update", status: "active" });
    const { message } = await edit("billing", { op: "closePhase", phaseId: schema.id });
    expect(message).toBe('Closed "Schema". "Consumers" is current.');
    expect((await task("contract")).status).toBe("active");
    expect((await progress())[0]).toMatchObject({ standing: "closed", open: ["contract"] });
    expect((await progress())[1]?.standing).toBe("current");
    await expect(edit("billing", { op: "closePhase", phaseId: schema.id })).rejects.toThrow(
      "already closed",
    );
    // Phases close in order: a later phase can't be closed while an earlier one is open.
    await expect(edit("billing", { op: "closePhase", phaseId: rollout.id })).rejects.toThrow(
      'Close Phase 2 ("Consumers") first',
    );

    // Reopening restores the state; a phase order adds no blocked-by links.
    expect((await edit("billing", { op: "reopenPhase", phaseId: schema.id })).message).toBe(
      'Reopened "Schema". "Schema" is current.',
    );
    expect((await task("billing")).phases?.[0]?.closedAt).toBeUndefined();
    expect((await store.listTasks("nefx")).flatMap((t) => t.links ?? [])).toEqual([]);
    // In Standard flow there is no current phase, and the records stay.
    await edit("billing", { op: "setFlow", flow: "standard" });
    expect(currentPhase(await task("billing"))).toBeNull();
    expect(await progress()).toEqual([]);
  });

  it("rolls branch links up by repository and branch, with the tasks and phases that used them", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    for (const name of ["Schema", "Consumers"]) await edit("billing", { op: "addPhase", name });
    await edit("billing", { op: "setFlow", flow: "phases" });
    const [schema, consumers] = (await task("billing")).phases ?? [];
    await edit("billing", { op: "createChild", title: "Fields", phaseId: schema?.id });
    await edit("billing", { op: "createChild", title: "Retry", phaseId: consumers?.id });
    await createTask(store, "nefx", { title: "Backoff", parentId: "retry" }, actor);
    const repo = (branch: string, head: string) => ({
      repo: "/r/api",
      name: "api",
      branch,
      head,
      upstream: `origin/${branch}`,
      ahead: 1,
      behind: 0,
      dirty: 0,
      lastCommitAt: 1,
      at: 5,
    });
    // Checkpoints on two tasks, in two phases, on one branch.
    for (const [id, head] of [
      ["fields", "aaa"],
      ["backoff", "bbb"],
    ] as const) {
      const t = await task(id);
      t.repoState = [repo("feat/retry", head)];
      noteBranches(t, t.repoState, "main", 5);
      await store.saveTask("nefx", t);
    }
    await edit("billing", { op: "linkBranch", repo: "web", branch: "feat/retry-ui" });
    const tree = async () =>
      (await readTaskDetail(store, "nefx", "billing"))?.repoTree?.map((g) => ({
        key: `${g.name} ${g.branch}`,
        tasks: g.tasks.map((t) => t.id).toSorted(),
        phases: g.phases,
        by: g.by,
      }));
    expect(await tree()).toEqual([
      { key: "web feat/retry-ui", tasks: ["billing"], phases: [], by: "person" },
      {
        key: "api feat/retry",
        tasks: ["backoff", "fields"],
        phases: [schema?.id, consumers?.id],
        by: "thread",
      },
    ]);

    // Unlinked by hand: gone, and a later checkpoint doesn't record it again.
    await edit("backoff", { op: "unlinkBranch", repo: "api", branch: "feat/retry" });
    const backoff = await task("backoff");
    expect(noteBranches(backoff, [repo("feat/retry", "ccc")], "main", 9)).toBe(false);
    expect((await tree())?.find((g) => g.key === "api feat/retry")?.tasks).toEqual(["fields"]);
    await expect(
      edit("fields", { op: "unlinkBranch", repo: "api", branch: "nope" }),
    ).rejects.toThrow("not linked here");
  });

  it("edits a task's fields, items, plan, handoff and master plan", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    const { createdId } = await edit("billing", { op: "createChild", title: "Retries" });
    expect(createdId).toBe("retries");
    expect(await task("retries")).toMatchObject({ level: 2, parentId: "billing" });

    await edit("retries", { op: "update", title: "Retry handling", description: "Backoff" });
    expect(await task("retries")).toMatchObject({
      title: "Retry handling",
      description: "Backoff",
    });
    await expect(edit("retries", { op: "update", title: " " })).rejects.toBeInstanceOf(
      BoardEditError,
    );

    await edit("retries", { op: "addItem", kind: "mandatory", text: "Keep keys stable" });
    const [item] = (await task("retries")).items;
    expect(item).toMatchObject({ kind: "mandatory", done: false, by: "t3-app" });
    await edit("retries", { op: "toggleItem", itemId: item!.id });
    expect((await task("retries")).items[0]?.done).toBe(true);
    await edit("retries", { op: "deleteItem", itemId: item!.id });
    expect((await task("retries")).items).toEqual([]);

    await edit("retries", { op: "savePlan", markdown: "- [ ] A1 Key\n- [ ] A2 Test" });
    await edit("retries", { op: "toggleStep", step: "A1" });
    expect(nextStep(await plan("retries"))?.id).toBe("A2");
    await edit("retries", { op: "toggleStep", step: "a1" });
    expect(nextStep(await plan("retries"))?.id).toBe("A1");
    await expect(edit("retries", { op: "toggleStep", step: "Z9" })).rejects.toThrow("No step");

    await edit("retries", { op: "saveHandoff", markdown: "Objective: retries" });
    expect(await store.readText(store.livingPath("nefx", "retries"))).toMatch(
      /^<!-- living handoff.*last by t3-app.*-->\nObjective: retries\n$/,
    );
    // From a module, the master plan is its master task's.
    await edit("retries", { op: "saveMasterPlan", markdown: "# Billing plan" });
    expect(await store.readText(store.masterPath("nefx", "billing"))).toBe("# Billing plan\n");
  });

  it("takes over a parent step, and finishing or reopening the subtask moves that step", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    await edit("billing", { op: "savePlan", markdown: "- [ ] A1 Retries\n- [ ] A2 Verify" });
    await edit("billing", { op: "createChild", title: "Retries", fromStep: "A1" });
    expect(await plan("billing")).toContain("A1 Retries → (task retries)");

    const git = {
      ...noGit,
      state: async (dir: string) => ({
        repo: dir,
        name: "nfx",
        branch: "main",
        head: "abc1234",
        upstream: null,
        ahead: null,
        behind: null,
        dirty: 0,
        lastCommitAt: 0,
        at: 0,
      }),
    };
    const done = await editTask(
      store,
      "nefx",
      "retries",
      { op: "update", status: "done" },
      actor,
      git,
    );
    expect(done.message).toContain("Ticked A1");
    expect(nextStep(await plan("billing"))?.id).toBe("A2");
    // Done by a person in the app records the same evidence as done by an agent.
    expect((await task("retries")).doneEvidence?.repos).toEqual([
      { repo: norm(tmp), name: "nfx", branch: "main", head: "abc1234", dirty: 0 },
    ]);
    await edit("retries", { op: "update", status: "active" });
    expect((await task("retries")).doneEvidence).toBeUndefined();
    expect(nextStep(await plan("billing"))?.id).toBe("A1");

    // With several copies and no owner, the copy all its files are in is the one it was done in.
    const copies = ["one", "two"].map((label) => ({ path: `${norm(tmp)}/${label}`, label }));
    await store.saveRegistry({
      version: 1,
      boards: [{ id: "nefx", name: "NEFX", createdAt: 0, roots: copies }],
    });
    const finish = async (files: string[]) => {
      await store.saveTask("nefx", { ...(await task("retries")), status: "active", files });
      await editTask(store, "nefx", "retries", { op: "update", status: "done" }, actor, git);
      return (await task("retries")).doneEvidence;
    };
    const inTwo = `${norm(tmp)}/two/a.ts`;
    expect((await finish([inTwo]))?.repos[0]?.repo).toBe(`${norm(tmp)}/two`);
    expect(await finish([inTwo, `${norm(tmp)}/one/a.ts`])).toMatchObject({
      repos: [],
      files: [inTwo, `${norm(tmp)}/one/a.ts`],
    });
  });

  it("stamps the last action on a tick, the done time on the last tick, and a star", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    await edit("billing", { op: "savePlan", markdown: "- [ ] A1 Retries\n- [ ] A2 Verify" });
    await edit("billing", { op: "createChild", title: "Retries", fromStep: "A1" });
    await edit("billing", { op: "toggleStep", step: "A2" });
    const ticked = await task("billing");
    expect(ticked.lastActionAt).toBeGreaterThan(ticked.createdAt);
    expect(ticked.doneAt).toBeUndefined();

    // The subtask finishing ticks the parent's last step: both get their done time.
    await edit("retries", { op: "update", status: "done" });
    const finished = await task("retries");
    expect(finished.doneAt).toBe(finished.lastActionAt);
    const parentDone = (await task("billing")).doneAt;
    expect(parentDone).toBeGreaterThan(ticked.lastActionAt ?? 0);
    expect((await task("billing")).status).toBe("active");

    await edit("retries", { op: "update", status: "active" });
    expect((await task("retries")).doneAt).toBeUndefined();
    expect((await task("billing")).doneAt).toBeUndefined();
    // A title edit is bookkeeping, not an action.
    const before = (await task("retries")).lastActionAt;
    await edit("retries", { op: "update", title: "Retry handling" });
    expect((await task("retries")).lastActionAt).toBe(before);

    await edit("retries", { op: "star", on: true });
    const starredAt = (await task("retries")).starredAt;
    expect(starredAt).toBeGreaterThan(0);
    await edit("retries", { op: "star", on: true });
    expect((await task("retries")).starredAt).toBe(starredAt);
    await edit("retries", { op: "star", on: false });
    expect((await task("retries")).starredAt).toBeUndefined();
  });

  it("maps documents, links tasks from either side, and files and settles decisions", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    await edit("billing", { op: "createChild", title: "Retries" });
    await createTask(store, "nefx", { title: "Invoice contract" }, actor);

    await edit("retries", { op: "addDoc", kind: "HLD", title: "", ref: "docs/hld.md", note: "" });
    const doc = (await task("retries")).docs?.[0];
    expect(doc).toMatchObject({ kind: "HLD", title: "hld.md", ref: "docs/hld.md" });
    await edit("retries", { op: "removeDoc", docId: doc!.id });
    expect((await task("retries")).docs).toEqual([]);

    // Knowledge the person adds holds on the workspace that owns the module.
    const knowledge = {
      op: "addDoc" as const,
      kind: "Knowledge",
      title: "Keys",
      ref: "",
      note: "in vault",
    };
    await edit("retries", knowledge);
    expect((await task("retries")).docs?.[0]?.workspace).toBeUndefined();
    await edit("retries", { op: "setOwner", root: tmp });
    await edit("retries", { ...knowledge, title: "Certs" });
    expect((await task("retries")).docs?.[1]).toMatchObject({ title: "Certs", workspace: "main" });

    // "blocks" is stored on the other task as blocked_by.
    await edit("invoice-contract", { op: "addLink", to: "retries", type: "blocks", note: "key" });
    expect((await task("retries")).links).toMatchObject([
      { to: "invoice-contract", type: "blocked_by", note: "key" },
    ]);
    await edit("invoice-contract", { op: "removeLink", to: "retries", type: "blocks" });
    expect((await task("retries")).links).toEqual([]);

    // Filed on the master task it affects, mapped to the module where it came up.
    const add = (title: string, recommendation?: { area: string }) =>
      edit("retries", {
        op: "addDecision",
        title,
        description: "",
        options: "",
        refs: [],
        level: 1,
        recommendation,
      });
    await add("Which key?");
    await add("Retry limit", { area: "billing" });
    await add("Backoff", { area: "billing" });
    const decisions = (await task("billing")).decisions ?? [];
    expect(decisions.map((d) => [d.title, d.raisedFrom?.id, d.rec?.r])).toEqual([
      ["Which key?", "retries", undefined],
      ["Retry limit", "retries", "R1"],
      ["Backoff", "retries", "R2"],
    ]);
    await edit("retries", {
      op: "setDecision",
      decisionId: "R1",
      action: "decide",
      verdict: "3 tries",
    });
    expect((await task("billing")).decisions?.[1]).toMatchObject({
      status: "decided",
      verdict: "3 tries",
    });
    await edit("retries", { op: "setDecision", decisionId: "R1", action: "reopen" });
    expect((await task("billing")).decisions?.[1]?.status).toBe("open");
  });
});

describe("structure and ownership", () => {
  it("moves and promotes tasks with their subtrees, and refuses a fourth level", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    await edit("billing", { op: "createChild", title: "Retries" });
    await edit("retries", { op: "createChild", title: "Key" });
    await createTask(store, "nefx", { title: "Invoice" }, actor);

    await expect(edit("invoice", { op: "move", parentId: "key" })).rejects.toThrow("deeper than 3");
    await expect(edit("billing", { op: "move", parentId: "key" })).rejects.toThrow("under itself");

    await edit("retries", { op: "move", parentId: "invoice" });
    expect(await task("retries")).toMatchObject({
      parentId: "invoice",
      level: 2,
      origin: [{ id: "billing" }],
    });
    expect((await task("key")).level).toBe(3);

    await edit("retries", { op: "promote" });
    expect(await task("retries")).toMatchObject({ parentId: null, level: 1, kind: "feature" });
    expect((await task("key")).level).toBe(2);
    await expect(edit("retries", { op: "promote" })).rejects.toThrow("already a master task");
  });

  it("gives a module to a workspace copy, refuses an unready soft release, reclaims and releases", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    await edit("billing", { op: "createChild", title: "Retries" });
    await edit("retries", { op: "createChild", title: "Key" });

    // A task's owner is its module's.
    await edit("key", { op: "setOwner", root: tmp });
    expect((await task("retries")).owner).toMatchObject({ label: "main", state: "owned" });
    await expect(edit("key", { op: "setOwner", root: `${tmp}/elsewhere` })).rejects.toThrow(
      "not a workspace",
    );
    // No repo here: nothing to hand over.
    await expect(
      editTask(store, "nefx", "retries", { op: "softRelease" }, actor, noGit),
    ).rejects.toThrow("no repos found");

    const retries = await task("retries");
    await store.saveTask("nefx", {
      ...retries,
      owner: { ...retries.owner!, state: "soft", softAt: 1 },
    });
    await edit("retries", { op: "reclaim" });
    expect((await task("retries")).owner).toMatchObject({ state: "owned" });
    expect((await task("retries")).owner?.softAt).toBeUndefined();
    await edit("retries", { op: "setOwner", root: null });
    expect((await task("retries")).owner).toBeNull();
    expect((await task("retries")).ownerHistory?.map((h) => h.type)).toEqual([
      "assigned",
      "reclaim",
      "release",
    ]);
  });

  it("words a soft release by its pushed commit, and names the service still holding work", async () => {
    expect(softReleaseLine({ pushed: "a1b2c3d", ahead: 2 })).toBe(
      "Soft release at a1b2c3d · 2 newer commits to push",
    );
    expect(softReleaseLine({ pushed: "a1b2c3d", ahead: 0 })).toBe(
      "Soft release at a1b2c3d · nothing newer locally",
    );
    expect(softReleaseLine({ pushed: null, ahead: 1 }, "main")).toBe(
      "Nothing pushed yet · 1 commit only in main",
    );

    const registry = await store.loadRegistry();
    await store.saveRegistry({
      ...registry,
      boards: registry.boards.map((b) => ({
        ...b,
        services: [
          { id: "api", name: "API", match: ["api"] },
          { id: "web", name: "Web", match: ["web"] },
        ],
      })),
    });
    // Each service folder is its own repo here.
    for (const dir of ["api", "web"])
      await NodeFSP.mkdir(NodePath.join(tmp, dir, ".git"), { recursive: true });
    await createTask(store, "nefx", { title: "Billing" }, actor);
    await createTask(
      store,
      "nefx",
      { title: "Retries", parentId: "billing", services: ["api", "web"] },
      actor,
    );
    await edit("retries", { op: "setOwner", root: tmp });
    let webAhead = 2;
    const git = {
      ...noGit,
      state: async (dir: string) => {
        const name = NodePath.basename(dir);
        const ahead = name === "web" ? webAhead : 0;
        return {
          repo: norm(dir),
          name,
          branch: "feat/retry",
          head: `${name}-head`,
          upstream: "origin/feat/retry",
          pushed: ahead ? `${name}-old` : `${name}-head`,
          ahead,
          behind: 0,
          dirty: 0,
          lastCommitAt: 0,
          at: 1,
        };
      },
    };
    // One service still has unpushed work: only that one is named.
    await expect(
      editTask(store, "nefx", "retries", { op: "softRelease" }, actor, git),
    ).rejects.toThrow("Not ready for a soft release: web: 2 commit(s) on feat/retry not pushed.");
    webAhead = 0;
    const { message } = await editTask(store, "nefx", "retries", { op: "softRelease" }, actor, git);
    expect(message).toBe(
      'Soft-released "Retries": api feat/retry, Soft release at api-head · nothing newer locally; web feat/retry, Soft release at web-head · nothing newer locally. Another workspace can take over.',
    );
    expect((await task("retries")).owner?.pickup?.map((r) => r.pushed)).toEqual([
      "api-head",
      "web-head",
    ]);
  });

  it("edits a decision's text and records how a recommendation was implemented", async () => {
    await createTask(store, "nefx", { title: "Billing" }, actor);
    const file = (recommendation?: { area: string }) =>
      edit("billing", {
        op: "addDecision",
        title: "Retry limit",
        description: "",
        options: "",
        refs: [],
        level: 1,
        recommendation,
      });
    await file();
    await file({ area: "billing" });
    const [plain, rec] = (await task("billing")).decisions ?? [];
    await edit("billing", {
      op: "updateDecision",
      decisionId: plain!.id,
      title: "Retry cap",
      refs: ["docs/hld.md"],
    });
    expect((await task("billing")).decisions?.[0]).toMatchObject({
      title: "Retry cap",
      refs: ["docs/hld.md"],
    });
    const implemented = { problem: "p", approach: "a", api: "", code: "c", tests: "t" };
    await expect(
      edit("billing", { op: "implemented", decisionId: plain!.id, ...implemented }),
    ).rejects.toThrow("Only recommendations");
    await edit("billing", { op: "implemented", decisionId: rec!.id, ...implemented });
    expect((await task("billing")).decisions?.[1]?.rec?.implemented).toMatchObject(implemented);
  });
});

describe("createBoard", () => {
  it("binds a new board to several folders and refuses ones that overlap", async () => {
    const side = (name: string) =>
      norm(NodePath.join(tmp, "..", `${NodePath.basename(tmp)}-${name}`));
    const [a, b] = [side("a"), side("b")];
    await NodeFSP.mkdir(NodePath.join(a, "inner"), { recursive: true });
    await NodeFSP.mkdir(b, { recursive: true });

    const board = await createBoard(store, {
      name: "Side Work",
      roots: [
        { path: a, label: "" },
        { path: b, label: "copy" },
      ],
      boardMode: true,
    });
    expect(board).toMatchObject({ id: "side-work", boardMode: true });
    expect(board.roots).toEqual([
      { path: a, label: NodePath.basename(a) },
      { path: b, label: "copy" },
    ]);
    expect((await store.loadRegistry()).boards.map((x) => x.id)).toEqual(["nefx", "side-work"]);

    const refused = (roots: ReadonlyArray<{ path: string; label: string }>) =>
      expect(createBoard(store, { name: "Other", roots })).rejects;
    await refused([]).toThrow("needs a workspace");
    await refused([{ path: tmp, label: "" }]).toThrow("overlaps a workspace of the NEFX board");
    const c = side("c");
    await NodeFSP.mkdir(NodePath.join(c, "inner"), { recursive: true });
    await refused([
      { path: c, label: "" },
      { path: `${c}/inner`, label: "" },
    ]).toThrow("already a workspace");
    for (const dir of [a, b, c]) await NodeFSP.rm(dir, { recursive: true, force: true });
  });
});

describe("editBoard", () => {
  it("renames, keeps workspaces apart, and saves services, rules, Board Mode and registers", async () => {
    const board = async () => (await store.loadRegistry()).boards[0]!;
    await editBoard(store, "nefx", { op: "rename", name: "NEFX core" });
    expect((await board()).name).toBe("NEFX core");

    const copy = norm(NodePath.join(tmp, "..", `${NodePath.basename(tmp)}-copy`));
    await NodeFSP.mkdir(copy, { recursive: true });
    await NodeFSP.mkdir(NodePath.join(tmp, "api"), { recursive: true });
    await expect(
      editBoard(store, "nefx", { op: "addRoot", path: `${tmp}/api`, label: "" }),
    ).rejects.toThrow("already a workspace");
    await editBoard(store, "nefx", { op: "addRoot", path: copy, label: "" });
    await editBoard(store, "nefx", { op: "labelRoot", path: copy, label: "copy-b" });
    expect((await board()).roots.map((r) => r.label)).toEqual(["main", "copy-b"]);
    await editBoard(store, "nefx", { op: "removeRoot", path: copy });
    await expect(editBoard(store, "nefx", { op: "removeRoot", path: tmp })).rejects.toThrow(
      "at least one",
    );
    await NodeFSP.rm(copy, { recursive: true, force: true });

    await editBoard(store, "nefx", {
      op: "saveServices",
      services: [{ name: "Invoice API", match: [" BE\\invoice/ ", ""] }],
    });
    await editBoard(store, "nefx", { op: "saveRules", rules: "Use the invoice key." });
    await editBoard(store, "nefx", { op: "setBoardMode", on: true });
    await editBoard(store, "nefx", { op: "setDailyBriefing", on: false });
    expect(await board()).toMatchObject({ dailyBriefingOff: true });
    await editBoard(store, "nefx", { op: "setDailyBriefing", on: true });
    expect(await board()).not.toHaveProperty("dailyBriefingOff");
    await editBoard(store, "nefx", {
      op: "saveRegisters",
      registers: [
        { topic: "FI SFTP", url: "https://example.com/r" },
        { topic: " ", url: "" },
      ],
    });
    expect(await board()).toMatchObject({
      services: [{ id: "invoice-api", name: "Invoice API", match: ["BE/invoice"] }],
      rules: "Use the invoice key.",
      boardMode: true,
      registers: [{ id: "fi-sftp", topic: "FI SFTP", url: "https://example.com/r" }],
    });
    await expect(
      editBoard(store, "nope", { op: "setBoardMode", on: false }),
    ).rejects.toBeInstanceOf(BoardEditError);
  });
});

describe("setSlot", () => {
  it("marks the finished tasks a slot's build holds, and where each first landed", async () => {
    const state =
      (head: string, dirty = 0) =>
      async (dir: string) => ({
        repo: dir,
        name: "nfx",
        branch: "main",
        head,
        upstream: null,
        ahead: null,
        behind: null,
        dirty,
        lastCommitAt: 0,
        at: 0,
      });
    // History is old → mid → new; a build at `ref` holds every commit up to it.
    const order = ["old", "mid", "new"];
    const git = (head: string, dirty = 0) => ({
      ...noGit,
      state: state(head, dirty),
      commit: async (_dir: string, ref: string) =>
        ref === "HEAD" ? head : order.includes(ref) ? ref : null,
      contains: async (_dir: string, commit: string, ref: string) =>
        order.indexOf(commit) <= order.indexOf(ref),
    });
    await createTask(store, "nefx", { title: "Billing" }, actor);
    await createTask(store, "nefx", { title: "Early", parentId: "billing" }, actor);
    await createTask(store, "nefx", { title: "Late", parentId: "billing" }, actor);
    await createTask(store, "nefx", { title: "Unsaved", parentId: "billing" }, actor);
    await editTask(store, "nefx", "early", { op: "update", status: "done" }, actor, git("old"));
    await editTask(store, "nefx", "late", { op: "update", status: "done" }, actor, git("new"));
    // Finished with its work uncommitted: the recorded commit does not hold it.
    await editTask(
      store,
      "nefx",
      "unsaved",
      { op: "update", status: "done" },
      actor,
      git("old", 2),
    );

    const before = (await task("early")).updatedAt;
    const frozen = await setSlot(
      store,
      "nefx",
      { slot: "Frozen", version: "1.0", dir: tmp },
      actor,
      git("mid"),
    );
    expect(frozen.message).toContain("1.0 @ mid (nfx): 1 finished task(s)");
    expect(await task("early")).toMatchObject({
      landedIn: "1.0",
      inSlots: ["frozen"],
      updatedAt: before,
    });
    expect((await task("late")).inSlots).toBeUndefined();

    await editBoard(
      store,
      "nefx",
      { op: "setSlot", slot: "next", version: "1.1", ref: "new" },
      git("new"),
    );
    expect(await task("early")).toMatchObject({ landedIn: "1.0", inSlots: ["frozen", "next"] });
    expect(await task("late")).toMatchObject({ landedIn: "1.1", inSlots: ["next"] });
    expect((await task("unsaved")).inSlots).toBeUndefined();

    // A build with no commit on record claims no task; an unknown commit is refused.
    await setSlot(store, "nefx", { slot: "frozen", version: "0.9" }, actor, git("mid"));
    expect((await task("early")).inSlots).toEqual(["next"]);
    await expect(
      setSlot(store, "nefx", { slot: "next", version: "1.2", ref: "gone" }, actor, git("new")),
    ).rejects.toThrow('No commit "gone"');

    // 1.1 corrected to a build without the late work: it did not land there after all.
    await setSlot(store, "nefx", { slot: "next", version: "1.1", ref: "mid" }, actor, git("new"));
    expect((await task("late")).landedIn).toBeUndefined();
    expect((await task("early")).landedIn).toBe("1.0");

    await editBoard(store, "nefx", { op: "removeSlot", id: "frozen" });
    const slots = (await store.loadRegistry()).boards[0]?.slots;
    expect(slots).toMatchObject([{ id: "next", version: "1.1", repo: "nfx", ref: "mid" }]);
  });

  it("tells a credential's value from an ordinary long fact", () => {
    // Stripe's documented example key, joined here so push protection does not take it for a real one.
    const stripeKey = ["sk", "live", "4eC39HqLyjWDarjtT1zdp7dc"].join("_");
    for (const fact of [
      "live on prod at 1b2d73a9e4c05f6a7b8c9d0e1f2a3b4c5d6e7f80",
      "decision-types-blocker-mandatory-but-skippable-o",
      "the password is kept in the vault",
    ])
      expect(looksSecret(fact)).toBe(false);
    for (const secret of [
      `key ${stripeKey}`,
      "token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc123def",
      "ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123",
      "the password is Hunter2!",
      "AKIAIOSFODNN7EXAMPLE",
      "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    ])
      expect(looksSecret(secret)).toBe(true);
    // A long path is a path; only its shape is checked.
    expect(looksSecret("C:/Claude-Works/t3code-board/docs/board/handoffs-and-notes.md", true)).toBe(
      false,
    );
    expect(looksSecret(`https://x.test/?k=${stripeKey}`, true)).toBe(true);
  });
});
