/**
 * One thread per feature or module runs it with the person: decisions, order, integration, one
 * shipment. The tasks are done in threads of their own.
 * Only who coordinates is stored; where each task stands is read from evidence, git and threads.
 * @module board-core/coordinate
 */
import { clip } from "./text.ts";
import { decisionType } from "./store.ts";
import type { Decision, DecisionType, DoneEvidence, MergeMode, RepoState, Task } from "./types.ts";
import { filesIn } from "./verify.ts";

export type PieceState =
  /** Finished, in this branch, and it holds. */
  | "in"
  /** Finished on a branch that is not in this one. */
  | "merge"
  /** In this branch, but nothing recorded says it still holds here. */
  | "verify"
  /** Finished with work left out of its commit. */
  | "uncommitted"
  | "working"
  /** Open, and its thread is idle. */
  | "send"
  /** Open, and no thread has it. */
  | "start"
  /** Open, waiting on the person or on other work. */
  | "held"
  /** Finished in a repository this folder does not hold. */
  | "elsewhere";

/** One task under the coordinated item, and what is left to do about it. */
export interface Piece {
  readonly task: Task;
  readonly state: PieceState;
  /** What to know before acting on it, in one line; "" when the state says it all. */
  readonly text: string;
  /** Open, and a thread worked on it in the coordinator's own checkout. */
  readonly here?: boolean;
}

/** The tasks with none of their own under `itemId`, finished ones included. */
export function piecesUnder(all: ReadonlyArray<Task>, itemId: string): Task[] {
  const seen = new Set<string>([itemId]);
  const leaves = (id: string): Task[] =>
    all
      .filter((task) => task.parentId === id && !seen.has(task.id) && seen.add(task.id))
      .flatMap((task) => {
        const below = leaves(task.id);
        return below.length > 0 ? below : [task];
      });
  return leaves(itemId);
}

/** A finished task's files as "repo:path", which reads the same from every copy of the repo. */
const filesOf = ({ doneEvidence }: Task): string[] =>
  (doneEvidence?.repos ?? []).flatMap(({ name }) =>
    doneEvidence ? filesIn(doneEvidence, name).map((file) => `${name}:${file}`) : [],
  );

/** The repos a finished task changed files in; all of those on record when no file says. */
export function reposOf({ doneEvidence }: Task): DoneEvidence["repos"] {
  if (!doneEvidence) return [];
  const touched = doneEvidence.repos.filter(({ name }) => filesIn(doneEvidence, name).length > 0);
  return touched.length > 0 ? touched : doneEvidence.repos;
}

const OVERLAPS_SHOWN = 3;

/** The finished tasks that changed files `piece` changed too: where a merge is likely to conflict. */
export function overlapLine(piece: Piece, pieces: ReadonlyArray<Piece>): string {
  const mine = new Set(filesOf(piece.task));
  if (mine.size === 0) return "";
  return pieces
    .filter((other) => other.task.id !== piece.task.id)
    .map((other) => ({
      id: other.task.id,
      files: filesOf(other.task).filter((file) => mine.has(file)),
    }))
    .filter((other) => other.files.length > 0)
    .slice(0, OVERLAPS_SHOWN)
    .map(
      ({ id, files }) =>
        `same files as ${id}: ${files.slice(0, OVERLAPS_SHOWN).join(", ")}${files.length > OVERLAPS_SHOWN ? ` and ${files.length - OVERLAPS_SHOWN} more` : ""}`,
    )
    .join("; ");
}

export interface WaitingDecision {
  readonly on: Task;
  readonly decision: Decision;
}

const URGENCY: ReadonlyArray<DecisionType> = ["blocker", "mandatory", "optional"];

/** The open decisions on the item and everything under it, those that hold work up first. */
export function waitingDecisions(all: ReadonlyArray<Task>, item: Task): WaitingDecision[] {
  const under = (on: Task): Task[] => [
    on,
    ...all.filter((task) => task.parentId === on.id && task.id !== item.id).flatMap(under),
  ];
  const open = under(item).flatMap((on) =>
    (on.decisions ?? [])
      .filter(({ status }) => status === "open")
      .map((decision) => ({ on, decision })),
  );
  return URGENCY.flatMap((type) => open.filter(({ decision }) => decisionType(decision) === type));
}

const ROWS_SHOWN = 12;

const SECTIONS: ReadonlyArray<readonly [PieceState, string]> = [
  [
    "uncommitted",
    "Finished with uncommitted work (its thread commits it, then sets the task active and done again):",
  ],
  [
    "merge",
    "Finished, not in this branch (merge in this order; changes already here under another commit, as after a squash merge, need a review instead):",
  ],
  ["verify", "In this branch, not shown to hold here:"],
  [
    "elsewhere",
    "Finished in a repository this folder doesn't hold (it can't be brought in here; the person can have it left out):",
  ],
  ["working", "Being worked on in another thread (leave it there):"],
  ["send", "Open, begun in a thread that is idle now:"],
  ["start", "Open, not begun:"],
  ["held", "Waiting (not yours to start):"],
];

/** The one thing to do now, the most finished work first. */
function nextLine(pieces: ReadonlyArray<Piece>): string {
  const count = (state: PieceState) => pieces.filter((piece) => piece.state === state).length;
  if (pieces.some(({ state, here }) => state === "working" && here))
    return "Next: a thread is working in this checkout, so don't merge, commit or run checks here. End your turn; its finish wakes you.";
  if (count("merge") + count("uncommitted") > 0)
    return "Next: bring the finished work in, then check it once.";
  if (count("verify") > 0)
    return "Next: run the full checks on this branch, then record what you found on each task above with board_update {taskId, review: {ok, note}}.";
  if (count("send") + count("start") > 0)
    return "Next: everything finished is in. Give the next task the person agreed to its own thread with delegate_task; none agreed yet: propose which comes first and why. It can also ship without them (leaveOut).";
  if (count("elsewhere") > 0)
    return "Next: everything finished in this folder's repositories is in. Tell the person what is elsewhere: it ships from there, so leave it out here (leaveOut) or coordinate from a folder that holds both.";
  if (count("working") + count("held") > 0)
    return "Next: everything finished is in. End your turn; the open tasks are not yours to move.";
  return 'Next: every task is in. Call board_coordinate {action: "ship"}.';
}

/** Where the work comes together: the repos as checked out here, against the merge target. */
function branchLines(repos: ReadonlyArray<RepoState>, merge: MergeMode | null): string[] {
  if (repos.length === 0) return ["No git repository here: there is no branch to integrate on."];
  return repos.map((repo) =>
    merge && repo.branch === merge.target
      ? `${repo.name} is on ${repo.branch}, the target itself: check out a branch of its own before merging anything here.`
      : `Integration branch: ${repo.name} · ${repo.branch} @ ${repo.head}${repo.dirty ? ` · ${repo.dirty} uncommitted` : ""}${repo.target && typeof repo.aheadOfTarget === "number" ? ` · ${repo.aheadOfTarget} commit(s) not in ${repo.target}` : ""}`,
  );
}

/** The coordinated item as its coordinator reads it. */
export function coordinatorLedger(input: {
  readonly item: Task;
  readonly pieces: ReadonlyArray<Piece>;
  readonly repos: ReadonlyArray<RepoState>;
  readonly merge: MergeMode | null;
  readonly decisions: ReadonlyArray<WaitingDecision>;
}): string {
  const { item, pieces, decisions } = input;
  const of = (state: PieceState) => pieces.filter((piece) => piece.state === state);
  const sections = SECTIONS.flatMap(([state, title]) => {
    const rows = of(state);
    if (rows.length === 0) return [];
    return [
      title,
      ...rows.slice(0, ROWS_SHOWN).map((piece) => {
        const overlap = state === "merge" ? overlapLine(piece, pieces) : "";
        return `- ${[`${piece.task.id} "${piece.task.title}"`, piece.text, overlap].filter(Boolean).join(" · ")}`;
      }),
      ...(rows.length > ROWS_SHOWN ? [`- and ${rows.length - ROWS_SHOWN} more`] : []),
    ];
  });
  const done = of("in");
  return [
    `### Coordinating: ${item.title} (id ${item.id}), ${done.length} of ${pieces.length} task(s) in`,
    ...branchLines(input.repos, input.merge),
    ...(decisions.length > 0 ? ["Waiting for the person to decide:"] : []),
    ...decisions
      .slice(0, ROWS_SHOWN)
      .map(
        ({ on, decision }) =>
          `- ${decision.id} (${decisionType(decision)}) on ${on.id}: ${clip(decision.title, 160)}`,
      ),
    ...(decisions.length > ROWS_SHOWN ? [`- and ${decisions.length - ROWS_SHOWN} more`] : []),
    ...sections,
    done.length > 0 && `In: ${done.map((piece) => piece.task.id).join(", ")}`,
    nextLine(pieces),
  ]
    .filter(Boolean)
    .join("\n");
}

/** Why the item can't ship from this branch yet, one line each; empty when it can. */
export function shipProblems(input: {
  readonly item: Task;
  readonly pieces: ReadonlyArray<Piece>;
  readonly leaveOut: ReadonlyArray<string>;
  readonly repos: ReadonlyArray<RepoState>;
  readonly merge: MergeMode | null;
}): string[] {
  const { item, pieces, repos, merge } = input;
  const problems: string[] = [];
  const left = new Set(input.leaveOut);
  for (const id of left) {
    const piece = pieces.find((p) => p.task.id === id);
    if (!piece) problems.push(`leaveOut names ${id}, which is not a task under "${item.title}".`);
    else if (piece.state === "in" || piece.state === "verify")
      problems.push(`${id} can't be left out: its work is already in this branch.`);
    else if (piece.state === "working" && piece.here)
      problems.push(`${id} can't be left out while ${piece.text}: wait for it or stop it first.`);
  }
  for (const piece of pieces)
    if (piece.state !== "in" && !left.has(piece.task.id))
      problems.push(
        `${piece.task.id} "${piece.task.title}" is not in: ${STATE_WORDS[piece.state]}${piece.text ? ` (${piece.text})` : ""}.`,
      );
  if (pieces.every((piece) => left.has(piece.task.id)))
    problems.push("Nothing would ship: every task is left out.");
  if (repos.length === 0) problems.push("This thread's folder is in no git repository.");
  for (const repo of repos) {
    if (repo.dirty > 0) problems.push(`${repo.name} has ${repo.dirty} uncommitted change(s).`);
    if (merge && repo.branch === merge.target)
      problems.push(
        `${repo.name} is on ${repo.branch}, the target itself: ship from a branch of its own.`,
      );
  }
  const check = item.checks?.find(({ by }) => by === item.coordinator?.sessionId);
  const committed = Math.max(0, ...repos.map((repo) => repo.lastCommitAt));
  if (!check || check.at < committed)
    problems.push(
      "No check has run on this branch since its last commit: run the full checks as one single command so the result is recorded.",
    );
  else if (check.exitCode !== 0)
    problems.push(`The last check failed: ${check.command} exited ${check.exitCode}.`);
  return problems;
}

const STATE_WORDS: Record<Exclude<PieceState, "in">, string> = {
  merge: "finished on another branch",
  verify: "not shown to hold on this branch",
  uncommitted: "finished with uncommitted work",
  working: "being worked on",
  send: "open",
  start: "open, not begun",
  held: "waiting",
  elsewhere: "finished in another repository",
};

/** What the shipment holds, for the merge request's text and the person's yes. */
export function shipSummary(pieces: ReadonlyArray<Piece>, leaveOut: ReadonlyArray<string>): string {
  const left = new Set(leaveOut);
  const shipped = pieces.filter((piece) => !left.has(piece.task.id));
  const said = (task: Task) => task.doneNote || task.lastAction?.text || task.description;
  return [
    "It holds:",
    ...shipped.map(
      ({ task }) => `- ${task.title}${said(task) ? `: ${clip(said(task), 160)}` : ""}`,
    ),
    left.size > 0 && `Left out: ${[...left].join(", ")}`,
    ...pieces
      .filter(({ task, here }) => here && left.has(task.id))
      .map(({ task }) => `${task.id} was begun on this branch: what it committed ships too.`),
  ]
    .filter(Boolean)
    .join("\n");
}
