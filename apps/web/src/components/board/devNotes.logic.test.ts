import type { BoardTask, DevNoteSummary } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { indexBoard } from "./board.logic";
import {
  attachedNoteText,
  knowledgeEntryOf,
  noteFeatureOf,
  notesCardOf,
  noteThreadChoices,
  noteTitleOf,
} from "./devNotes.logic";

const task = (id: string, patch: Partial<BoardTask> = {}): BoardTask => ({
  id,
  title: id,
  description: "",
  status: "active",
  level: 1,
  parentId: null,
  kind: null,
  bug: false,
  mainService: null,
  services: [],
  lastAction: null,
  lastActionAt: 0,
  doneAt: null,
  starredAt: null,
  next: null,
  steps: { done: 0, total: 0 },
  chats: [],
  worked: [],
  items: [],
  decisions: [],
  links: [],
  owner: null,
  createdAt: 0,
  updatedAt: 0,
  ownerRoot: null,
  goal: null,
  evidence: null,
  doneNote: null,
  ...patch,
});
const note = (id: string, link: DevNoteSummary["link"]): DevNoteSummary => ({
  id,
  title: id,
  link,
  createdAt: 0,
  updatedAt: 0,
});

const index = indexBoard([
  task("retry"),
  task("ledger", { level: 2, parentId: "retry" }),
  task("cap", { level: 3, parentId: "ledger" }),
  task("fraud"),
]);

it("titles a note by its first line", () => {
  expect(noteTitleOf("\n  Backoff cap  \nmore")).toBe("Backoff cap");
  expect(noteTitleOf("")).toBe("");
});

it("finds a note's feature on this board only", () => {
  expect(noteFeatureOf(index, "pay", note("a", { boardId: "pay", taskId: "cap" }))?.id).toBe(
    "retry",
  );
  expect(noteFeatureOf(index, "pay", note("b", { boardId: "pay", taskId: "fraud" }))?.id).toBe(
    "fraud",
  );
  expect(noteFeatureOf(index, "pay", note("c", { boardId: "other", taskId: "cap" }))).toBeNull();
  expect(noteFeatureOf(index, "pay", note("d", null))).toBeNull();
});

it("shows the pinned note in full and lists the rest, per place", () => {
  const list = {
    notes: [
      note("a", { boardId: "pay", taskId: "cap" }),
      note("b", null),
      note("c", { boardId: "pay", taskId: "fraud" }),
    ],
    pins: [
      { boardId: "pay", featureId: null, noteId: "b" },
      { boardId: "pay", featureId: "retry", noteId: "c" },
    ],
  };
  const dashboard = notesCardOf(index, "pay", list, null);
  expect(dashboard.pinned?.id).toBe("b");
  expect(dashboard.rest.map((n) => n.id)).toEqual(["a", "c"]);
  // A feature's card lists only its notes; a pin to a note from another feature shows nothing.
  const retry = notesCardOf(index, "pay", list, "retry");
  expect(retry.pinned).toBeNull();
  expect(retry.rest.map((n) => n.id)).toEqual(["a"]);
  expect(notesCardOf(index, "other", list, null).pinned).toBeNull();
});

it("offers the note's own task threads first, each thread once", () => {
  const chat = (threadId: string | null, updatedAt: number) => ({
    sessionId: `s-${threadId}`,
    title: `chat ${threadId}`,
    live: "idle" as const,
    workspaceLabel: "main",
    taskId: null,
    updatedAt,
    threadId: threadId as never,
    provider: null,
    turnStartedAt: 0,
  });
  const tasks = [
    task("retry", { chats: [chat("t1", 5), chat(null, 9)] }),
    task("cap", { level: 3, parentId: "retry", chats: [chat("t2", 1), chat("t1", 5)] }),
    task("fraud", { chats: [chat("t3", 8)] }),
  ];
  expect(noteThreadChoices({ tasks }, new Set(["cap"])).map((c) => c.threadId)).toEqual([
    "t1",
    "t2",
    "t3",
  ]);
  expect(noteThreadChoices({ tasks }, null).map((c) => c.label)).toEqual([
    "chat t3 · fraud",
    "chat t1 · retry",
    "chat t2 · cap",
  ]);
});

it("drafts a one-line Knowledge entry from note text", () => {
  expect(knowledgeEntryOf("Staging broker\n\nGranted by ops,\n  ask in #infra")).toEqual({
    title: "Staging broker",
    note: "Granted by ops, ask in #infra",
  });
  expect(knowledgeEntryOf("Only a line")).toEqual({ title: "Only a line", note: "Only a line" });
});

it("marks attached text as the person's notes, never as a bare yes", () => {
  expect(attachedNoteText("  ok, cap at 5 tries \n")).toBe(
    "From my Dev Notes:\n\nok, cap at 5 tries",
  );
});
