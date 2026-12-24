import * as Schema from "effect/Schema";

/**
 * Project Board fork: a board's catch-up (Tack's briefing), read and refreshed apart from the
 * Dashboard. `since`: the time to catch up from; left out, the person's last visit.
 */
export const BoardBriefingInput = Schema.Struct({
  boardId: Schema.String,
  since: Schema.optional(Schema.Number),
});
export type BoardBriefingInput = typeof BoardBriefingInput.Type;

/** `seen`: the person is at the screen, so coming back after a while starts a new catch-up. */
export const BoardBriefingReadInput = Schema.Struct({
  boardId: Schema.String,
  seen: Schema.Boolean,
});
export type BoardBriefingReadInput = typeof BoardBriefingReadInput.Type;

/** One thing the catch-up says, and the task it opens when it is about one. */
const BoardBriefingPoint = Schema.Struct({
  taskId: Schema.NullOr(Schema.String),
  text: Schema.String,
});

export const BoardBriefing = Schema.Struct({
  /** The last one written, as plain text, and when and by which model; null before the first. */
  text: Schema.NullOr(Schema.String),
  at: Schema.NullOr(Schema.Number),
  model: Schema.NullOr(Schema.Struct({ instanceId: Schema.String, model: Schema.String })),
  /** The same in parts: the gist, what happened, and where to start. Absent from older servers. */
  recap: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        headline: Schema.String,
        points: Schema.Array(BoardBriefingPoint),
        start: Schema.NullOr(BoardBriefingPoint),
      }),
    ),
  ),
  /** The time it catches up from. Absent from older servers. */
  since: Schema.optional(Schema.NullOr(Schema.Number)),
  /** The last run that failed since `at`; the text and time stay as they were. */
  failed: Schema.NullOr(Schema.Struct({ at: Schema.Number, detail: Schema.String })),
  /** Changes on the board since `at` that are still true. */
  changes: Schema.Number,
  /** A run is writing a new one now. */
  running: Schema.Boolean,
  /** Coming back writes one; false when only Refresh does. Absent from older servers. */
  daily: Schema.optional(Schema.Boolean),
});
export type BoardBriefing = typeof BoardBriefing.Type;
