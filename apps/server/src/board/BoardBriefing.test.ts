// oxlint-disable effecttsgo/node-builtin-import -- The test builds its board fixtures on the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { BoardStore, createTask, editBoard, norm, readBriefing } from "@t3tools/board-core";
import { nodeIO } from "@t3tools/board-core/node";
import { ProviderInstanceId, TextGenerationError } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as BoardBriefing from "./BoardBriefing.ts";

const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" };
const fallback = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-haiku-4-5" };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = Date.UTC(2026, 11, 2, 12);

/** A board with one feature, on a store and test clock that move together. */
const seedBoard = Effect.gen(function* () {
  let now = START;
  yield* TestClock.setTime(now);
  const tmp = yield* Effect.promise(() =>
    NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-briefing-")),
  );
  const store = new BoardStore(NodePath.join(tmp, "board"), nodeIO, {
    now: () => now,
    random: () => 0,
  });
  yield* Effect.promise(async () => {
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
  });
  const wait = (ms: number) =>
    Effect.suspend(() => {
      now += ms;
      return TestClock.setTime(now);
    });
  /** The person looks at the board, as the open screen's own read records. */
  const look = Effect.promise(() => store.noteVisit("pay", now));
  return { store, wait, look };
});

const withGeneration = (
  store: BoardStore,
  reply: (prompt: string) => Effect.Effect<TextGeneration.BoardBriefingResult, TextGenerationError>,
) =>
  Layer.effect(BoardBriefing.BoardBriefing, BoardBriefing.make(store)).pipe(
    Layer.provide(
      Layer.mock(TextGeneration.TextGeneration)({
        generateBoardBriefing: (input) => reply(input.prompt),
      }),
    ),
    Layer.provide(ServerSettings.layerTest({ textGenerationModelSelection: selection })),
    Layer.provide(NodeServices.layer),
  );

const briefings = BoardBriefing.BoardBriefing;

it.effect("writes one briefing from the board snapshot and stores it with its time and model", () =>
  Effect.gen(function* () {
    const { store } = yield* seedBoard;
    const prompts = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = withGeneration(store, (prompt) =>
      Ref.update(prompts, (all) => [...all, prompt]).pipe(
        Effect.as({
          briefing: "NOW: Nothing is done yet.\n- [1] **Retry policy** was added.",
          modelSelection: fallback,
        }),
      ),
    );
    const written = yield* Effect.flatMap(briefings, (b) => b.refresh({ boardId: "pay" })).pipe(
      Effect.provide(layer),
    );

    expect(written).toEqual({
      text: "Nothing is done yet. Retry policy was added.",
      at: START,
      // The model that answered, not the one that was asked.
      model: fallback,
      recap: {
        headline: "Nothing is done yet.",
        points: [{ taskId: "retry-policy", text: "Retry policy was added." }],
        start: null,
      },
      since: START - DAY,
      failed: null,
      changes: 0,
      running: false,
      daily: true,
    });
    const [prompt] = yield* Ref.get(prompts);
    expect(prompt).toContain("<board_snapshot>");
    expect(prompt).toContain("Retry policy");
    // Stored per board: a fresh read with the service gone gives the same briefing.
    expect(yield* Effect.promise(() => readBriefing(store, "pay"))).toMatchObject({
      text: written.text,
      at: START,
      model: written.model,
    });
  }),
);

it.effect("a failed generation keeps the previous briefing and its time", () =>
  Effect.gen(function* () {
    const { store } = yield* seedBoard;
    const first = yield* Effect.flatMap(briefings, (b) => b.refresh({ boardId: "pay" })).pipe(
      Effect.provide(withGeneration(store, () => Effect.succeed({ briefing: "First briefing." }))),
    );
    const failing = withGeneration(store, () =>
      Effect.fail(
        new TextGenerationError({ operation: "generateBoardBriefing", detail: "Rate limited." }),
      ),
    );
    const second = yield* Effect.flatMap(briefings, (b) => b.refresh({ boardId: "pay" })).pipe(
      Effect.provide(failing),
    );

    expect(second).toMatchObject({ text: "First briefing.", at: first.at, model: first.model });
    expect(second.failed).toMatchObject({ detail: "Rate limited." });
    const missing = yield* Effect.flatMap(briefings, (b) =>
      Effect.flip(b.refresh({ boardId: "nope" })),
    ).pipe(Effect.provide(failing));
    expect(missing.reason).toBe("not-found");
  }),
);

it.effect("two windows and a Refresh at once share one run, and no read waits for it", () =>
  Effect.gen(function* () {
    const { store } = yield* seedBoard;
    const calls = yield* Ref.make(0);
    const started = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    const layer = withGeneration(store, () =>
      Ref.update(calls, (n) => n + 1).pipe(
        Effect.andThen(Deferred.succeed(started, undefined)),
        Effect.andThen(Deferred.await(gate)),
        Effect.as({ briefing: "Morning briefing." }),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* briefings;
      // The model is still writing, and both windows get their answer at once.
      const first = yield* service.read({ boardId: "pay", seen: true });
      const second = yield* service.read({ boardId: "pay", seen: true });
      expect(first).toMatchObject({ text: null, running: true });
      expect(second).toMatchObject({ text: null, running: true });
      const refresh = yield* Effect.forkChild(service.refresh({ boardId: "pay" }));
      yield* Deferred.await(started);
      yield* Deferred.succeed(gate, undefined);
      expect(yield* Fiber.join(refresh)).toMatchObject({
        text: "Morning briefing.",
        running: false,
      });
      expect(yield* Ref.get(calls)).toBe(1);
      // The visit's run is done: reading again starts nothing.
      expect(yield* service.read({ boardId: "pay", seen: true })).toMatchObject({
        text: "Morning briefing.",
        running: false,
      });
      // An unseen read (the page in the background) never starts a run.
      expect(yield* service.read({ boardId: "nope", seen: false })).toMatchObject({
        running: false,
      });
    }).pipe(Effect.provide(layer));
    expect(yield* Ref.get(calls)).toBe(1);
  }),
);

it.effect("coming back writes a new one only after a real absence in which something moved", () =>
  Effect.gen(function* () {
    const { store, wait, look } = yield* seedBoard;
    const calls = yield* Ref.make(0);
    const layer = withGeneration(store, () =>
      Ref.updateAndGet(calls, (n) => n + 1).pipe(
        Effect.map((n) => ({ briefing: `Briefing ${n}.` })),
      ),
    );
    const add = (title: string) =>
      Effect.promise(() => createTask(store, "pay", { title }, { by: "t3-app" }));
    yield* Effect.gen(function* () {
      const service = yield* briefings;
      yield* look;
      yield* service.refresh({ boardId: "pay" });

      // An hour away: the lists already show it, so no model call.
      yield* wait(HOUR);
      yield* add("Fraud signals");
      expect(yield* service.read({ boardId: "pay", seen: true })).toMatchObject({
        running: false,
        changes: 1,
      });
      yield* look;

      yield* wait(DAY);
      const left = START + HOUR;
      yield* add("Statement exports");
      expect(yield* service.read({ boardId: "pay", seen: true })).toMatchObject({ running: true });
      // Refresh joins the run the read started.
      expect(yield* service.refresh({ boardId: "pay" })).toMatchObject({
        text: "Briefing 2.",
        since: left,
      });
      yield* look;
      expect(yield* service.read({ boardId: "pay", seen: true })).toMatchObject({ running: false });

      // Nothing moved while away: the last one stays, and no model is asked.
      yield* wait(DAY);
      yield* service.read({ boardId: "pay", seen: true });
      yield* Effect.yieldNow;
      expect(yield* Ref.get(calls)).toBe(2);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("catches up from the time the person picks", () =>
  Effect.gen(function* () {
    const { store, look } = yield* seedBoard;
    yield* look;
    const layer = withGeneration(store, () => Effect.succeed({ briefing: "The week." }));
    const written = yield* Effect.flatMap(briefings, (b) =>
      b.refresh({ boardId: "pay", since: START - 7 * DAY }),
    ).pipe(Effect.provide(layer));
    expect(written.since).toBe(START - 7 * DAY);
  }),
);

it.effect("writes with the briefing model when one is set, else the text generation model", () =>
  Effect.gen(function* () {
    const { store } = yield* seedBoard;
    const layer = Layer.effect(BoardBriefing.BoardBriefing, BoardBriefing.make(store)).pipe(
      Layer.provide(
        Layer.mock(TextGeneration.TextGeneration)({
          generateBoardBriefing: () => Effect.succeed({ briefing: "Briefing." }),
        }),
      ),
      Layer.provide(
        ServerSettings.layerTest({
          textGenerationModelSelection: selection,
          boardBriefingModelSelection: fallback,
        }),
      ),
      Layer.provide(NodeServices.layer),
    );
    const written = yield* Effect.flatMap(briefings, (b) => b.refresh({ boardId: "pay" })).pipe(
      Effect.provide(layer),
    );
    expect(written.model).toEqual(fallback);
  }),
);

it.effect(
  "with the automatic switch off, opening the board writes nothing and Refresh still does",
  () =>
    Effect.gen(function* () {
      const { store, wait, look } = yield* seedBoard;
      yield* Effect.promise(() => editBoard(store, "pay", { op: "setDailyBriefing", on: false }));
      const calls = yield* Ref.make(0);
      const layer = withGeneration(store, () =>
        Ref.updateAndGet(calls, (n) => n + 1).pipe(
          Effect.map((n) => ({ briefing: `Briefing ${n}.` })),
        ),
      );
      yield* Effect.gen(function* () {
        const service = yield* briefings;
        expect(yield* service.read({ boardId: "pay", seen: true })).toMatchObject({
          text: null,
          running: false,
          daily: false,
        });
        expect(yield* service.refresh({ boardId: "pay" })).toMatchObject({
          text: "Briefing 1.",
          daily: false,
        });
        yield* look;
        yield* wait(DAY);
        expect(yield* service.read({ boardId: "pay", seen: true })).toMatchObject({
          text: "Briefing 1.",
          running: false,
        });
        // Turned back on, the next open writes one.
        yield* Effect.promise(() => editBoard(store, "pay", { op: "setDailyBriefing", on: true }));
        yield* Effect.promise(() =>
          createTask(store, "pay", { title: "Fraud signals", kind: "feature" }, { by: "t3-app" }),
        );
        expect(yield* service.read({ boardId: "pay", seen: true })).toMatchObject({
          running: true,
          daily: true,
        });
      }).pipe(Effect.provide(layer));
    }),
);
