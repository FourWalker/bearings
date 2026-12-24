import type { BoardChat, BoardDecision, BoardTask, ThreadIssueLink } from "@t3tools/contracts";

import {
  type BoardIndex,
  coordinatorsOf,
  flagsOf,
  holdsDone,
  openDecisionsOf,
  subtreeOf,
} from "./board.logic";

/**
 * Project Board fork: the board tasks a thread is on, read from its issue links. The server writes
 * the task in hand and the tasks the thread ticked a step on (BoardReactor.mirrorToThread).
 */
export interface BoardThreadLine {
  readonly key: string;
  readonly title: string;
  /** 1 = feature, 2 = module, 3 = task; null on a link written before the level was kept. */
  readonly level: 1 | 2 | 3 | null;
  readonly inHand: boolean;
}

// The format is `boardTaskUrl` in packages/issue-tracker-board, which the web app does not depend on.
const MARK = /^t3board:\/\/[^?]+\?level=([123])(&hand=1)?$/;

/** The task in hand first, then the latest worked on; `more` counts what did not fit. */
export function boardLinesOf(
  issues: ReadonlyArray<ThreadIssueLink> | undefined,
  max = 3,
): { readonly lines: ReadonlyArray<BoardThreadLine>; readonly more: number } {
  const all = (issues ?? [])
    .filter((link) => link.tracker === "board")
    .map((link) => {
      const mark = MARK.exec(link.url);
      return {
        key: link.key,
        title: link.title,
        level: mark ? (Number(mark[1]) as 1 | 2 | 3) : null,
        inHand: mark?.[2] !== undefined,
        linkedAt: link.linkedAt,
      };
    })
    .toSorted(
      (a, b) => Number(b.inHand) - Number(a.inHand) || b.linkedAt.localeCompare(a.linkedAt),
    );
  return {
    lines: all.slice(0, max).map(({ linkedAt: _, ...line }) => line),
    more: Math.max(0, all.length - max),
  };
}

/** Where a task stands for the person reading its coordinator's chat, the most pressing first. */
const STANDINGS = ["decide", "working", "built", "idle", "open", "waiting", "done"] as const;
export type CoordinatedStanding = (typeof STANDINGS)[number];

export interface CoordinatedRow {
  readonly task: BoardTask;
  readonly standing: CoordinatedStanding;
  /** The latest thread that has or had the task. */
  readonly chat: BoardChat | null;
}

/** The feature or module this thread coordinates. */
export const coordinatedBy = (index: BoardIndex, threadId: string): BoardTask | null =>
  index.tasks.find((item) =>
    item.chats.some((chat) => chat.sessionId === item.coordinator && chat.threadId === threadId),
  ) ?? null;

/** The thread that coordinates `task` or an item above it. */
export const coordinatorAbove = (index: BoardIndex, task: BoardTask): BoardChat | null =>
  coordinatorsOf(index, task).find(({ item }) => subtreeOf(index, item).includes(task))?.chat ??
  null;

export interface CoordinatorNeeds {
  /** Its yes to ship, or an answer in the coordinator's chat; null while work goes on without it. */
  readonly inChat: "ship" | "answer" | null;
  readonly decisions: ReadonlyArray<{ readonly on: BoardTask; readonly decision: BoardDecision }>;
}

/** What `item`'s coordinator can't go on without: the person's yes and the decisions that hold work. */
export function coordinatorNeeds(index: BoardIndex, item: BoardTask): CoordinatorNeeds {
  const decisions = subtreeOf(index, item).flatMap((on) =>
    on.decisions
      .filter((decision) => decision.status === "open" && holdsDone(decision))
      .map((decision) => ({ on, decision })),
  );
  const { coordinating } = item;
  // Its message asks for the decisions listed: they say more than "answer it".
  const inChat = coordinating === "answer" && decisions.length > 0 ? null : coordinating;
  return { inChat: inChat === "ship" || inChat === "answer" ? inChat : null, decisions };
}

/** The tasks a coordinator answers for: every one under `item` that isn't split further. */
export function coordinatedRows(index: BoardIndex, item: BoardTask): ReadonlyArray<CoordinatedRow> {
  return subtreeOf(index, item)
    .filter((task) => task !== item && index.kidsOf(task.id).length === 0)
    .map((task): CoordinatedRow => {
      const chats = [...task.chats, ...task.worked.map(({ chat }) => chat)]
        .filter((chat) => chat.threadId !== null)
        .toSorted((a, b) => b.updatedAt - a.updatedAt);
      const standing: CoordinatedStanding =
        task.status === "done"
          ? "done"
          : openDecisionsOf(index, task).some(holdsDone)
            ? "decide"
            : task.goal?.status === "running" || chats.some((chat) => chat.live === "working")
              ? "working"
              : task.status === "paused" || flagsOf(index, task).blockedBy.length > 0
                ? "waiting"
                : task.steps.total > 0 && task.steps.done === task.steps.total
                  ? "built"
                  : chats.length > 0
                    ? "idle"
                    : "open";
      return { task, standing, chat: chats[0] ?? null };
    })
    .toSorted((a, b) => STANDINGS.indexOf(a.standing) - STANDINGS.indexOf(b.standing));
}
