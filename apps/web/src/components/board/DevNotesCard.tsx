import { useAtomValue } from "@effect/atom-react";
import type { BoardView, DevNoteSummary, EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { LockIcon, PinIcon, PlusIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { boardEnvironment } from "~/state/board";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";

import type { BoardIndex } from "./board.logic";
import { Card, Muted } from "./BoardCard";
import { DevNotePreview } from "./DevNoteEditor";
import { NEW_NOTE } from "./DevNotesDialog";
import { notesCardOf } from "./devNotes.logic";
import type { MessageResolver } from "~/i18n/messages";

const when = (ms: number, m: MessageResolver) =>
  formatRelativeTimeLabel(new Date(ms).toISOString(), m);

/**
 * Project Board fork: Dev Notes on the Catch up view (`featureId` null) and "Your notes" on a feature
 * page. The note pinned here is shown in full; ticking one of its boxes edits the note.
 */
export function DevNotesCard(props: {
  readonly environmentId: EnvironmentId;
  readonly board: BoardView;
  readonly index: BoardIndex;
  readonly featureId: string | null;
  /** Shows nothing until a note is pinned here. */
  readonly onlyPinned?: boolean;
  /** Opens the notebook: on a note's id, or `new`. */
  readonly onOpen: (value: string) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const canWrite = useAtomValue(boardEnvironment.saveDevNote.permissionAtom(props.environmentId));
  const query = useEnvironmentQuery(
    canWrite ? boardEnvironment.devNotes({ environmentId: props.environmentId, input: {} }) : null,
  );
  const pin = useAtomCommand(boardEnvironment.pinDevNote, { reportFailure: false });
  if (!canWrite || query.data === null) return null;
  const { pinned, rest } = notesCardOf(props.index, props.board.id, query.data, props.featureId);
  if (props.onlyPinned === true && pinned === null) return null;
  const unpin = async () => {
    const result = await pin({
      environmentId: props.environmentId,
      input: { boardId: props.board.id, featureId: props.featureId, noteId: null },
    });
    if (result._tag === "Failure")
      toastManager.add({
        type: "error",
        title: gt`Could not unpin the note`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    query.refresh();
  };
  const linkOf = (note: DevNoteSummary) => {
    const task =
      note.link !== null && note.link.boardId === props.board.id
        ? props.index.byId.get(note.link.taskId)
        : undefined;
    return task === undefined ? gt`No task` : gt`Linked to ${{ title: task.title }}`;
  };
  const empty =
    rest.length > 0
      ? gt`Pin a note in the notebook and it is shown here in full.`
      : props.featureId === null
        ? gt`No notes yet.`
        : gt`No note is linked to this feature yet.`;
  return (
    <Card
      title={props.featureId === null ? gt`Dev Notes` : gt`Your notes`}
      actions={
        <span className="flex items-center gap-1.5 font-normal normal-case tracking-normal">
          <Badge variant="outline">
            <LockIcon />
            {gt`Private`}
          </Badge>
          <Button size="xs" variant="outline" onClick={() => props.onOpen(NEW_NOTE)}>
            <PlusIcon />
            {gt`New note`}
          </Button>
        </span>
      }
    >
      {pinned !== null ? (
        <div className="grid gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <PinIcon
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-label={gt`Pinned here`}
            />
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left font-medium text-sm hover:underline"
              onClick={() => props.onOpen(pinned.id)}
            >
              {pinned.title || gt`Untitled note`}
            </button>
            <Button size="xs" variant="ghost" onClick={() => void unpin()}>
              {gt`Unpin`}
            </Button>
          </div>
          <PinnedBody environmentId={props.environmentId} note={pinned} onSaved={query.refresh} />
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
              {pinned.link !== null ? `${linkOf(pinned)} · ` : ""}
              {gt`edited ${{ time: when(pinned.updatedAt, m) }}`}
            </span>
            <Button size="xs" variant="outline" onClick={() => props.onOpen(pinned.id)}>
              {gt`Open note`}
            </Button>
          </div>
        </div>
      ) : (
        <Muted>{empty}</Muted>
      )}
      {rest.length > 0 ? (
        <ul className="grid gap-1 border-t pt-2">
          {rest.map((note) => (
            <li key={note.id} className="grid min-w-0">
              <button
                type="button"
                className="truncate text-left text-sm hover:underline"
                onClick={() => props.onOpen(note.id)}
              >
                {note.title || gt`Untitled note`}
              </button>
              <span className="truncate text-muted-foreground text-xs">
                {linkOf(note)} · {gt`edited ${{ time: when(note.updatedAt, m) }}`}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-muted-foreground text-xs">
        {gt`Only you see this. It is never sent to a thread, Tack or search unless you attach it.`}
      </p>
    </Card>
  );
}

function PinnedBody(props: {
  readonly environmentId: EnvironmentId;
  readonly note: DevNoteSummary;
  readonly onSaved: () => void;
}) {
  const body = useEnvironmentQuery(
    boardEnvironment.devNote({
      environmentId: props.environmentId,
      input: { id: props.note.id, version: props.note.updatedAt },
    }),
  );
  const save = useAtomCommand(boardEnvironment.saveDevNote, { reportFailure: false });
  if (body.data === null) return null;
  const note = body.data;
  return (
    <div className="max-h-96 overflow-y-auto rounded-md border bg-background/50 px-3 py-2">
      <DevNotePreview
        html={note.body}
        onChange={(html) =>
          void save({
            environmentId: props.environmentId,
            input: { id: note.id, title: note.title, body: html, link: note.link },
          }).then(props.onSaved)
        }
      />
    </div>
  );
}
