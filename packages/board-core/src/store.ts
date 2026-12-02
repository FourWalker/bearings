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
  type Visit,
  visitAt,
  withActivity,
} from "./activity.ts";
import { type BoardClock, type BoardIO, systemClock } from "./io.ts";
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
    return this.io.write(path, JSON.stringify(v, null, 2));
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
    const r = await this.readJson<Registry | null>(this.registryPath, null);
    return r && Array.isArray(r.boards) ? r : { version: 1, boards: [] };
  }
  saveRegistry(reg: Registry): Promise<void> {
    return this.writeJson(this.registryPath, reg);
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
    return this.readJson<Task | null>(`${this.taskDir(boardId, id)}/task.json`, null);
  }
  /** `touch: false` keeps `updatedAt`, for bookkeeping that isn't work on the task. */
  async saveTask(boardId: string, t: Task, touch = true): Promise<void> {
    if (touch) t.updatedAt = this.clock.now();
    const path = `${this.taskDir(boardId, t.id)}/task.json`;
    const before = await this.readJson<Task | null>(path, null);
    await this.writeJson(path, t);
    // The activity record is a by-product: failing to write it never fails the save.
    await this.noteActivity(boardId, before, t).catch(() => {});
  }
  activityPath(boardId: string): string {
    return `${this.projectDir(boardId)}/activity.json`;
  }
  /** What happened on the board, oldest first (see activity.ts). */
  async readActivity(boardId: string): Promise<Activity[]> {
    const record = await this.readJson<unknown>(this.activityPath(boardId), []);
    return Array.isArray(record) ? (record as Activity[]) : [];
  }
  private async noteActivity(boardId: string, before: Task | null, t: Task): Promise<void> {
    const now = this.clock.now();
    const added = activityOf(before, t, now);
    if (added.some((entry) => entry.kind === "finished"))
      added.push(...blockersClearedBy(t, await this.listTasks(boardId), now));
    if (!added.length) return;
    // One append at a time per store, so two saves in one process can't drop each other's entry.
    const write = this.activityWrites.then(async () =>
      this.writeJson(
        this.activityPath(boardId),
        withActivity(await this.readActivity(boardId), added),
      ),
    );
    this.activityWrites = write.catch(() => {});
    await write;
  }
  private activityWrites: Promise<void> = Promise.resolve();
  /**
   * The time "since you were last here" counts from (null before a second visit); `stamp` records
   * a read of the Dashboard at `now`. Kept beside the boards, not in one: it is this install's
   * person, not the board's state, and no thread reads it.
   */
  async noteVisit(boardId: string, now: number, stamp = true): Promise<number | null> {
    const path = `${this.home}/visits.json`;
    const read = await this.readJson<Record<string, Visit> | null>(path, null);
    const visits = read && typeof read === "object" ? read : {};
    if (!stamp) return visits[boardId]?.since ?? null;
    const { visit, changed } = visitAt(visits[boardId] ?? null, now);
    if (changed) await this.writeJson(path, { ...visits, [boardId]: visit }).catch(() => {});
    return visit.since;
  }
  async listTasks(boardId: string): Promise<Task[]> {
    try {
      const out: Task[] = [];
      for (const d of await this.io.list(`${this.projectDir(boardId)}/tasks`))
        if (d.kind === "dir") {
          const t = await this.loadTask(boardId, d.name);
          if (t) out.push(t);
        }
      return out;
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
  /** A task's step notes, newest first. */
  async stepNotes(
    boardId: string,
    id: string,
  ): Promise<Array<{ step: string; at: number; text: string }>> {
    try {
      const dir = `${this.taskDir(boardId, id)}/handoffs`;
      const files = (await this.io.list(dir))
        .filter((f) => f.kind === "file" && f.name.endsWith(".md"))
        .toSorted((a, b) => b.mtimeMs - a.mtimeMs);
      return Promise.all(
        files.map(async (f) => ({
          step: f.name.replace(/\.md$/, ""),
          at: f.mtimeMs,
          text: await this.readText(`${dir}/${f.name}`),
        })),
      );
    } catch {
      return [];
    }
  }
  async latestHandoff(boardId: string, id: string): Promise<{ step: string; text: string } | null> {
    try {
      const files = (await this.io.list(`${this.taskDir(boardId, id)}/handoffs`))
        .filter((f) => f.name.endsWith(".md"))
        .toSorted((a, b) => b.mtimeMs - a.mtimeMs);
      const top = files[0];
      if (!top) return null;
      return {
        step: top.name.replace(/\.md$/, ""),
        text: await this.readText(`${this.taskDir(boardId, id)}/handoffs/${top.name}`),
      };
    } catch {
      return null;
    }
  }
  readSession(boardId: string | null, sessionId: string): Promise<Session | null> {
    return this.readJson<Session | null>(this.sessionPath(boardId, sessionId), null);
  }
  writeSession(boardId: string | null, s: Session): Promise<void> {
    return this.writeJson(this.sessionPath(boardId, s.sessionId), s);
  }
  async listSessions(boardId: string | null): Promise<Session[]> {
    try {
      const out: Session[] = [];
      const dir =
        boardId === null ? `${this.home}/unassigned` : `${this.projectDir(boardId)}/sessions`;
      for (const f of await this.io.list(dir)) {
        if (f.kind !== "file" || !f.name.endsWith(".json")) continue;
        const s = await this.readJson<Session | null>(`${dir}/${f.name}`, null);
        if (s) out.push(s);
      }
      return out;
    } catch {
      return [];
    }
  }
}
