import * as Schema from "effect/Schema";

/** Project Board fork: a board's Tack briefing, read and refreshed apart from the Dashboard. */
export const BoardBriefingInput = Schema.Struct({ boardId: Schema.String });
export type BoardBriefingInput = typeof BoardBriefingInput.Type;

/** `seen`: the Dashboard is in view, so the board's first open of the day starts the daily run. */
export const BoardBriefingReadInput = Schema.Struct({
  boardId: Schema.String,
  seen: Schema.Boolean,
});
export type BoardBriefingReadInput = typeof BoardBriefingReadInput.Type;

export const BoardBriefing = Schema.Struct({
  /** The last briefing written, and when and by which model; null before the first. */
  text: Schema.NullOr(Schema.String),
  at: Schema.NullOr(Schema.Number),
  model: Schema.NullOr(Schema.Struct({ instanceId: Schema.String, model: Schema.String })),
  /** The last run that failed since `at`; the text and time stay as they were. */
  failed: Schema.NullOr(Schema.Struct({ at: Schema.Number, detail: Schema.String })),
  /** Changes on the board since `at` that are still true. */
  changes: Schema.Number,
  /** A run is writing a new briefing now. */
  running: Schema.Boolean,
  /** The day's first open writes one; false when only Refresh does. Absent from older servers. */
  daily: Schema.optional(Schema.Boolean),
});
export type BoardBriefing = typeof BoardBriefing.Type;
