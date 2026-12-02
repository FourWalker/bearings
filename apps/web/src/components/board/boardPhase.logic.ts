import type { BoardPhase, BoardTask } from "@t3tools/contracts";

import type { BoardIndex } from "./board.logic";

/** Mirrors board-core's phaseProgress: where a Phases feature or module stands, phase by phase. */
export type PhaseStanding = "closed" | "current" | "next" | "later";

export interface PhaseRow {
  readonly phase: BoardPhase;
  /** 1-based, in working order. */
  readonly n: number;
  readonly standing: PhaseStanding;
  /** Its modules or tasks, in the parent's order. */
  readonly kids: ReadonlyArray<BoardTask>;
  readonly done: number;
  readonly total: number;
  /** Tasks not done: on the current phase, what holds it open. */
  readonly open: ReadonlyArray<BoardTask>;
  /** Tasks in a phase after the current one that were already worked on or finished. */
  readonly early: ReadonlyArray<BoardTask>;
}

export const isPhased = (task: BoardTask): boolean =>
  task.flow === "phases" && (task.phases?.length ?? 0) > 0;

export function phaseRows(index: BoardIndex, item: BoardTask): ReadonlyArray<PhaseRow> {
  if (!isPhased(item)) return [];
  const phases = item.phases ?? [];
  const current = phases.findIndex((p) => p.closedAt === undefined);
  const kids = index.kidsOf(item.id);
  return phases.map((phase, i) => {
    const mine = kids.filter((kid) => kid.phaseId === phase.id);
    const leaves = mine.flatMap((kid) => {
      const below = index.kidsOf(kid.id);
      return below.length > 0 ? below : [kid];
    });
    const open = leaves.filter((t) => t.status !== "done");
    const standing: PhaseStanding =
      phase.closedAt !== undefined
        ? "closed"
        : i === current
          ? "current"
          : phases.slice(current + 1, i).some((p) => p.closedAt === undefined)
            ? "later"
            : "next";
    return {
      phase,
      n: i + 1,
      standing,
      kids: mine,
      done: leaves.length - open.length,
      total: leaves.length,
      open,
      early:
        current >= 0 && i > current
          ? leaves.filter((t) => t.status === "done" || t.lastAction !== null)
          : [],
    };
  });
}

export const currentRow = (rows: ReadonlyArray<PhaseRow>): PhaseRow | null =>
  rows.find((row) => row.standing === "current") ?? null;

/** Children of a Phases item that sit in none of its phases. */
export function unphasedKids(index: BoardIndex, item: BoardTask): ReadonlyArray<BoardTask> {
  const ids = new Set((item.phases ?? []).map((p) => p.id));
  return index.kidsOf(item.id).filter((kid) => !kid.phaseId || !ids.has(kid.phaseId));
}

/** The parent's phase `task` belongs to, while that parent runs in Phases flow. */
export function phaseOf(
  index: BoardIndex,
  task: BoardTask,
): { readonly phase: BoardPhase; readonly n: number; readonly parent: BoardTask } | null {
  const parent = task.parentId === null ? undefined : index.byId.get(task.parentId);
  if (parent === undefined || !isPhased(parent) || !task.phaseId) return null;
  const at = (parent.phases ?? []).findIndex((p) => p.id === task.phaseId);
  const phase = parent.phases?.[at];
  return phase === undefined ? null : { phase, n: at + 1, parent };
}

/** The feature-level phase of `task` or its nearest ancestor that has one. */
export function homePhaseOf(index: BoardIndex, task: BoardTask): ReturnType<typeof phaseOf> {
  for (let at: BoardTask | undefined = task; at;) {
    const found = phaseOf(index, at);
    if (found !== null && found.parent.level === 1) return found;
    at = at.parentId === null ? undefined : index.byId.get(at.parentId);
  }
  return null;
}

/** The unfinished item under `task` worked on last: where to pick the work up. */
export function resumeOf(index: BoardIndex, task: BoardTask): BoardTask | null {
  const below = (id: string): BoardTask[] =>
    index.kidsOf(id).flatMap((kid) => [kid, ...below(kid.id)]);
  return (
    below(task.id)
      .filter((t) => t.status !== "done" && t.lastAction !== null)
      .toSorted((a, b) => b.lastActionAt - a.lastActionAt)[0] ?? null
  );
}
