import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { BoardView, DevNoteLink, EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { Editor } from "@tiptap/core";
import { useGT } from "gt-react";
import { type RefObject, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { toastManager } from "~/components/ui/toast";
import { newMessageId } from "~/lib/utils";
import { boardEnvironment } from "~/state/board";
import { readThreadShell } from "~/state/entities";
import { formatEnvironmentQueryError } from "~/state/query";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import { type BoardIndex, subtreeOf } from "./board.logic";
import { ChoiceSelect } from "./BoardTaskEditors";
import {
  attachedNoteText,
  knowledgeEntryOf,
  noteThreadChoices,
  type NoteThreadChoice,
} from "./devNotes.logic";

/** The text an action takes: the selection, or the whole note when nothing is selected. */
function sharedText(editor: Editor): string {
  const { from, to, empty } = editor.state.selection;
  return (
    empty ? editor.getText({ blockSeparator: "\n" }) : editor.state.doc.textBetween(from, to, "\n")
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The only ways text leaves Dev Notes: attached to one thread after the person has seen exactly
 * what goes, or copied into Board Knowledge. The note itself stays private either way.
 */
export function DevNoteShare(props: {
  readonly environmentId: EnvironmentId;
  readonly board: BoardView;
  readonly index: BoardIndex;
  readonly link: DevNoteLink | null;
  readonly editor: RefObject<Editor | null>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState<
    | { readonly kind: "attach"; readonly text: string }
    | { readonly kind: "knowledge"; readonly text: string }
    | null
  >(null);
  const start = (kind: "attach" | "knowledge") => {
    const editor = props.editor.current;
    const text = editor === null ? "" : sharedText(editor);
    if (text === "") {
      toastManager.add({ type: "info", title: gt("Write or select some text first.") });
      return;
    }
    setOpen({ kind, text });
  };
  const linked =
    props.link !== null && props.link.boardId === props.board.id
      ? (props.index.byId.get(props.link.taskId) ?? null)
      : null;
  return (
    <div className="grid w-full gap-2">
      {open?.kind === "attach" ? (
        <AttachPanel
          environmentId={props.environmentId}
          choices={noteThreadChoices(
            props.board,
            linked === null ? null : new Set(subtreeOf(props.index, linked).map((t) => t.id)),
          )}
          text={open.text}
          onDone={() => setOpen(null)}
        />
      ) : open?.kind === "knowledge" ? (
        <KnowledgePanel
          environmentId={props.environmentId}
          boardId={props.board.id}
          index={props.index}
          taskId={linked?.id ?? null}
          text={open.text}
          onDone={() => setOpen(null)}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" variant="outline" onClick={() => start("attach")}>
          {gt("Attach note or selection to a thread…")}
        </Button>
        <Button size="xs" variant="outline" onClick={() => start("knowledge")}>
          {gt("Add to Board Knowledge…")}
        </Button>
      </div>
    </div>
  );
}

function AttachPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly choices: ReadonlyArray<NoteThreadChoice>;
  readonly text: string;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [threadId, setThreadId] = useState(props.choices[0]?.threadId ?? "");
  const [sending, setSending] = useState(false);
  const send = async () => {
    const ref = scopeThreadRef(props.environmentId, threadId as ThreadId);
    const shell = readThreadShell(ref);
    if (shell === null) {
      toastManager.add({ type: "error", title: gt("That thread is not loaded yet. Try again.") });
      return;
    }
    setSending(true);
    const result = await startTurn({
      environmentId: props.environmentId,
      input: {
        threadId: ref.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: attachedNoteText(props.text),
          attachments: [],
        },
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        createdAt: new Date().toISOString(),
      },
    });
    setSending(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt("Could not attach it"),
        description: formatEnvironmentQueryError(result.cause),
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Attached to the thread. The rest of your notes stayed private."),
    });
    props.onDone();
  };
  return (
    <div className="grid gap-2 rounded-md border p-2">
      <p className="font-medium text-sm">
        {gt("This text will be sent to the thread. Nothing else from your notes goes with it.")}
      </p>
      <blockquote className="max-h-40 overflow-y-auto whitespace-pre-wrap border-l-2 pl-2 text-muted-foreground text-sm">
        {props.text}
      </blockquote>
      {props.choices.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          {gt("No thread on this board to attach to.")}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <ChoiceSelect
            label={gt("Thread")}
            width="full"
            value={threadId}
            choices={props.choices.map((choice) => [choice.threadId, choice.label] as const)}
            onChange={setThreadId}
          />
          <Button size="xs" disabled={sending || threadId === ""} onClick={() => void send()}>
            {gt("Attach to thread")}
          </Button>
          <Button size="xs" variant="ghost" onClick={props.onDone}>
            {gt("Cancel")}
          </Button>
        </div>
      )}
      {props.choices.length === 0 ? (
        <Button size="xs" variant="ghost" className="justify-self-start" onClick={props.onDone}>
          {gt("Cancel")}
        </Button>
      ) : null}
    </div>
  );
}

function KnowledgePanel(props: {
  readonly environmentId: EnvironmentId;
  readonly boardId: string;
  readonly index: BoardIndex;
  readonly taskId: string | null;
  readonly text: string;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const editTask = useAtomCommand(boardEnvironment.editTask, { reportFailure: false });
  const canEdit = useAtomValue(boardEnvironment.editTask.permissionAtom(props.environmentId));
  const draft = knowledgeEntryOf(props.text);
  const [title, setTitle] = useState(draft.title);
  const [note, setNote] = useState(draft.note);
  const [taskId, setTaskId] = useState(props.taskId ?? "");
  const [saving, setSaving] = useState(false);
  const task = taskId === "" ? null : (props.index.byId.get(taskId) ?? null);
  const save = async () => {
    if (task === null) return;
    setSaving(true);
    const result = await editTask({
      environmentId: props.environmentId,
      input: {
        boardId: props.boardId,
        taskId: task.id,
        edit: { op: "addDoc", kind: "Knowledge", title, ref: "", note },
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt("Not added to Board Knowledge"),
        description: formatEnvironmentQueryError(result.cause),
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt("Added to the Knowledge of {task}. The note itself stays private.", {
        task: task.title,
      }),
    });
    props.onDone();
  };
  return (
    <div className="grid gap-2 rounded-md border p-2">
      <p className="font-medium text-sm">
        {gt(
          "Copies this into Board Knowledge as a new entry, which threads under the task start with. The note itself stays private.",
        )}
      </p>
      <Input
        size="sm"
        aria-label={gt("Title")}
        placeholder={gt("Title")}
        value={title}
        onChange={(event) => setTitle(event.currentTarget.value)}
      />
      <Input
        size="sm"
        aria-label={gt("The fact, on one line")}
        placeholder={gt("The fact, on one line")}
        value={note}
        onChange={(event) => setNote(event.currentTarget.value)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <ChoiceSelect
          label={gt("Task")}
          width="full"
          value={taskId}
          choices={[
            ["", gt("Choose the task it belongs to")],
            ...props.index.tasks.map((t) => [t.id, t.title] as const),
          ]}
          onChange={setTaskId}
        />
        <Button
          size="xs"
          disabled={!canEdit || saving || task === null || note.trim() === ""}
          onClick={() => void save()}
        >
          {gt("Add to Knowledge")}
        </Button>
        <Button size="xs" variant="ghost" onClick={props.onDone}>
          {gt("Cancel")}
        </Button>
      </div>
    </div>
  );
}
