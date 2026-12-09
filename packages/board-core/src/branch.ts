/**
 * Branch links: which repository branches a task's work went to. A thread's checkpoint records
 * the branches it was on; a person or thread can link or unlink one by hand. A branch unlinked by
 * hand is not recorded again by later checkpoints.
 *
 * @module board-core/branch
 */
import type { Board, RepoState, Task } from "./types.ts";

const keyOf = (name: string, branch: string) => `${name.toLowerCase()}\n${branch}`;

/** Hidden when a board has not chosen its own list in Board settings. */
export const DEFAULT_HIDDEN_BRANCHES: ReadonlyArray<string> = ["main", "master"];

/** Branches the board's Branches views leave out, such as its mainlines. */
export const hiddenBranchesOf = (board: Pick<Board, "hiddenBranches"> | undefined) =>
  new Set(board?.hiddenBranches ?? DEFAULT_HIDDEN_BRANCHES);

/** Records the branches of a checkpoint's repo state on `task`; true when anything changed. */
export function noteBranches(
  task: Task,
  repos: ReadonlyArray<RepoState>,
  workspace: string | undefined,
  now: number,
): boolean {
  const dropped = new Set(task.branchesDropped ?? []);
  let changed = false;
  for (const r of repos) {
    if (!r.branch || r.branch === "HEAD" || dropped.has(keyOf(r.name, r.branch))) continue;
    const links = task.branches ?? [];
    const found = links.find((l) => keyOf(l.name, l.branch) === keyOf(r.name, r.branch));
    if (found) {
      found.lastAt = now;
      if (workspace) found.workspace = workspace;
    } else
      task.branches = [
        ...links,
        {
          name: r.name,
          branch: r.branch,
          by: "thread",
          firstAt: now,
          lastAt: now,
          ...(workspace ? { workspace } : {}),
          ...(r.service ? { service: r.service } : {}),
        },
      ];
    changed = true;
  }
  return changed;
}

/** Links `branch` of repository `name` by hand, or unlinks it; the message, or why not. */
export function setBranchLink(
  task: Task,
  name: string,
  branch: string,
  on: boolean,
  now: number,
  hidden: ReadonlySet<string> = new Set(),
): { readonly message: string } | string {
  const repo = name.trim();
  const br = branch.trim();
  if (!repo || !br) return "A branch link needs the repository name and the branch.";
  const key = keyOf(repo, br);
  const links = task.branches ?? [];
  const found = links.find((l) => keyOf(l.name, l.branch) === key);
  if (on) {
    if (hidden.has(br))
      return `${br} is hidden in Board settings, so the Branches tab would not show it.`;
    task.branchesDropped = (task.branchesDropped ?? []).filter((k) => k !== key);
    if (!task.branchesDropped.length) delete task.branchesDropped;
    if (found) return { message: `${repo} ${br} is already linked.` };
    task.branches = [...links, { name: repo, branch: br, by: "person", firstAt: now, lastAt: now }];
    return { message: `Linked ${repo} ${br}.` };
  }
  if (!found && !task.repoState?.some((r) => keyOf(r.name, r.branch) === key))
    return `${repo} ${br} is not linked here.`;
  task.branches = links.filter((l) => l !== found);
  if (!task.branches.length) delete task.branches;
  task.branchesDropped = [...new Set([...(task.branchesDropped ?? []), key])];
  return { message: `Unlinked ${repo} ${br}.` };
}

/** Whether a hand unlink hides this repo state's branch. */
export const branchDropped = (task: Task, r: Pick<RepoState, "name" | "branch">): boolean =>
  (task.branchesDropped ?? []).includes(keyOf(r.name, r.branch));

/**
 * The one wording of a soft release: the pushed commit a teammate can pull, and how many newer
 * commits are still only local. `where` names the workspace copy holding them.
 */
export function softReleaseLine(
  r: { readonly pushed?: string | null | undefined; readonly ahead: number | null },
  where?: string | null,
): string {
  const n = r.ahead ?? 0;
  const commits = `${n} ${n === 1 ? "commit" : "commits"}`;
  if (!r.pushed)
    return `Nothing pushed yet${n ? ` · ${commits} only in ${where || "this copy"}` : ""}`;
  return `Soft release at ${r.pushed} · ${n ? `${n} newer ${n === 1 ? "commit" : "commits"} to push` : "nothing newer locally"}`;
}
