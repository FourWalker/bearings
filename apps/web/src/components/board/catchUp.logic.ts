import type { BoardChat, BoardGoal, BoardTask } from "@t3tools/contracts";

import {
  ancestorsOf,
  type BoardIndex,
  goalsOf,
  holdsDone,
  noticesOf,
  panelOf,
  subtreeOf,
} from "./board.logic";
import { currentRow, phaseRows } from "./boardPhase.logic";
import { coordinatorNeeds } from "./boardThreadLinks.logic";

/**
 * Project Board fork: the catch-up lists. What needs the person, what is moving and what got done,
 * each item in exactly one of them, over the whole board or one feature.
 */
const DAY_MS = 86_400_000;
/** Work untouched for longer than this has gone quiet. */
const QUIET_AFTER_MS = 3 * DAY_MS;

export interface NeedRow {
  readonly key: string;
  readonly kind:
    | "approval"
    | "question"
    /** A coordinator's feature or module is ready and waits for the yes. */
    | "ship"
    | "stopped"
    | "decision"
    | "closePhase"
    | "proposedPhase"
    | "goal";
  /** Work is stopped until it is dealt with. */
  readonly stops: boolean;
  readonly title: string;
  /** The task it is on; null for a thread on no task. */
  readonly task: BoardTask | null;
  readonly chat: BoardChat | null;
  readonly at: number | null;
}

export interface MovingRow {
  readonly key: string;
  readonly state:
    | "working"
    /** A thread ended its turn and nobody has read it. */
    | "reply"
    /** What held it up is finished. */
    | "ready"
    /** Another workspace left it for anyone to take. */
    | "handedOver"
    | "idle"
    | "quiet";
  readonly title: string;
  readonly task: BoardTask | null;
  /** The thread to open for it. */
  readonly chat: BoardChat | null;
  /** The finished task that cleared the way. */
  readonly clearedBy: string | null;
  /** When it was last worked on; the turn's start while a thread works. */
  readonly at: number;
}

export interface DoneGroup {
  readonly feature: BoardTask;
  readonly tasks: ReadonlyArray<BoardTask>;
  readonly at: number;
}

export interface CatchUp {
  readonly needs: ReadonlyArray<NeedRow>;
  readonly moving: ReadonlyArray<MovingRow>;
  readonly quiet: ReadonlyArray<MovingRow>;
  readonly done: ReadonlyArray<DoneGroup>;
  readonly doneCount: number;
  /** Nothing was finished in the time asked for: `done` holds the latest before it. */
  readonly doneEarlier: boolean;
  /** New open tasks nobody has started; a new module stands for the tasks in it. */
  readonly added: ReadonlyArray<BoardTask>;
}

const EARLIER_SHOWN = 3;
const NEED_RANK = {
  approval: 0,
  question: 0,
  ship: 0,
  decision: 1,
  goal: 1,
  stopped: 2,
  closePhase: 4,
  proposedPhase: 4,
} as const;

const rootOf = (index: BoardIndex, task: BoardTask): BoardTask =>
  ancestorsOf(index, task)[0] ?? task;
const latestThread = (chats: ReadonlyArray<BoardChat>): BoardChat | null =>
  chats.filter((chat) => chat.threadId !== null).toSorted((a, b) => b.updatedAt - a.updatedAt)[0] ??
  null;

function needsOf(
  index: BoardIndex,
  tasks: ReadonlyArray<BoardTask>,
  unlinked: ReadonlyArray<BoardChat>,
  goals: ReadonlyArray<BoardGoal>,
): ReadonlyArray<NeedRow> {
  const scope = new Set(tasks.map((task) => task.id));
  const panel = panelOf(index, unlinked);
  const chats = panel.needsYou
    .filter(({ task }) => task === null || scope.has(task.id))
    .map(({ chat, task, attention }): NeedRow => ({
      key: `chat:${chat.sessionId}`,
      kind: attention.kind === "needs" ? attention.why : "stopped",
      stops: true,
      title: task?.title ?? chat.title,
      task,
      chat,
      at: chat.updatedAt,
    }));
  const open = tasks.filter((task) => task.status !== "done");
  const asking = new Set(chats.map((row) => row.chat?.sessionId));
  const coordinated = open.flatMap((task): NeedRow[] => {
    const chat = task.chats.find(
      (c) => c.sessionId === task.coordinator && !asking.has(c.sessionId),
    );
    const { inChat } = coordinatorNeeds(index, task);
    if (chat === undefined || inChat === null || task.status !== "active") return [];
    const kind = inChat === "ship" ? "ship" : "question";
    const at = chat.updatedAt;
    return [
      { key: `coordinator:${task.id}`, kind, stops: true, title: task.title, task, chat, at },
    ];
  });
  const decisions = open.flatMap((task) => [
    ...task.decisions
      .filter((decision) => decision.status === "open" && holdsDone(decision))
      .map((decision): NeedRow => ({
        key: `decision:${task.id}:${decision.id}`,
        kind: "decision",
        stops: decision.type === "blocker",
        title: decision.title,
        task,
        chat: null,
        at: decision.at ?? null,
      })),
    ...task.items
      .filter((item) => item.kind === "decision" && !item.done)
      .map((item): NeedRow => ({
        key: `item:${task.id}:${item.id}`,
        kind: "decision",
        stops: false,
        title: item.text,
        task,
        chat: null,
        at: null,
      })),
  ]);
  const phases = open.flatMap((task): NeedRow[] => {
    const row = currentRow(phaseRows(index, task));
    const at = (key: string, kind: "closePhase" | "proposedPhase", title: string): NeedRow => ({
      key: `${kind}:${task.id}:${key}`,
      kind,
      stops: false,
      title,
      task,
      chat: null,
      at: null,
    });
    return [
      ...(row !== null && row.total > 0 && row.open.length === 0
        ? [at(row.phase.id, "closePhase", row.phase.name)]
        : []),
      ...(task.proposedPhases ?? []).map((phase) => at(phase.id, "proposedPhase", phase.name)),
    ];
  });
  const halted = noticesOf(panel, goalsOf(index, goals)).flatMap(({ goal, kind }): NeedRow[] =>
    goal === null || kind === "finished" || !goal.taskIds.some((id) => scope.has(id))
      ? []
      : [
          {
            key: `goal:${goal.id}`,
            kind: "goal",
            stops: true,
            title: goal.title,
            task: null,
            chat: null,
            at: goal.updatedAt,
          },
        ],
  );
  const rank = (row: NeedRow) =>
    NEED_RANK[row.kind] + (row.kind === "decision" && !row.stops ? 2 : 0);
  return [...chats, ...coordinated, ...decisions, ...phases, ...halted].toSorted(
    (a, b) => rank(a) - rank(b) || (b.at ?? 0) - (a.at ?? 0),
  );
}

/** The finished task that cleared the way after `since`, when nothing holds `task` any more. */
function clearedBy(index: BoardIndex, task: BoardTask, since: number): BoardTask | null {
  const blockers = task.links.flatMap((link) =>
    link.type === "blocked_by" ? (index.byId.get(link.to) ?? []) : [],
  );
  if (blockers.length === 0 || blockers.some((other) => other.status !== "done")) return null;
  const last = blockers.toSorted((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0))[0]!;
  const at = last.doneAt ?? 0;
  return at > since && (task.lastAction === null || task.lastAction.at <= at) ? last : null;
}

const MOVING_RANK = { working: 0, reply: 1, ready: 2, handedOver: 3, idle: 4, quiet: 5 } as const;

function chatRow(
  index: BoardIndex,
  chats: ReadonlyArray<BoardChat>,
): { readonly state: "working" | "reply"; readonly chat: BoardChat; readonly at: number } | null {
  const working = chats.find((chat) => chat.live === "working");
  if (working !== undefined)
    return { state: "working", chat: working, at: working.turnStartedAt || working.updatedAt };
  const replies = chats
    .flatMap((chat) => {
      const attention = index.attention.get(chat.sessionId);
      return attention?.kind === "finished" ? [{ chat, at: attention.at }] : [];
    })
    .toSorted((a, b) => b.at - a.at);
  return replies[0] === undefined ? null : { state: "reply", ...replies[0] };
}

function movingOf(
  index: BoardIndex,
  tasks: ReadonlyArray<BoardTask>,
  unlinked: ReadonlyArray<BoardChat>,
  since: number,
  now: number,
): ReadonlyArray<MovingRow> {
  const recent = Math.min(since, now - QUIET_AFTER_MS);
  const rows = tasks.flatMap((task): MovingRow[] => {
    if (task.status !== "active") return [];
    const row = (state: MovingRow["state"], at: number, chat?: BoardChat): MovingRow => ({
      key: task.id,
      state,
      title: task.title,
      task,
      chat: chat ?? latestThread(task.chats),
      clearedBy: null,
      at,
    });
    const live = chatRow(index, task.chats);
    if (live !== null) return [row(live.state, live.at, live.chat)];
    const cleared = clearedBy(index, task, since);
    if (cleared !== null)
      return [{ ...row("ready", cleared.doneAt ?? 0), clearedBy: cleared.title }];
    if (task.owner?.state === "soft") return [row("handedOver", task.lastActionAt)];
    if (task.lastAction === null && task.steps.done === 0) return [];
    return [row(task.lastActionAt > recent ? "idle" : "quiet", task.lastActionAt)];
  });
  const shown = new Set(rows.map((row) => row.key));
  // A feature or module that only sums up the work under it says nothing its tasks don't.
  const own = rows.filter(
    (row) =>
      row.task === null ||
      MOVING_RANK[row.state] < MOVING_RANK.idle ||
      !subtreeOf(index, row.task)
        .slice(1)
        .some((under) => shown.has(under.id)),
  );
  const loose = unlinked.flatMap((chat): MovingRow[] => {
    const live = chatRow(index, [chat]);
    return live === null
      ? []
      : [
          {
            key: `chat:${chat.sessionId}`,
            state: live.state,
            title: chat.title,
            task: null,
            chat,
            clearedBy: null,
            at: live.at,
          },
        ];
  });
  return [...own, ...loose].toSorted(
    (a, b) => MOVING_RANK[a.state] - MOVING_RANK[b.state] || b.at - a.at,
  );
}

function doneOf(
  index: BoardIndex,
  tasks: ReadonlyArray<BoardTask>,
  since: number,
): Pick<CatchUp, "done" | "doneCount" | "doneEarlier"> {
  const finished = tasks
    .filter((task) => task.status === "done" && task.dropped === undefined)
    .toSorted((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
  const inTime = finished.filter((task) => (task.doneAt ?? 0) > since);
  const ids = new Set(inTime.map((task) => task.id));
  // A finished module is told by its tasks, unless none of them finished in this time.
  const rows = inTime.filter(
    (task) =>
      !subtreeOf(index, task)
        .slice(1)
        .some((under) => ids.has(under.id)),
  );
  const shown = rows.length > 0 ? rows : finished.slice(0, EARLIER_SHOWN);
  const groups = new Map<string, BoardTask[]>();
  for (const task of shown) {
    const root = rootOf(index, task).id;
    groups.set(root, [...(groups.get(root) ?? []), task]);
  }
  return {
    done: [...groups].map(([id, list]) => ({
      feature: index.byId.get(id)!,
      tasks: list,
      at: list[0]?.doneAt ?? 0,
    })),
    doneCount: rows.length,
    doneEarlier: rows.length === 0,
  };
}

/** `within`: one feature or module and what is under it, in place of the whole board. */
export function catchUpOf(input: {
  readonly index: BoardIndex;
  readonly unlinked: ReadonlyArray<BoardChat>;
  readonly goals: ReadonlyArray<BoardGoal>;
  readonly since: number;
  readonly now: number;
  readonly within?: BoardTask;
}): CatchUp {
  const { index, since, now, within } = input;
  const tasks = within === undefined ? index.tasks : subtreeOf(index, within);
  const unlinked = within === undefined ? input.unlinked : [];
  const needs = needsOf(index, tasks, unlinked, input.goals);
  const waiting = new Set(
    needs.flatMap((row) => [
      ...(row.task === null || row.kind === "closePhase" || row.kind === "proposedPhase"
        ? []
        : [row.task.id]),
      ...(row.stops && row.task !== null
        ? row.task.decisions.flatMap((d) =>
            row.key === `decision:${row.task?.id}:${d.id}` && d.raisedFrom ? [d.raisedFrom.id] : [],
          )
        : []),
    ]),
  );
  const chatsWaiting = new Set(needs.flatMap((row) => row.chat?.sessionId ?? []));
  const rows = movingOf(index, tasks, unlinked, since, now).filter(
    (row) =>
      !(row.task !== null && waiting.has(row.task.id)) &&
      !(row.chat !== null && row.task === null && chatsWaiting.has(row.chat.sessionId)),
  );
  const moving = rows.filter((row) => row.state !== "quiet");
  const listed = new Set([...waiting, ...moving.flatMap((row) => row.task?.id ?? [])]);
  const isNew = (task: BoardTask) => task.createdAt > since && task.status !== "done";
  return {
    needs,
    moving,
    quiet: rows.filter((row) => row.state === "quiet"),
    ...doneOf(index, tasks, since),
    added: tasks
      .filter(
        (task) =>
          isNew(task) &&
          task.id !== within?.id &&
          !listed.has(task.id) &&
          !ancestorsOf(index, task).some(isNew),
      )
      .toSorted((a, b) => b.createdAt - a.createdAt),
  };
}

/** Where one feature or module stands, in the terms a person asks in. */
export interface Standing {
  readonly state:
    | "needs"
    | "working"
    | "reply"
    | "blocked"
    | "idle"
    | "notStarted"
    | "paused"
    | "done"
    /** Closed as not needed. */
    | "dropped";
  /** What holds it up, while it is blocked. */
  readonly blockedBy: string | null;
  /** The last time anything under it was worked on; 0 when nothing was. */
  readonly at: number;
  /** Tasks under it that hold no other task; itself when nothing is under it. */
  readonly done: number;
  readonly total: number;
}

export function standingOf(index: BoardIndex, task: BoardTask): Standing {
  const tree = subtreeOf(index, task);
  const leaves = tree.filter(
    (t) => t.id !== task.id && t.dropped === undefined && index.kidsOf(t.id).length === 0,
  );
  const chats = tree.flatMap((t) => t.chats);
  const live = chatRow(index, chats);
  const blocker = task.links
    .flatMap((link) => (link.type === "blocked_by" ? (index.byId.get(link.to) ?? []) : []))
    .find((other) => other.status !== "done");
  const at = Math.max(
    0,
    ...tree.map((t) =>
      t.lastAction === null && t.steps.done === 0 ? (t.doneAt ?? 0) : t.lastActionAt,
    ),
  );
  const needs =
    chats.some((chat) => {
      const kind = index.attention.get(chat.sessionId)?.kind;
      return kind === "needs" || kind === "stopped";
    }) ||
    tree.some(
      (t) =>
        t.status !== "done" &&
        (coordinatorNeeds(index, t).inChat !== null ||
          t.decisions.some((d) => d.status === "open" && holdsDone(d))),
    );
  return {
    state:
      task.dropped !== undefined
        ? "dropped"
        : task.status !== "active"
          ? task.status
          : needs
            ? "needs"
            : live !== null
              ? live.state
              : blocker !== undefined
                ? "blocked"
                : at > 0
                  ? "idle"
                  : "notStarted",
    blockedBy: blocker?.title ?? null,
    at,
    done: leaves.filter((t) => t.status === "done").length,
    total: leaves.length,
  };
}

export interface FeatureRow {
  readonly task: BoardTask;
  readonly standing: Standing;
  /** The current phase and how many there are; null outside Phases flow and once all are closed. */
  readonly phase: { readonly n: number; readonly of: number; readonly name: string } | null;
}

export type FeatureGroup = "moving" | "quiet" | "paused" | "done";

/** Every feature and backlog by how alive it is, the latest worked on first. */
export function featureGroups(
  index: BoardIndex,
  now: number,
): Readonly<Record<FeatureGroup, ReadonlyArray<FeatureRow>>> {
  const groups: Record<FeatureGroup, FeatureRow[]> = {
    moving: [],
    quiet: [],
    paused: [],
    done: [],
  };
  const roots = index.tasks.filter((t) => t.parentId === null || !index.byId.has(t.parentId));
  for (const task of roots) {
    const standing = standingOf(index, task);
    const phases = phaseRows(index, task);
    const current = currentRow(phases);
    const alive =
      standing.state === "working" ||
      standing.state === "reply" ||
      standing.at > now - QUIET_AFTER_MS;
    groups[task.status === "active" ? (alive ? "moving" : "quiet") : task.status].push({
      task,
      standing,
      phase:
        current === null ? null : { n: current.n, of: phases.length, name: current.phase.name },
    });
  }
  for (const list of Object.values(groups))
    list.sort((a, b) => b.standing.at - a.standing.at || b.task.createdAt - a.task.createdAt);
  return groups;
}

/** The board's chats whose thread is pinned in the sidebar, each once, the latest first. */
export function pinnedChats(
  chats: ReadonlyArray<BoardChat>,
  pinnedThreads: ReadonlySet<string>,
): BoardChat[] {
  const seen = new Set<string>();
  return chats
    .filter((chat) => {
      if (chat.threadId === null || !pinnedThreads.has(chat.threadId) || seen.has(chat.sessionId))
        return false;
      seen.add(chat.sessionId);
      return true;
    })
    .toSorted((a, b) => b.updatedAt - a.updatedAt);
}
