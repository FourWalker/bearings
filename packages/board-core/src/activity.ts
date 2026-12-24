/**
 * A board's bounded record of what happened on it. It is written when a task is saved, from the
 * difference with the copy on disk, so every writer is covered and no model writes it.
 *
 * @module board-core/activity
 */
import { softReleaseLine } from "./branch.ts";
import type { Phase, Task } from "./types.ts";

export type ActivityKind =
  | "created"
  | "finished"
  | "phaseClosed"
  | "blockerCleared"
  | "decisionAsked"
  | "decisionSettled"
  | "softRelease";

export interface Activity {
  readonly at: number;
  readonly kind: ActivityKind;
  /** The item it happened to; for a cleared blocker, the task that was blocked. */
  readonly taskId: string;
  /** The item's title then, kept so the record reads without the item. */
  readonly title: string;
  /** The phase or decision id, or the finished task that had blocked this one. */
  readonly ref?: string | undefined;
  /** The phase's name, the decision's title, the blocker's title, or what was soft-released. */
  readonly detail?: string | undefined;
  /** A cleared blocker: how many other blockers of the task are still open. */
  readonly left?: number | undefined;
}

// As `activePhases` in phase.ts, which the store (the writer of this record) can't import back.
const activePhases = (task: Task): ReadonlyArray<Phase> =>
  task.flow === "phases" ? (task.phases ?? []) : [];

/** The newest entries a board keeps; older ones are dropped as new ones arrive. */
export const ACTIVITY_KEPT = 300;

/** What saving `next` over `prev` (null: the item is new) adds to the record. */
export function activityOf(prev: Task | null, next: Task, at: number): Activity[] {
  const base = { at, taskId: next.id, title: next.title };
  const out: Activity[] = [];
  if (!prev) out.push({ ...base, kind: "created" });
  if (next.status === "done" && prev?.status !== "done" && !next.dropped)
    out.push({ ...base, kind: "finished" });
  // From the stored phases, not the ones in force: Standard flow keeps them, and going back to
  // Phases must not read as closing them again.
  const closedBefore = new Set((prev?.phases ?? []).filter((p) => p.closedAt).map((p) => p.id));
  for (const phase of activePhases(next))
    if (phase.closedAt && !closedBefore.has(phase.id))
      out.push({ ...base, kind: "phaseClosed", ref: phase.id, detail: phase.name });
  const before = new Map((prev?.decisions ?? []).map((d) => [d.id, d]));
  for (const decision of next.decisions ?? []) {
    const was = before.get(decision.id);
    if (!was && decision.status === "open")
      out.push({ ...base, kind: "decisionAsked", ref: decision.id, detail: decision.title });
    if (was?.status === "open" && decision.status !== "open")
      out.push({ ...base, kind: "decisionSettled", ref: decision.id, detail: decision.title });
  }
  if (next.owner?.state === "soft" && prev?.owner?.state !== "soft")
    out.push({
      ...base,
      kind: "softRelease",
      detail: (next.owner.pickup ?? [])
        .map((r) => `${r.name} ${r.branch}: ${softReleaseLine(r, next.owner?.label)}`)
        .join("; "),
    });
  return out;
}

/** "Blocker cleared" for each open task that `finished` was blocking. */
export function blockersClearedBy(
  finished: Task,
  all: ReadonlyArray<Task>,
  at: number,
): Activity[] {
  const open = new Set(all.filter((t) => t.status !== "done").map((t) => t.id));
  open.delete(finished.id);
  return all.flatMap((task): Activity[] => {
    const blockers = (task.links ?? []).filter((l) => l.type === "blocked_by");
    if (!open.has(task.id) || !blockers.some((l) => l.to === finished.id)) return [];
    const left = blockers.filter((l) => open.has(l.to)).length;
    return [
      {
        at,
        kind: "blockerCleared",
        taskId: task.id,
        title: task.title,
        ref: finished.id,
        detail: finished.title,
        ...(left ? { left } : {}),
      },
    ];
  });
}

/** Whether `value` read from the record's file is an entry; anything else in it is skipped. */
export const isActivity = (value: unknown): value is Activity =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Activity).at === "number" &&
  typeof (value as Activity).kind === "string" &&
  typeof (value as Activity).taskId === "string";

/** The record with `added` at its end, cut to the newest `ACTIVITY_KEPT`. */
export const withActivity = (
  record: ReadonlyArray<Activity>,
  added: ReadonlyArray<Activity>,
): Activity[] => [...record, ...added].slice(-ACTIVITY_KEPT);

/** One person's visits to a board's Dashboard. */
export interface Visit {
  /** The last time the Dashboard was read. */
  seenAt: number;
  /** Where "since you were last here" counts from: when the visit before this one ended. */
  since: number | null;
}

/** A Dashboard left alone this long has been left: the next read starts a new visit. */
export const VISIT_GAP_MS = 30 * 60_000;
/** Reads inside one visit move `seenAt` at most this often, so a polling page writes little. */
const VISIT_STAMP_MS = 60_000;

/**
 * The visit after a read at `now`, and whether it needs saving. A refresh or a second window
 * inside the same visit keeps `since`, so the counts don't drop to zero while the person looks.
 */
export function visitAt(
  visit: Visit | null,
  now: number,
): { readonly visit: Visit; readonly changed: boolean } {
  if (!visit || !Number.isFinite(visit.seenAt))
    return { visit: { seenAt: now, since: null }, changed: true };
  if (now - visit.seenAt > VISIT_GAP_MS)
    return { visit: { seenAt: now, since: visit.seenAt }, changed: true };
  if (now - visit.seenAt >= VISIT_STAMP_MS)
    return { visit: { ...visit, seenAt: now }, changed: true };
  return { visit, changed: false };
}

/** The mark a read at `now` counts from without being a visit itself (a hidden window, a briefing). */
export const visitMark = (visit: Visit | null, now: number): number | null =>
  !visit || !Number.isFinite(visit.seenAt)
    ? null
    : now - visit.seenAt > VISIT_GAP_MS
      ? visit.seenAt
      : visit.since;

export interface ActivitySince {
  readonly finished: number;
  readonly blockersCleared: number;
  readonly decisionsAsked: number;
  readonly decisionsSettled: number;
  readonly phasesClosed: number;
  readonly softReleases: number;
  /** New items, by the feature and (in Phases flow) the feature's phase they were added to. */
  readonly added: ReadonlyArray<{
    readonly featureId: string;
    readonly feature: string;
    readonly phase: string | null;
    readonly count: number;
  }>;
}

/** The chain from the feature down to `task`, the feature first. */
const chainTo = (task: Task, byId: ReadonlyMap<string, Task>): Task[] => {
  const chain: Task[] = [];
  for (let cur: Task | undefined = task; cur && !chain.includes(cur);) {
    chain.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return chain;
};

/**
 * The entries after `since` that are still true of `tasks`, each once: a finished task that was
 * reopened, a closed phase that was reopened, or an asked decision already settled is left out.
 */
export function activityStillTrue(
  record: ReadonlyArray<Activity>,
  tasks: ReadonlyArray<Task>,
  since: number,
): Activity[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const seen = new Set<string>();
  return record.filter((entry) => {
    const task = byId.get(entry.taskId);
    const key = `${entry.kind}
${entry.taskId}
${entry.ref ?? ""}`;
    if (entry.at <= since || !task || seen.has(key)) return false;
    seen.add(key);
    const decision = task.decisions?.find((d) => d.id === entry.ref);
    switch (entry.kind) {
      case "created":
        return true;
      case "finished":
        return task.status === "done";
      case "blockerCleared": {
        const blockers = (task.links ?? []).filter((l) => l.type === "blocked_by");
        // Still true: the link stands, that blocker is still done, and no other one is open.
        return (
          task.status !== "done" &&
          blockers.some((l) => l.to === entry.ref) &&
          blockers.every((l) => byId.get(l.to)?.status === "done" || !byId.has(l.to))
        );
      }
      case "decisionAsked":
        return decision?.status === "open";
      case "decisionSettled":
        return !!decision && decision.status !== "open";
      case "phaseClosed":
        return activePhases(task).some((p) => p.id === entry.ref && p.closedAt);
      case "softRelease":
        return task.owner?.state === "soft";
    }
    return false;
  });
}

/** What the record holds after `since` that is still true of `tasks` (see `activityStillTrue`). */
export function activitySince(
  record: ReadonlyArray<Activity>,
  tasks: ReadonlyArray<Task>,
  since: number,
): ActivitySince {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const counts = {
    finished: 0,
    blockersCleared: 0,
    decisionsAsked: 0,
    decisionsSettled: 0,
    phasesClosed: 0,
    softReleases: 0,
  };
  const counted = {
    finished: "finished",
    blockerCleared: "blockersCleared",
    decisionAsked: "decisionsAsked",
    decisionSettled: "decisionsSettled",
    phaseClosed: "phasesClosed",
    softRelease: "softReleases",
  } as const;
  const added = new Map<
    string,
    { featureId: string; feature: string; phase: string | null; count: number }
  >();
  for (const entry of activityStillTrue(record, tasks, since)) {
    if (entry.kind !== "created") {
      counts[counted[entry.kind]]++;
      continue;
    }
    const task = byId.get(entry.taskId);
    const [feature, under] = task ? chainTo(task, byId) : [];
    // A new feature is on the feature list itself; only what was added under one is counted.
    if (!feature || !under) continue;
    const phase = activePhases(feature).find((p) => p.id === under.phaseId)?.name ?? null;
    const key = `${feature.id}
${phase ?? ""}`;
    const row = added.get(key) ?? {
      featureId: feature.id,
      feature: feature.title,
      phase,
      count: 0,
    };
    row.count++;
    added.set(key, row);
  }
  return { ...counts, added: [...added.values()] };
}
