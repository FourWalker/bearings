/**
 * The compact snapshot a catch-up is written from: what moved on each feature while the person was
 * away, what it came to, and what waits on them. Built by picking fields, so no chat text (thread
 * titles, prompts, messages) and no Dev Notes ever reach it.
 *
 * @module board-core/briefing
 */
import { activityStillTrue } from "./activity.ts";
import { activePhases, phaseProgress } from "./phase.ts";
import { nextStep } from "./plan.ts";
import { type BoardStore, decisionType, levelOf } from "./store.ts";
import type { Task } from "./types.ts";

const DAY_MS = 86_400_000;

/** The most rows each part of the snapshot holds, so it stays small on any board. */
export const BRIEFING_LIMITS = {
  features: 8,
  rows: 8,
  waiting: 6,
  quiet: 10,
  text: 220,
} as const;

export interface BriefingSnapshot {
  readonly at: number;
  /** Where the snapshot counts from: when the person last looked, else a day before `at`. */
  readonly since: number;
  /** How many tasks moved since then. */
  readonly changes: number;
  /** The snapshot as the model reads it. */
  readonly text: string;
  /** The item each `[n]` in `text` stands for, so what the model writes can link to it. */
  readonly refs: ReadonlyArray<string>;
}

const clip = (text: string, max: number = BRIEFING_LIMITS.text): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
};
/** A step note as one line: no headings, marks or comments. */
const plain = (markdown: string) =>
  clip(
    markdown
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/^#+ .*$/gm, " ")
      .replace(/[*_`>]/g, ""),
  );
const more = (shown: number, all: number) => (all > shown ? ` (+${all - shown} more)` : "");
const span = (ms: number) => {
  const hours = Math.max(1, Math.round(ms / 3_600_000));
  return hours < 48 ? `${hours} hour${hours === 1 ? "" : "s"}` : `${Math.round(hours / 24)} days`;
};
const workedAt = (t: Task) => Math.max(t.lastActionAt ?? 0, t.lastAction?.at ?? 0);
const finishedAt = (t: Task) => t.doneAt ?? t.doneEvidence?.at ?? t.updatedAt;

/**
 * Reads the snapshot of board `boardId` at `now`, with what moved after `since` (null: the last
 * day). It is not a visit, so the person's "since you were last here" is left alone.
 */
export async function readBriefingSnapshot(
  store: BoardStore,
  boardId: string,
  now: number,
  since: number | null,
): Promise<BriefingSnapshot | null> {
  if (!(await store.loadRegistry()).boards.some((b) => b.id === boardId)) return null;
  const from = since ?? now - DAY_MS;
  const all = (await store.listTasks(boardId)).toSorted((a, b) => a.createdAt - b.createdAt);
  const byId = new Map(all.map((t) => [t.id, t]));
  const record = activityStillTrue(await store.readActivity(boardId), all, from);
  const cleared = new Map(
    record.filter((e) => e.kind === "blockerCleared").map((e) => [e.taskId, e.detail ?? ""]),
  );
  const refs: string[] = [];
  const ref = (t: Task) => {
    const held = refs.indexOf(t.id);
    return `[${held >= 0 ? held + 1 : refs.push(t.id)}]`;
  };
  const featureOf = (t: Task): Task => {
    const seen = new Set<string>();
    let at = t;
    while (at.parentId && !seen.has(at.id)) {
      seen.add(at.id);
      const parent = byId.get(at.parentId);
      if (!parent) break;
      at = parent;
    }
    return at;
  };
  const trees = new Map<string, Task[]>();
  for (const t of all) {
    const feature = featureOf(t);
    trees.set(feature.id, [...(trees.get(feature.id) ?? []), t]);
  }
  const moved = (t: Task) =>
    (t.status === "done" ? finishedAt(t) > from : workedAt(t) > from) ||
    t.createdAt > from ||
    cleared.has(t.id) ||
    (t.decisions ?? []).some((d) => (d.decidedAt ?? d.at) > from);

  /** Open decisions that hold work, with what they ask. */
  const asked = (t: Task) =>
    (t.decisions ?? []).flatMap((d) => {
      const type = decisionType(d);
      if (d.status !== "open" || (type !== "blocker" && type !== "mandatory")) return [];
      // It opens on the item it is filed on, which is where it can be answered.
      return [
        `- ${ref(t)} waits on the developer${type === "blocker" ? ", work is stopped" : ""}: ${clip(d.title)}${d.options ? ` Options: ${clip(d.options)}` : ""} (asked ${span(now - d.at)} ago)`,
      ];
    });
  const rowsOf = async (feature: Task, tree: ReadonlyArray<Task>): Promise<string[]> => {
    const rows: string[] = [];
    for (const t of tree.filter((x) => x.status === "done" && finishedAt(x) > from)) {
      if (t.dropped) {
        rows.push(`- ${ref(t)} closed as not needed: ${t.title}. ${clip(t.dropped.why)}`);
        continue;
      }
      const result = t.doneNote ?? t.lastAction?.text ?? "";
      const evidence = t.doneEvidence;
      const wrong =
        evidence?.review?.ok === false
          ? " A review found a problem with it."
          : (evidence?.check?.exitCode ?? 0) !== 0
            ? " Its last check failed."
            : "";
      rows.push(
        `- ${ref(t)} finished: ${t.title}.${result ? ` Result: ${clip(result)}` : ""}${wrong}`,
      );
    }
    const worked = tree
      .filter((t) => t.status !== "done" && workedAt(t) > from)
      .toSorted((a, b) => workedAt(b) - workedAt(a));
    for (const t of worked) {
      const next = nextStep(await store.readText(store.planPath(boardId, t.id)));
      const [note] = await store.stepNoteTimes(boardId, t.id);
      const said =
        note && note.at > from
          ? plain(await store.readText(store.stepHandoffPath(boardId, t.id, note.step)))
          : "";
      rows.push(
        `- ${ref(t)} in progress: ${t.title}.${t.lastAction ? ` Last: ${clip(t.lastAction.text)}` : ""}${said ? ` Note: ${said}` : ""}${next ? ` Next: ${clip(next.text)}` : ""}`,
      );
    }
    for (const t of tree.filter((x) => cleared.has(x.id)))
      rows.push(`- ${ref(t)} can start now: ${t.title}, because ${cleared.get(t.id)} finished`);
    const added = tree.filter(
      (t) =>
        t.id !== feature.id && t.createdAt > from && t.status !== "done" && workedAt(t) <= from,
    );
    if (added.length)
      rows.push(
        `- added: ${added
          .slice(0, 4)
          .map((t) => `${ref(t)} ${t.title}`)
          .join("; ")}${more(4, added.length)}`,
      );
    for (const e of record.filter((x) => x.kind === "decisionSettled")) {
      const d = tree.find((t) => t.id === e.taskId)?.decisions?.find((x) => x.id === e.ref);
      if (d) rows.push(`- decided: ${clip(d.title)} Answer: ${clip(d.verdict || d.status)}`);
    }
    return rows;
  };
  const standing = (feature: Task, tree: ReadonlyArray<Task>) => {
    const parents = new Set(tree.map((t) => t.parentId));
    const leaves = tree.filter((t) => t.id !== feature.id && !t.dropped && !parents.has(t.id));
    const phases = activePhases(feature).length
      ? phaseProgress(
          feature,
          tree.filter((t) => t.id !== feature.id),
        )
      : [];
    const phase = phases.find((p) => p.standing === "current");
    return [
      feature.status === "active" ? "" : feature.status,
      phase ? `phase ${phase.n} of ${phases.length}, ${phase.phase.name}` : "",
      leaves.length
        ? `${leaves.filter((t) => t.status === "done").length} of ${leaves.length} tasks done`
        : "",
    ]
      .filter(Boolean)
      .join("; ");
  };

  const lines = [`The developer last looked ${span(now - from)} ago.`, "", "What moved since:"];
  const features = all
    .filter((t) => trees.has(t.id))
    .map((feature) => {
      const tree = trees.get(feature.id) ?? [];
      return { feature, tree, at: Math.max(...tree.map(workedAt)), moved: tree.some(moved) };
    })
    .toSorted((a, b) => b.at - a.at);
  const active = features.filter((f) => f.moved);
  for (const { feature, tree } of active.slice(0, BRIEFING_LIMITS.features)) {
    const waits = tree.filter((t) => t.status !== "done").flatMap(asked);
    const rows = [...waits, ...(await rowsOf(feature, tree))];
    lines.push(
      "",
      `${ref(feature)} ${feature.title}${levelOf(feature) === 1 && feature.kind === "backlog" ? " (small fixes)" : ""}${feature.description ? `. What it is for: ${clip(feature.description)}` : ""}`,
      `Stands at: ${standing(feature, tree) || "no tasks yet"}`,
      ...rows.slice(0, BRIEFING_LIMITS.rows),
    );
    if (rows.length > BRIEFING_LIMITS.rows)
      lines.push(`- (+${rows.length - BRIEFING_LIMITS.rows} more)`);
  }
  if (!active.length) lines.push("nothing moved");
  if (active.length > BRIEFING_LIMITS.features)
    lines.push(
      `Also moved: ${active
        .slice(BRIEFING_LIMITS.features)
        .map((f) => f.feature.title)
        .join(", ")}`,
    );

  const still = features.filter((f) => !f.moved && f.feature.status !== "done");
  const older = still.flatMap((f) => f.tree.filter((t) => t.status !== "done").flatMap(asked));
  if (older.length)
    lines.push(
      "",
      "Waiting on the developer from before:",
      ...older.slice(0, BRIEFING_LIMITS.waiting),
      ...(older.length > BRIEFING_LIMITS.waiting
        ? [`- (+${older.length - BRIEFING_LIMITS.waiting} more)`]
        : []),
    );
  if (still.length)
    lines.push(
      "",
      `Did not move: ${still
        .slice(0, BRIEFING_LIMITS.quiet)
        .map(
          (f) =>
            `${f.feature.title} (${f.feature.status === "paused" ? "paused" : f.at ? `last worked on ${span(now - f.at)} ago` : "not started"})`,
        )
        .join(", ")}${more(BRIEFING_LIMITS.quiet, still.length)}`,
    );
  return { at: now, since: from, changes: all.filter(moved).length, text: lines.join("\n"), refs };
}

/** One thing a catch-up says, and the item it is about when it names one. */
export interface BriefingPoint {
  readonly taskId: string | null;
  readonly text: string;
}

/** A catch-up as the screen draws it: the gist, what happened, and where to start. */
export interface BriefingRecap {
  readonly headline: string;
  readonly points: ReadonlyArray<BriefingPoint>;
  readonly start: BriefingPoint | null;
}

/**
 * A board's catch-up (Tack's briefing), kept beside its activity record. Not part of a board file
 * export: it is written from the board, so a copy writes its own.
 */
export interface StoredBriefing {
  /** The last one written as plain text, and when and by which model; null before the first. */
  readonly text: string | null;
  readonly at: number | null;
  readonly model: { readonly instanceId: string; readonly model: string } | null;
  /** The same in parts, and the time it counts from; null for one written before recaps. */
  readonly recap: BriefingRecap | null;
  readonly since: number | null;
  /** The visit the last automatic run was for, by when the visit before it ended (0: the first). */
  readonly visit: number | null;
  /** The last run that failed since `at`; the text and time above stay as they were. */
  readonly failed: { readonly at: number; readonly detail: string } | null;
}

export const NO_BRIEFING: StoredBriefing = {
  text: null,
  at: null,
  model: null,
  recap: null,
  since: null,
  visit: null,
  failed: null,
};

const briefingPath = (store: BoardStore, boardId: string) =>
  `${store.projectDir(boardId)}/briefing.json`;

const str = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const rec = (v: unknown) =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const point = (v: unknown): BriefingPoint[] => {
  const text = str(rec(v)?.text);
  return text ? [{ taskId: str(rec(v)?.taskId), text }] : [];
};

/** The board's stored catch-up; a missing or damaged file reads as none. */
export async function readBriefing(store: BoardStore, boardId: string): Promise<StoredBriefing> {
  const raw = rec(await store.readJson<unknown>(briefingPath(store, boardId), null));
  if (!raw) return NO_BRIEFING;
  const model = rec(raw.model);
  const failed = rec(raw.failed);
  const recap = rec(raw.recap);
  const headline = str(recap?.headline);
  const instanceId = str(model?.instanceId);
  const modelId = str(model?.model);
  const failedAt = num(failed?.at);
  return {
    text: str(raw.text),
    at: num(raw.at),
    model: instanceId && modelId ? { instanceId, model: modelId } : null,
    recap: headline
      ? {
          headline,
          points: Array.isArray(recap?.points) ? recap.points.flatMap(point) : [],
          start: point(recap?.start)[0] ?? null,
        }
      : null,
    since: num(raw.since),
    visit: num(raw.visit),
    failed: failedAt === null ? null : { at: failedAt, detail: str(failed?.detail) ?? "" },
  };
}

export function saveBriefing(
  store: BoardStore,
  boardId: string,
  briefing: StoredBriefing,
): Promise<void> {
  return store.writeJson(briefingPath(store, boardId), briefing);
}

/** How many changes since `since` are still true: how far behind the board a catch-up is. */
export async function briefingChanges(
  store: BoardStore,
  boardId: string,
  since: number | null,
): Promise<number> {
  if (since === null) return 0;
  const all = await store.listTasks(boardId);
  return activityStillTrue(await store.readActivity(boardId), all, since).length;
}
