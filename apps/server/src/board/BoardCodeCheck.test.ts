// oxlint-disable effecttsgo/node-builtin-import -- The test builds its board on the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import { BoardStore, type CodeGit, createTask, editBoard, noGit, norm } from "@t3tools/board-core";
import { nodeIO } from "@t3tools/board-core/node";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as BoardCodeCheck from "./BoardCodeCheck.ts";

const START = Date.UTC(2026, 11, 2, 12);
const MINUTE = 60_000;
const input = { boardId: "pay" };

/** A board with one open task, and a repository where a pushed commit says that task's name. */
const seed = Effect.gen(function* () {
  let now = START;
  yield* TestClock.setTime(now);
  const asked: string[] = [];
  let reads = 0;
  const store = yield* Effect.promise(async () => {
    const tmp = norm(await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-code-check-")));
    await NodeFSP.mkdir(`${tmp}/pay/.git`, { recursive: true });
    const made = new BoardStore(`${tmp}/board`, nodeIO, { now: () => now, random: () => 0 });
    await made.saveRegistry({
      version: 1,
      boards: [
        { id: "pay", name: "Pay", createdAt: 0, roots: [{ path: `${tmp}/pay`, label: "main" }] },
      ],
    });
    await createTask(made, "pay", { title: "Retry failed card payments" }, { by: "test" });
    return made;
  });
  const code: CodeGit = {
    fetch: async () => true,
    patch: async () => "+retry",
    read: async (dir, name) => {
      reads++;
      return {
        name,
        dir,
        url: "https://github.com/acme/pay",
        target: "main",
        branches: [],
        commits: [
          {
            sha: "a".repeat(40),
            author: "Dana",
            at: START + MINUTE,
            subject: "feat: retry a card payment once",
            body: "",
            files: [{ path: "src/pay.ts", change: "changed" }],
            via: null,
          },
        ],
      };
    },
  };
  const layer = Layer.effect(
    BoardCodeCheck.BoardCodeCheck,
    BoardCodeCheck.make(
      store,
      { ...noGit, repo: async (dir) => ({ repo: dir, name: "pay" }) },
      code,
      (prompt) =>
        Effect.sync(() => {
          asked.push(prompt);
          return prompt.includes("<changes>")
            ? "T1: C1"
            : "T1 | done | C1 | A failed card payment is now tried again.";
        }),
    ),
  );
  const pass = (ms: number) =>
    Effect.suspend(() => {
      now += ms;
      return TestClock.setTime(now);
    });
  return { store, layer, asked, reads: () => reads, pass };
});

it.effect("a seen read checks in the background once the last check is old", () =>
  Effect.gen(function* () {
    const { layer, asked, reads, pass } = yield* seed;
    yield* Effect.gen(function* () {
      const checks = yield* BoardCodeCheck.BoardCodeCheck;
      yield* pass(5 * MINUTE);
      expect(yield* checks.read({ ...input, seen: false })).toMatchObject({
        at: null,
        running: false,
      });
      expect(yield* checks.read({ ...input, seen: true })).toMatchObject({
        at: null,
        running: true,
      });
      // Joins the check the read started.
      const checked = yield* checks.run(input);
      expect(reads()).toBe(1);
      expect(checked).toMatchObject({
        at: START + 5 * MINUTE,
        running: false,
        repos: [{ name: "pay", target: "main", fetchedAt: START + 5 * MINUTE }],
        findings: [
          {
            verdict: "done",
            sure: "likely",
            taskId: "retry-failed-card-payments",
            why: "A failed card payment is now tried again.",
            commits: [{ url: `https://github.com/acme/pay/commit/${"a".repeat(40)}` }],
            commitCount: 1,
            settled: null,
          },
        ],
      });
      const answers = asked.length;

      yield* pass(20 * MINUTE);
      expect((yield* checks.read({ ...input, seen: true })).running).toBe(false);
      yield* pass(20 * MINUTE);
      expect((yield* checks.read({ ...input, seen: true })).running).toBe(true);
      yield* checks.run(input);
      expect(reads()).toBe(2);
      // Nothing new was pushed, so nothing new was asked.
      expect(asked).toHaveLength(answers);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("with the daily briefing off only a check by hand asks a model", () =>
  Effect.gen(function* () {
    const { store, layer, asked, reads, pass } = yield* seed;
    yield* Effect.promise(() => editBoard(store, "pay", { op: "setDailyBriefing", on: false }));
    yield* Effect.gen(function* () {
      const checks = yield* BoardCodeCheck.BoardCodeCheck;
      yield* pass(5 * MINUTE);
      yield* checks.read({ ...input, seen: true });
      // A check by hand waits for the background one, then runs its own with the model.
      const checked = yield* checks.run(input);
      expect(reads()).toBe(2);
      expect(asked.length).toBeGreaterThan(0);
      expect(checked.findings).toMatchObject([{ sure: "likely" }]);
    }).pipe(Effect.provide(layer));
  }),
);
