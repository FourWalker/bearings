import { useAtomValue } from "@effect/atom-react";
import type {
  BoardTask,
  BoardView,
  DevNoteLink,
  DevNoteSummary,
  EnvironmentId,
} from "@t3tools/contracts";
import type { Editor } from "@tiptap/core";
import { useGT, useMessages } from "gt-react";
import { ChevronLeftIcon, LockIcon, PinIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Skeleton } from "~/components/ui/skeleton";
import { toastManager } from "~/components/ui/toast";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { boardEnvironment } from "~/state/board";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";

import type { BoardIndex } from "./board.logic";
import { ChoiceSelect } from "./BoardTaskEditors";
import { DevNoteEditor } from "./DevNoteEditor";
import { noteFeatureOf, noteTitleOf, pinnedNoteId } from "./devNotes.logic";
import { DevNoteShare } from "./DevNoteShare";
import type { MessageResolver } from "~/i18n/messages";

const when = (ms: number, m: MessageResolver) =>
  formatRelativeTimeLabel(new Date(ms).toISOString(), m);
/** The notebook's `notes` search value that starts a new note as it opens. */
export const NEW_NOTE = "new";
/** The notebook is open on its list, with no note chosen. */
export const NOTEBOOK = "list";
const NO_TASK = "\u0000none";

interface HeldText {
  readonly title: string;
  readonly body: string;
}

/**
 * Project Board fork: Dev Notes, the person's private notebook across boards. Open while the
 * board's `notes` search value is set: a note id, `list` or `new`.
 */
export function DevNotesDialog(props: {
  readonly environmentId: EnvironmentId;
  /** Null on the board picker: the notebook opens, linking, pins and sharing wait for a board. */
  readonly board: BoardView | null;
  readonly index: BoardIndex | null;
  readonly value: string | undefined;
  /** `replace`: the new value takes the place of the current history entry. */
  readonly onValue: (next: string | undefined, replace?: boolean) => void;
  readonly onOpenTask: (task: BoardTask) => void;
}) {
  const gt = useGT();
  const open = props.value !== undefined;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) props.onValue(undefined);
      }}
    >
      <DialogPopup
        showCloseButton={false}
        className="h-[85dvh] w-[min(96vw,60rem)] max-w-[98vw] overflow-hidden max-md:h-dvh max-md:max-h-dvh max-md:w-screen max-md:max-w-none! sm:max-w-[98vw]"
      >
        <DialogTitle className="sr-only">{gt`Dev Notes`}</DialogTitle>
        {open ? <Notebook {...props} value={props.value ?? NOTEBOOK} /> : null}
      </DialogPopup>
    </Dialog>
  );
}

function Notebook(props: {
  readonly environmentId: EnvironmentId;
  /** Null on the board picker: the notebook opens, linking, pins and sharing wait for a board. */
  readonly board: BoardView | null;
  readonly index: BoardIndex | null;
  readonly value: string;
  readonly onValue: (next: string | undefined, replace?: boolean) => void;
  readonly onOpenTask: (task: BoardTask) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const phone = useMediaQuery("max-md");
  const query = useEnvironmentQuery(
    boardEnvironment.devNotes({ environmentId: props.environmentId, input: {} }),
  );
  const create = useAtomCommand(boardEnvironment.createDevNote, { reportFailure: false });
  const canWrite = useAtomValue(boardEnvironment.saveDevNote.permissionAtom(props.environmentId));
  const notes = query.data?.notes ?? [];
  const pins = query.data?.pins ?? [];
  const chosen = notes.find((note) => note.id === props.value) ?? null;
  const selected = chosen ?? (phone || props.value === NEW_NOTE ? null : (notes[0] ?? null));
  // What each note's editor last held, so a note reopened before its save lands keeps the text.
  const [held] = useState(() => new Map<string, HeldText>());

  const startNote = async () => {
    const result = await create({ environmentId: props.environmentId, input: { link: null } });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not start a note`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
      props.onValue(NOTEBOOK, true);
      return;
    }
    query.refresh();
    // In place of `new`, so going back never makes another note.
    props.onValue(result.value.id, true);
  };
  const startNew = useEffectEvent(() => void startNote());
  const starting = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- "New note" from the palette or a card arrives as the URL value; the note is made on the server once
  useEffect(() => {
    if (props.value !== NEW_NOTE) {
      starting.current = false;
      return;
    }
    if (starting.current || !canWrite) return;
    starting.current = true;
    startNew();
  }, [props.value, canWrite]);

  const showList = !phone || selected === null;
  const showNote = selected !== null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="grid gap-1 border-b px-4 py-3">
        <div className="flex items-center gap-2">
          {phone && showNote ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`All notes`}
              onClick={() => props.onValue(NOTEBOOK)}
            >
              <ChevronLeftIcon />
            </Button>
          ) : null}
          <h2 className="min-w-0 flex-1 font-semibold text-base">{gt`Dev Notes`}</h2>
          <Badge variant="outline">
            <LockIcon />
            {gt`Private to you`}
          </Badge>
          {canWrite ? (
            <Button size="xs" variant="outline" onClick={() => void startNote()}>
              <PlusIcon />
              {gt`New note`}
            </Button>
          ) : null}
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Close`}
            onClick={() => props.onValue(undefined)}
          >
            <XIcon />
          </Button>
        </div>
        <DialogDescription>
          {gt`Yours alone, across every board. Notes stay out of thread context, agent search, handoffs, the Tack briefing and any future team sync.`}
        </DialogDescription>
      </header>
      {query.data === null ? (
        query.error !== null ? (
          <p className="p-4 text-destructive text-sm">{query.error}</p>
        ) : (
          <div className="p-4">
            <Skeleton className="h-40" />
          </div>
        )
      ) : (
        <div className="flex min-h-0 flex-1">
          {showList ? (
            <nav
              aria-label={gt`Notes`}
              className={cn(
                "grid min-h-0 content-start gap-0.5 overflow-y-auto p-2",
                phone ? "flex-1" : "w-64 shrink-0 border-r",
              )}
            >
              {notes.length === 0 ? (
                <p className="p-2 text-muted-foreground text-sm">{gt`No notes yet.`}</p>
              ) : (
                notes.map((note) => (
                  <NoteRow
                    key={note.id}
                    note={note}
                    current={note.id === selected?.id}
                    pinned={pins.some((pin) => pin.noteId === note.id)}
                    linkLabel={linkLabel(gt, props.board, note.link)}
                    onSelect={() => props.onValue(note.id)}
                  />
                ))
              )}
            </nav>
          ) : null}
          {showNote ? (
            <NotePane
              key={selected.id}
              environmentId={props.environmentId}
              board={props.board}
              index={props.index}
              note={selected}
              pins={pins}
              canWrite={canWrite}
              held={held}
              onSaved={query.refresh}
              onDeleted={() => {
                query.refresh();
                props.onValue(NOTEBOOK);
              }}
              onOpenTask={props.onOpenTask}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}

function linkLabel(
  gt: ReturnType<typeof useGT>,
  board: BoardView | null,
  link: DevNoteLink | null,
): string {
  if (link === null) return gt`No task`;
  if (board === null) return gt`Linked to a task`;
  if (link.boardId !== board.id) return gt`Linked to a task on another board`;
  const task = board.tasks.find((candidate) => candidate.id === link.taskId);
  return task === undefined
    ? gt`Linked to a task no longer on the board`
    : gt`Linked to ${{ title: task.title }}`;
}

function NoteRow(props: {
  readonly note: DevNoteSummary;
  readonly current: boolean;
  readonly pinned: boolean;
  readonly linkLabel: string;
  readonly onSelect: () => void;
}) {
  const m = useMessages();
  const gt = useGT();
  return (
    <button
      type="button"
      aria-current={props.current}
      onClick={props.onSelect}
      className={cn(
        "grid gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-accent",
        props.current && "bg-accent",
      )}
    >
      <span className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 flex-1 truncate font-medium text-sm">
          {props.note.title || gt`Untitled note`}
        </span>
        {props.pinned ? (
          <PinIcon className="size-3 shrink-0 text-muted-foreground" aria-label={gt`Pinned`} />
        ) : null}
      </span>
      <span className="truncate text-muted-foreground text-xs">
        {props.linkLabel} · {when(props.note.updatedAt, m)}
      </span>
    </button>
  );
}

/** Tasks in board order, indented by level, for the link picker. */
function taskChoices(index: BoardIndex): ReadonlyArray<readonly [string, string]> {
  const out: Array<readonly [string, string]> = [];
  const walk = (task: BoardTask, depth: number) => {
    out.push([task.id, `${" ".repeat(depth)}${task.title}`]);
    for (const kid of index.kidsOf(task.id)) walk(kid, depth + 1);
  };
  for (const task of index.tasks) if (task.parentId === null) walk(task, 0);
  return out;
}

function NotePane(props: {
  readonly environmentId: EnvironmentId;
  /** Null on the board picker: the notebook opens, linking, pins and sharing wait for a board. */
  readonly board: BoardView | null;
  readonly index: BoardIndex | null;
  readonly note: DevNoteSummary;
  readonly pins: ReadonlyArray<{ boardId: string; featureId: string | null; noteId: string }>;
  readonly canWrite: boolean;
  readonly held: Map<string, HeldText>;
  readonly onSaved: () => void;
  readonly onDeleted: () => void;
  readonly onOpenTask: (task: BoardTask) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  // Read once, at the version listed when the note opened; the editor owns the text after that.
  const [version] = useState(props.note.updatedAt);
  const body = useEnvironmentQuery(
    boardEnvironment.devNote({
      environmentId: props.environmentId,
      input: { id: props.note.id, version },
    }),
  );
  const save = useAtomCommand(boardEnvironment.saveDevNote, { reportFailure: false });
  const remove = useAtomCommand(boardEnvironment.deleteDevNote, { reportFailure: false });
  const pin = useAtomCommand(boardEnvironment.pinDevNote, { reportFailure: false });
  const [link, setLink] = useState(props.note.link);
  const [status, setStatus] = useState<"saved" | "saving" | "failed">("saved");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editorRef = useRef<Editor | null>(null);
  // What the editor last held, kept apart from it so a save on close never reads a torn-down editor.
  const [heldAtOpen] = useState(() => props.held.get(props.note.id) ?? null);
  const latest = useRef<HeldText | null>(heldAtOpen);
  const initialHtml = heldAtOpen?.body ?? body.data?.body ?? null;
  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const linkRef = useRef(link);

  const flush = async () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const text = latest.current;
    if (!pending.current || text === null || !props.canWrite) return;
    pending.current = false;
    setStatus("saving");
    const result = await save({
      environmentId: props.environmentId,
      input: { id: props.note.id, ...text, link: linkRef.current },
    });
    setStatus(result._tag === "Success" ? "saved" : "failed");
    props.onSaved();
  };
  const hold = (editor: Editor) => {
    latest.current = {
      title: noteTitleOf(editor.getText({ blockSeparator: "\n" })),
      body: editor.getHTML(),
    };
  };
  const changed = (editor: Editor) => {
    hold(editor);
    pending.current = true;
    setStatus("saving");
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 700);
  };
  const flushOnLeave = useEffectEvent(() => void flush());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closing or switching notes saves what was typed since the last save
  useEffect(() => () => flushOnLeave(), []);

  const place =
    props.board !== null && props.index !== null
      ? { board: props.board, index: props.index }
      : null;
  const chooseLink = (taskId: string) => {
    if (place === null) return;
    const next = taskId === NO_TASK ? null : { boardId: place.board.id, taskId };
    setLink(next);
    linkRef.current = next;
    pending.current = true;
    void flush();
  };
  const feature = place === null ? null : noteFeatureOf(place.index, place.board.id, { link });
  const pinnedHere = (featureId: string | null) =>
    place !== null && pinnedNoteId(props.pins, place.board.id, featureId) === props.note.id;
  const togglePin = async (featureId: string | null, title: string) => {
    if (place === null) return;
    const on = !pinnedHere(featureId);
    const result = await pin({
      environmentId: props.environmentId,
      input: { boardId: place.board.id, featureId, noteId: on ? props.note.id : null },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not pin the note`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: on
        ? featureId === null
          ? gt`Pinned. The Dashboard now shows this note in Dev Notes.`
          : gt`Pinned. ${{ feature: title }} now shows this note in Your notes.`
        : featureId === null
          ? gt`Unpinned from the Dashboard`
          : gt`Unpinned from ${{ feature: title }}`,
    });
    props.onSaved();
  };
  const deleteNote = async () => {
    if (timer.current !== null) clearTimeout(timer.current);
    pending.current = false;
    latest.current = null;
    const result = await remove({
      environmentId: props.environmentId,
      input: { id: props.note.id },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not delete the note`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
      return;
    }
    props.onDeleted();
  };

  const linkedTask =
    place !== null && link !== null && link.boardId === place.board.id
      ? (place.index.byId.get(link.taskId) ?? null)
      : null;
  return (
    <section aria-label={gt`Note`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground text-xs">
          {linkedTask !== null ? (
            <>
              <span>{gt`Linked to`}</span>
              <button
                type="button"
                className="truncate text-foreground underline-offset-2 hover:underline"
                onClick={() => props.onOpenTask(linkedTask)}
              >
                {linkedTask.title}
              </button>
            </>
          ) : link !== null ? (
            <span>{linkLabel(gt, props.board, link)}</span>
          ) : null}
        </div>
        {props.canWrite && place !== null ? (
          <ChoiceSelect
            label={gt`Link to a task`}
            width="md"
            value={link !== null && link.boardId === place.board.id ? link.taskId : NO_TASK}
            choices={[[NO_TASK, gt`Link to a task`], ...taskChoices(place.index)]}
            onChange={chooseLink}
          />
        ) : null}
        {props.canWrite && place !== null ? (
          <Button
            size="xs"
            variant="outline"
            aria-pressed={pinnedHere(null)}
            onClick={() => void togglePin(null, "")}
          >
            <PinIcon />
            {pinnedHere(null) ? gt`Pinned to Dashboard` : gt`Pin to Dashboard`}
          </Button>
        ) : null}
        {props.canWrite && feature !== null ? (
          <Button
            size="xs"
            variant="outline"
            aria-pressed={pinnedHere(feature.id)}
            onClick={() => void togglePin(feature.id, feature.title)}
          >
            <PinIcon />
            {pinnedHere(feature.id)
              ? gt`Pinned to ${{ feature: feature.title }}`
              : gt`Pin to ${{ feature: feature.title }}`}
          </Button>
        ) : null}
      </div>
      {initialHtml === null ? (
        body.error !== null ? (
          <p className="p-4 text-destructive text-sm">{body.error}</p>
        ) : (
          <div className="p-4">
            <Skeleton className="h-24" />
          </div>
        )
      ) : (
        <DevNoteEditor
          className="min-h-0 flex-1"
          initialHtml={initialHtml}
          onReady={(editor) => {
            editorRef.current = editor;
            hold(editor);
            editor.setEditable(props.canWrite);
          }}
          onChange={changed}
        />
      )}
      <footer className="flex flex-wrap items-center gap-2 border-t px-3 py-2">
        {place !== null ? (
          <DevNoteShare
            environmentId={props.environmentId}
            board={place.board}
            index={place.index}
            link={link}
            editor={editorRef}
          />
        ) : (
          <span className="text-muted-foreground text-xs">
            {gt`Open a board to link, pin or share this note.`}
          </span>
        )}
        <span className="min-w-0 flex-1" />
        {props.canWrite ? (
          confirmDelete ? (
            <span className="flex items-center gap-1.5 text-xs">
              {gt`Delete this note?`}
              <Button size="xs" variant="destructive" onClick={() => void deleteNote()}>
                {gt`Delete`}
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setConfirmDelete(false)}>
                {gt`Cancel`}
              </Button>
            </span>
          ) : (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Delete note`}
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2Icon />
            </Button>
          )
        ) : null}
        <span role="status" className="text-muted-foreground text-xs">
          {status === "saving" ? gt`Saving…` : status === "failed" ? gt`Not saved` : gt`Saved`}
        </span>
      </footer>
    </section>
  );
}
