// oxlint-disable effecttsgo/node-builtin-import -- board-core is plain TypeScript shared with the CLI and desktop, with no Effect runtime.
/**
 * Reads what was pushed to a repository, for the check of the board against the code: the commits
 * on the branch finished work lands on, and the pushed branches still waiting to be merged.
 *
 * @module board-core/codeGit
 */
import * as NodeChildProcess from "node:child_process";

import type { CodeGit } from "./codeCheck.ts";
import type { PushedCommit, PushedRepo } from "./codeMatch.ts";

/** The most commits read of one repository; older ones are left out. */
const COMMITS = 1500;
const BRANCHES = 30;
const BRANCH_COMMITS = 40;
/** A merge that brings in more commits than this is a sync, whatever it is called. */
const SYNC_COMMITS = 200;

const run = (
  dir: string,
  args: ReadonlyArray<string>,
  timeoutMs = 30_000,
): Promise<string | null> =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(
      "git",
      ["--no-optional-locks", "-c", "core.quotePath=false", "-C", dir, ...args],
      {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 256 * 1024 * 1024,
        // Nobody is there to answer a sign-in prompt.
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "never",
          SSH_ASKPASS_REQUIRE: "never",
        },
      },
      (error, stdout) => resolve(error ? null : String(stdout)),
    );
  });

const line = async (dir: string, args: ReadonlyArray<string>) =>
  (await run(dir, args))?.trim() || null;

/**
 * Brings `origin`'s branches up to date; false when it can't be reached. FETCH_HEAD is left alone:
 * it is written without a lock, and a person's `git pull` at the same moment would fail on it.
 */
export const fetchPushed = async (dir: string): Promise<boolean> =>
  (await run(
    dir,
    ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--", "origin"],
    60_000,
  )) !== null;

/** The web page of the repository a remote URL names, for the hosts whose links we know. */
export function webUrl(remote: string): string | null {
  const m =
    /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|[^@/\s]+@)([^/:]+)(?::\d+)?[/:](.+?)(?:\.git)?\/?$/.exec(
      remote.trim(),
    );
  const [, host = "", path = ""] = m ?? [];
  return /(?:^|\.)(?:github|gitlab|bitbucket|codeberg)\b/i.test(host)
    ? `https://${host}/${path}`
    : null;
}

/** The page of one commit on `url`. */
export const commitUrl = (url: string | null, sha: string): string | null =>
  url === null
    ? null
    : /\/\/[^/]*gitlab/i.test(url)
      ? `${url}/-/commit/${sha}`
      : /\/\/[^/]*bitbucket/i.test(url)
        ? `${url}/commits/${sha}`
        : `${url}/commit/${sha}`;

const RECORD = "\u001e";
const FIELD = "\u001f";
const FORMAT = `--format=${RECORD}%H${FIELD}%P${FIELD}%an${FIELD}%ct${FIELD}%s${FIELD}%b${FIELD}`;

interface RawCommit extends PushedCommit {
  readonly parents: ReadonlyArray<string>;
}

const parseLog = (out: string): RawCommit[] =>
  out
    .split(RECORD)
    .slice(1)
    .map((record) => {
      const [sha = "", parents = "", author = "", at = "0", subject = "", body = "", rest = ""] =
        record.split(FIELD);
      return {
        sha,
        parents: parents.split(" ").filter(Boolean),
        author,
        at: Number(at) * 1000,
        subject,
        body: body.trim(),
        files: rest.split("\n").flatMap((row) => {
          const [status = "", path = "", to] = row.split("\t");
          if (!path) return [];
          // A move leaves the old path deleted; git pairs it only when the contents still match.
          if (to !== undefined)
            return [
              ...(status.startsWith("R") ? [{ path, change: "deleted" as const }] : []),
              { path: to, change: "added" as const },
            ];
          return [
            {
              path,
              change:
                status === "D"
                  ? ("deleted" as const)
                  : status === "A"
                    ? ("added" as const)
                    : ("changed" as const),
            },
          ];
        }),
        via: null,
      };
    });

/** The branch, title and number a merge commit speaks of; null for a merge that only catches up. */
export function mergeOfWork(
  commit: Pick<RawCommit, "subject" | "body">,
  target: string,
): PushedCommit["via"] {
  const { subject, body } = commit;
  const firstLine = body.split("\n").find((l) => l.trim()) ?? "";
  const request = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/.exec(subject);
  if (request)
    return { branch: request[2] ?? null, title: firstLine.trim(), number: Number(request[1]) };
  const merged = /^Merged? (?:remote-tracking )?(?:branch )?'?(?:origin\/)?([^'\s]+)'?/i.exec(
    subject,
  );
  const branch = merged?.[1] ?? null;
  // "Merge branch 'main' of host/repo": a pull. What came with it is other people's own pushes.
  if (!branch || branch === target || /^(?:main|master|develop|trunk)$/.test(branch)) return null;
  const said = /'\s*:\s*(.+)$/.exec(subject)?.[1];
  const gitlab = /See merge request \S*!(\d+)/.exec(body)?.[1];
  return {
    branch,
    title: said ?? (gitlab && !firstLine.startsWith("See merge") ? firstLine.trim() : ""),
    number: gitlab ? Number(gitlab) : null,
  };
}

const namesSync = (subject: string, remotes: ReadonlyArray<string>) =>
  [...new Set(["upstream", ...remotes])].some((name) =>
    new RegExp(`^merge\\b[^:]*\\b${name.replace(/[^\w-]/g, ".")}\\b`, "i").test(subject),
  );

interface ReadPushedOptions {
  /** Commits after this time, ms. */
  readonly since: number;
  /** The board's merge target; the repository's default branch when it has no such branch. */
  readonly target?: string | undefined;
}

/** What was pushed to the repository at `dir`; null when it has no branch to read. */
export async function readPushed(
  dir: string,
  name: string,
  options: ReadPushedOptions,
): Promise<PushedRepo | null> {
  const exists = (ref: string) =>
    line(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  const remote = await line(dir, ["remote", "get-url", "origin"]);
  const prefix = remote ? "refs/remotes/origin/" : "refs/heads/";
  const main = (await line(dir, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]))?.slice(
    "refs/remotes/origin/".length,
  );
  let target: string | null = null;
  for (const branch of [options.target, main, "main", "master", "develop"])
    if (branch && (await exists(prefix + branch))) {
      target = branch;
      break;
    }
  if (!target) return null;
  const tip = prefix + target;
  // A board can name a release branch while the team pushes to the default one: both have landed.
  const tips = [
    tip,
    ...(main && main !== target && (await exists(prefix + main)) ? [prefix + main] : []),
  ];
  const since = `--since-as-filter=${Math.floor(options.since / 1000)}`;

  // A sync merge brings in another project's commits: they are read by nobody here as work done.
  const others = ((await line(dir, ["remote"])) ?? "")
    .split(/\s+/)
    .filter((r) => r && r !== "origin");
  const merges = parseLog(
    (await run(dir, [
      "log",
      "--first-parent",
      "--merges",
      since,
      `-n${COMMITS}`,
      FORMAT,
      ...tips,
      "--",
    ])) ?? "",
  );
  const syncs = (
    await Promise.all(
      merges.map(async (merge): Promise<RawCommit | null> => {
        const [first, second] = merge.parents;
        if (!first || !second) return null;
        if (namesSync(merge.subject, others)) return merge;
        const count = await line(dir, ["rev-list", "--count", `${first}..${second}`]);
        return Number(count) > SYNC_COMMITS ? merge : null;
      }),
    )
  ).filter((merge) => merge !== null);
  const without = syncs.flatMap((merge) => merge.parents.slice(1).map((sha) => `^${sha}`));
  const out = await run(dir, [
    "log",
    since,
    `-n${COMMITS}`,
    "--name-status",
    "-M",
    FORMAT,
    ...tips,
    ...without,
    "--",
  ]);
  if (out === null) return null;
  const read = parseLog(out);
  const commits = withMerges(read, target);

  const waiting = (
    (await line(dir, [
      "for-each-ref",
      "--sort=-committerdate",
      `--count=${BRANCHES * 2}`,
      ...tips.map((ref) => `--no-merged=${ref}`),
      "--format=%(refname)",
      prefix,
    ])) ?? ""
  )
    .split("\n")
    .filter((ref) => ref && !ref.endsWith("/HEAD"));
  // A branch deleted on the remote stays here until someone prunes, and was most likely squashed in.
  const there =
    remote && waiting.length > 0 ? await line(dir, ["ls-remote", "--heads", "origin"]) : null;
  const heads = there && new Set(there.split("\n").map((row) => row.split("refs/heads/")[1]));
  const refs = waiting
    .filter((ref) => !heads || heads.has(ref.slice(prefix.length)))
    .slice(0, BRANCHES);
  const branches = await Promise.all(
    refs.map(async (ref) => ({
      branch: ref.slice(prefix.length),
      commits: parseLog(
        (await run(dir, [
          "log",
          "--no-merges",
          since,
          `-n${BRANCH_COMMITS}`,
          "--name-status",
          "-M",
          // A squash merge leaves the branch's commits off the target; `--cherry-pick` drops those
          // whose change is there already.
          "--cherry-pick",
          "--right-only",
          FORMAT,
          `${tip}...${ref}`,
          ...tips.slice(1).map((other) => `^${other}`),
          ...without,
          "--",
        ])) ?? "",
      ).map((commit): PushedCommit => ({
        ...commit,
        via: { branch: ref.slice(prefix.length), title: "", number: null },
      })),
    })),
  );
  return {
    name,
    dir,
    url: remote ? webUrl(remote) : null,
    target,
    commits,
    branches: branches.filter((b) => b.commits.length > 0),
  };
}

/** What a commit changed, without the files that only record it (locks, catalogs, snapshots). */
export const readPatch = async (dir: string, sha: string): Promise<string> =>
  (await run(dir, [
    "show",
    "--format=",
    "--unified=1",
    "--no-color",
    "--stat=100",
    "--patch",
    sha,
    "--",
    ".",
    ...["*lock*", "*.snap", "*.svg", "**/translations/**", "**/locales/**"].map(
      (path) => `:(exclude,glob)${path.startsWith("**") ? path : `**/${path}`}`,
    ),
  ])) ?? "";

/** The commits without the merges among them, each told which merged branch brought it in. */
export function withMerges(read: ReadonlyArray<RawCommit>, target: string): PushedCommit[] {
  const bySha = new Map(read.map((c) => [c.sha, c]));
  const reach = (from: string, skip: ReadonlySet<string>): Set<string> => {
    const seen = new Set<string>();
    const todo = [from];
    for (let sha = todo.pop(); sha; sha = todo.pop()) {
      if (seen.has(sha) || skip.has(sha) || !bySha.has(sha)) continue;
      seen.add(sha);
      todo.push(...(bySha.get(sha)?.parents ?? []));
    }
    return seen;
  };
  const via = new Map<string, PushedCommit["via"]>();
  // Oldest merge first, so a commit keeps the branch that first brought it in.
  for (const merge of read.toReversed()) {
    const [first, second] = merge.parents;
    if (!first || !second) continue;
    const work = mergeOfWork(merge, target);
    if (!work) continue;
    for (const sha of reach(second, reach(first, new Set()))) if (!via.has(sha)) via.set(sha, work);
  }
  return read
    .filter((commit) => commit.parents.length < 2)
    .map(({ parents: _, ...commit }) => ({ ...commit, via: via.get(commit.sha) ?? null }));
}

export const nodeCodeGit: CodeGit = { fetch: fetchPushed, read: readPushed, patch: readPatch };
