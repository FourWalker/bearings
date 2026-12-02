/**
 * The Tack briefing: one short paragraph per board, written by a single text generation from a
 * compact snapshot of the board (board-core `briefing.ts`). No thread, no chat text, no notes.
 *
 * @module board/BoardBriefing
 */
import { BoardReadError } from "@t3tools/contracts";
import {
  BoardStore,
  type StoredBriefing,
  readBriefing,
  readBriefingSnapshot,
  saveBriefing,
} from "@t3tools/board-core";
import { defaultBoardHome, nodeIO } from "@t3tools/board-core/node";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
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
    /** The stored briefing, as it is; never starts a run. */
    readonly read: (input: {
      readonly boardId: string;
    }) => Effect.Effect<StoredBriefing, BoardReadError>;
    /**
     * Writes a new briefing now. A failed generation keeps the previous text and time and records
     * the failure beside them, so this fails only when the board can't be read or saved.
     */
    readonly refresh: (input: {
      readonly boardId: string;
    }) => Effect.Effect<StoredBriefing, BoardReadError>;
  }
>()("t3/board/BoardBriefing") {}

const failed = (cause: unknown) =>
  new BoardReadError({
    reason: "failed",
    detail: `The briefing could not be read: ${String(cause)}`,
  });

export const make = Effect.fn("BoardBriefing.make")(function* (store: BoardStore) {
  const textGeneration = yield* TextGeneration.TextGeneration;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;

  const read = Effect.fn("BoardBriefing.read")(function* (input: { readonly boardId: string }) {
    return yield* Effect.tryPromise({
      try: () => readBriefing(store, input.boardId),
      catch: failed,
    });
  });

  const generate = Effect.fn("BoardBriefing.generate")(function* (snapshot: string) {
    const settings = yield* settingsService.getSettings;
    const modelSelection = settings.textGenerationModelSelection;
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

  const refresh = Effect.fn("BoardBriefing.refresh")(function* (input: {
    readonly boardId: string;
  }) {
    const previous = yield* read(input);
    const now = yield* Clock.currentTimeMillis;
    const snapshot = yield* Effect.tryPromise({
      try: () => readBriefingSnapshot(store, input.boardId, now, previous.at),
      catch: failed,
    });
    if (snapshot === null)
      return yield* new BoardReadError({ reason: "not-found", detail: "No such board." });
    const outcome = yield* generate(snapshot.text).pipe(
      Effect.map((written) => ({ ...previous, ...written, at: now, failed: null })),
      Effect.catch((cause) =>
        Effect.succeed({
          ...previous,
          failed: {
            at: now,
            detail:
              typeof cause === "string"
                ? cause
                : "detail" in cause && typeof cause.detail === "string"
                  ? cause.detail
                  : cause.message,
          },
        }),
      ),
    );
    yield* Effect.tryPromise({
      try: () => saveBriefing(store, input.boardId, outcome),
      catch: failed,
    });
    return outcome satisfies StoredBriefing;
  });

  return BoardBriefing.of({ read, refresh });
});

export const layer = Layer.effect(
  BoardBriefing,
  Effect.suspend(() => make(new BoardStore(defaultBoardHome(), nodeIO))),
);
