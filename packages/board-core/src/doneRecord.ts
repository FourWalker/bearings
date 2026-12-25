/**
 * What is on record when a task is marked done: the checkout its work is in, with the files its
 * commits changed. Whoever marks it (its coordinator, the person on the board) may stand on
 * another branch, and an agent that edits through the shell reports no files.
 *
 * @module board-core/doneRecord
 */
import type { BoardGit } from "./io.ts";
import type { BoardStore } from "./store.ts";
import { isInside } from "./text.ts";
import type { DoneEvidence, RepoState, Session, Task } from "./types.ts";
import { doneEvidence } from "./verify.ts";

interface Named {
  readonly repo: string;
  readonly name: string;
}

export interface Checkout {
  readonly cwd: string;
  readonly repo: Named | null;
}

const FILES = 200;

/** The threads that had the task, the latest first. */
async function threadsOf(store: BoardStore, boardId: string, task: Task): Promise<Session[]> {
  const refs = new Set(task.sessions.map(({ sessionId }) => sessionId));
  return (await store.listSessions(boardId))
    .filter((x) => x.taskId === task.id || refs.has(x.sessionId))
    .toSorted((a, b) => b.updatedAt - a.updatedAt);
}

/** The folders the task's threads worked in, with the repo each one is in. */
export async function checkoutsOf(
  store: BoardStore,
  git: BoardGit,
  boardId: string,
  task: Task,
): Promise<ReadonlyArray<Checkout>> {
  const folders = [...new Set((await threadsOf(store, boardId, task)).map(({ cwd }) => cwd))];
  return Promise.all(
    folders.map(async (cwd) => ({ cwd, repo: (await git.repo?.(cwd).catch(() => null)) ?? null })),
  );
}

/** The repos the task's work is in: `mine`, or where its threads worked when that is elsewhere. */
async function reposWorkedIn(
  git: BoardGit,
  worked: ReadonlyArray<Checkout>,
  mine: ReadonlyArray<RepoState>,
): Promise<ReadonlyArray<RepoState>> {
  const left = worked.find(
    ({ repo }) => repo && (mine.length === 0 || mine.some(({ name }) => name === repo.name)),
  );
  if (!left?.repo || mine.some(({ repo }) => repo === left.repo?.repo)) return mine;
  const state = await git.state(left.cwd).catch(() => null);
  if (!state) return mine;
  return mine.length === 0
    ? [state]
    : mine.map((repo) => (repo.name === state.name ? state : repo));
}

/** `files` under the repos named: other checkouts of a repo hold them under other paths. */
const placedIn = (
  files: ReadonlyArray<string>,
  repos: ReadonlyArray<Named>,
  worked: ReadonlyArray<Checkout>,
): string[] =>
  files.map((file) => {
    if (repos.some(({ repo }) => isInside(file, repo))) return file;
    const from = worked.find(({ repo }) => repo && isInside(file, repo.repo))?.repo;
    const to = from && repos.find(({ name }) => name === from.name);
    return from && to ? `${to.repo}${file.slice(from.repo.length)}` : file;
  });

/** The record for a task marked done now. `own`: the thread marking it is the one that did it. */
export async function doneRecord(input: {
  readonly store: BoardStore;
  readonly git: BoardGit;
  readonly boardId: string;
  readonly task: Task;
  /** The task's repos as checked out where it is marked. */
  readonly mine: ReadonlyArray<RepoState>;
  readonly own: boolean;
  readonly at: number;
}): Promise<DoneEvidence> {
  const { store, git, boardId, task } = input;
  const worked = await checkoutsOf(store, git, boardId, task);
  const repos = input.own ? input.mine : await reposWorkedIn(git, worked, input.mine);
  const began = (await threadsOf(store, boardId, task)).flatMap(({ workFrom }) =>
    workFrom?.taskId === task.id ? workFrom.heads : [],
  );
  const committed = await Promise.all(
    began
      .filter(({ repo }) => repos.some((known) => known.repo === repo))
      .map(async ({ repo, head }) =>
        ((await git.committed?.(repo, head)) ?? []).map((file) => `${repo}/${file}`),
      ),
  );
  const files = [...new Set([...placedIn(task.files ?? [], repos, worked), ...committed.flat()])];
  return doneEvidence(
    { ...task, files: files.filter((file) => !file.includes("/.local-run/")).slice(0, FILES) },
    repos,
    input.at,
  );
}
