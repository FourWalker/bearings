// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- board-core is plain TypeScript shared with the CLI and desktop, with no Effect runtime.
/**
 * Node implementations of the board's ports: the filesystem, and git through the `git` CLI.
 *
 * @module board-core/nodeIO
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";

import type { BoardGit, BoardIO } from "./io.ts";
import { base, norm, parent } from "./text.ts";
import type { RepoState } from "./types.ts";

export { commitUrl, nodeCodeGit } from "./codeGit.ts";

async function replaceFile(temp: string, destination: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await NodeFSP.rename(temp, destination);
      return;
    } catch (error) {
      // A reader can briefly hold the destination open while Windows replaces it.
      if (
        attempt >= 5 ||
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        (error.code !== "EPERM" && error.code !== "EACCES" && error.code !== "EBUSY")
      )
        throw error;
      await NodeTimersPromises.setTimeout(10 * (attempt + 1));
    }
  }
}

export const nodeIO: BoardIO = {
  read: (path) => NodeFSP.readFile(path, "utf8"),
  write: async (path, data) => {
    await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
    const temp = `${path}.${NodeCrypto.randomUUID()}.tmp`;
    try {
      await NodeFSP.writeFile(temp, data, "utf8");
      await replaceFile(temp, path);
    } finally {
      await NodeFSP.rm(temp, { force: true });
    }
  },
  claim: async (path) => {
    await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
    try {
      const file = await NodeFSP.open(path, "wx");
      await file.close();
      return true;
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")
        return false;
      throw error;
    }
  },
  remove: (path) => NodeFSP.rm(path, { force: true }),
  delay: (milliseconds) => NodeTimersPromises.setTimeout(milliseconds),
  list: async (path) =>
    (await NodeFSP.readdir(path, { withFileTypes: true })).map((e) => ({
      name: e.name,
      kind: e.isDirectory() ? ("dir" as const) : ("file" as const),
    })),
  exists: (path) =>
    NodeFSP.access(path).then(
      () => true,
      () => false,
    ),
  stat: async (path) => ({ mtimeMs: (await NodeFSP.stat(path)).mtimeMs }),
};

/** `~/.claude-board`, or `T3_BOARD_HOME` when set (development and tests use a copy). */
export const defaultBoardHome = (): string =>
  norm(process.env.T3_BOARD_HOME || NodePath.join(NodeOS.homedir(), ".claude-board"));

// Reads only: never take index.lock, which would fail an agent's commit running at the same time.
const git = (dir: string, args: ReadonlyArray<string>, timeoutMs = 8000): Promise<string | null> =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(
      "git",
      ["--no-optional-locks", "-C", dir, ...args],
      { timeout: timeoutMs, windowsHide: true },
      (error, stdout) => resolve(error ? null : String(stdout).trim()),
    );
  });

/** Like `git`, for commands whose answer is their exit code. */
const gitExit = (dir: string, args: ReadonlyArray<string>): Promise<number | null> =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(
      "git",
      ["--no-optional-locks", "-C", dir, ...args],
      { timeout: 8000, windowsHide: true },
      (error) => resolve(!error ? 0 : typeof error.code === "number" ? error.code : null),
    );
  });

/** Exits 0 when `ref` holds `commit`, 1 when it doesn't, and above 1 when either is unknown here. */
const ancestorExit = (dir: string, commit: string, ref: string) =>
  gitExit(dir, ["merge-base", "--is-ancestor", commit, ref]);

/** Changed paths in `git status --porcelain` output; the board's rules keep run logs in `.local-run`. */
export const dirtyCount = (porcelain: string): number =>
  porcelain.split("\n").filter((line) => line && !/^"?(?:.*\/)?\.local-run\//.test(line.slice(3)))
    .length;

/** A worktree is named for its main checkout, so every copy of a repository reads as one repository. */
export const repoName = (top: string, commonDir: string | null): string => {
  const common = commonDir ? norm(commonDir).replace(/\/$/, "") : "";
  if (!common) return base(top);
  return base(common.endsWith("/.git") ? common.slice(0, -5) : common.replace(/\.git$/, ""));
};

/** Whether `dir` is in a repo, found as git finds one: a `.git` at or above it. */
const inRepo = async (dir: string): Promise<boolean> => {
  for (let d = norm(dir); d; d = parent(d))
    if (
      await NodeFSP.access(`${d}/.git`).then(
        () => true,
        () => false,
      )
    )
      return true;
  return false;
};

export const nodeGit: BoardGit = {
  since: async (dir, head, files) => {
    const merged = await ancestorExit(dir, head, "HEAD");
    if (merged === null) return null;
    if (merged !== 0) return "unreachable";
    // Windows caps a command line near 32k characters.
    const same = await gitExit(dir, ["diff", "--quiet", head, "--", ...files.slice(0, 150)]);
    return same === null ? null : same === 0 ? "same" : "changed";
  },
  root: async (dir) => {
    const top = await git(dir, ["rev-parse", "--show-toplevel"]);
    return top ? norm(top) : null;
  },
  repo: async (dir) => {
    const out = await git(dir, [
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
      "--git-common-dir",
    ]);
    const [top = "", commonDir = null] = out?.split(/\r?\n/) ?? [];
    return top ? { repo: norm(top), name: repoName(top, commonDir) } : null;
  },
  branch: async (dir) => (await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"], 5000)) ?? "",
  aheadOf: async (dir, target) => {
    // A merge made on the forge shows on the remote branch first, a local one on the local branch.
    const counts = await Promise.all(
      [`refs/heads/${target}`, `refs/remotes/origin/${target}`].map(async (ref) => {
        const count = await git(dir, ["rev-list", "--count", `${ref}..HEAD`]);
        return count === null || count === "" ? null : Number(count);
      }),
    );
    const known = counts.filter((count) => count !== null);
    return known.length ? Math.min(...known) : null;
  },
  branchInfo: async (dir, branch) => {
    const ref = `refs/heads/${branch}`;
    const log = await git(dir, ["log", "-1", "--format=%h%x00%s%x00%an%x00%ct", ref, "--"]);
    if (!log) {
      const found = await git(dir, ["for-each-ref", "--format=%(refname)", ref]);
      return found === null || found.split("\n").includes(ref) ? undefined : null;
    }
    const [head = "", subject = "", author = "", at = "0"] = log.split("\0");
    const upstream = await git(dir, [
      "rev-parse",
      "--abbrev-ref",
      "--symbolic-full-name",
      `${ref}@{u}`,
    ]);
    const pushed = upstream
      ? await git(dir, ["rev-parse", "--short", "--verify", "--quiet", upstream])
      : null;
    const ahead = upstream ? await git(dir, ["rev-list", "--count", `${upstream}..${ref}`]) : null;
    return {
      head,
      subject,
      author,
      at: Number(at) * 1000,
      upstream: upstream || null,
      pushed: pushed || null,
      ahead: ahead === null || ahead === "" ? null : Number(ahead),
    };
  },
  commit: (dir, ref) =>
    git(dir, ["rev-parse", "--short", "--verify", "--quiet", `${ref}^{commit}`]),
  committed: async (dir, from) => {
    const range = [`${from}..HEAD`, "--first-parent", "--no-merges"];
    const out = await git(dir, ["log", "--name-only", "--format=", "-z", ...range, "--"]);
    return out === null ? null : [...new Set(out.split(/[\0\n]+/).filter(Boolean))];
  },
  contains: async (dir, commit, ref) => {
    const exit = await ancestorExit(dir, commit, ref);
    return exit === 0 || exit === 1 ? exit === 0 : null;
  },
  state: async (dir): Promise<RepoState | null> => {
    // Each git spawn costs 100 ms or more on Windows: a folder outside any repo costs none, and
    // the reads that don't depend on each other go at once, in two rounds instead of nine in a row.
    if (!(await inRepo(dir))) return null;
    const [top, upstream, status, commonDir, branch, head, lastCommit] = await Promise.all([
      git(dir, ["rev-parse", "--show-toplevel"]),
      git(dir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]),
      git(dir, ["status", "--porcelain"]),
      git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]),
      git(dir, ["rev-parse", "--short", "HEAD"]),
      git(dir, ["log", "-1", "--format=%ct"]),
    ]);
    if (!top) return null;
    const [counts, pushed] = upstream
      ? await Promise.all([
          git(dir, ["rev-list", "--left-right", "--count", `${upstream}...HEAD`]),
          git(dir, ["rev-parse", "--short", "--verify", "--quiet", "@{u}"]),
        ])
      : [null, null];
    const [behind = null, ahead = null] = counts ? counts.split(/\s+/).map(Number) : [];
    return {
      repo: norm(top),
      name: repoName(top, commonDir),
      branch: branch ?? "?",
      head: head ?? "?",
      upstream,
      pushed,
      ahead,
      behind,
      dirty: dirtyCount(status ?? ""),
      lastCommitAt: Number(lastCommit ?? 0) * 1000,
      at: Date.now(),
    };
  },
};
