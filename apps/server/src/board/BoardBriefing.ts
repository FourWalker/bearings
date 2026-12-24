/**
 * The catch-up (Tack's briefing): what happened on a board while the person was away, from one
 * text generation over a compact snapshot. The first seen read of a new visit starts a background
 * run nobody waits for; every window and a Refresh in the meantime share it.
 *
 * @module board/BoardBriefing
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
  briefingText,
  buildBoardBriefingPrompt,
  parseBoardBriefing,
} from "../textGeneration/BoardBriefing.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

export class BoardBriefing extends Context.Service<
  BoardBriefing,
  {
    /** The stored catch-up. A `seen` read that begins a new visit starts writing the next one. */
    readonly read: (
      input: BoardBriefingReadInput,
    ) => Effect.Effect<BoardBriefingRow, BoardReadError>;
    /**
     * Writes a new one now, or joins the run already writing one. A failed generation keeps
     * the previous text and time and records the failure beside them, so this fails only when the
     * board can't be read or saved.
     */
    readonly refresh: (
      input: BoardBriefingInput,
    ) => Effect.Effect<BoardBriefingRow, BoardReadError>;
  }
>()("t3/board/BoardBriefing") {}

/** An absence shorter than this is not worth a model call: the live lists already show it. */
const AWAY_MS = 3 * 60 * 60_000;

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

  const generate = Effect.fn("BoardBriefing.generate")(function* (
    snapshot: string,
    refs: ReadonlyArray<string>,
  ) {
    const settings = yield* settingsService.getSettings;
    // Providers run in a working directory; the briefing must not read a checkout or its rules.
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-board-briefing-" });
    const asked = resolveBoardBriefingModelSelection(settings);
    const generated = yield* textGeneration.generateBoardBriefing({
      cwd,
      prompt: buildBoardBriefingPrompt(snapshot),
      modelSelection: asked,
    });
    const recap = parseBoardBriefing(generated.briefing, refs);
    if (!recap) return yield* Effect.fail("The model returned an empty briefing.");
    // Another model answers when the chosen one is not signed in or is out of usage.
    const { instanceId, model } = generated.modelSelection ?? asked;
    return { text: briefingText(recap), recap, model: { instanceId, model } };
  }, Effect.scoped);

  /** When the visit before this one ended; null when there was none. */
  const lastVisit = (boardId: string, now: number) =>
    Effect.tryPromise({ try: () => store.noteVisit(boardId, now, false), catch: failed });

  /** One run. `visit`: the automatic run of that visit, which skips the model when nothing moved. */
  const write = Effect.fn("BoardBriefing.write")(function* (
    boardId: string,
    visit: number | null,
    since: number | null,
  ) {
    const previous = yield* stored(boardId);
    const now = yield* Clock.currentTimeMillis;
    const from = since ?? (yield* lastVisit(boardId, now));
    const snapshot = yield* Effect.tryPromise({
      try: () => readBriefingSnapshot(store, boardId, now, from),
      catch: failed,
    });
    if (snapshot === null)
      return yield* new BoardReadError({ reason: "not-found", detail: "No such board." });
    // One automatic run per visit, failed or not; Refresh tries again by hand.
    const kept = visit === null ? previous : { ...previous, visit };
    const next: StoredBriefing =
      visit !== null && snapshot.changes === 0
        ? kept
        : yield* generate(snapshot.text, snapshot.refs).pipe(
            Effect.map((written) => ({
              ...kept,
              ...written,
              at: now,
              since: snapshot.since,
              failed: null,
            })),
            Effect.catch((cause) =>
              Effect.succeed({ ...kept, failed: { at: now, detail: detailOf(cause) } }),
            ),
          );
    yield* Effect.tryPromise({ try: () => saveBriefing(store, boardId, next), catch: failed });
    return next;
  });

  /** The board's run in progress, or a new one started in the background. */
  const start = (boardId: string, visit: number | null, since: number | null) =>
    Effect.suspend(() => {
      const held = runs.get(boardId);
      if (held) return Effect.succeed(held);
      const done = Deferred.makeUnsafe<StoredBriefing, BoardReadError>();
      runs.set(boardId, done);
      // Out of the map before waiters wake, so the answer they read says it is no longer running.
      return write(boardId, visit, since).pipe(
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
      recap: briefing.recap,
      since: briefing.since,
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
    if (input.seen && daily && !runs.has(input.boardId)) {
      const now = yield* Clock.currentTimeMillis;
      const left = yield* lastVisit(input.boardId, now);
      // Written after that visit ended, by hand or by a run: it already covers this one.
      const covered = briefing.at !== null && briefing.at > (left ?? 0);
      if (!covered && briefing.visit !== (left ?? 0) && now - (left ?? 0) >= AWAY_MS)
        yield* start(input.boardId, left ?? 0, null);
    }
    return yield* row(input.boardId, briefing, daily);
  });

  const refresh = Effect.fn("BoardBriefing.refresh")(function* (input: BoardBriefingInput) {
    const run = yield* start(input.boardId, null, input.since ?? null);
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
