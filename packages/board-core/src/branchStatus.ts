/**
 * Live status of an item's branches, read on demand. Commit facts come from local git (no network);
 * changes from T3's checkout status and PRs from its source control provider. The last good read
 * is kept on the item, so a deleted branch, or one only another machine has, still shows it.
 */
import type { BoardGit } from "./io.ts";
import { levelOf, readAll, type BoardStore } from "./store.ts";
import { base, isInside, norm } from "./text.ts";
import type { BranchPr, BranchRecord, Task } from "./types.ts";
import { hiddenBranchesOf } from "./branch.ts";
import { repoTreeOf } from "./view.ts";

/** What T3's status reader says about the checkout at `dir`; null when it can't say. */
export type LiveCheckout = (dir: string) => Promise<{
  readonly branch: string | null;
  readonly dirty: number;
  readonly pr: BranchPr | null;
} | null>;

export type LookupBranchPr = (
  dir: string,
  branch: string,
) => Promise<(BranchPr & { readonly headSha?: string | null | undefined }) | null>;

export interface BranchRow {
  readonly name: string;
  readonly branch: string;
  readonly by: "thread" | "person";
  readonly phases: ReadonlyArray<string>;
  readonly tasks: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly done: boolean;
  }>;
  /** live: read now. kept: the last good read (the repo isn't here, or the branch is gone). */
  readonly status: "live" | "kept" | "unavailable";
  /** The repo is here but the branch no longer is (merged and deleted, or renamed). */
  readonly gone: boolean;
  readonly record: BranchRecord | null;
}

/** A read that finds nothing new still saves its time, at most this often. */
const RECHECK_SAVED_MS = 60_000;
/** Branches read at once: each runs several git commands and T3's checkout status. */
const BRANCHES_AT_ONCE = 4;

const keyOf = (name: string, branch: string) => `${name.toLowerCase()}\n${branch}`;

/** Where repository `name` is checked out on this machine, if anywhere. */
async function repoDirOf(
  store: BoardStore,
  name: string,
  recorded: ReadonlyArray<string>,
  roots: ReadonlyArray<string>,
  rootOf: (dir: string) => Promise<string | null>,
): Promise<string | null> {
  for (const dir of recorded) if (await store.io.exists(dir).catch(() => false)) return dir;
  for (const dir of roots) {
    const top = await rootOf(dir);
    if (top && base(top).toLowerCase() === name.toLowerCase()) return top;
  }
  return null;
}

export async function readBranchStatus(
  store: BoardStore,
  boardId: string,
  taskId: string,
  git: BoardGit,
  live: LiveCheckout,
  lookupPr?: LookupBranchPr,
  /** Runs the save of what was read; the host passes its edit lock, so only the save waits on it. */
  saving: (save: () => Promise<void>) => Promise<void> = (save) => save(),
): Promise<{ readonly checkedAt: number; readonly rows: ReadonlyArray<BranchRow> } | null> {
  const board = (await store.loadRegistry()).boards.find((b) => b.id === boardId);
  const item = await store.loadTask(boardId, taskId);
  if (!board || !item) return null;
  const all = await store.listTasks(boardId);
  const below = (id: string): Task[] =>
    all.filter((x) => x.parentId === id).flatMap((k) => [k, ...below(k.id)]);
  const tree = levelOf(item) === 3 ? [item] : [item, ...below(item.id)];
  const roots = board.roots.flatMap((root) => [
    norm(root.path),
    ...(board.services ?? []).flatMap((svc) => svc.match.map((m) => `${norm(root.path)}/${m}`)),
  ]);
  const now = store.clock.now();
  const records = { ...item.branchRecords };
  let changed = false;
  // Each folder's repo is looked up once per read, however many branches ask.
  const repoRoots = new Map<string, Promise<string | null>>();
  const rootOf = (dir: string) => {
    let found = repoRoots.get(dir);
    if (found === undefined) {
      found = store.io
        .exists(dir)
        .catch(() => false)
        .then((here) => (here ? git.root(dir).catch(() => null) : null));
      repoRoots.set(dir, found);
    }
    return found;
  };
  const groups = repoTreeOf(tree, item, hiddenBranchesOf(board));
  const rows = await readAll(
    groups,
    async (group): Promise<BranchRow> => {
      const key = keyOf(group.name, group.branch);
      const recorded = [
        ...new Set(
          tree.flatMap((t) =>
            (t.repoState ?? []).filter((r) => r.name === group.name).map((r) => r.repo),
          ),
        ),
      ];
      const dir = await repoDirOf(store, group.name, recorded, roots, rootOf);
      const info = dir
        ? await git.branchInfo?.(dir, group.branch).catch(() => undefined)
        : undefined;
      const gone = info === null;
      let record = records[key] ?? null;
      const merged = record?.pr?.state === "merged" && (!info || record.head === info.head);
      const lookup =
        dir && lookupPr && !merged && (gone || (info && !info.pushed))
          ? await lookupPr(dir, group.branch).catch(() => null)
          : null;
      const pr = lookup && {
        number: lookup.number,
        title: lookup.title,
        url: lookup.url,
        state: lookup.state,
        target: lookup.target,
      };
      if (dir && info) {
        const checkout = await live(dir).catch(() => null);
        const out = checkout?.branch === group.branch ? checkout : null;
        const fromLookup = pr && (pr.state !== "merged" || lookup?.headSha?.startsWith(info.head));
        const kept = merged || (!out && record?.pr?.state !== "merged") ? record?.pr : null;
        record = {
          head: info.head,
          subject: info.subject,
          author: info.author,
          commitAt: info.at,
          pushed: info.pushed,
          ahead: info.ahead,
          dirty: out ? out.dirty : null,
          pr: fromLookup ? pr : (out?.pr ?? kept ?? null),
          workspace: board.roots.find((root) => isInside(dir, root.path))?.label ?? null,
          checkedAt: now,
        };
        const { checkedAt: was, ...before } = records[key] ?? { checkedAt: 0 };
        const { checkedAt: _now, ...after } = record;
        // A new fact is saved; the same state only when its time matters: a later checkpoint would
        // otherwise outrank this read on the Dashboard, and "checked" would never move.
        if (
          JSON.stringify(before) !== JSON.stringify(after) ||
          group.at > was ||
          now - was > RECHECK_SAVED_MS
        )
          changed = true;
        records[key] = record;
      } else if (
        gone &&
        (record || group.state || pr) &&
        (!record?.gone ||
          (pr && (pr.state !== record.pr?.state || pr.number !== record.pr?.number)))
      ) {
        record = {
          head: group.head,
          subject: "",
          author: "",
          commitAt: 0,
          pushed: group.state?.pushed ?? null,
          workspace: group.workspace,
          ...record,
          pr: pr ?? record?.pr ?? null,
          ahead: null,
          dirty: null,
          gone: true,
          checkedAt: now,
        };
        records[key] = record;
        changed = true;
      }
      return {
        name: group.name,
        branch: group.branch,
        by: group.by,
        phases: group.phases,
        tasks: group.tasks.map((t) => ({ id: t.id, title: t.title, done: t.done })),
        status: dir && info ? "live" : record ? "kept" : "unavailable",
        gone: gone || (info === undefined && record?.gone === true),
        record,
      };
    },
    BRANCHES_AT_ONCE,
  );
  if (changed)
    await saving(async () => {
      // Saved without the read's timestamps moving updatedAt: a status read is not work on the item.
      const fresh = await store.loadTask(boardId, taskId);
      if (fresh) {
        fresh.branchRecords = records;
        await store.saveTask(boardId, fresh, false);
      }
    });
  return { checkedAt: now, rows };
}
