// oxlint-disable effecttsgo/node-builtin-import -- The test builds its board fixtures on the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import {
  BOARD_TOOL_NAMES,
  BoardChat,
  BoardStore,
  createTask,
  noGit,
  norm,
  readBriefingSnapshot,
  readDashboard,
} from "@t3tools/board-core";
import { nodeIO } from "@t3tools/board-core/node";
import * as Effect from "effect/Effect";

import { BoardToolkit } from "../mcp/toolkits/board/tools.ts";
import * as DevNotes from "./DevNotes.ts";

// The store keeps its own clock; reads only need a time after the seed.
const NOW = Date.UTC(2100, 0, 1);
const SECRET_TITLE = "Zanzibar hypothesis";
const SECRET_BODY = "quokka-ledger-drift";
const ATTACHED = "Cap retries at five, then park the message.";

/** A board with a feature and a task under it, and a thread linked to the task. */
const seed = Effect.promise(async () => {
  const tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "dev-notes-privacy-"));
  const home = norm(NodePath.join(tmp, "board"));
  const ws = norm(NodePath.join(tmp, "ws"));
  await NodeFSP.mkdir(ws, { recursive: true });
  const store = new BoardStore(home, nodeIO);
  await store.saveRegistry({
    version: 1,
    boards: [{ id: "pay", name: "Payments", createdAt: 0, roots: [{ path: ws, label: "main" }] }],
  });
  await createTask(store, "pay", { title: "Retry policy", kind: "feature" }, { by: "t3-app" });
  await createTask(
    store,
    "pay",
    { title: "Backoff cap", parentId: "retry-policy" },
    { by: "t3-app" },
  );
  const open = async (sessionId: string) => {
    const chat = new BoardChat(store, noGit);
    await chat.open({
      sessionId,
      cwd: ws,
      source: { kind: "t3-thread", threadId: sessionId, provider: "codex" },
    });
    return chat;
  };
  const worker = await open("t1");
  await worker.runTool("board_link", { taskId: "backoff-cap" });
  return { home, store, open, worker };
});

const leaks = (text: string) => text.includes(SECRET_TITLE) || text.includes(SECRET_BODY);

it.effect(
  "a note on a task stays out of its thread's context, search, board_read, handoff and briefing",
  () =>
    Effect.gen(function* () {
      const { home, store, worker } = yield* seed;
      const notes = yield* DevNotes.make(home, nodeIO);
      const link = { boardId: "pay", taskId: "backoff-cap" };
      const note = yield* notes.create({ link });
      yield* notes.save({
        id: note.id,
        title: SECRET_TITLE,
        body: `<h3>${SECRET_TITLE}</h3><p>${SECRET_BODY}</p>`,
        link,
      });
      yield* notes.pin({ boardId: "pay", featureId: null, noteId: note.id });
      yield* notes.pin({ boardId: "pay", featureId: "retry-policy", noteId: note.id });

      yield* Effect.promise(async () => {
        await worker.rebuildContext();
        expect(worker.context).toContain("Backoff cap");
        expect(leaks(worker.context)).toBe(false);
        for (const query of [SECRET_TITLE, SECRET_BODY, "hypothesis"]) {
          const found = await worker.runTool("board_find", { query });
          expect(leaks(found?.text ?? "")).toBe(false);
        }
        for (const taskId of ["backoff-cap", "retry-policy"]) {
          const read = await worker.runTool("board_read", { taskId });
          expect(leaks(read?.text ?? "")).toBe(false);
          expect(leaks(await store.readText(store.livingPath("pay", taskId)))).toBe(false);
        }
        const snapshot = await readBriefingSnapshot(store, "pay", NOW, null);
        expect(snapshot).not.toBeNull();
        expect(leaks(snapshot?.text ?? "")).toBe(false);
        expect(leaks(JSON.stringify(await readDashboard(store, "pay", NOW, false)))).toBe(false);
      });
    }),
);

it("no board tool, in board-core or on /mcp, can list or read notes", () => {
  const names = [...BOARD_TOOL_NAMES, ...Object.keys(BoardToolkit.tools)];
  expect(names.length).toBeGreaterThan(10);
  expect(names.filter((name) => /note/i.test(name))).toEqual([]);
});

it.effect(
  "one attached paragraph reaches its thread only, and the rest of the note reaches none",
  () =>
    Effect.gen(function* () {
      const { home, store, open, worker } = yield* seed;
      const notes = yield* DevNotes.make(home, nodeIO);
      const link = { boardId: "pay", taskId: "backoff-cap" };
      const note = yield* notes.create({ link });
      yield* notes.save({
        id: note.id,
        title: SECRET_TITLE,
        body: `<p>${SECRET_BODY}</p><p>${ATTACHED}</p>`,
        link,
      });
      yield* Effect.promise(async () => {
        const other = await open("t2");
        await other.runTool("board_link", { taskId: "backoff-cap" });
        // A write waiting for the person's yes on the receiving thread.
        await other.becomeAssistant();
        const draft = { title: "Dead letters", parentId: "retry-policy" };
        expect((await other.runTool("board_create_task", draft))?.text).toMatch(/^Not created yet/);

        // What the web sends on "Attach to thread": a fixed first line, then the paragraph.
        await other.turnStart(`From my Dev Notes:\n\nok, ${ATTACHED}`);
        expect((await other.runTool("board_create_task", draft))?.text).toMatch(/^Not created yet/);
        expect((await store.readSession("pay", "t2"))?.lastPrompt).toContain(ATTACHED);

        // The other thread on the task, the next briefing and the board's reads never see it.
        await worker.rebuildContext();
        expect(worker.context).not.toContain(ATTACHED);
        expect((await store.readSession("pay", "t1"))?.lastPrompt ?? "").not.toContain(ATTACHED);
        const snapshot = await readBriefingSnapshot(store, "pay", NOW, null);
        expect(snapshot?.text ?? "").not.toContain(ATTACHED);
        for (const session of ["t1", "t2"])
          expect(leaks(JSON.stringify(await store.readSession("pay", session)))).toBe(false);
      });
    }),
);
