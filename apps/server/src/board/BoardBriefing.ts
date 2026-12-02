/**
 * The Tack briefing: one paragraph per board from one text generation over a compact snapshot.
 * The first seen read of the server's local day starts a background run nobody waits for; every
 * window and a Refresh in the meantime share it. @module board/BoardBriefing
 */
import {
  type BoardBriefing as BoardBriefingRow,
  type BoardBriefingInput,
  type BoardBriefingReadInput,
  BoardReadError,
} from "@t3tools/contracts";
import {
  BoardStore,
  type StoredBriefing,
  briefingChanges,
  localDay,
  readBriefing,
  readBriefingSnapshot,
  saveBriefing,
} from "@t3tools/board-core";
import { defaultBoardHome, nodeIO } from "@t3tools/board-core/node";
import { resolveBoardBriefingModelSelection } from "@t3tools/shared/serverSettings";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import {
  buildBoardBriefingPrompt,
  sanitizeBoardBriefing,
} from "../textGeneration/BoardBriefing.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

export class BoardBriefing extends Context.Service<
  BoardBriefing,
  {
    /** The stored briefing. A `seen` read starts the day's run when none has happened yet. */
    readonly read: (
      input: BoardBriefingReadInput,
    ) => Effect.Effect<BoardBriefingRow, BoardReadError>;
    /**
     * Writes a new briefing now, or joins the run already writing one. A failed generation keeps
     * the previous text and time and records the failure beside them, so this fails only when the
     * board can't be read or saved.
     */
    readonly refresh: (
      input: BoardBriefingInput,
    ) => Effect.Effect<BoardBriefingRow, BoardReadError>;
  }
>()("t3/board/BoardBriefing") {}

const failed = (cause: unknown) =>
  new BoardReadError({
    reason: "failed",
    detail: `The briefing could not be read: ${String(cause)}`,
  });

const detailOf = (cause: unknown) =>
  typeof cause === "string"
    ? cause
    : typeof cause === "object" &&
        cause !== null &&
        "detail" in cause &&
        typeof cause.detail === "string"
      ? cause.detail
      : cause instanceof Error
        ? cause.message
        : String(cause);

export const make = Effect.fn("BoardBriefing.make")(function* (store: BoardStore) {
  const textGeneration = yield* TextGeneration.TextGeneration;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  // Runs outlive the request that started them: a daily run's reader has already had its answer.
  const scope = yield* Effect.scope;
  const runs = new Map<string, Deferred.Deferred<StoredBriefing, BoardReadError>>();

  const stored = (boardId: string) =>
    Effect.tryPromise({ try: () => readBriefing(store, boardId), catch: failed });

  const generate = Effect.fn("BoardBriefing.generate")(function* (snapshot: string) {
    const settings = yield* settingsService.getSettings;
    const modelSelection = resolveBoardBriefingModelSelection(settings);
    // Providers run in a working directory; the briefing must not read a checkout or its rules.
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-board-briefing-" });
    const generated = yield* textGeneration.generateBoardBriefing({
      cwd,
      prompt: buildBoardBriefingPrompt(snapshot),
      modelSelection,
    });
    const text = sanitizeBoardBriefing(generated.briefing);
    if (!text) return yield* Effect.fail("The model returned an empty briefing.");
    return { text, model: { instanceId: modelSelection.instanceId, model: modelSelection.model } };
  }, Effect.scoped);

  /** One run. `daily`: the day's automatic run, which skips the model when nothing changed. */
  const write = Effect.fn("BoardBriefing.write")(function* (boardId: string, daily: boolean) {
    const previous = yield* stored(boardId);
    const now = yield* Clock.currentTimeMillis;
    const day = localDay(now);
    const snapshot = yield* Effect.tryPromise({
      try: () => readBriefingSnapshot(store, boardId, now, previous.at),
      catch: failed,
    });
    if (snapshot === null)
      return yield* new BoardReadError({ reason: "not-found", detail: "No such board." });
    const next: StoredBriefing =
      daily && previous.at !== null && snapshot.changes === 0 && previous.basis === snapshot.basis
        ? { ...previous, day }
        : yield* generate(snapshot.text).pipe(
            Effect.map((written) => ({
              ...previous,
              ...written,
              at: now,
              basis: snapshot.basis,
              day,
              failed: null,
            })),
            Effect.catch((cause) =>
              Effect.succeed({
                ...previous,
                // A failed daily run still counts for the day; Refresh retries by hand.
                day: daily ? day : previous.day,
                failed: { at: now, detail: detailOf(cause) },
              }),
            ),
          );
    yield* Effect.tryPromise({ try: () => saveBriefing(store, boardId, next), catch: failed });
    return next;
  });

  /** The board's run in progress, or a new one started in the background. */
  const start = (boardId: string, daily: boolean) =>
    Effect.suspend(() => {
      const held = runs.get(boardId);
      if (held) return Effect.succeed(held);
      const done = Deferred.makeUnsafe<StoredBriefing, BoardReadError>();
      runs.set(boardId, done);
      // Out of the map before waiters wake, so the answer they read says it is no longer running.
      return write(boardId, daily).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => runs.delete(boardId)).pipe(Effect.andThen(Deferred.done(done, exit))),
        ),
        Effect.forkIn(scope),
        Effect.as(done),
      );
    });

  /** The board's registry record, or null when the board is gone. */
  const boardOf = (boardId: string) =>
    Effect.tryPromise({ try: () => store.loadRegistry(), catch: failed }).pipe(
      Effect.map((reg) => reg.boards.find((b) => b.id === boardId) ?? null),
    );

  const row = Effect.fn("BoardBriefing.row")(function* (
    boardId: string,
    briefing: StoredBriefing,
    daily: boolean,
  ) {
    const changes = yield* Effect.tryPromise({
      try: () => briefingChanges(store, boardId, briefing.at),
      catch: failed,
    });
    return {
      text: briefing.text,
      at: briefing.at,
      model: briefing.model,
      failed: briefing.failed,
      changes,
      running: runs.has(boardId),
      daily,
    } satisfies BoardBriefingRow;
  });

  const read = Effect.fn("BoardBriefing.read")(function* (input: BoardBriefingReadInput) {
    const briefing = yield* stored(input.boardId);
    const board = yield* boardOf(input.boardId);
    const daily = board !== null && !board.dailyBriefingOff;
    const today = localDay(yield* Clock.currentTimeMillis);
    if (input.seen && daily && briefing.day !== today && !runs.has(input.boardId))
      yield* start(input.boardId, true);
    return yield* row(input.boardId, briefing, daily);
  });

  const refresh = Effect.fn("BoardBriefing.refresh")(function* (input: BoardBriefingInput) {
    const run = yield* start(input.boardId, false);
    const briefing = yield* Deferred.await(run);
    const board = yield* boardOf(input.boardId);
    return yield* row(input.boardId, briefing, board !== null && !board.dailyBriefingOff);
  });

  return BoardBriefing.of({ read, refresh });
});

export const layer = Layer.effect(
  BoardBriefing,
  Effect.suspend(() => make(new BoardStore(defaultBoardHome(), nodeIO))),
);
