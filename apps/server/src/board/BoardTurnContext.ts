/**
 * The Project Board's context for a thread's next turn, whatever its provider: board placement,
 * the linked task's state, and the rules (Board Mode, the board's project rules). Sent inline
 * ahead of the user's words: whole to a thread that has nothing yet, then only what changed.
 *
 * @module board/BoardTurnContext
 */
import type { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BoardChats from "./BoardChats.ts";

export interface BoardTurnContextText {
  /** The block to put ahead of the user's message; "" when there is nothing new to send. */
  readonly text: string;
  /** Records the text as seen by the thread. Call once the provider accepted the turn. */
  readonly sent: Effect.Effect<void>;
}

export class BoardTurnContext extends Context.Service<
  BoardTurnContext,
  {
    /** `fresh`: the provider's native thread has no turns yet, so it has seen nothing. */
    readonly forTurn: (input: {
      readonly threadId: ThreadId;
      readonly fresh: boolean;
    }) => Effect.Effect<BoardTurnContextText>;
    /** The thread lost its context (compaction): send the board context again next turn. */
    readonly forget: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/board/BoardTurnContext") {}

export const NONE: BoardTurnContextText = { text: "", sent: Effect.void };

const wrap = (context: string): string => `<project_board>\n${context}\n</project_board>`;

export const make = Effect.fn("BoardTurnContext.make")(function* () {
  const chats = yield* BoardChats.BoardChats;

  const forTurn = Effect.fn("BoardTurnContext.forTurn")(
    function* (input: { readonly threadId: ThreadId; readonly fresh: boolean }) {
      const chat = yield* chats.forThread(input.threadId);
      const told = yield* Effect.promise(() => chat.turnContext(input.fresh));
      if (told.text === "") return NONE;
      return { text: wrap(told.text), sent: Effect.sync(told.sent) } satisfies BoardTurnContextText;
    },
    // The board must never stop a turn: on any failure the turn goes ahead without it.
    (effect, input) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Project Board context unavailable for this turn", {
            threadId: input.threadId,
            cause,
          }).pipe(Effect.as(NONE)),
        ),
      ),
  );

  const forget = Effect.fn("BoardTurnContext.forget")(function* (threadId: ThreadId) {
    yield* chats.forThread(threadId).pipe(
      Effect.map((chat) => chat.forgetSeen()),
      Effect.ignoreCause,
    );
  });

  return BoardTurnContext.of({ forTurn, forget });
});

export const layer = Layer.effect(BoardTurnContext, make()).pipe(Layer.provide(BoardChats.layer));
