/**
 * A feature's or module's flow and its phase records. A phase is a record on the item, not a
 * level: its children name it by `phaseId`, and the board, the page and the plan read the same
 * record.
 *
 * @module board-core/phase
 */
import { levelOf } from "./store.ts";
import type { Flow, Phase, Task } from "./types.ts";

export const PHASE_NAME_CHARS = 80;
export const PHASE_TEXT_CHARS = 300;

export const flowOf = (task: Task): Flow => task.flow ?? "standard";

export interface PhaseFields {
  readonly name?: string | undefined;
  readonly goal?: string | undefined;
  readonly doneWhen?: string | undefined;
}

/** Why `task` can't hold phases, or null when it can. */
export function phasesRefusal(task: Task): string | null {
  return levelOf(task) === 3
    ? "Phases are kept on a feature or module; a task belongs to one of its parent's phases."
    : null;
}

/** The trimmed fields, or why they can't be saved. */
export function phaseFields(fields: PhaseFields): PhaseFields | string {
  const name = fields.name?.trim();
  const goal = fields.goal?.trim();
  const doneWhen = fields.doneWhen?.trim();
  if (name !== undefined && !name) return "A phase needs a name.";
  if (name && name.length > PHASE_NAME_CHARS)
    return `Keep a phase name to ${PHASE_NAME_CHARS} characters.`;
  if ((goal?.length ?? 0) > PHASE_TEXT_CHARS || (doneWhen?.length ?? 0) > PHASE_TEXT_CHARS)
    return `Keep a phase's goal and done-when to ${PHASE_TEXT_CHARS} characters each.`;
  return { name, goal, doneWhen };
}

/** Removes the phase and sends its children to the phase before it (after it, for the first). */
export function removePhase(
  task: Task,
  phaseId: string,
  children: ReadonlyArray<Task>,
): Task[] | string {
  const phases = task.phases ?? [];
  const at = phases.findIndex((p) => p.id === phaseId);
  if (at < 0) return "No such phase.";
  const to = (phases[at - 1] ?? phases[at + 1])?.id;
  task.phases = phases.filter((p) => p.id !== phaseId);
  const moved = children.filter((kid) => kid.phaseId === phaseId);
  for (const kid of moved) {
    if (to) kid.phaseId = to;
    else delete kid.phaseId;
  }
  return moved;
}

/** Moves the phase to position `to` (0-based) in the order phases are worked. */
export function movePhase(task: Task, phaseId: string, to: number): string | null {
  const phases = [...(task.phases ?? [])];
  const at = phases.findIndex((p) => p.id === phaseId);
  if (at < 0) return "No such phase.";
  if (!Number.isInteger(to) || to < 0 || to >= phases.length)
    return `A phase moves to a position from 1 to ${phases.length}.`;
  const [phase] = phases.splice(at, 1) as [Phase];
  phases.splice(to, 0, phase);
  task.phases = phases;
  return null;
}

/** Phases in force: none in Standard flow, so a Standard item ignores its kept records. */
export const activePhases = (task: Task): ReadonlyArray<Phase> =>
  flowOf(task) === "phases" ? (task.phases ?? []) : [];

/** The first phase the owner hasn't closed; null in Standard flow or when every phase is closed. */
export const currentPhase = (task: Task): Phase | null =>
  activePhases(task).find((p) => !p.closedAt) ?? null;

/** The phase `asked` names on `parent`: its id, its name, or its number ("2", "Phase 2"). */
export function phaseNamed(
  parent: Task,
  asked: string,
  phases: ReadonlyArray<Phase> = activePhases(parent),
): Phase | undefined {
  const text = asked.trim().toLowerCase();
  const n = /^(?:phase\s*)?(\d+)$/.exec(text)?.[1];
  return (
    phases.find((p) => p.id === asked.trim()) ??
    phases.find((p) => p.name.toLowerCase() === text) ??
    (n ? phases[Number(n) - 1] : undefined)
  );
}

/**
 * The phase a new child of `parent` belongs to, or why `asked` can't be used: the one asked for,
 * else the phase of the work it was found during (a bug found in a Phase 2 thread lands in Phase
 * 2), else the current phase. `chain` is the found-during item and its ancestors, nearest first.
 */
export function homePhase(
  parent: Task,
  asked: string | undefined,
  chain: ReadonlyArray<Task>,
): { readonly id: string | undefined } | string {
  const phases = activePhases(parent);
  if (asked?.trim()) {
    const phase = phaseNamed(parent, asked);
    return phase
      ? { id: phase.id }
      : phases.length
        ? `"${parent.title}" has no phase "${asked}". Its phases: ${phases.map((p, i) => `${i + 1} ${p.name}`).join(", ")}.`
        : `"${parent.title}" runs in Standard flow, without phases.`;
  }
  const found = chain.find((t) => t.parentId === parent.id)?.phaseId;
  return { id: phases.some((p) => p.id === found) ? found : currentPhase(parent)?.id };
}

export type PhaseStanding = "closed" | "current" | "next" | "later";

/** The fields of a child that phase progress reads. */
export interface PhaseKid {
  readonly id: string;
  readonly title: string;
  readonly status: Task["status"];
  readonly parentId?: string | null | undefined;
  readonly phaseId?: string | null | undefined;
  readonly lastActionAt?: number | null | undefined;
}

export interface PhaseProgress<K extends PhaseKid = PhaseKid> {
  readonly phase: Phase;
  /** 1-based, in working order. */
  readonly n: number;
  readonly standing: PhaseStanding;
  readonly done: number;
  readonly total: number;
  /** Tasks not done: on the current phase, what holds it open. */
  readonly open: ReadonlyArray<K>;
  /** Tasks in a phase after the current one that were already worked on or finished. */
  readonly early: ReadonlyArray<K>;
}

/**
 * Where a Phases item stands, phase by phase, read from its children (a module counts by its
 * tasks). Nothing here advances a phase: only the owner closes one. Empty in Standard flow.
 */
export function phaseProgress<K extends PhaseKid>(
  item: Pick<Task, "id" | "flow" | "phases">,
  all: ReadonlyArray<K>,
): PhaseProgress<K>[] {
  const phases = flowOf(item as Task) === "phases" ? (item.phases ?? []) : [];
  const current = phases.findIndex((p) => !p.closedAt);
  const kidsOf = (id: string) => all.filter((k) => k.parentId === id);
  return phases.map((phase, i) => {
    const leaves = all
      .filter((k) => k.parentId === item.id && k.phaseId === phase.id)
      .flatMap((k) => {
        const kids = kidsOf(k.id);
        return kids.length ? kids : [k];
      });
    const open = leaves.filter((k) => k.status !== "done");
    const standing: PhaseStanding = phase.closedAt
      ? "closed"
      : i === current
        ? "current"
        : phases.slice(current + 1, i).some((p) => !p.closedAt)
          ? "later"
          : "next";
    return {
      phase,
      n: i + 1,
      standing,
      done: leaves.length - open.length,
      total: leaves.length,
      open,
      early:
        current >= 0 && i > current
          ? leaves.filter((k) => k.status === "done" || !!k.lastActionAt)
          : [],
    };
  });
}

/** Closes or reopens a phase; only the owner does this, so no agent tool reaches it. */
export function setPhaseClosed(task: Task, phaseId: string, closed: number | null): Phase | string {
  const phase = activePhases(task).find((p) => p.id === phaseId);
  if (!phase) return flowOf(task) === "phases" ? "No such phase." : "It runs in Standard flow.";
  if (closed && phase.closedAt) return `"${phase.name}" is already closed.`;
  const current = currentPhase(task);
  if (closed && current && current.id !== phase.id)
    return `Close Phase ${activePhases(task).indexOf(current) + 1} ("${current.name}") first: phases close in order.`;
  if (!closed && !phase.closedAt) return `"${phase.name}" is open.`;
  if (closed) phase.closedAt = closed;
  else delete phase.closedAt;
  return phase;
}

/**
 * One short line for an agent about phases: the parent's phase this item is in, and, for an item
 * in Phases flow, its current phase. Empty when no phase is in force, so Standard boards add nothing.
 */
export function phaseLine(task: Task, parent: Task | null, all: ReadonlyArray<Task>): string {
  const parts: string[] = [];
  const theirs = parent ? activePhases(parent) : [];
  const at = theirs.findIndex((p) => p.id === task.phaseId);
  const mine = theirs[at];
  if (parent && mine) {
    const now = currentPhase(parent);
    const nowAt = now ? theirs.indexOf(now) + 1 : 0;
    parts.push(
      `Phase: ${at + 1}/${theirs.length} "${mine.name}" of "${parent.title}"${now?.id === mine.id ? " (current)" : now ? ` (current: ${nowAt} "${now.name}")` : " (all closed)"}.`,
    );
  }
  const rows = phaseProgress(task, all);
  if (rows.length) {
    const row = rows.find((r) => r.standing === "current");
    parts.push(
      `Phases: ${row ? `current ${row.n}/${rows.length} "${row.phase.name}", ${row.done}/${row.total} done` : `all ${rows.length} closed`}; only the person closes one.`,
    );
  }
  return parts.join(" ");
}
