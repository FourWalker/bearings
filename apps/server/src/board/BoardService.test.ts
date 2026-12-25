// oxlint-disable effecttsgo/node-builtin-import -- The test builds its board fixtures on the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import { BoardChat, BoardStore, noGit, norm } from "@t3tools/board-core";
import { nodeIO } from "@t3tools/board-core/node";
import {
  type OrchestrationV2ThreadShell,
  type Project,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as BoardService from "./BoardService.ts";

/** The batch shell read a board response makes, answered from one lookup per thread. */
const shellSnapshot =
  (shellOf: (threadId: ThreadId) => OrchestrationV2ThreadShell | null) =>
  (options?: { readonly threadIds?: ReadonlyArray<ThreadId> }) =>
    Effect.succeed({
      schemaVersion: 1,
      snapshotSequence: 0,
      threads: (options?.threadIds ?? []).flatMap((id) => {
        const shell = shellOf(id);
        return shell === null ? [] : [shell];
      }),
      archivedThreads: [],
    });

const project = (id: string, workspaceRoot: string): Project => ({
  id: ProjectId.make(id),
  title: id,
  workspaceRoot,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
});

const projectsAt = (all: ReadonlyArray<Project>) =>
  Layer.mock(ProjectService.ProjectService)({
    listPage: () => Effect.succeed({ projects: all, nextCursor: null }),
    getById: (id) => Effect.succeed(Option.fromNullishOr(all.find((p) => p.id === id))),
  });

it.effect("shows a T3 thread's own status and title, and drops threads this server lacks", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-service-")),
    );
    const ws = norm(NodePath.join(tmp, "nfx"));
    // Ten minutes before the test clock: the board app would show every chat here offline.
    const store = new BoardStore(NodePath.join(tmp, "board"), nodeIO, {
      now: () => -600_000,
      random: () => 0,
    });
    yield* Effect.promise(async () => {
      await store.saveRegistry({
        version: 1,
        boards: [{ id: "nefx", name: "NEFX", createdAt: 0, roots: [{ path: ws, label: "main" }] }],
      });
      for (const [id, prompt] of [
        ["thread:idle", "Refunds"],
        ["thread:running", "Payouts"],
        ["thread:elsewhere", "Another install"],
      ] as const) {
        const chat = new BoardChat(store, noGit);
        await chat.open({ sessionId: id, cwd: ws, source: { kind: "t3-thread", threadId: id } });
        await chat.turnStart(prompt);
      }
      const unattached = new BoardChat(store, noGit);
      await unattached.open({
        sessionId: "thread:no-board",
        cwd: norm(NodePath.join(tmp, "other")),
        source: { kind: "t3-thread", threadId: "thread:no-board" },
      });
      await unattached.turnStart("Work outside a board");
    });
    const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
      // A view reads every thread it names in one batch, never one at a time.
      getThreadShell: () => Effect.die("read one thread at a time"),
      getShellSnapshot: shellSnapshot((threadId) =>
        threadId === "thread:elsewhere"
          ? null
          : {
              ...liveThreadShell(threadId),
              title: threadId === "thread:idle" ? "Refund API" : "Payout API",
              activeRunId: threadId === "thread:running" ? RunId.make("run:1") : null,
            },
      ),
    });
    const layer = Layer.effect(BoardService.BoardService, BoardService.make(store, noGit)).pipe(
      Layer.provide(Layer.merge(threads, projectsAt([]))),
    );

    yield* Effect.gen(function* () {
      const boards = yield* BoardService.BoardService;
      expect(yield* boards.list).toEqual([{ id: "nefx", name: "NEFX", taskCount: 0 }]);
      const view = yield* boards.view({ boardId: "nefx" });
      expect(view.unlinked.map((c) => [c.threadId, c.title, c.live])).toEqual(
        expect.arrayContaining([
          [ThreadId.make("thread:idle"), "Refund API", "idle"],
          [ThreadId.make("thread:running"), "Payout API", "working"],
        ]),
      );
      // Not held here: no link, and with a stale heartbeat it isn't an open chat.
      expect(view.unlinked).toHaveLength(2);
      expect(yield* boards.unassigned).toMatchObject([
        { threadId: "thread:no-board", live: "idle" },
      ]);
      // A client that holds this revision is not sent the board again until something changes.
      const known = view.revision;
      expect(yield* boards.viewSince({ boardId: "nefx", known })).toBeNull();
      yield* boards.createTask({ boardId: "nefx", title: "Ledger", kind: "feature" });
      expect((yield* boards.viewSince({ boardId: "nefx", known }))?.tasks).toHaveLength(1);
      const missing = yield* Effect.flip(boards.view({ boardId: "nope" }));
      expect(missing.reason).toBe("not-found");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "links a new thread to a task before its first turn, and maps workspaces to projects",
  () =>
    Effect.gen(function* () {
      const tmp = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-link-")),
      );
      const main = norm(NodePath.join(tmp, "nfx"));
      const copy = norm(NodePath.join(tmp, "nfx-copy"));
      const store = new BoardStore(NodePath.join(tmp, "board"), nodeIO);
      const draft = ThreadId.make("thread:draft");
      yield* Effect.promise(async () => {
        await store.saveRegistry({
          version: 1,
          boards: [
            {
              id: "nefx",
              name: "NEFX",
              createdAt: 0,
              roots: [
                { path: main, label: "main" },
                { path: copy, label: "copy" },
              ],
            },
          ],
        });
        const setup = new BoardChat(store, noGit);
        await setup.open({ sessionId: "thread:setup", cwd: main });
        await setup.createTask({ title: "Refunds", topLevel: true });
        await setup.createTask({ title: "Payouts", parentId: "refunds" });
        const payouts = await store.loadTask("nefx", "payouts");
        if (payouts === null) throw new Error("no task");
        await store.saveTask("nefx", {
          ...payouts,
          owner: { root: copy, label: "copy", state: "owned", since: 0 },
        });
      });
      const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed(threadId === "thread:started" ? liveThreadShell(threadId) : null),
      });
      const layer = Layer.effect(BoardService.BoardService, BoardService.make(store, noGit)).pipe(
        Layer.provide(
          Layer.merge(
            threads,
            projectsAt([
              project("project:main", main),
              project("project:main-api", `${main}/api`),
              project("project:other", norm(NodePath.join(tmp, "elsewhere"))),
            ]),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const boards = yield* BoardService.BoardService;
        const link = (
          threadId: ThreadId,
          projectId: string,
          taskId: string,
          override?: "once" | "takeover",
        ) =>
          boards.linkThread({
            boardId: "nefx",
            taskId,
            threadId,
            projectId: ProjectId.make(projectId),
            override,
          });
        // An unsent draft on a task isn't a chat there yet.
        yield* link(draft, "project:main", "refunds");
        const before = yield* boards.view({ boardId: "nefx" });
        expect(before.workspaces).toEqual([
          { label: "main", root: main, projectId: ProjectId.make("project:main") },
          { label: "copy", root: copy, projectId: null },
        ]);
        expect(before.tasks.find((t) => t.id === "refunds")?.chats).toEqual([]);
        expect(before.tasks.find((t) => t.id === "payouts")?.ownerRoot).toBe(copy);
        // The thread's board chat, opened at its first turn, keeps the link.
        yield* Effect.promise(async () => {
          const first = new BoardChat(store, noGit);
          await first.open({ sessionId: draft, cwd: main });
          await first.turnStart("Continue the refunds work");
        });
        expect((yield* Effect.promise(() => store.readSession("nefx", draft)))?.taskId).toBe(
          "refunds",
        );

        // With no task, a new thread becomes the board's Assistant, which is on no task.
        const helper = ThreadId.make("thread:assistant");
        yield* boards.linkThread({
          boardId: "nefx",
          taskId: null,
          threadId: helper,
          projectId: ProjectId.make("project:main"),
        });
        expect(yield* Effect.promise(() => store.readSession("nefx", helper))).toMatchObject({
          assistant: true,
          taskId: null,
        });

        const reasons = yield* Effect.forEach(
          [
            link(ThreadId.make("thread:started"), "project:main", "refunds"),
            link(ThreadId.make("thread:b"), "project:other", "refunds"),
            link(ThreadId.make("thread:c"), "project:main", "nope"),
            link(ThreadId.make("thread:d"), "project:main", "payouts"),
          ],
          (attempt) => Effect.flip(attempt).pipe(Effect.map((error) => error.reason)),
        );
        expect(reasons).toEqual(["started", "not-on-board", "not-found", "blocked"]);
        yield* link(ThreadId.make("thread:once"), "project:main", "payouts", "once");
        expect(yield* Effect.promise(() => store.loadTask("nefx", "payouts"))).toMatchObject({
          owner: { root: copy },
          overrides: [{ session: "thread:once", workspace: "main" }],
        });
        yield* link(ThreadId.make("thread:takeover"), "project:main", "payouts", "takeover");
        expect(yield* Effect.promise(() => store.loadTask("nefx", "payouts"))).toMatchObject({
          owner: { root: main },
          ownerHistory: [{ type: "takeover", from: "copy", to: "main" }],
        });
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("creates and edits tasks for the person, and says why an edit is refused", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-edit-service-")),
    );
    const store = new BoardStore(NodePath.join(tmp, "board"), nodeIO);
    yield* Effect.promise(() =>
      store.saveRegistry({
        version: 1,
        boards: [
          { id: "nefx", name: "NEFX", createdAt: 0, roots: [{ path: norm(tmp), label: "main" }] },
        ],
      }),
    );
    const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(null),
    });
    const layer = Layer.effect(BoardService.BoardService, BoardService.make(store, noGit)).pipe(
      Layer.provide(Layer.merge(threads, projectsAt([]))),
    );
    yield* Effect.gen(function* () {
      const boards = yield* BoardService.BoardService;
      const created = yield* boards.createTask({ boardId: "nefx", title: "Billing" });
      expect(created.createdId).toBe("billing");
      const child = yield* boards.editTask({
        boardId: "nefx",
        taskId: "billing",
        edit: { op: "createChild", title: "Retries" },
      });
      expect(child.createdId).toBe("retries");
      const refused = yield* Effect.flip(
        boards.editTask({ boardId: "nefx", taskId: "retries", edit: { op: "update", title: " " } }),
      );
      expect(refused).toMatchObject({ reason: "invalid", detail: "The title can't be empty." });
      const missing = yield* Effect.flip(
        boards.editTask({ boardId: "nope", taskId: "x", edit: { op: "toggleItem", itemId: "i" } }),
      );
      expect(missing.reason).toBe("not-found");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a new board gives each folder without a T3 project one, and says why it refuses", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-service-")),
    );
    const [held, bare] = [norm(NodePath.join(tmp, "held")), norm(NodePath.join(tmp, "bare"))];
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(held);
      await NodeFSP.mkdir(bare);
    });
    const store = new BoardStore(NodePath.join(tmp, "board"), nodeIO);
    const all = [project("held", held)];
    const projects = Layer.mock(ProjectService.ProjectService)({
      listPage: () => Effect.succeed({ projects: [...all], nextCursor: null }),
      bootstrap: (input) =>
        Effect.sync(() => {
          const made = project(input.projectId, input.workspaceRoot);
          all.push(made);
          return { project: made, created: true };
        }),
    });
    const threads = Layer.mock(ThreadManagement.ThreadManagementService)({});
    const layer = Layer.effect(BoardService.BoardService, BoardService.make(store, noGit)).pipe(
      Layer.provide(Layer.merge(threads, projects)),
    );
    yield* Effect.gen(function* () {
      const boards = yield* BoardService.BoardService;
      const { boardId } = yield* boards.createBoard({
        name: "Side Work",
        roots: [
          { path: held, label: "" },
          { path: bare, label: "Bare" },
        ],
        boardMode: false,
      });
      expect(all.map((p) => p.workspaceRoot)).toEqual([held, bare]);
      const settings = yield* boards.settings({ boardId });
      expect(settings.roots.map((root) => root.projectId)).toEqual(all.map((p) => p.id));
      expect((yield* boards.workspaceCandidates).map((c) => c.board?.id)).toEqual([
        boardId,
        boardId,
      ]);

      const refused = yield* Effect.flip(
        boards.editBoard({ boardId, edit: { op: "addRoot", path: bare, label: "" } }),
      );
      expect(refused.message).toBe(
        "That folder is already a workspace of this board, or inside one.",
      );

      all.pop();
      expect((yield* boards.settings({ boardId })).roots[1]?.projectId).toBeNull();
      yield* boards.editBoard({ boardId, edit: { op: "addProject", path: bare } });
      expect(all.map((p) => p.workspaceRoot)).toEqual([held, bare]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("the person pauses and ends a Goal without its thread's help", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-service-")),
    );
    const ws = norm(NodePath.join(tmp, "nfx"));
    const store = new BoardStore(NodePath.join(tmp, "board"), nodeIO);
    // The thread's own chat, open on the server throughout.
    const exec = new BoardChat(store, noGit);
    yield* Effect.promise(async () => {
      await store.saveRegistry({
        version: 1,
        boards: [{ id: "nefx", name: "NEFX", createdAt: 0, roots: [{ path: ws, label: "main" }] }],
      });
      await exec.open({
        sessionId: "thread:goal",
        cwd: ws,
        source: { kind: "t3-thread", threadId: "thread:goal" },
      });
      await exec.createTask({ title: "Feature", topLevel: true });
      await exec.createTask({ title: "Module", parentId: "feature" });
      await exec.goalTool({ action: "start", scope: ["feature"], title: "Ship it" });
    });
    const interrupted: Array<string> = [];
    const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) =>
        Effect.succeed({ ...liveThreadShell(threadId), activeRunId: RunId.make("run:1") }),
      interruptThread: (input) =>
        Effect.sync(() => {
          interrupted.push(input.threadId);
          return { type: "no_active_run" } as const;
        }),
    });
    const layer = Layer.effect(BoardService.BoardService, BoardService.make(store, noGit)).pipe(
      Layer.provide(Layer.merge(threads, projectsAt([]))),
    );
    yield* Effect.gen(function* () {
      const boards = yield* BoardService.BoardService;
      const stop = (to: "paused" | "ended") =>
        boards.editBoard({ boardId: "nefx", edit: { op: "stopGoal", goalId: "g-ship-it", to } });
      yield* stop("paused");
      expect(interrupted).toEqual(["thread:goal"]);
      expect((yield* boards.view({ boardId: "nefx" })).goals[0]).toMatchObject({
        status: "paused",
        executor: null,
        pausedReason: "Paused by the person",
      });
      // Its next sign of life doesn't put the thread back on the Goal.
      yield* Effect.promise(() => exec.heartbeat());
      const session = yield* Effect.promise(() => store.readSession("nefx", "thread:goal"));
      expect(session?.goalId).toBeUndefined();
      expect((yield* Effect.flip(stop("paused"))).message).toBe("The Goal is already paused.");

      // Ending a paused Goal has no thread to stop; it leaves the open list for good.
      yield* stop("ended");
      expect(interrupted).toEqual(["thread:goal"]);
      const view = yield* boards.view({ boardId: "nefx" });
      expect(view.goals).toEqual([]);
      expect(view.finishedGoals[0]).toMatchObject({ id: "g-ship-it", status: "ended" });
      expect((yield* Effect.flip(stop("ended"))).message).toBe("The Goal is already ended.");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("reads the Dashboard from board files and this server's threads alone", () =>
  Effect.gen(function* () {
    const tmp = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-dashboard-")),
    );
    const ws = norm(NodePath.join(tmp, "nfx"));
    const store = new BoardStore(NodePath.join(tmp, "board"), nodeIO);
    yield* Effect.promise(async () => {
      await store.saveRegistry({
        version: 1,
        boards: [{ id: "nefx", name: "NEFX", createdAt: 0, roots: [{ path: ws, label: "main" }] }],
      });
      const chat = new BoardChat(store, noGit);
      await chat.open({
        sessionId: "thread:running",
        cwd: ws,
        source: { kind: "t3-thread", threadId: "thread:running" },
      });
      await chat.turnStart("Payouts");
      await chat.createTask({ title: "Refunds", topLevel: true });
      await chat.createTask({ title: "Payouts", parentId: "refunds" });
      const payouts = await store.loadTask("nefx", "payouts");
      if (payouts)
        await store.saveTask("nefx", {
          ...payouts,
          lastAction: {
            text: "Wired the payout API",
            sessionId: "thread:running",
            workspaceLabel: "main",
            at: 1_700_000_000_000,
          },
        });
    });
    const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
      getShellSnapshot: shellSnapshot((threadId) => ({
        ...liveThreadShell(threadId),
        title: "Payout API",
        activeRunId: RunId.make("run:1"),
      })),
    });
    // Threads and projects are all the service is given: the read has no way to call a model.
    const layer = Layer.effect(BoardService.BoardService, BoardService.make(store, noGit)).pipe(
      Layer.provide(Layer.merge(threads, projectsAt([]))),
    );

    yield* Effect.gen(function* () {
      const boards = yield* BoardService.BoardService;
      const dashboard = yield* boards.dashboard({ boardId: "nefx", seen: true });
      // The chat to resume carries this server's thread title and whether it is working.
      expect(dashboard.resume).toMatchObject({
        id: "payouts",
        path: [{ id: "refunds", title: "Refunds" }],
        lastAction: { text: "Wired the payout API" },
        chat: { threadId: ThreadId.make("thread:running"), title: "Payout API", live: "working" },
      });
      expect(dashboard.threads).toMatchObject([{ title: "Payout API", live: "working" }]);
      expect(dashboard.features).toMatchObject([{ id: "refunds", done: 0, total: 1 }]);
      expect(dashboard.since).toMatchObject({ first: true, notPushed: 0 });
      const missing = yield* Effect.flip(boards.dashboard({ boardId: "nope", seen: false }));
      expect(missing.reason).toBe("not-found");
    }).pipe(Effect.provide(layer));
  }),
);
