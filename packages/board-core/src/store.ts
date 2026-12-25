/**
 * Reads and writes the board folder (`~/.claude-board`): the registry, each board's tasks, plans,
 * handoffs and chat records. Layout: the board repo's docs/DATA-LAYOUT.md.
 *
 * @module board-core/store
 */
import {
  type Activity,
  activityOf,
  blockersClearedBy,
  isActivity,
  type Visit,
  visitAt,
  visitMark,
  withActivity,
} from "./activity.ts";
import { type BoardClock, type BoardIO, systemClock } from "./io.ts";
import { mergeRecords } from "./merge.ts";
import { isInside, norm, safeFileName } from "./text.ts";
import type {
  Board,
  Decision,
  DecisionType,
  Level,
  MergeMode,
  Registry,
  Root,
  Session,
  Task,
} from "./types.ts";

export const LEVEL_NAME = { 1: "master task", 2: "module", 3: "task" } as const;
export const levelOf = (t: Pick<Task, "level">): Level =>
  t.level === 2 || t.level === 3 ? t.level : 1;

export const DECISION_TYPES = ["blocker", "mandatory", "optional", "feature"] as const;
export const decisionType = (decision: Pick<Decision, "type" | "rec">): DecisionType =>
  decision.type ?? (decision.rec ? "optional" : "mandatory");

/**
 * The merge mode a task works under: the nearest feature or module in `chain` (the task first,
 * then its parents) that set one, else the board's. `from` is null for the board's.
 */
export function mergeOf(
  board: Pick<Board, "merge"> | null | undefined,
  chain: ReadonlyArray<Task>,
): (MergeMode & { readonly from: Task | null }) | null {
  const from = chain.find((t) => t.merge && levelOf(t) !== 3);
  if (from?.merge) return { ...from.merge, from };
  return board?.merge ? { ...board.merge, from: null } : null;
}

/** A merge mode as typed by a person, or the reason it can't be saved. */
export function cleanMerge(merge: MergeMode): MergeMode | string {
  const target = merge.target.trim();
  if (!target) return "Name the branch finished work is merged into.";
  if (/[\s~^:?*[\\]|\.\.|^-/.test(target)) return `"${target}" is not a branch name.`;
  return { mode: merge.mode === "request" ? "request" : "direct", target };
}

const pathSegment = (id: string): string => {
  if (!id || id === "." || id === ".." || safeFileName(id) !== id)
    throw new Error("Invalid board or task id.");
  return id;
};

/** The board whose root contains `cwd`; the deepest root wins. */
export function findBoard(reg: Registry, cwd: string): { board: Board; root: Root } | null {
  let best: { board: Board; root: Root } | null = null;
  for (const b of reg.boards)
    for (const r of b.roots)
      if (isInside(cwd, r.path) && (!best || norm(r.path).length > norm(best.root.path).length))
        best = { board: b, root: r };
  return best;
}

// One write at a time per file, in the order asked for, whichever store in the process makes it:
// the server runs several stores over one board home.
const writing = new Map<string, Promise<void>>();

function inTurn<A>(path: string, write: () => Promise<A>): Promise<A> {
  const result = (writing.get(path) ?? Promise.resolve()).then(write);
  const settled = result.then(
    () => {},
    () => {},
  );
  writing.set(path, settled);
  void settled.then(() => {
    if (writing.get(path) === settled) writing.delete(path);
  });
  return result;
}

// The text each loaded record was read from, to tell on saving whether someone else saved it since.
const readFrom = new WeakMap<object, string>();

// A board's listings are read many at a time: one by one, each read waits behind every other file
// call in the process, and a board has hundreds. Bounded, so a cold listing can't flood them.
const READS_AT_ONCE = 16;

export async function readAll<A, B>(
  items: ReadonlyArray<A>,
  read: (item: A) => Promise<B>,
  atOnce = READS_AT_ONCE,
): Promise<B[]> {
  const out: B[] = Array.from({ length: items.length });
  let next = 0;
  const reader = async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await read(items[i] as A);
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, reader));
  return out;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isTask = (value: unknown): value is Task => isRecord(value) && typeof value.id === "string";

export class BoardStore {
  readonly home: string;
  readonly io: BoardIO;
  readonly clock: BoardClock;

  constructor(home: string, io: BoardIO, clock: BoardClock = systemClock) {
    this.home = norm(home);
    this.io = io;
    this.clock = clock;
  }
  async readJson<V>(path: string, fallback: V): Promise<V> {
    try {
      return JSON.parse(await this.io.read(path)) as V;
    } catch {
      return fallback;
    }
  }
  writeJson(path: string, v: unknown): Promise<void> {
    const text = JSON.stringify(v, null, 2);
    return inTurn(path, () => this.io.write(path, text));
  }
  /** `readJson` for a record that `saveRecord` may write back. */
  private async loadRecord<V extends object>(path: string): Promise<V | null> {
    try {
      const text = await this.io.read(path);
      const value = JSON.parse(text) as V | null;
      if (value !== null) readFrom.set(value, text);
      return value;
    } catch {
      return null;
    }
  }
  /**
   * Writes a loaded record back, with what others saved to the file since it was loaded; `record`
   * takes those changes too. Returns what the file held before.
   */
  private saveRecord(path: string, record: object): ReturnType<BoardStore["readForUpdate"]> {
    return inTurn(path, async () => {
      const held = await this.readForUpdate(path);
      const base = readFrom.get(record);
      if (
        typeof held === "object" &&
        base !== undefined &&
        held.text !== base &&
        isRecord(held.value)
      ) {
        const target = record as Record<string, unknown>;
        const merged = mergeRecords(
          JSON.parse(base) as Record<string, unknown>,
          target,
          held.value,
        );
        for (const key of Object.keys(target)) if (!(key in merged)) delete target[key];
        // Copied, so the caller's record never shares a value with the one returned as "before".
        Object.assign(target, structuredClone(merged));
      }
      const text = JSON.stringify(record, null, 2);
      await this.io.write(path, text);
      readFrom.set(record, text);
      return held;
    });
  }
  /** Changes a text file in one step, so another writer's change to it is never written over. */
  updateText(
    path: string,
    change: (text: string) => string,
  ): Promise<{ readonly before: string; readonly after: string }> {
    return inTurn(path, async () => {
      const before = await this.readText(path);
      const after = change(before);
      if (after !== before) await this.io.write(path, after);
      return { before, after };
    });
  }
  writeText(path: string, text: string): Promise<void> {
    return inTurn(path, () => this.io.write(path, text));
  }
  async readText(path: string): Promise<string> {
    try {
      return await this.io.read(path);
    } catch {
      return "";
    }
  }
  get registryPath(): string {
    return `${this.home}/boards.json`;
  }
  async loadRegistry(): Promise<Registry> {
    const r = await this.loadRecord<Registry>(this.registryPath);
    return r && Array.isArray(r.boards) ? r : { version: 1, boards: [] };
  }
  async saveRegistry(reg: Registry): Promise<void> {
    await this.saveRecord(this.registryPath, reg);
  }
  projectDir(boardId: string): string {
    return `${this.home}/projects/${pathSegment(boardId)}`;
  }
  taskDir(boardId: string, id: string): string {
    return `${this.projectDir(boardId)}/tasks/${pathSegment(id)}`;
  }
  planPath(boardId: string, id: string): string {
    return `${this.taskDir(boardId, id)}/plan.md`;
  }
  livingPath(boardId: string, id: string): string {
    return `${this.taskDir(boardId, id)}/handoff.md`;
  }
  masterPath(boardId: string, id: string): string {
    return `${this.taskDir(boardId, id)}/masterplan.md`;
  }
  stepHandoffPath(boardId: string, id: string, step: string): string {
    return `${this.taskDir(boardId, id)}/handoffs/${step}.md`;
  }
  /** A chat's record: in its board, or under `unassigned/` while no board covers its folder. */
  sessionPath(boardId: string | null, sessionId: string): string {
    return boardId
      ? `${this.projectDir(boardId)}/sessions/${safeFileName(sessionId)}.json`
      : `${this.home}/unassigned/${safeFileName(sessionId)}.json`;
  }
  loadTask(boardId: string, id: string): Promise<Task | null> {
    return this.loadRecord<Task>(`${this.taskDir(boardId, id)}/task.json`);
  }
  /** `touch: false` keeps `updatedAt`, for bookkeeping that isn't work on the task. */
  async saveTask(boardId: string, t: Task, touch = true): Promise<void> {
    if (touch) t.updatedAt = this.clock.now();
    const before = await this.saveRecord(`${this.taskDir(boardId, t.id)}/task.json`, t);
    // The activity record is a by-product: failing to write it never fails the save. A copy that
    // was there and could not be read says nothing about what changed, so nothing is recorded.
    const known = before === "missing" || (before !== "unreadable" && isTask(before.value));
    if (known)
      await this.noteActivity(
        boardId,
        before === "missing" ? null : (before.value as Task),
        t,
      ).catch(() => {});
  }
  /**
   * Reads a file about to be rewritten. "unreadable": it is there and the read failed (another
   * writer is replacing it), so the caller must not write a fallback over it. Text that is not
   * JSON comes back as `undefined`: the file is damaged and may be replaced.
   */
  private async readForUpdate(
    path: string,
  ): Promise<{ readonly text: string; readonly value: unknown } | "missing" | "unreadable"> {
    let text: string;
    try {
      text = await this.io.read(path);
    } catch {
      return (await this.io.exists(path).catch(() => true)) ? "unreadable" : "missing";
    }
    try {
      return { text, value: JSON.parse(text) as unknown };
    } catch {
      return { text, value: undefined };
    }
  }
  activityPath(boardId: string): string {
    return `${this.projectDir(boardId)}/activity.json`;
  }
  /** What happened on the board, oldest first (see activity.ts). */
  async readActivity(boardId: string): Promise<Activity[]> {
    const record = await this.readJson<unknown>(this.activityPath(boardId), []);
    return Array.isArray(record) ? record.filter(isActivity) : [];
  }
  private async noteActivity(boardId: string, before: Task | null, t: Task): Promise<void> {
    const now = this.clock.now();
    const added = activityOf(before, t, now);
    // A task closed as not needed is not finished, but it blocks nothing any more either.
    if (t.status === "done" && before?.status !== "done")
      added.push(...blockersClearedBy(t, await this.listTasks(boardId), now));
    if (!added.length) return;
    const path = this.activityPath(boardId);
    await inTurn(path, async () => {
      const held = await this.readForUpdate(path);
      if (held === "unreadable") return;
      const record = held !== "missing" && Array.isArray(held.value) ? held.value : [];
      const next = withActivity(record.filter(isActivity), added);
      await this.io.write(path, JSON.stringify(next, null, 2));
    });
  }
  /**
   * The time "since you were last here" counts from (null before a second visit); `stamp` records
   * a read of the Dashboard at `now`. Kept beside the boards, not in one: it is this install's
   * person, not the board's state, and no thread reads it.
   */
  async noteVisit(boardId: string, now: number, stamp = true): Promise<number | null> {
    const path = `${this.home}/visits.json`;
    const visit = () => this.visit(path, boardId, now, stamp);
    return stamp ? inTurn(path, visit) : visit();
  }
  private async visit(
    path: string,
    boardId: string,
    now: number,
    stamp: boolean,
  ): Promise<number | null> {
    const held = await this.readForUpdate(path);
    const value = held === "missing" || held === "unreadable" ? null : held.value;
    const visits =
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, Visit | undefined>)
        : {};
    const mine = visits[boardId];
    const visit = typeof mine === "object" && mine !== null ? mine : null;
    if (!stamp || held === "unreadable") return visitMark(visit, now);
    const next = visitAt(visit, now);
    if (next.changed)
      await this.io
        .write(path, JSON.stringify({ ...visits, [boardId]: next.visit }, null, 2))
        .catch(() => {});
    return next.visit.since;
  }
  async listTasks(boardId: string): Promise<Task[]> {
    try {
      const dirs = (await this.io.list(`${this.projectDir(boardId)}/tasks`)).filter(
        (d) => d.kind === "dir",
      );
      const tasks = await readAll(dirs, (d) => this.loadTask(boardId, d.name));
      return tasks.filter((t) => t !== null);
    } catch {
      return [];
    }
  }
  /** Nearest first, at most three levels up. */
  async ancestorsOf(boardId: string, t: Task): Promise<Task[]> {
    const out: Task[] = [];
    let cur: Task | null = t;
    for (let i = 0; i < 3 && cur?.parentId; i++) {
      cur = await this.loadTask(boardId, cur.parentId);
      if (cur) out.push(cur);
    }
    return out;
  }
  async childrenOf(boardId: string, id: string): Promise<Task[]> {
    return (await this.listTasks(boardId))
      .filter((t) => t.parentId === id)
      .sort((a, b) => a.createdAt - b.createdAt);
  }
  /** A new id from `title` that no task on the board uses yet. */
  async freeTaskId(boardId: string, base: string): Promise<string> {
    let id = base;
    for (let n = 2; await this.loadTask(boardId, id); n++) id = `${base}-${n}`;
    return id;
  }
  /** A task's step notes by when each was written, newest first; [] when it has none. */
  async stepNoteTimes(boardId: string, id: string): Promise<Array<{ step: string; at: number }>> {
    try {
      const dir = `${this.taskDir(boardId, id)}/handoffs`;
      const files = (await this.io.list(dir)).filter(
        (f) => f.kind === "file" && f.name.endsWith(".md"),
      );
      const timed = await readAll(files, async (f) => ({
        step: f.name.replace(/\.md$/, ""),
        at: (await this.io.stat(`${dir}/${f.name}`).catch(() => ({ mtimeMs: 0 }))).mtimeMs,
      }));
      return timed.toSorted((a, b) => b.at - a.at);
    } catch {
      return [];
    }
  }
  /** A task's step notes, newest first. */
  async stepNotes(
    boardId: string,
    id: string,
  ): Promise<Array<{ step: string; at: number; text: string }>> {
    return readAll(await this.stepNoteTimes(boardId, id), async (note) => ({
      ...note,
      text: await this.readText(this.stepHandoffPath(boardId, id, note.step)),
    }));
  }
  async latestHandoff(boardId: string, id: string): Promise<{ step: string; text: string } | null> {
    const [top] = await this.stepNoteTimes(boardId, id);
    if (!top) return null;
    return {
      step: top.step,
      text: await this.readText(this.stepHandoffPath(boardId, id, top.step)),
    };
  }
  readSession(boardId: string | null, sessionId: string): Promise<Session | null> {
    return this.readJson<Session | null>(this.sessionPath(boardId, sessionId), null);
  }
  writeSession(boardId: string | null, s: Session): Promise<void> {
    return this.writeJson(this.sessionPath(boardId, s.sessionId), s);
  }
  async listSessions(boardId: string | null): Promise<Session[]> {
    try {
      const dir =
        boardId === null ? `${this.home}/unassigned` : `${this.projectDir(boardId)}/sessions`;
      const files = (await this.io.list(dir)).filter(
        (f) => f.kind === "file" && f.name.endsWith(".json"),
      );
      const sessions = await readAll(files, (f) =>
        this.readJson<Session | null>(`${dir}/${f.name}`, null),
      );
      return sessions.filter((s) => s !== null);
    } catch {
      return [];
    }
  }
}
