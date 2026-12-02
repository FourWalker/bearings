import * as Schema from "effect/Schema";

/**
 * Project Board fork: Dev Notes, the developer's private notebook across boards. It is kept on the
 * server outside every board's folder and has no board tool, so no thread, search, handoff or
 * briefing reads it; a note reaches a thread only when the person attaches its text.
 */

/** Sizes a notebook of one person's working notes never reaches; they bound each save. */
export const DEV_NOTE_TITLE_MAX = 200;
export const DEV_NOTE_BODY_MAX = 400_000;

const NoteId = Schema.String.check(Schema.isMaxLength(80));

/** The task a note is about; it never puts the note on the task. */
export const DevNoteLink = Schema.Struct({ boardId: Schema.String, taskId: Schema.String });
export type DevNoteLink = typeof DevNoteLink.Type;

export const DevNoteSummary = Schema.Struct({
  id: NoteId,
  title: Schema.String,
  link: Schema.NullOr(DevNoteLink),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
});
export type DevNoteSummary = typeof DevNoteSummary.Type;

/** `body` is the editor's HTML; clients load it through the editor's schema, never as raw HTML. */
export const DevNote = Schema.Struct({
  ...DevNoteSummary.fields,
  body: Schema.String,
});
export type DevNote = typeof DevNote.Type;

/** A note shown in full on a board's Dashboard (`featureId` null) or on one feature's page. */
export const DevNotePin = Schema.Struct({
  boardId: Schema.String,
  featureId: Schema.NullOr(Schema.String),
  noteId: NoteId,
});
export type DevNotePin = typeof DevNotePin.Type;

/** Titles and links only, newest first: bodies are read one note at a time. */
export const DevNotesList = Schema.Struct({
  notes: Schema.Array(DevNoteSummary),
  pins: Schema.Array(DevNotePin),
});
export type DevNotesList = typeof DevNotesList.Type;

export const DevNotesListInput = Schema.Struct({});
export type DevNotesListInput = typeof DevNotesListInput.Type;

export const DevNoteInput = Schema.Struct({ id: NoteId });
export type DevNoteInput = typeof DevNoteInput.Type;

/** `version`: the `updatedAt` the client last listed, so a newer save is read afresh, not cached. */
export const DevNoteReadInput = Schema.Struct({ id: NoteId, version: Schema.Number });
export type DevNoteReadInput = typeof DevNoteReadInput.Type;

export const DevNoteCreateInput = Schema.Struct({ link: Schema.NullOr(DevNoteLink) });
export type DevNoteCreateInput = typeof DevNoteCreateInput.Type;

export const DevNoteSaveInput = Schema.Struct({
  id: NoteId,
  title: Schema.String.check(Schema.isMaxLength(DEV_NOTE_TITLE_MAX)),
  body: Schema.String.check(Schema.isMaxLength(DEV_NOTE_BODY_MAX)),
  link: Schema.NullOr(DevNoteLink),
});
export type DevNoteSaveInput = typeof DevNoteSaveInput.Type;

/** Shows `noteId` at one place, replacing the note there; null clears the place. */
export const DevNotePinInput = Schema.Struct({
  boardId: Schema.String,
  featureId: Schema.NullOr(Schema.String),
  noteId: Schema.NullOr(NoteId),
});
export type DevNotePinInput = typeof DevNotePinInput.Type;

export class DevNotesError extends Schema.TaggedError<DevNotesError>()(
  "DevNotesError",
  {
    reason: Schema.Literals(["not-found", "failed"]),
    detail: Schema.String,
  },
  { httpApiStatus: 500 },
) {
  override get message(): string {
    return this.detail;
  }
}
