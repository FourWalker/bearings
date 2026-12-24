/**
 * Everything the board's Dashboard shows, derived from the board's own files in one read: no git
 * call (branches use the last kept read or checkpoint) and no model call.
 *
 * @module board-core/dashboard
 */
import { type ActivitySince, activitySince } from "./activity.ts";
import { hiddenBranchesOf, softReleaseLine } from "./branch.ts";
import { activePhases, phaseProgress, type PhaseStanding } from "./phase.ts";
import { nextStep, type PlanStep } from "./plan.ts";
import { type BoardStore, decisionType, levelOf } from "./store.ts";
import type { BranchPr, DecisionType, Level, Session, Task } from "./types.ts";
import { type BoardViewChat, chatOf, repoTreeOf } from "./view.ts";

const DAY_MS = 86_400_000;

/** The most rows each section sends, so the read stays small on any board. */
export const DASHBOARD_LIMITS = {
  also: 4,
  attention: 12,
  features: 40,
  held: 3,
  branches: 12,
  finished: 6,
  threads: 5,
  starred: 12,
} as const;

/** A cleared blocker stays under "Needs attention" this long, unless its task is worked first. */
const CLEARED_SHOWN_MS = 7 * DAY_MS;

export interface DashboardRef {
  readonly id: string;
  readonly title: string;
}

/** A task to carry on with: where it sits, what was last done, what is next, the chat to resume. */
export interface DashboardWork {
  readonly id: string;
  readonly title: string;
  readonly level: Level;
  /** Its ancestors, the feature first. */
  readonly path: ReadonlyArray<DashboardRef>;
  /** The phase of its feature it sits in. */
  readonly phase: { readonly n: number; readonly of: number; readonly name: string } | null;
  readonly lastAction: {
    readonly text: string;
    readonly at: number;
    readonly workspaceLabel: string;
  } | null;
  readonly next: PlanStep | null;
  /** The chat that did the last action, else the latest one on the task. */
  readonly chat: BoardViewChat | null;
}

export interface DashboardAttention {
  readonly kind: "decision" | "blockerCleared" | "handoff";
  readonly at: number;
  /** The item to open: for a decision, the one it is filed on. */
  readonly taskId: string;
  readonly title: string;
  readonly path: ReadonlyArray<DashboardRef>;
  readonly decision: {
    readonly id: string;
    readonly title: string;
    readonly type: DecisionType;
    readonly raisedFrom: DashboardRef | null;
  } | null;
  /** A cleared blocker: the finished task that was blocking this one. */
  readonly blocker: DashboardRef | null;
  /** A soft release waiting to be picked up: the workspace copy it came from and what it left. */
  readonly handoff: { readonly from: string; readonly released: string } | null;
  readonly next: PlanStep | null;
}

/** One branch of a feature, from its last kept read or, failing that, a thread's checkpoint. */
export interface DashboardBranch {
  readonly featureId: string;
  readonly feature: string;
  readonly name: string;
  readonly branch: string;
  /** read: a kept live read. checkpoint: what a thread recorded. none: only named, state unknown. */
  readonly source: "read" | "checkpoint" | "none";
  readonly head: string;
  readonly subject: string | null;
  readonly pushed: string | null;
  readonly ahead: number | null;
  readonly dirty: number | null;
  readonly pr: BranchPr | null;
  readonly workspace: string | null;
  /** When the fact was read or recorded. */
  readonly at: number;
  readonly tasks: number;
}

export interface DashboardFeature {
  readonly id: string;
  readonly title: string;
  readonly kind: "feature" | "backlog";
  readonly status: Task["status"];
  readonly starredAt: number | null;
  readonly lastActionAt: number;
  /** Phases flow: each phase's standing, in order, and the current one (null: all closed). */
  readonly phases: ReadonlyArray<PhaseStanding>;
  readonly phase: { readonly n: number; readonly name: string } | null;
  /** Tasks done and in all: of the current phase, or of the whole feature in Standard flow. */
  readonly done: number;
  readonly total: number;
  /** What holds it open: the first open tasks, and how many there are. */
  readonly open: ReadonlyArray<DashboardRef>;
  readonly openCount: number;
  readonly branches: {
    readonly count: number;
    /** Commits not pushed and files not committed, over branches not merged. */
    readonly notPushed: number;
    readonly uncommitted: number;
    readonly prOpen: number;
  };
}

export interface DashboardFinished {
  readonly id: string;
  readonly title: string;
  readonly level: Level;
  readonly bug: boolean;
  readonly at: number;
  readonly path: ReadonlyArray<DashboardRef>;
  /** What is on record for it; git is not asked whether its files changed since. */
  readonly proof: "reviewed" | "review-failed" | "check-passed" | "check-failed" | "none";
  /** Its branch's commits not pushed and open or merged request, as last read; null: unknown. */
  readonly notPushed: number | null;
  readonly pr: BranchPr | null;
  /** The pushed commit of the soft release its module is waiting in. */
  readonly softRelease: string | null;
}

export interface BoardDashboard {
  readonly at: number;
  /** What changed since the last visit (`first`: no earlier visit, so the last day). */
  readonly since: ActivitySince & {
    readonly at: number;
    readonly first: boolean;
    /** Commits not pushed across the board now. */
    readonly notPushed: number;
  };
  readonly resume: DashboardWork | null;
  /** The work in progress of the other features, latest first. */
  readonly also: ReadonlyArray<DashboardWork>;
  readonly attention: ReadonlyArray<DashboardAttention>;
  /** All that need attention, of which `attention` is the first few. */
  readonly attentionCount: number;
  readonly features: ReadonlyArray<DashboardFeature>;
  /** Branches with work that is not on the remote, and when a branch was last read live. */
  readonly notRemote: ReadonlyArray<DashboardBranch>;
  readonly notRemoteCount: number;
  readonly branchesCheckedAt: number | null;
  readonly starred: ReadonlyArray<
    DashboardRef & { readonly level: Level; readonly path: ReadonlyArray<DashboardRef> }
  >;
  readonly threads: ReadonlyArray<BoardViewChat>;
  readonly finished: ReadonlyArray<DashboardFinished>;
}

const ref = (t: Pick<Task, "id" | "title">): DashboardRef => ({ id: t.id, title: t.title });
const branchKey = (name: string, branch: string) => `${name.toLowerCase()}\n${branch}`;
const unmerged = (b: DashboardBranch) => b.source !== "none" && b.pr?.state !== "merged";
const lastWorkedAt = (t: Task) => Math.max(t.lastActionAt ?? 0, t.lastAction?.at ?? 0);

/**
 * Reads the Dashboard of board `boardId` at `now`. `seen`: a person is looking, so the visit is
 * stamped; a read for anything else (a hidden window, a briefing) leaves the visit alone.
 */
export async function readDashboard(
  store: BoardStore,
  boardId: string,
  now: number,
  seen: boolean,
): Promise<BoardDashboard | null> {
  const board = (await store.loadRegistry()).boards.find((b) => b.id === boardId);
  if (!board) return null;
  const hidden = hiddenBranchesOf(board);
  // In the order they were made, as a parent lists its children.
  const all = (await store.listTasks(boardId)).toSorted((a, b) => a.createdAt - b.createdAt);
  const byId = new Map(all.map((t) => [t.id, t]));
  const kids = new Map<string, Task[]>();
  for (const t of all) if (t.parentId) kids.set(t.parentId, [...(kids.get(t.parentId) ?? []), t]);
  const below = (id: string): Task[] => (kids.get(id) ?? []).flatMap((k) => [k, ...below(k.id)]);
  /** Ancestors of `t`, the feature first. */
  const chainOf = (t: Task): Task[] => {
    const chain: Task[] = [];
    for (let cur = t.parentId ? byId.get(t.parentId) : undefined; cur && !chain.includes(cur);) {
      chain.unshift(cur);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return chain;
  };
  const pathOf = (t: Task) => chainOf(t).map(ref);
  const featureOf = (t: Task): Task => chainOf(t)[0] ?? t;
  const planOf = (t: Task) => store.readText(store.planPath(boardId, t.id));
  const sessions = (await store.listSessions(boardId))
    .filter((s) => !s.supersededBy && (s.taskId || s.lastPrompt || s.title))
    .toSorted((a, b) => b.updatedAt - a.updatedAt);

  // A feature is as recent as the latest work anywhere under it: work on a task stamps the task.
  const treeWorkedAt = new Map(
    all
      .filter((t) => levelOf(t) === 1)
      .map((t) => [
        t.id,
        Math.max(lastWorkedAt(t), ...below(t.id).map(lastWorkedAt)) || t.updatedAt,
      ]),
  );
  const features = all
    .filter((t) => levelOf(t) === 1)
    .toSorted((a, b) => (treeWorkedAt.get(b.id) ?? 0) - (treeWorkedAt.get(a.id) ?? 0));

  // Each branch's newest fact on the whole board, a kept live read or a thread's checkpoint,
  // whichever is later: features that share a branch then agree, and it is counted once.
  type Fact = Pick<
    DashboardBranch,
    "source" | "head" | "subject" | "pushed" | "ahead" | "dirty" | "pr" | "workspace" | "at"
  > & {
    /** The read found the repository without the branch. */
    readonly gone?: boolean;
  };
  const facts = new Map<string, Fact>();
  const openPr = new Map<string, BranchPr>();
  const newer = (fact: Fact, held: Fact | undefined) =>
    !held ||
    (held.source === "none" && fact.source !== "none") ||
    (fact.source !== "none" &&
      (fact.at > held.at || (fact.at === held.at && fact.source === "read")));
  const groupsOf = new Map<string, ReturnType<typeof repoTreeOf>>();
  /** The feature that used each branch last, to name it where the branch is listed once. */
  const lastUser = new Map<
    string,
    {
      readonly feature: Task;
      readonly name: string;
      readonly branch: string;
      readonly at: number;
      readonly tasks: number;
    }
  >();
  let branchesCheckedAt: number | null = null;
  for (const feature of features) {
    const tree = [feature, ...below(feature.id)];
    const groups = repoTreeOf(tree, feature, hidden);
    groupsOf.set(feature.id, groups);
    for (const group of groups) {
      const key = branchKey(group.name, group.branch);
      const user = lastUser.get(key);
      if (!user || group.at > user.at)
        lastUser.set(key, {
          feature,
          name: group.name,
          branch: group.branch,
          at: group.at,
          tasks: group.tasks.length,
        });
      const record = tree
        .flatMap((t) => t.branchRecords?.[key] ?? [])
        .toSorted((a, b) => b.checkedAt - a.checkedAt)[0];
      const state = group.state;
      const checkpoint: Fact = {
        source: state ? "checkpoint" : "none",
        head: group.head,
        subject: null,
        // Older checkpoints name no pushed commit: with nothing ahead of its upstream, HEAD is it.
        pushed: state?.pushed ?? (state?.upstream && state.ahead === 0 ? group.head : null),
        ahead: state?.ahead ?? null,
        dirty: state?.dirty ?? null,
        pr: null,
        workspace: group.workspace,
        at: group.at,
      };
      if (newer(checkpoint, facts.get(key))) facts.set(key, checkpoint);
      if (!record) continue;
      branchesCheckedAt = Math.max(branchesCheckedAt ?? 0, record.checkedAt);
      if (record.pr?.state === "open") openPr.set(key, record.pr);
      const read: Fact = {
        source: "read",
        head: record.head,
        subject: record.subject,
        pushed: record.pushed,
        ahead: record.ahead,
        dirty: record.dirty,
        pr: record.pr,
        workspace: record.workspace,
        at: record.checkedAt,
        gone: !!record.gone,
      };
      if (newer(read, facts.get(key))) facts.set(key, read);
    }
  }
  const factOf = (key: string): Fact => {
    const fact = facts.get(key);
    if (!fact)
      return {
        source: "none",
        head: "",
        subject: null,
        pushed: null,
        ahead: null,
        dirty: null,
        pr: null,
        workspace: null,
        at: 0,
      };
    const { gone, ...known } = fact;
    // A branch that is gone here has no local work left to push: only its record stands.
    if (gone) return { ...known, source: "none", ahead: null, dirty: null };
    // A checkpoint knows no pull request: an open one from the older read still stands.
    return known.source === "checkpoint" ? { ...known, pr: openPr.get(key) ?? null } : known;
  };
  const branchesOf = new Map<string, DashboardBranch[]>(
    features.map((feature) => [
      feature.id,
      (groupsOf.get(feature.id) ?? []).map((group) => ({
        featureId: feature.id,
        feature: feature.title,
        name: group.name,
        branch: group.branch,
        tasks: group.tasks.length,
        ...factOf(branchKey(group.name, group.branch)),
      })),
    ]),
  );
  const everyBranch = [...lastUser].map(([key, user]): DashboardBranch => ({
    featureId: user.feature.id,
    feature: user.feature.title,
    name: user.name,
    branch: user.branch,
    tasks: user.tasks,
    ...factOf(key),
  }));
  const local = everyBranch
    .filter((b) => unmerged(b) && ((b.ahead ?? 0) > 0 || (b.dirty ?? 0) > 0 || !b.pushed))
    .toSorted((a, b) => b.at - a.at);

  const standing = (feature: Task): DashboardFeature => {
    const under = below(feature.id);
    const rows = phaseProgress(feature, under);
    const current = rows.find((row) => row.standing === "current");
    const leaves = under.filter((t) => !kids.get(t.id)?.length);
    const open = rows.length ? (current?.open ?? []) : leaves.filter((t) => t.status !== "done");
    const branches = (branchesOf.get(feature.id) ?? []).filter(unmerged);
    return {
      id: feature.id,
      title: feature.title,
      kind: feature.kind === "backlog" ? "backlog" : "feature",
      status: feature.status,
      starredAt: feature.starredAt ?? null,
      lastActionAt: treeWorkedAt.get(feature.id) ?? feature.updatedAt,
      phases: rows.map((row) => row.standing),
      phase: current ? { n: current.n, name: current.phase.name } : null,
      done: rows.length ? (current?.done ?? 0) : leaves.length - open.length,
      total: rows.length ? (current?.total ?? 0) : leaves.length,
      open: open.slice(0, DASHBOARD_LIMITS.held).map(ref),
      openCount: open.length,
      branches: {
        count: (branchesOf.get(feature.id) ?? []).length,
        notPushed: branches.reduce((n, b) => n + (b.ahead ?? 0), 0),
        uncommitted: branches.reduce((n, b) => n + (b.dirty ?? 0), 0),
        prOpen: branches.filter((b) => b.pr?.state === "open").length,
      },
    };
  };

  const phaseIn = (t: Task): DashboardWork["phase"] => {
    const [feature, under = t] = chainOf(t);
    if (!feature) return null;
    const phases = activePhases(feature);
    const at = phases.findIndex((p) => p.id === under.phaseId);
    const phase = phases[at];
    return phase ? { n: at + 1, of: phases.length, name: phase.name } : null;
  };
  const chatFor = (t: Task): Session | undefined =>
    sessions.find((s) => s.sessionId === t.lastAction?.sessionId && s.status !== "ended") ??
    sessions.find((s) => s.taskId === t.id && s.status !== "ended");
  const workOf = async (t: Task): Promise<DashboardWork> => {
    const chat = chatFor(t);
    return {
      id: t.id,
      title: t.title,
      level: levelOf(t),
      path: pathOf(t),
      phase: phaseIn(t),
      lastAction: t.lastAction
        ? {
            text: t.lastAction.text,
            at: t.lastAction.at,
            workspaceLabel: t.lastAction.workspaceLabel,
          }
        : null,
      next: nextStep(await planOf(t)),
      chat: chat ? chatOf(chat, now) : null,
    };
  };
  // Per feature: the active item a thread last reported on. Pausing a feature or module does not
  // pause what is under it, so an item under a paused one is left out here.
  const inProgress = features
    .flatMap((feature) => {
      const latest = [feature, ...below(feature.id)]
        .filter(
          (t) =>
            t.status === "active" &&
            t.lastAction &&
            !chainOf(t).some((above) => above.status === "paused"),
        )
        .toSorted((a, b) => (b.lastAction?.at ?? 0) - (a.lastAction?.at ?? 0))[0];
      return latest ? [latest] : [];
    })
    .toSorted((a, b) => (b.lastAction?.at ?? 0) - (a.lastAction?.at ?? 0));
  const [resume, ...also] = await Promise.all(
    inProgress.slice(0, DASHBOARD_LIMITS.also + 1).map(workOf),
  );

  const record = await store.readActivity(boardId);
  const mark = await store.noteVisit(boardId, now, seen);
  const from = mark ?? now - DAY_MS;

  const attentionBase = (t: Task) => ({
    taskId: t.id,
    title: t.title,
    path: pathOf(t),
    decision: null,
    blocker: null,
    handoff: null,
    next: null,
  });
  const decisions = all.flatMap((t) =>
    (t.decisions ?? []).flatMap((d): DashboardAttention[] => {
      const type = decisionType(d);
      // An untyped recommendation reads as optional; one typed blocker or mandatory holds work.
      if (d.status !== "open" || (type !== "blocker" && type !== "mandatory")) return [];
      return [
        {
          ...attentionBase(t),
          kind: "decision",
          at: d.at,
          decision: { id: d.id, title: d.title, type, raisedFrom: d.raisedFrom ?? null },
        },
      ];
    }),
  );
  const openIds = new Set(all.filter((t) => t.status !== "done").map((t) => t.id));
  const cleared = new Map<string, DashboardAttention>();
  for (const entry of record) {
    const t = byId.get(entry.taskId);
    if (entry.kind !== "blockerCleared" || !t || t.status !== "active") continue;
    const stillBlocked = (t.links ?? []).some((l) => l.type === "blocked_by" && openIds.has(l.to));
    // Shown until the task is worked on: after that it is ordinary work in progress.
    if (stillBlocked || now - entry.at > CLEARED_SHOWN_MS || lastWorkedAt(t) > entry.at) continue;
    cleared.set(t.id, {
      ...attentionBase(t),
      kind: "blockerCleared",
      at: entry.at,
      blocker: { id: entry.ref ?? "", title: entry.detail ?? "" },
    });
  }
  const handoffs = all.flatMap((t): DashboardAttention[] =>
    t.owner?.state === "soft" && t.status !== "done"
      ? [
          {
            ...attentionBase(t),
            kind: "handoff",
            at: t.owner.softAt ?? t.owner.since,
            handoff: {
              from: t.owner.label,
              released: (t.owner.pickup ?? [])
                .map((r) => `${r.name} ${r.branch}: ${softReleaseLine(r, t.owner?.label)}`)
                .join("; "),
            },
          },
        ]
      : [],
  );
  const newest = (a: DashboardAttention, b: DashboardAttention) => b.at - a.at;
  const attentionAll = [
    ...decisions.filter((row) => row.decision?.type === "blocker").toSorted(newest),
    ...[...cleared.values()].toSorted(newest),
    ...handoffs.toSorted(newest),
    ...decisions.filter((row) => row.decision?.type !== "blocker").toSorted(newest),
  ];
  const attention = await Promise.all(
    attentionAll.slice(0, DASHBOARD_LIMITS.attention).map(async (row) => {
      const t = byId.get(row.taskId);
      return row.kind === "decision" || !t ? row : { ...row, next: nextStep(await planOf(t)) };
    }),
  );

  const finished = all
    .filter((t) => t.status === "done" && !t.dropped)
    .map((t) => ({ t, at: t.doneAt ?? t.doneEvidence?.at ?? t.updatedAt }))
    .toSorted((a, b) => b.at - a.at)
    .slice(0, DASHBOARD_LIMITS.finished)
    .map(({ t, at }): DashboardFinished => {
      const evidence = t.doneEvidence;
      const on = evidence?.repos[0] ?? t.repoState?.[0];
      const branch = on
        ? branchesOf
            .get(featureOf(t).id)
            ?.find((b) => branchKey(b.name, b.branch) === branchKey(on.name, on.branch))
        : undefined;
      const holder = [t, ...chainOf(t).toReversed()].find((x) => x.owner);
      const released =
        holder?.owner?.state === "soft"
          ? (holder.owner.pickup?.find((r) => !on || r.name === on.name) ?? null)
          : null;
      return {
        id: t.id,
        title: t.title,
        level: levelOf(t),
        bug: !!t.bug,
        at,
        path: pathOf(t),
        proof: evidence?.review
          ? evidence.review.ok
            ? "reviewed"
            : "review-failed"
          : evidence?.check
            ? evidence.check.exitCode === 0
              ? "check-passed"
              : "check-failed"
            : "none",
        notPushed: branch && branch.source !== "none" ? (branch.ahead ?? null) : null,
        pr: branch?.pr ?? null,
        softRelease: released?.pushed ?? null,
      };
    });

  return {
    at: now,
    since: {
      ...activitySince(record, all, from),
      at: from,
      first: mark === null,
      notPushed: everyBranch.filter(unmerged).reduce((n, b) => n + (b.ahead ?? 0), 0),
    },
    resume: resume ?? null,
    also,
    attention,
    attentionCount: attentionAll.length,
    features: features
      .toSorted((a, b) => Number(b.starredAt !== undefined) - Number(a.starredAt !== undefined))
      .slice(0, DASHBOARD_LIMITS.features)
      .map(standing),
    notRemote: local.slice(0, DASHBOARD_LIMITS.branches),
    notRemoteCount: local.length,
    branchesCheckedAt,
    starred: all
      .filter((t) => t.starredAt)
      .toSorted((a, b) => (b.starredAt ?? 0) - (a.starredAt ?? 0))
      .slice(0, DASHBOARD_LIMITS.starred)
      .map((t) => ({ ...ref(t), level: levelOf(t), path: pathOf(t) })),
    threads: sessions
      .filter((s) => s.status !== "ended" && !s.assistant)
      .slice(0, DASHBOARD_LIMITS.threads)
      .map((s) => chatOf(s, now)),
    finished,
  };
}
