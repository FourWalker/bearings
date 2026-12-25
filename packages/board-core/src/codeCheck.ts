/**
 * Checks a board against the code that was pushed: reads the board's repositories, matches what
 * landed to its tasks and keeps the findings beside the board. A finding is a proposal: the task
 * changes only when the person accepts it, and every accept can be undone.
 *
 * @module board-core/codeCheck
 */
import { hiddenBranchesOf, setBranchLink } from "./branch.ts";
import {
  claimsOf,
  type CodeClaim,
  type CodeSureness,
  type CodeVerdict,
  type PushedRepo,
  type TaskWithPlan,
  UNTRACKED_MS,
} from "./codeMatch.ts";
import { type CodeReadState, type CodeReader, NO_READS, readUnclear } from "./codeRead.ts";
import {
  BoardEditError,
  createTask,
  type EditActor,
  repoNames,
  stampProgress,
  stampTicks,
  syncDelegatedSteps,
} from "./edit.ts";
import type { BoardGit } from "./io.ts";
import { setStepDone, stepDone } from "./plan.ts";
import { type BoardStore, readAll } from "./store.ts";
import { norm } from "./text.ts";
import type { Task } from "./types.ts";

const DAY_MS = 86_400_000;
/** Pushes older than this are not read: a board left that long needs a fresh look, not a diff. */
const WINDOW_MS = 120 * DAY_MS;
/** How long an answered finding stays listed, so it can be undone. */
export const SETTLED_SHOWN_MS = 7 * DAY_MS;
/** Answers kept so the same commits are not proposed again. */
const SETTLED_KEPT = 300;
const COMMITS_LISTED = 8;
const UNTRACKED_LISTED = 12;
const FILES_KEPT = 60;

export interface CodeGit {
  /** Brings the repository's pushed branches up to date; false when its remote can't be reached. */
  readonly fetch: (dir: string) => Promise<boolean>;
  readonly read: (
    dir: string,
    name: string,
    options: { readonly since: number; readonly target?: string | undefined },
  ) => Promise<PushedRepo | null>;
  readonly patch: (dir: string, sha: string) => Promise<string>;
}

export interface FindingCommit {
  readonly repo: string;
  readonly sha: string;
  readonly subject: string;
  readonly author: string;
  readonly at: number;
}

export interface CodeFinding {
  /** The task and commits it rests on: the same finding keeps its id from one check to the next. */
  readonly id: string;
  readonly verdict: CodeVerdict;
  readonly sure: CodeSureness;
  /** Null for work no task covers; `title` is then a name for it. */
  readonly taskId: string | null;
  readonly title: string;
  readonly why: string;
  /** Newest first, at most `COMMITS_LISTED`; `shas` holds every one. */
  readonly commits: ReadonlyArray<FindingCommit>;
  readonly shas: ReadonlyArray<string>;
  readonly files: ReadonlyArray<string>;
  /** Plan steps the commits cover. */
  readonly steps: ReadonlyArray<string>;
  /** The branch the work waits on; null once it is merged. */
  readonly branch: string | null;
  /** Untracked work: the feature or module it fits under. */
  readonly parentId: string | null;
}

export interface CodeRepo {
  readonly name: string;
  readonly dir: string;
  readonly url: string | null;
  /** The branch finished work lands on. */
  readonly target: string;
  /** When its pushed branches were last brought up to date here; null when they never were. */
  readonly fetchedAt: number | null;
}

/** What an accept can change on a task, beside its status. */
const KEPT = [
  "lastActionAt",
  "doneAt",
  "stepDoneAt",
  "doneEvidence",
  "dropped",
  "branches",
  "branchesDropped",
] as const;
type Kept = Pick<Task, "status" | "lastAction" | (typeof KEPT)[number]>;

/** What an accept replaced, for undo. */
interface Accepted {
  readonly before?: Kept | undefined;
  /** How it left the task: undo refuses once the task has moved on. */
  readonly after?: Pick<Task, "status" | "lastActionAt"> | undefined;
  readonly ticked?: ReadonlyArray<string> | undefined;
  /** Tasks it created, the new one first, each with the save it was left at. */
  readonly created?: ReadonlyArray<Pick<Task, "id" | "updatedAt">> | undefined;
}

export interface SettledFinding {
  readonly finding: CodeFinding;
  readonly action: "accept" | "dismiss";
  readonly at: number;
  readonly by: string;
  readonly accepted?: Accepted | undefined;
}

export interface CodeCheck {
  /** When the last check finished reading, or null before the first. */
  readonly at: number | null;
  /** A check that failed since `at`; the findings stay as they were. */
  readonly failed: { readonly at: number; readonly detail: string } | null;
  /** Why the unclear matches of the last check were not read by a model, when that failed. */
  readonly unread: string | null;
  readonly repos: ReadonlyArray<CodeRepo>;
  readonly findings: ReadonlyArray<CodeFinding>;
  /** Pieces of untracked work beyond the ones listed. */
  readonly more: number;
  readonly settled: ReadonlyArray<SettledFinding>;
  readonly reads: CodeReadState;
}

const NEVER: CodeCheck = {
  at: null,
  failed: null,
  unread: null,
  repos: [],
  findings: [],
  more: 0,
  settled: [],
  reads: NO_READS,
};

const checkPath = (store: BoardStore, boardId: string) =>
  `${store.projectDir(boardId)}/code-check.json`;

export const loadCodeCheck = async (store: BoardStore, boardId: string): Promise<CodeCheck> => ({
  ...NEVER,
  ...(await store.readJson<Partial<CodeCheck>>(checkPath(store, boardId), {})),
});

const saveCodeCheck = (store: BoardStore, boardId: string, check: CodeCheck): Promise<void> =>
  store.writeJson(checkPath(store, boardId), check);

/** Records a check that could not run; what the last one found stays. */
export async function failCodeCheck(
  store: BoardStore,
  boardId: string,
  detail: string,
): Promise<CodeCheck> {
  const check = await loadCodeCheck(store, boardId);
  const next = { ...check, failed: { at: store.clock.now(), detail } };
  await saveCodeCheck(store, boardId, next);
  return next;
}

const VERDICTS: ReadonlyArray<CodeVerdict> = ["reopened", "done", "dropped", "partly", "untracked"];
const SURENESS: ReadonlyArray<CodeSureness> = ["sure", "likely", "unsure"];

function findingOf(claim: CodeClaim): CodeFinding {
  const evidence = claim.evidence.toSorted((a, b) => b.commit.at - a.commit.at);
  const shas = evidence.map(({ commit }) => commit.sha.slice(0, 12));
  return {
    id: `${claim.taskId ?? "new"}-${claim.verdict}-${shas[0] ?? "links"}-${shas.length}`,
    verdict: claim.verdict,
    sure: claim.sure,
    taskId: claim.taskId,
    title: claim.title,
    why: claim.why,
    commits: evidence.slice(0, COMMITS_LISTED).map(({ repo, commit }) => ({
      repo: repo.name,
      sha: commit.sha,
      subject: commit.subject,
      author: commit.author,
      at: commit.at,
    })),
    shas,
    files: [
      ...new Set(
        evidence.flatMap(({ repo, commit }) =>
          commit.files
            .filter((file) => file.change !== "deleted")
            .map((file) => `${repo.dir}/${file.path}`),
        ),
      ),
    ].slice(0, FILES_KEPT),
    steps: claim.steps,
    branch: claim.branch,
    parentId: claim.parentId,
  };
}

/** Whether the person answered this already: same task, and no commit they had not seen. */
const answered = (finding: CodeFinding, settled: ReadonlyArray<SettledFinding>) =>
  settled.some(
    (s) =>
      s.finding.taskId === finding.taskId &&
      // The same commits can finish a task and later be undone: that is news.
      (s.finding.verdict === "reopened") === (finding.verdict === "reopened") &&
      (finding.shas.length > 0
        ? finding.shas.every((sha) => s.finding.shas.includes(sha))
        : s.finding.id === finding.id),
  );

export interface RunCodeCheck {
  readonly git: BoardGit;
  readonly code: CodeGit;
  /** Reads what words leave unclear; without one, only earlier answers are used. */
  readonly reader: Pick<CodeReader, "ask">;
  /** Runs the save of what was found; the host passes its edit lock, so only the save waits on it. */
  readonly saving?: ((save: () => Promise<void>) => Promise<void>) | undefined;
}

/** One check of the board against what was pushed; null when there is no such board. */
export async function runCodeCheck(
  store: BoardStore,
  boardId: string,
  { git, code, reader, saving = (save) => save() }: RunCodeCheck,
): Promise<CodeCheck | null> {
  const board = (await store.loadRegistry()).boards.find((b) => b.id === boardId);
  if (!board) return null;
  const now = store.clock.now();
  const previous = await loadCodeCheck(store, boardId);
  const copies = await repoNames(
    store.io,
    git,
    board.roots.flatMap((root) => [
      { dir: norm(root.path), service: "" },
      ...(board.services ?? []).flatMap((service) =>
        service.match.map((match) => ({ dir: `${norm(root.path)}/${match}`, service: service.id })),
      ),
    ]),
  );
  const tasks = await store.listTasks(boardId);
  const open = tasks.filter((task) => task.status !== "done");
  const since = Math.max(
    now - WINDOW_MS,
    Math.min(now - UNTRACKED_MS, ...open.map((task) => task.createdAt)),
  );
  // Every copy of a repository has the same pushed branches: the first one found is read.
  const known = new Map(previous.repos.map((repo) => [repo.name, repo]));
  const read = await readAll(
    [...new Map(copies.toReversed().map((copy) => [copy.name.toLowerCase(), copy])).values()],
    async ({ repo: dir, name }) => {
      const fetched = await code.fetch(dir);
      const pushed = await code.read(dir, name, { since, target: board.merge?.target });
      const held = known.get(name);
      return (
        pushed && {
          pushed,
          row: {
            name,
            dir,
            url: pushed.url,
            target: pushed.target,
            fetchedAt: fetched ? now : held?.dir === dir ? held.fetchedAt : null,
          } satisfies CodeRepo,
        }
      );
    },
    3,
  );
  const repos = read.filter((repo) => repo !== null);
  const entries = await readAll(tasks, async (task): Promise<TaskWithPlan> => ({
    task,
    plan: task.status === "done" ? "" : await store.readText(store.planPath(boardId, task.id)),
  }));
  const pushed = repos.map((repo) => repo.pushed);
  const { claims, state, failed } = await readUnclear(
    entries,
    pushed,
    claimsOf(entries, pushed, now),
    previous.reads,
    { ask: reader.ask, patch: (repo, sha) => code.patch(repo.dir, sha) },
  );
  const found = claims.map(findingOf);
  let next = previous;
  await saving(async () => {
    // Read again: the person may have answered a finding while this ran.
    const { settled } = await loadCodeCheck(store, boardId);
    const { findings, more } = listed(found.filter((finding) => !answered(finding, settled)));
    next = {
      at: now,
      failed: null,
      unread: failed,
      repos: repos.map((repo) => repo.row),
      findings,
      more,
      settled,
      reads: state,
    };
    await saveCodeCheck(store, boardId, next);
  });
  return next;
}

/** What most needs an answer first; work without a task comes last, and only the newest of it. */
function listed(all: ReadonlyArray<CodeFinding>): Pick<CodeCheck, "findings" | "more"> {
  const newest = (finding: CodeFinding) => finding.commits[0]?.at ?? 0;
  const ordered = all.toSorted(
    (a, b) =>
      Number(a.taskId === null) - Number(b.taskId === null) ||
      SURENESS.indexOf(a.sure) - SURENESS.indexOf(b.sure) ||
      VERDICTS.indexOf(a.verdict) - VERDICTS.indexOf(b.verdict) ||
      newest(b) - newest(a),
  );
  const loose = ordered.filter((finding) => finding.taskId === null);
  return {
    findings: [
      ...ordered.filter((finding) => finding.taskId !== null),
      ...loose.slice(0, UNTRACKED_LISTED),
    ],
    more: Math.max(0, loose.length - UNTRACKED_LISTED),
  };
}

/** Whether the finding still fits the task as it is now: it may have moved since the check. */
const stillFits = (finding: CodeFinding, task: Task | null): boolean =>
  finding.taskId === null ||
  (task !== null && (finding.verdict === "reopened") === (task.status === "done"));

export interface CodeCheckRow extends CodeFinding {
  readonly parent: { readonly id: string; readonly title: string } | null;
  readonly settled: { readonly action: "accept" | "dismiss"; readonly at: number } | null;
}

/** The last check as the person sees it now: open findings first, then the ones just answered. */
export async function readCodeCheck(
  store: BoardStore,
  boardId: string,
): Promise<
  Omit<CodeCheck, "settled" | "reads" | "findings"> & {
    readonly findings: ReadonlyArray<CodeCheckRow>;
  }
> {
  const { settled, reads: _, findings, ...check } = await loadCodeCheck(store, boardId);
  const now = store.clock.now();
  const recent = settled
    .filter((s) => now - s.at < SETTLED_SHOWN_MS)
    .toSorted((a, b) => b.at - a.at);
  const ids = new Set(
    [...findings, ...recent.map((s) => s.finding)]
      .flatMap((finding) => [finding.taskId, finding.parentId])
      .filter((id) => id !== null),
  );
  const tasks = new Map(
    await readAll([...ids], async (id) => [id, await store.loadTask(boardId, id)] as const),
  );
  const row = (finding: CodeFinding, answer: CodeCheckRow["settled"]): CodeCheckRow => {
    const task = finding.taskId ? tasks.get(finding.taskId) : null;
    const home = finding.parentId ? tasks.get(finding.parentId) : null;
    return {
      ...finding,
      title: task?.title ?? finding.title,
      parent: home ? { id: home.id, title: home.title } : null,
      settled: answer,
    };
  };
  return {
    ...check,
    findings: [
      ...findings
        .filter((f) => stillFits(f, f.taskId ? (tasks.get(f.taskId) ?? null) : null))
        .map((finding) => row(finding, null)),
      ...recent.map((s) => row(s.finding, { action: s.action, at: s.at })),
    ],
  };
}

/** Where untracked work goes when it fits no feature. */
const LOOSE_WORK = "Pushed without a task";

export type SettleAction = "accept" | "dismiss" | "undo";

/** Applies the person's answer to a finding, or takes it back. */
export async function settleCodeFinding(
  store: BoardStore,
  boardId: string,
  findingId: string,
  action: SettleAction,
  actor: EditActor,
): Promise<{ readonly message: string }> {
  const check = await loadCodeCheck(store, boardId);
  if (action === "undo") {
    const held = check.settled.find((s) => s.finding.id === findingId);
    if (!held) throw new BoardEditError("That answer is no longer on record.");
    if (held.accepted) await undoAccept(store, boardId, held, held.accepted);
    await saveCodeCheck(store, boardId, {
      ...check,
      settled: check.settled.filter((s) => s !== held),
      findings: [held.finding, ...check.findings.filter((f) => f.id !== findingId)],
    });
    return { message: "Undone." };
  }
  const finding = check.findings.find((f) => f.id === findingId);
  if (!finding) throw new BoardEditError("This is no longer on the list. Check again.");
  const done =
    action === "accept"
      ? await accept(store, boardId, finding, check, actor)
      : {
          message: "Dismissed. It comes back only if something new is pushed.",
          accepted: undefined,
        };
  await saveCodeCheck(store, boardId, {
    ...check,
    findings: check.findings.filter((f) => f !== finding),
    settled: [
      ...check.settled.filter((s) => s.finding.id !== findingId),
      { finding, action, at: store.clock.now(), by: actor.by, accepted: done.accepted },
    ].slice(-SETTLED_KEPT),
  });
  return { message: done.message };
}

const keptOf = (task: Task): Kept => ({
  status: task.status,
  lastAction: task.lastAction,
  lastActionAt: task.lastActionAt,
  doneAt: task.doneAt,
  stepDoneAt: task.stepDoneAt,
  doneEvidence: task.doneEvidence,
  dropped: task.dropped,
  branches: task.branches,
  branchesDropped: task.branchesDropped,
});

/** The commits a finding rests on, as a finished task's evidence. No check ran, so none is named. */
function markBuilt(task: Task, finding: CodeFinding, check: CodeCheck): void {
  const newest = new Map<string, FindingCommit>();
  for (const commit of finding.commits)
    if (!newest.has(commit.repo)) newest.set(commit.repo, commit);
  const at = finding.commits[0]?.at ?? check.at ?? 0;
  task.status = "done";
  task.doneAt = at;
  task.doneEvidence = {
    repos: check.repos.flatMap((repo) => {
      const commit = newest.get(repo.name);
      return commit
        ? [
            {
              repo: repo.dir,
              name: repo.name,
              branch: repo.target,
              head: commit.sha.slice(0, 9),
              dirty: 0,
            },
          ]
        : [];
    }),
    files: [...finding.files],
    at,
  };
}

async function accept(
  store: BoardStore,
  boardId: string,
  finding: CodeFinding,
  check: CodeCheck,
  actor: EditActor,
): Promise<{ readonly message: string; readonly accepted: Accepted }> {
  // The check's time, not now: work pushed since then is still news to the task.
  const at = check.at ?? store.clock.now();
  if (finding.taskId === null) return track(store, boardId, finding, check, actor);
  const task = await store.loadTask(boardId, finding.taskId);
  if (!stillFits(finding, task) || !task)
    throw new BoardEditError(`"${finding.title}" has changed since this check. Check again.`);
  const before = keptOf(task);
  const path = store.planPath(boardId, task.id);
  const plan = await store.readText(path);
  const note = (text: string) => {
    task.lastAction = { text: `${text}: ${finding.why}`, sessionId: "", workspaceLabel: "", at };
  };
  let ticked: string[] = [];
  let message: string;
  switch (finding.verdict) {
    case "done":
      markBuilt(task, finding, check);
      note("Closed from the pushed code");
      message = `Closed "${task.title}".`;
      break;
    case "dropped":
      task.status = "done";
      task.dropped = { why: finding.why, at, by: actor.by };
      delete task.doneEvidence;
      note("Closed as not needed");
      message = `Closed "${task.title}" as not needed.`;
      break;
    case "reopened":
      task.status = "active";
      delete task.doneEvidence;
      delete task.dropped;
      note("Reopened from the pushed code");
      message = `Reopened "${task.title}".`;
      break;
    default: {
      ticked = finding.steps.filter((step) => stepDone(plan, step) === false);
      if (ticked.length > 0) {
        const next = ticked.reduce((text, step) => setStepDone(text, step, true), plan);
        await store.io.write(path, next);
        stampTicks(task, plan, next, at);
      }
      const repo = finding.commits[0]?.repo;
      if (finding.branch && repo) {
        const board = (await store.loadRegistry()).boards.find((b) => b.id === boardId);
        setBranchLink(task, repo, finding.branch, true, at, hiddenBranchesOf(board));
      }
      note("Partly in the pushed code");
      message = `Noted on "${task.title}"${ticked.length ? `, and ticked ${ticked.join(", ")}` : ""}.`;
    }
  }
  stampProgress(task, await store.readText(path), at);
  await store.saveTask(boardId, task);
  if (before.status !== task.status) await syncDelegatedSteps(store, boardId, task);
  return {
    message,
    accepted: { before, after: { status: task.status, lastActionAt: task.lastActionAt }, ticked },
  };
}

/** Puts finished work no task covered on the board, under the feature it fits. */
async function track(
  store: BoardStore,
  boardId: string,
  finding: CodeFinding,
  check: CodeCheck,
  actor: EditActor,
): Promise<{ readonly message: string; readonly accepted: Accepted }> {
  const all = await store.listTasks(boardId);
  let home = all.find((t) => t.id === finding.parentId && t.status !== "done" && t.level !== 3);
  home ??= all.find((t) => t.title === LOOSE_WORK && t.kind === "backlog" && t.status !== "done");
  const newHome = home
    ? null
    : await createTask(store, boardId, { title: LOOSE_WORK, kind: "backlog" }, actor);
  const parent = home ?? newHome;
  const task = await createTask(
    store,
    boardId,
    { title: finding.title, description: finding.why, parentId: parent?.id },
    actor,
  );
  markBuilt(task, finding, check);
  const at = check.at ?? store.clock.now();
  task.lastAction = {
    text: "Added from the pushed code",
    sessionId: "",
    workspaceLabel: "",
    at,
  };
  task.lastActionAt = at;
  await store.saveTask(boardId, task);
  return {
    message: `Added "${task.title}" under "${parent?.title}" as finished.`,
    accepted: {
      created: [task, ...(newHome ? [newHome] : [])].map(({ id, updatedAt }) => ({
        id,
        updatedAt,
      })),
    },
  };
}

async function undoAccept(
  store: BoardStore,
  boardId: string,
  { finding }: SettledFinding,
  { before, after, ticked, created }: Accepted,
): Promise<void> {
  const moved = () =>
    new BoardEditError(`"${finding.title}" has been worked on since. Change it on the board.`);
  if (created) {
    const [added, ...homes] = await Promise.all(
      created.map(async (made) => ({ made, task: await store.loadTask(boardId, made.id) })),
    );
    if (added?.task && added.task.updatedAt !== added.made.updatedAt) throw moved();
    const remove = async (id: string) =>
      store.io.remove?.(`${store.taskDir(boardId, id)}/task.json`);
    if (added) await remove(added.made.id);
    for (const { made, task } of homes)
      if (
        task?.updatedAt === made.updatedAt &&
        (await store.childrenOf(boardId, made.id)).length === 0
      )
        await remove(made.id);
    return;
  }
  const task = finding.taskId ? await store.loadTask(boardId, finding.taskId) : null;
  if (!task || !before) throw moved();
  if (task.status !== after?.status || task.lastActionAt !== after.lastActionAt) throw moved();
  if (ticked?.length) {
    const path = store.planPath(boardId, task.id);
    const plan = await store.readText(path);
    await store.io.write(
      path,
      ticked.reduce((text, step) => setStepDone(text, step, false), plan),
    );
  }
  const status = task.status;
  // A field the accept added is absent from `before` once it has been through the file.
  for (const key of KEPT) delete task[key];
  Object.assign(task, before);
  await store.saveTask(boardId, task);
  if (status !== task.status) await syncDelegatedSteps(store, boardId, task);
}
