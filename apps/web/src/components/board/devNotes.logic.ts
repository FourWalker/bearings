import type { BoardTask, BoardView, DevNotePin, DevNoteSummary } from "@t3tools/contracts";

import { ancestorsOf, type BoardIndex } from "./board.logic";

/** A note's title is its first line, as the notebook lists it. */
export function noteTitleOf(text: string): string {
  const first = text.split("\n").find((line) => line.trim() !== "") ?? "";
  return first.trim().slice(0, 200);
}

/** The feature a note's task sits under on this board, or null when it is elsewhere or unlinked. */
export function noteFeatureOf(
  index: BoardIndex,
  boardId: string,
  note: Pick<DevNoteSummary, "link">,
): BoardTask | null {
  if (note.link === null || note.link.boardId !== boardId) return null;
  const task = index.byId.get(note.link.taskId);
  if (task === undefined) return null;
  return task.level === 1 ? task : (ancestorsOf(index, task)[0] ?? null);
}

/** The note pinned at one place; a pin to a note no longer in the list shows nothing. */
export function pinnedNoteId(
  pins: ReadonlyArray<DevNotePin>,
  boardId: string,
  featureId: string | null,
): string | null {
  return pins.find((pin) => pin.boardId === boardId && pin.featureId === featureId)?.noteId ?? null;
}

/**
 * What a notes card lists: on the Dashboard every note, on a feature page the notes linked under
 * that feature. The pinned note shows in full, the rest as a list.
 */
export function notesCardOf(
  index: BoardIndex,
  boardId: string,
  list: { readonly notes: ReadonlyArray<DevNoteSummary>; readonly pins: ReadonlyArray<DevNotePin> },
  featureId: string | null,
) {
  const notes =
    featureId === null
      ? list.notes
      : list.notes.filter((note) => noteFeatureOf(index, boardId, note)?.id === featureId);
  const pinId = pinnedNoteId(list.pins, boardId, featureId);
  const pinned = notes.find((note) => note.id === pinId) ?? null;
  return { pinned, rest: notes.filter((note) => note !== pinned) };
}

/**
 * The text an attach sends to a thread. The fixed first line says where it came from, and keeps a
 * note that opens with "ok" or "yes" from reading as the person agreeing to a waiting board write.
 */
export function attachedNoteText(text: string): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- a fixed marker for the agent; board-core's yes check must never see a note's own first word
  return `From my Dev Notes:\n\n${text.trim()}`;
}

export interface NoteThreadChoice {
  readonly threadId: string;
  readonly label: string;
}

/**
 * Threads a note can be attached to: those on its task and the tasks under it first, then the
 * board's other threads, each newest first.
 */
export function noteThreadChoices(
  board: Pick<BoardView, "tasks">,
  near: ReadonlySet<string> | null,
): ReadonlyArray<NoteThreadChoice> {
  const rows = board.tasks.flatMap((task) =>
    task.chats.flatMap((chat) =>
      chat.threadId === null
        ? []
        : [
            {
              threadId: chat.threadId,
              label: `${chat.title || chat.threadId} · ${task.title}`,
              near: near?.has(task.id) === true,
              at: chat.updatedAt,
            },
          ],
    ),
  );
  const seen = new Set<string>();
  return rows
    .toSorted((a, b) => Number(b.near) - Number(a.near) || b.at - a.at)
    .filter((row) => !seen.has(row.threadId) && seen.add(row.threadId))
    .map(({ threadId, label }) => ({ threadId, label }));
}

/** A Knowledge entry drafted from note text: its first line as the title, the fact on one line. */
export function knowledgeEntryOf(text: string): { readonly title: string; readonly note: string } {
  const title = noteTitleOf(text).slice(0, 80);
  const rest = text.trim().split("\n").slice(1).join(" ").replace(/\s+/g, " ").trim();
  return { title, note: (rest || title).slice(0, 200) };
}
