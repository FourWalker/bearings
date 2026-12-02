import * as Schema from "effect/Schema";

/** Project Board fork: a board's Tack briefing, read and refreshed apart from the Dashboard. */
export const BoardBriefingInput = Schema.Struct({ boardId: Schema.String });
export type BoardBriefingInput = typeof BoardBriefingInput.Type;

export const BoardBriefing = Schema.Struct({
  /** The last briefing written, and when and by which model; null before the first. */
  text: Schema.NullOr(Schema.String),
  at: Schema.NullOr(Schema.Number),
  model: Schema.NullOr(Schema.Struct({ instanceId: Schema.String, model: Schema.String })),
  /** The last run that failed since `at`; the text and time stay as they were. */
  failed: Schema.NullOr(Schema.Struct({ at: Schema.Number, detail: Schema.String })),
});
export type BoardBriefing = typeof BoardBriefing.Type;
