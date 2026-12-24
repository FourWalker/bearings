// oxlint-disable effecttsgo/node-builtin-import -- The test builds its board fixtures on the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import { BoardStore, createTask, norm } from "@t3tools/board-core";
import { nodeIO } from "@t3tools/board-core/node";
import * as Effect from "effect/Effect";

import * as DevNotes from "./DevNotes.ts";

/** Every file under `dir` with its content, so a test can say nothing in it changed. */
const snapshot = async (dir: string): Promise<Record<string, string>> => {
  const out: Record<string, string> = {};
  for (const entry of await NodeFSP.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = NodePath.join(entry.parentPath, entry.name);
    out[NodePath.relative(dir, path)] = await NodeFSP.readFile(path, "utf8");
  }
  return out;
};

const seed = Effect.promise(async () => {
  const tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "dev-notes-"));
  const home = norm(NodePath.join(tmp, "board"));
  const store = new BoardStore(home, nodeIO);
  await store.saveRegistry({
    version: 1,
    boards: [
      {
        id: "pay",
        name: "Payments",
        createdAt: 0,
        roots: [{ path: norm(NodePath.join(tmp, "ws")), label: "main" }],
      },
    ],
  });
  await createTask(store, "pay", { title: "Retry policy", kind: "feature" }, { by: "t3-app" });
  return { home, store };
});

it.effect("keeps notes beside the boards, never in one, and a second client sees them", () =>
  Effect.gen(function* () {
    const { home, store } = yield* seed;
    const boardBefore = yield* Effect.promise(() => snapshot(store.projectDir("pay")));
    const registryBefore = yield* Effect.promise(() =>
      NodeFSP.readFile(store.registryPath, "utf8"),
    );
    const notes = yield* DevNotes.make(home, nodeIO);

    const link = { boardId: "pay", taskId: "retry-policy" };
    const created = yield* notes.create({ link });
    const saved = yield* notes.save({
      id: created.id,
      title: " Backoff hypothesis ",
      body: "<p>Maybe the <strong>cap</strong> is too low.</p>",
      link,
    });
    expect(saved).toMatchObject({ id: created.id, title: "Backoff hypothesis", link });
    expect(saved).not.toHaveProperty("body");
    // Each connected window has its own service: pins made at once in two of them both stay.
    const otherWindow = yield* DevNotes.make(home, nodeIO);
    yield* Effect.all(
      [
        notes.pin({ boardId: "pay", featureId: null, noteId: created.id }),
        otherWindow.pin({ boardId: "pay", featureId: "retry-policy", noteId: created.id }),
      ],
      { concurrency: "unbounded" },
    );

    // Nothing under the board's folder or in the registry changed; the note is in notebook/.
    expect(yield* Effect.promise(() => snapshot(store.projectDir("pay")))).toEqual(boardBefore);
    expect(yield* Effect.promise(() => NodeFSP.readFile(store.registryPath, "utf8"))).toBe(
      registryBefore,
    );
    expect(
      Object.keys(yield* Effect.promise(() => snapshot(`${home}/notebook`))).toSorted(),
    ).toEqual([NodePath.join("notes", `${created.id}.json`), "pins.json"].toSorted());

    // Another window or device on the same server reads the same notebook.
    const other = yield* DevNotes.make(home, nodeIO);
    expect(yield* other.list()).toEqual({
      notes: [saved],
      pins: [
        { boardId: "pay", featureId: null, noteId: created.id },
        { boardId: "pay", featureId: "retry-policy", noteId: created.id },
      ],
    });
    expect((yield* other.read({ id: created.id })).body).toBe(
      "<p>Maybe the <strong>cap</strong> is too low.</p>",
    );
  }),
);

it.effect("one note per pinned place, and deleting a note clears its pins", () =>
  Effect.gen(function* () {
    const { home } = yield* seed;
    const notes = yield* DevNotes.make(home, nodeIO);
    const first = yield* notes.create({ link: null });
    const second = yield* notes.create({ link: null });

    yield* notes.pin({ boardId: "pay", featureId: null, noteId: first.id });
    yield* notes.pin({ boardId: "pay", featureId: null, noteId: second.id });
    expect((yield* notes.list()).pins).toEqual([
      { boardId: "pay", featureId: null, noteId: second.id },
    ]);
    yield* notes.pin({ boardId: "pay", featureId: null, noteId: null });
    expect((yield* notes.list()).pins).toEqual([]);

    yield* notes.pin({ boardId: "pay", featureId: null, noteId: second.id });
    yield* notes.remove({ id: second.id });
    expect(yield* notes.list()).toMatchObject({ notes: [{ id: first.id }], pins: [] });
    expect((yield* Effect.flip(notes.read({ id: second.id }))).reason).toBe("not-found");
    expect((yield* Effect.flip(notes.read({ id: "../boards" }))).reason).toBe("not-found");
    expect(
      (yield* Effect.flip(notes.save({ id: second.id, title: "", body: "", link: null }))).reason,
    ).toBe("not-found");
  }),
);
