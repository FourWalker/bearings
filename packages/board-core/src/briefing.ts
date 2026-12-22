// oxlint-disable effecttsgo/global-date -- board-core is plain TypeScript shared with the CLI and desktop, with no Effect runtime.
/**
 * The compact snapshot of a board a briefing is written from: the Dashboard's own read, plus
 * what is still blocked and what changed since the last briefing. Built by picking fields, so no
 * chat text (thread titles, prompts, messages) and no Dev Notes ever reach it.
 *
 * @module board-core/briefing
 */
import { type Activity, activityStillTrue } from "./activity.ts";
import { type BoardDashboard, type DashboardRef, readDashboard } from "./dashboard.ts";
import type { BoardStore } from "./store.ts";
import type { Task } from "./types.ts";

const DAY_MS = 86_400_000;

/** The most rows each part of the snapshot holds, so it stays small on any board. */
export const BRIEFING_LIMITS = {
  features: 12,
  attention: 8,
  blocked: 8,
  branches: 8,
  changes: 20,
} as const;

export interface BriefingSnapshot {
  readonly at: number;
  /** Where "changes since" counts from: the last briefing, else a day before `at`. */
  readonly since: number;
  /** How many changes since then are still true, of which `text` lists the first few. */
  readonly changes: number;
  /** The snapshot as the model reads it. */
  readonly text: string;
  /** A fingerprint of the board's state in `text`, without its changes: equal means nothing moved. */
  readonly basis: string;
}

const CHANGES_HEADING = "\n\nChanges in the last ";

/** FNV-1a over the text: short enough to store, and only compared for equality. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

const CHANGE_LINE: Record<Activity["kind"], (e: Activity) => string> = {
  created: (e) => `Added: ${e.title}`,
  finished: (e) => `Finished: ${e.title}`,
  phaseClosed: (e) => `Phase closed on ${e.title}: ${e.detail ?? ""}`,
  blockerCleared: (e) =>
    `No longer blocked: ${e.title} (${e.detail ?? "its blocker"} finished${e.left ? `, ${e.left} other blocker(s) still open` : ""})`,
  decisionAsked: (e) => `Decision asked on ${e.title}: ${e.detail ?? ""}`,
  decisionSettled: (e) => `Decision settled on ${e.title}: ${e.detail ?? ""}`,
  softRelease: (e) => `Soft release of ${e.title}: ${e.detail ?? ""}`,
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const trail = (path: ReadonlyArray<DashboardRef>) =>
  path.length ? ` (${path.map((p) => p.title).join(" › ")})` : "";
const more = (shown: number, all: number) => (all > shown ? ` (+${all - shown} more)` : "");

/** The snapshot's text, from a Dashboard read, the board's blocked tasks and the changes since. */
export function briefingText(
  dash: BoardDashboard,
  blocked: ReadonlyArray<{ readonly title: string; readonly waitsOn: ReadonlyArray<string> }>,
  changes: ReadonlyArray<Activity>,
  since: number,
): string {
  const lines: string[] = [];
  const hours = Math.max(1, Math.round((dash.at - since) / 3_600_000));
  const section = (title: string, rows: ReadonlyArray<string>, empty?: string) => {
    if (!rows.length && !empty) return;
    lines.push("", `${title}:`, ...(rows.length ? rows.map((r) => `- ${r}`) : [`- ${empty}`]));
  };

  const r = dash.resume;
  if (r) {
    const parts = [`Continue: ${r.title}${trail(r.path)}`];
    if (r.phase) parts.push(`phase ${r.phase.n} of ${r.phase.of}, ${r.phase.name}`);
    if (r.lastAction) parts.push(`last done: ${r.lastAction.text}`);
    if (r.next) parts.push(`next: ${r.next.id} – ${r.next.text}`);
    lines.push(parts.join("; "));
  } else lines.push("Continue: no work in progress.");

  const features = dash.features
    .filter((f) => f.status !== "done")
    .slice(0, BRIEFING_LIMITS.features);
  section(
    "Features",
    features.map((f) => {
      const parts = [f.title + (f.kind === "backlog" ? " (backlog)" : "")];
      if (f.status === "paused") parts.push("paused");
      if (f.phases.length)
        parts.push(
          f.phase
            ? `phase ${f.phase.n} of ${f.phases.length}, ${f.phase.name}: ${f.done} of ${f.total} done`
            : "every phase closed",
        );
      else parts.push(`${f.done} of ${f.total} done`);
      if (f.openCount)
        parts.push(
          `${f.phase ? "holds the phase open" : "open"}: ${f.open.map((o) => o.title).join(", ")}${more(f.open.length, f.openCount)}`,
        );
      const b = f.branches;
      const branch = [
        b.notPushed ? plural(b.notPushed, "commit") + " not pushed" : "",
        b.uncommitted ? plural(b.uncommitted, "file") + " not committed" : "",
        b.prOpen ? plural(b.prOpen, "pull request") + " open" : "",
      ].filter(Boolean);
      if (branch.length) parts.push(branch.join(", "));
      return parts.join("; ");
    }),
    "none open",
  );

  section(
    "Needs the owner",
    dash.attention.slice(0, BRIEFING_LIMITS.attention).map((a) => {
      if (a.decision)
        return `${a.decision.type === "blocker" ? "Blocking decision" : "Required decision"} on ${a.title}: ${a.decision.title}`;
      if (a.blocker) return `${a.title}${trail(a.path)} can start: ${a.blocker.title} finished`;
      return `${a.title}${trail(a.path)} was handed over by ${a.handoff?.from ?? "another copy"}: ${a.handoff?.released ?? ""}`;
    }),
  );
  if (dash.attentionCount > BRIEFING_LIMITS.attention)
    lines.push(`- (+${dash.attentionCount - BRIEFING_LIMITS.attention} more)`);

  section(
    "Blocked",
    blocked.map((b) => `${b.title}: waits on ${b.waitsOn.join(", ")}`),
  );

  section(
    "Not on the remote",
    dash.notRemote.slice(0, BRIEFING_LIMITS.branches).map((b) => {
      const parts = [`${b.name} ${b.branch} (${b.feature})`];
      if (b.ahead) parts.push(plural(b.ahead, "commit") + " not pushed");
      if (b.dirty) parts.push(plural(b.dirty, "file") + " not committed");
      parts.push(b.pushed ? `pullable @ ${b.pushed.slice(0, 7)}` : "never pushed");
      if (b.pr) parts.push(`pull request #${b.pr.number} ${b.pr.state}`);
      return parts.join("; ");
    }),
  );
  if (dash.notRemoteCount > BRIEFING_LIMITS.branches)
    lines.push(`- (+${dash.notRemoteCount - BRIEFING_LIMITS.branches} more)`);

  section(
    `${CHANGES_HEADING.trimStart()}${plural(hours, "hour")}`,
    changes.slice(-BRIEFING_LIMITS.changes).map((e) => CHANGE_LINE[e.kind](e)),
    "nothing changed",
  );
  if (changes.length > BRIEFING_LIMITS.changes)
    lines.push(`- (+${changes.length - BRIEFING_LIMITS.changes} older)`);
  return lines.join("\n");
}

/** Open tasks still waiting on an open task, with what they wait on. */
function blockedOf(all: ReadonlyArray<Task>) {
  const byId = new Map(all.map((t) => [t.id, t]));
  return all
    .filter((t) => t.status === "active")
    .flatMap((t) => {
      const waitsOn = (t.links ?? [])
        .filter((l) => l.type === "blocked_by")
        .flatMap((l) => {
          const blocker = byId.get(l.to);
          return blocker && blocker.status !== "done" ? [blocker.title] : [];
        });
      return waitsOn.length ? [{ title: t.title, waitsOn }] : [];
    })
    .slice(0, BRIEFING_LIMITS.blocked);
}

/**
 * Reads the snapshot of board `boardId` at `now`, with changes after `since` (null: the last
 * day). It is not a visit, so the person's "since you were last here" is left alone.
 */
export async function readBriefingSnapshot(
  store: BoardStore,
  boardId: string,
  now: number,
  since: number | null,
): Promise<BriefingSnapshot | null> {
  const dash = await readDashboard(store, boardId, now, false);
  if (!dash) return null;
  const from = since ?? now - DAY_MS;
  const all = await store.listTasks(boardId);
  const changes = activityStillTrue(await store.readActivity(boardId), all, from);
  const text = briefingText(dash, blockedOf(all), changes, from);
  const cut = text.indexOf(CHANGES_HEADING);
  return {
    at: now,
    since: from,
    changes: changes.length,
    text,
    basis: fingerprint(cut === -1 ? text : text.slice(0, cut)),
  };
}

/**
 * A board's Tack briefing, kept beside its activity record. Not part of a board file export: it
 * is written from the board, so a copy writes its own.
 */
export interface StoredBriefing {
  /** The last briefing written, and when and by which model; null before the first. */
  readonly text: string | null;
  readonly at: number | null;
  readonly model: { readonly instanceId: string; readonly model: string } | null;
  /** The snapshot's `basis` the text was written from. */
  readonly basis: string | null;
  /** The server's local day ("2026-12-02") of the last daily run, written or skipped. */
  readonly day: string | null;
  /** The last run that failed since `at`; the text and time above stay as they were. */
  readonly failed: { readonly at: number; readonly detail: string } | null;
}

export const NO_BRIEFING: StoredBriefing = {
  text: null,
  at: null,
  model: null,
  basis: null,
  day: null,
  failed: null,
};

const briefingPath = (store: BoardStore, boardId: string) =>
  `${store.projectDir(boardId)}/briefing.json`;

const str = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const rec = (v: unknown) =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** The board's stored briefing; a missing or damaged file reads as none. */
export async function readBriefing(store: BoardStore, boardId: string): Promise<StoredBriefing> {
  const raw = rec(await store.readJson<unknown>(briefingPath(store, boardId), null));
  if (!raw) return NO_BRIEFING;
  const model = rec(raw.model);
  const failed = rec(raw.failed);
  const instanceId = str(model?.instanceId);
  const modelId = str(model?.model);
  const failedAt = num(failed?.at);
  return {
    text: str(raw.text),
    at: num(raw.at),
    model: instanceId && modelId ? { instanceId, model: modelId } : null,
    basis: str(raw.basis),
    day: str(raw.day),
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

/** The server's local calendar day of `ms`, as "2026-12-02": the briefing's day. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** How many changes since `since` are still true: the card's "N changes since". */
export async function briefingChanges(
  store: BoardStore,
  boardId: string,
  since: number | null,
): Promise<number> {
  if (since === null) return 0;
  const all = await store.listTasks(boardId);
  return activityStillTrue(await store.readActivity(boardId), all, since).length;
}
