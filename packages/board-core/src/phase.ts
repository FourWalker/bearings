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
