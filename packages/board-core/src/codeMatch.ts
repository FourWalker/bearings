/**
 * What the pushed commits say about each task on a board. A wrong status costs the person more
 * than a missing one: only a commit that names the task and says what happened to it is "sure".
 * @module board-core/codeMatch
 */
import { planPhases } from "./plan.ts";
import { levelOf } from "./store.ts";
import type { Task } from "./types.ts";

export interface PushedCommit {
  readonly sha: string;
  readonly author: string;
  /** Commit time, ms. */
  readonly at: number;
  readonly subject: string;
  readonly body: string;
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly change: "added" | "changed" | "deleted";
  }>;
  /** The merged branch or request that brought it in; null when it was pushed straight in. */
  readonly via: {
    readonly branch: string | null;
    readonly title: string;
    readonly number: number | null;
  } | null;
}

export interface PushedRepo {
  readonly name: string;
  /** The checkout it was read in. */
  readonly dir: string;
  /** The repository's web page, for commit links; null when the remote has none we know. */
  readonly url: string | null;
  /** The branch finished work lands on. */
  readonly target: string;
  /** Commits on the target, newest first, without those a sync from another project brought in. */
  readonly commits: ReadonlyArray<PushedCommit>;
  /** Pushed branches not merged into the target yet. */
  readonly branches: ReadonlyArray<{
    readonly branch: string;
    readonly commits: ReadonlyArray<PushedCommit>;
  }>;
}

export type CodeVerdict = "done" | "partly" | "dropped" | "reopened" | "untracked";
export type CodeSureness = "sure" | "likely" | "unsure";

export interface CodeEvidence {
  readonly repo: PushedRepo;
  readonly commit: PushedCommit;
}

/** What the pushed code says about one task, or about work with no task. */
export interface CodeClaim {
  readonly verdict: CodeVerdict;
  readonly sure: CodeSureness;
  readonly taskId: string | null;
  readonly title: string;
  readonly why: string;
  readonly evidence: ReadonlyArray<CodeEvidence>;
  /** A commit names the task; otherwise only their words match. */
  readonly named: boolean;
  /** Plan steps the commits cover, for "partly". */
  readonly steps: ReadonlyArray<string>;
  /** The branch the work is on while it is not merged. */
  readonly branch: string | null;
  /** Untracked work: the feature or module it looks like part of. */
  readonly parentId: string | null;
}

export interface TaskWithPlan {
  readonly task: Task;
  readonly plan: string;
}

const STOP = new Set(
  "a an and any are as at be been but by can do does each every for from has have how i if in instead into is it its no not of off on one only or our out over own per so some still than that the their them then there they this to too under up us was we what when where which while who will with without you your".split(
    " ",
  ),
);
/** Words of doing, not of what is done: they say nothing about which task a commit is. */
const LIGHT = new Set(
  "add adds added allow better bug build change changes chore clean cleanup create default do docs ensure feat feature fix fixes get handle implement improve issue keep let lets make makes minor misc move new now refactor rename rework set show shows start stop support task test tests tidy tweak update use uses using work works".split(
    " ",
  ),
);
const REMOVING = /^(?:remove|drop|delete|retire|deprecate|kill|sunset|discontinue)(?:s|d|ed|es)?$/;

const stem = (word: string): string => {
  if (word.length <= 3 || /\d/.test(word)) return word;
  const cut = word
    .replace(/ies$/, "y")
    .replace(/(?<=[^aeiou])(?:ing|ed)$/, "")
    .replace(/(?<=ss|sh|ch|x|z)es$/, "")
    .replace(/(?<=[^su])s$/, "");
  return (cut.length >= 3 ? cut : word).replace(/e$/, "");
};

/** The words of `text` that say what it is about, stemmed, each once. */
export const topicWords = (text: string): string[] => [
  ...new Set(
    text
      .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
      .toLowerCase()
      .replace(/['’]s\b/g, "")
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 1 && !STOP.has(word) && !LIGHT.has(word))
      .map(stem),
  ),
];

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `feat(board)!: subject` in parts; a subject without a type has `type` null. */
export function commitType(subject: string): {
  readonly type: string | null;
  readonly scope: string | null;
  readonly text: string;
} {
  const m = /^(\p{L}+)(?:\(([^)]*)\))?!?:\s+(.*)$/u.exec(subject.trim());
  return m
    ? { type: (m[1] ?? "").toLowerCase(), scope: m[2] ?? null, text: m[3] ?? "" }
    : { type: null, scope: null, text: subject.trim() };
}

/** Commits of these types change no behaviour, so on their own they finish nothing. */
const SIDE_TYPES = new Set(["docs", "doc", "test", "tests", "chore", "style", "ci", "build"]);
const PROSE_FILE = /\.(?:md|mdx|markdown|txt|rst|adoc|pdf)$|(?:^|\/)docs?\//i;
const HOUSEKEEPING =
  /^(?:merge\b|bump\b|release\b|version\b|v?\d+\.\d+|wip\b|typo|format|lint|revert\b|update (?:deps|dependencies|changelog|readme))/i;
const UNFINISHED =
  /\b(?:wip|part \d|partial(?:ly)?|first (?:step|part|pass|slice|cut)|step \d|scaffold(?:ing)?|stub(?:s|bed)?|skeleton|groundwork|prototype|spike|concept|proposal|prep(?:are|aration)?(?: for)?|start(?:s|ed)? (?:on|the|of)|behind a flag|to come|not yet|todo)\b/i;

const isSide = (commit: PushedCommit) => {
  const { type } = commitType(commit.subject);
  if (type !== null && SIDE_TYPES.has(type)) return true;
  // A plan or a design under the feature's own name is not the feature.
  return commit.files.length > 0 && commit.files.every(({ path }) => PROSE_FILE.test(path));
};
/** Merges, version bumps and the like: nobody files a task for them. */
export const isHousekeeping = (subject: string) => HOUSEKEEPING.test(commitType(subject).text);
const isUnfinished = (commit: PushedCommit) => UNFINISHED.test(commit.subject);

const CLOSE = String.raw`(?:close|fix|resolve|finish|complete|implement|ship|deliver)(?:s|d|es|ed)?`;
const DROP = String.raw`(?:drop|cancel|abandon|scrap)(?:s|ped|ed|led)?|won'?t do|not needed|no longer needed|obsolete[sd]?`;
/** Said before an id, these name another task the commit only relates to. */
const ASIDE =
  /(?:blocked by|blocks|depends on|needed (?:by|for)|needs|requires|follow[- ]?up (?:to|of|from|for)|found (?:during|in|while)|related(?: to)?|relates to|see(?: also)?|like|unlike|unrelated to|before|after|not|part of|prep(?:are)?s? for|towards?|refs?|cf\.?)[\s:"'`(]*(?:the )?(?:board )?(?:tasks? )?[\s:"'`(]*$/i;

export type Naming = "closes" | "drops" | "names" | "aside";

/**
 * How a commit speaks of the task by its id. A one- or two-word id ("refunds", "dark-mode") is
 * also plain English, so it counts only where the text says it is a task, or as a branch's name.
 */
export function namingOf(id: string, commit: PushedCommit): Naming | null {
  const text = `${commit.subject}\n${commit.body}\n${commit.via?.title ?? ""}`;
  const at = new RegExp(
    `(?<![\\p{L}\\p{N}_-])${escaped(id)}(?![\\p{L}\\p{N}_]|-[\\p{L}\\p{N}])`,
    "giu",
  );
  const plain = id.split("-").length < 3;
  let found: Naming | null = null;
  const rank = { closes: 3, drops: 3, names: 2, aside: 1 } as const;
  for (const m of text.matchAll(at)) {
    // Back to the start of its line, or of its sentence: a list of ids shares one verb.
    const before = (text.slice(0, m.index).split("\n").at(-1) ?? "").split(/[.;!?]\s/).at(-1) ?? "";
    const list = before.replace(/(?:[\s,&"'`(]|\band\b|[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)+)+$/iu, "");
    const marked =
      /(?:\btasks?|\bboard)\s*:?$|t3board:\/\/[^\s]*$/i.test(list.trimEnd()) ||
      /t3board:\/\/[^\s]*$/i.test(before);
    const verb = (words: string) =>
      new RegExp(
        `(?:^|[^\\p{L}])(?:${words})\\s*:?\\s*(?:the )?(?:board )?(?:tasks?)?\\s*:?$`,
        "iu",
      );
    const said: Naming | null = verb(DROP).test(list.trimEnd())
      ? "drops"
      : verb(CLOSE).test(list.trimEnd())
        ? "closes"
        : ASIDE.test(list ? `${list} ` : "")
          ? "aside"
          : null;
    if (plain && !marked && !(said && /\btasks?\s*:?$/i.test(list.trimEnd()))) continue;
    const naming = said ?? "names";
    if (!found || rank[naming] > rank[found]) found = naming;
  }
  if (found) return found;
  const branch = commit.via?.branch;
  return branch && branchNames(id, branch) ? "names" : null;
}

/** Whether a branch is named for the task: `feat/refund-export`, `ana/refund-export-2`. */
const branchNames = (id: string, branch: string): boolean => {
  const last = branch.toLowerCase().split("/").at(-1) ?? "";
  return last === id || (id.includes("-") && new RegExp(`^${escaped(id)}-\\d+$`).test(last));
};

/** Files every change touches; sharing one says nothing about which task a commit is. */
const SHARED_FILE =
  /(?:^|\/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|[^/]+\.lock|go\.(?:mod|sum)|changelog[^/]*|readme[^/]*|index\.[a-z]+|[^/]*\.(?:snap|svg|png)|\.gitignore)$|(?:^|\/)(?:locales?|translations|i18n)\//i;

interface Weights {
  readonly of: (word: string) => number;
}

/** A word few commits and tasks use tells more than one most do. */
function rarity(texts: ReadonlyArray<ReadonlyArray<string>>): Weights {
  const uses = new Map<string, number>();
  for (const words of texts) for (const word of words) uses.set(word, (uses.get(word) ?? 0) + 1);
  const n = Math.max(texts.length, 1);
  return { of: (word) => Math.log(1 + n / (uses.get(word) ?? 1)) };
}

const total = (words: Iterable<string>, w: Weights) => {
  let sum = 0;
  for (const word of words) sum += w.of(word);
  return sum;
};

/** How far a name and a commit's own words are the same thing: each side's share that is shared. */
function overlap(name: ReadonlyArray<string>, said: ReadonlySet<string>, w: Weights) {
  const shared = name.filter((word) => said.has(word));
  const both = total(shared, w);
  return {
    count: shared.length,
    ofName: both / Math.max(total(name, w), 1e-9),
    ofSaid: both / Math.max(total(said, w), 1e-9),
  };
}

interface Reading {
  readonly commit: PushedCommit;
  readonly repo: PushedRepo;
  /** Null once it is on the target. */
  readonly branch: string | null;
  readonly words: ReadonlySet<string>;
  readonly viaWords: ReadonlySet<string>;
  readonly bodyText: string;
}

export interface TaskLinkRead {
  /**
   * named: the commit names the task. strong: it says every telling word of the task's name.
   * weak: it says most of them, which is as true of "long press on iOS" and "long press on Android".
   */
  readonly level: "named" | "strong" | "weak";
  readonly naming: Naming | null;
  readonly score: number;
  readonly files: number;
}

const flat = (text: string) =>
  ` ${text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(" ")} `;

function readTask(entry: TaskWithPlan) {
  const { task } = entry;
  const names = [task.title, ...(task.aliases ?? [])];
  return {
    task,
    names: names.map((name) => ({ words: topicWords(name), phrase: flat(name) })),
    removes: REMOVING.test(
      (/^\s*([\p{L}]+)/u.exec(commitType(task.title).text)?.[1] ?? "").toLowerCase(),
    ),
    steps: planPhases(entry.plan)
      .flatMap((phase) => phase.steps)
      .map((step) => ({ ...step, words: topicWords(step.text) })),
    files: [...new Set([...(task.files ?? []), ...(task.doneEvidence?.files ?? [])])]
      .map((file) => file.replace(/\\/g, "/").toLowerCase())
      .filter((file) => !SHARED_FILE.test(file)),
  };
}
type TaskRead = ReturnType<typeof readTask>;

const sharedFiles = (task: TaskRead, commit: PushedCommit): number =>
  task.files.length === 0
    ? 0
    : commit.files.filter(({ path }) => {
        const p = path.toLowerCase();
        return (
          !SHARED_FILE.test(p) && task.files.some((file) => file === p || file.endsWith(`/${p}`))
        );
      }).length;

function linkOf(task: TaskRead, read: Reading, w: Weights): TaskLinkRead | null {
  const naming = namingOf(task.task.id, read.commit);
  const files = sharedFiles(task, read.commit);
  let score = 0;
  let strong = false;
  let near = false;
  for (const { words, phrase } of task.names) {
    if (words.length === 0) continue;
    for (const said of [read.words, read.viaWords]) {
      if (said.size === 0) continue;
      const o = overlap(words, said, w);
      score = Math.max(score, (2 * o.ofName * o.ofSaid) / Math.max(o.ofName + o.ofSaid, 1e-9));
      // One shared word is a topic, not a task.
      if (o.count < 2) continue;
      if (o.count === words.length && o.ofSaid >= 0.4) strong = true;
      if (o.ofName >= 0.5 && (o.ofSaid >= 0.25 || files >= 2)) near = true;
    }
    if (words.length >= 2 && read.bodyText.includes(phrase)) near = true;
  }
  if (naming && naming !== "aside") return { level: "named", naming, score: 2 + score, files };
  if (strong) return { level: "strong", naming, score, files };
  return near ? { level: "weak", naming, score, files } : null;
}

/**
 * Commits undone by a later one, by sha, with the commit that undid each. An undone revert puts
 * its commits back. `outside` are shas a revert names that are older than the commits read.
 */
export function revertedIn(commits: ReadonlyArray<PushedCommit>): {
  readonly by: ReadonlyMap<string, PushedCommit>;
  readonly outside: ReadonlyArray<{ readonly sha: string; readonly by: PushedCommit }>;
} {
  const by = new Map<string, PushedCommit>();
  const undid = new Map<string, string[]>();
  const outside: Array<{ sha: string; by: PushedCommit }> = [];
  const oldest = commits.toReversed();
  const numberOf = (c: PushedCommit) => /\(#(\d+)\)\s*$/.exec(c.subject)?.[1] ?? null;
  const past: PushedCommit[] = [];
  const latest = (test: (c: PushedCommit) => boolean) => past.findLast(test);
  for (const commit of oldest) {
    const { type, text } = commitType(commit.subject);
    const quoted = /^(revert|reapply|reland)\s+["“](.*)["”]/i.exec(commit.subject);
    const targets: PushedCommit[] = [];
    if (quoted || type === "revert" || /^revert\b/i.test(commit.subject)) {
      for (const [, sha = ""] of commit.body.matchAll(/\breverts? commit ([0-9a-f]{7,40})\b/gi)) {
        const hit = latest((c) => c.sha.startsWith(sha));
        if (hit) targets.push(hit);
        else outside.push({ sha, by: commit });
      }
      if (targets.length === 0 && quoted) {
        const name = (quoted[2] ?? "").trim();
        const hit = latest((c) => c.subject === name || c.subject.startsWith(`${name} (#`));
        if (hit) targets.push(hit);
      }
      if (targets.length === 0 && !quoted) {
        const own = numberOf(commit);
        for (const [, number] of text.matchAll(/#(\d+)/g)) {
          const hit = number === own ? undefined : latest((c) => numberOf(c) === number);
          if (hit) targets.push(hit);
        }
      }
    }
    if (quoted && /^re(?:apply|land)$/i.test(quoted[1] ?? "")) {
      for (const target of targets) by.delete(target.sha);
    } else if (targets.length > 0) {
      const undoes: string[] = [];
      for (const target of targets) {
        const back = undid.get(target.sha);
        if (back) for (const sha of back) by.delete(sha);
        by.set(target.sha, commit);
        undoes.push(target.sha);
      }
      undid.set(commit.sha, undoes);
    }
    past.push(commit);
  }
  return { by, outside };
}

const quote = (commit: PushedCommit) =>
  `“${commitType(commit.subject).text.replace(/\s*\(#\d+\)$/, "")}”`;
const people = (evidence: ReadonlyArray<CodeEvidence>): string => {
  const names = [...new Set(evidence.map((e) => e.commit.author))];
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]} and ${names.length - 1} others`;
};
const andMore = (evidence: ReadonlyArray<CodeEvidence>) =>
  evidence.length > 1 ? ` and ${evidence.length - 1} more` : "";

/** Work with no task shows only when it is this recent: older pushes are not news. */
export const UNTRACKED_MS = 14 * 86_400_000;
/** Commits one author pushed within this time, in one area, read as one piece of work. */
const SAME_WORK_MS = 12 * 3_600_000;

export function claimsOf(
  entries: ReadonlyArray<TaskWithPlan>,
  repos: ReadonlyArray<PushedRepo>,
  now: number,
): CodeClaim[] {
  const tasks = entries.map(readTask);
  const byId = new Map(tasks.map((t) => [t.task.id, t]));
  const parents = new Set(tasks.flatMap((t) => (t.task.parentId ? [t.task.parentId] : [])));
  const reading =
    (repo: PushedRepo, branch: string | null) =>
    (commit: PushedCommit): Reading => ({
      commit,
      repo,
      branch,
      words: new Set(topicWords(commitType(commit.subject).text)),
      viaWords: new Set(topicWords(commit.via?.title ?? "")),
      bodyText: flat(commit.body),
    });
  const landed = repos.flatMap((repo) => repo.commits.map(reading(repo, null)));
  const waiting = repos.flatMap((repo) =>
    repo.branches.flatMap(({ branch, commits }) => commits.map(reading(repo, branch))),
  );
  const w = rarity([
    ...tasks.map((t) => t.names.flatMap((name) => name.words)),
    ...landed.map((r) => [...r.words]),
  ]);
  const undone = new Map(repos.map((repo) => [repo, revertedIn(repo.commits)]));
  const isUndone = (r: Reading) => undone.get(r.repo)?.by.has(r.commit.sha) ?? false;
  const isRevert = (r: Reading) => /^revert\b/i.test(r.commit.subject);

  // Each commit goes to the tasks it fits best. One that names its task fits no other by words.
  const links = new Map<
    string,
    Array<{ readonly read: Reading; readonly link: TaskLinkRead; readonly shared: boolean }>
  >();
  const claimed = new Set<string>();
  for (const read of [...landed, ...waiting]) {
    const found = tasks.flatMap((task) => {
      const link = linkOf(task, read, w);
      return link ? [{ task, link }] : [];
    });
    if (found.length > 0) claimed.add(read.commit.sha);
    const named = found.filter((f) => f.link.level === "named");
    const strong = found.filter((f) => f.link.level === "strong");
    const pool = named.length > 0 ? named : strong.length > 0 ? strong : found;
    const best = Math.max(...pool.map((f) => f.link.score), 0);
    const kept = named.length > 0 ? named : pool.filter((f) => f.link.score >= best * 0.85);
    for (const { task, link } of kept) {
      const row = links.get(task.task.id) ?? [];
      row.push({ read, link, shared: named.length === 0 && kept.length > 1 });
      links.set(task.task.id, row);
    }
  }

  const out: CodeClaim[] = [];
  const claim = (
    task: Task,
    verdict: CodeVerdict,
    sure: CodeSureness,
    why: string,
    reads: ReadonlyArray<Reading>,
    more: Partial<Pick<CodeClaim, "named" | "steps" | "branch">> = {},
  ) =>
    out.push({
      verdict,
      sure,
      taskId: task.id,
      title: task.title,
      why,
      evidence: reads.map(({ repo, commit }) => ({ repo, commit })),
      named: more.named ?? false,
      steps: more.steps ?? [],
      branch: more.branch ?? null,
      parentId: null,
    });

  for (const read of tasks) {
    const { task } = read;
    const mine = links.get(task.id) ?? [];
    if (task.status === "done") {
      if (task.dropped) continue;
      reopened(read, mine);
      continue;
    }
    // What the board already heard: a thread's own commits come before its last action here.
    const heard = Math.max(task.createdAt, task.lastAction?.at ?? 0, task.lastActionAt ?? 0);
    const news = mine.filter(({ read: r }) => !isUndone(r) && !isRevert(r));
    const says = (naming: Naming) =>
      news.filter(
        ({ link, read: r }) =>
          link.naming === naming && r.branch === null && r.commit.at >= task.createdAt,
      );
    const drops = says("drops");
    if (drops[0]) {
      claim(
        task,
        "dropped",
        "sure",
        `${people(drops.map((d) => ({ repo: d.read.repo, commit: d.read.commit })))} pushed ${quote(drops[0].read.commit)}, which says this task is not needed.`,
        drops.map((d) => d.read),
      );
      continue;
    }
    // A feature is finished by its tasks, not by a commit that sounds like it.
    const hasTasks = parents.has(task.id);
    const closes = says("closes");
    if (closes[0]) {
      const reads = closes.map((c) => c.read);
      const hold = holdsOpen(read, new Set());
      claim(
        task,
        "done",
        hold || hasTasks ? "likely" : "sure",
        `${people(reads)} pushed ${quote(closes[0].read.commit)}, which says it finishes this task${hold ? `, but the board still has ${hold}` : ""}.`,
        reads,
      );
      continue;
    }
    if (hasTasks) continue;
    const recent = news.filter(({ read: r }) => r.commit.at > heard);
    const onTarget = recent.filter(({ read: r }) => r.branch === null);
    const real = onTarget.filter(({ read: r }) => !isSide(r.commit) || sideTask(read));
    const fits = real.filter(({ link }) => link.level !== "weak");
    const gone = codeGone(read, landed, heard);
    if (gone && fits.length === 0) {
      claim(task, "dropped", gone.all ? "likely" : "unsure", gone.why, gone.reads);
      continue;
    }
    const removed = !read.removes
      ? fits.filter(({ read: r, link }) => link.naming === null && removesIt(r.commit))
      : [];
    if (removed[0] && removed.length === fits.length) {
      claim(
        task,
        "dropped",
        "unsure",
        `${people(removed.map((d) => d.read))} pushed ${quote(removed[0].read.commit)}, which takes out what this task is about.`,
        removed.map((d) => d.read),
      );
      continue;
    }
    const stepsDone = coveredSteps(
      read,
      onTarget.map((o) => o.read),
      landed,
      heard,
      w,
    );
    if (fits.length > 0) {
      const reads = fits.map((f) => f.read);
      const whole = fits.filter(({ read: r }) => !isUnfinished(r.commit));
      const covered = new Set(stepsDone.map((s) => s.id));
      const hold = holdsOpen(read, covered);
      const named = fits.some(({ link }) => link.level === "named");
      const said = `${people(reads)} pushed ${quote(reads[0]!.commit)}${andMore(reads.map((r) => ({ repo: r.repo, commit: r.commit })))}`;
      const how = named
        ? "naming this task but not saying it is finished"
        : "which matches this task by its words";
      if (whole.length === 0)
        claim(
          task,
          "partly",
          "likely",
          `${said}, a first part of this task by its own words.`,
          reads,
          { named, steps: [...covered] },
        );
      else if (hold)
        claim(
          task,
          "partly",
          named || covered.size > 0 ? "likely" : "unsure",
          `${said}, ${how}. The board still has ${hold}.`,
          reads,
          { named, steps: [...covered] },
        );
      else {
        const shared = fits.every((f) => f.shared);
        const sure = !shared && (named ? fits.some(({ link }) => link.score > 2.5) : true);
        claim(
          task,
          "done",
          sure ? "likely" : "unsure",
          `${said}, ${how}${shared ? "; it fits another task as well" : ""}.`,
          reads,
          { named },
        );
      }
      continue;
    }
    if (stepsDone.length > 0) {
      const reads = [...new Set(stepsDone.map((s) => s.read))];
      claim(
        task,
        "partly",
        "likely",
        `${people(reads)} pushed work that covers ${stepsDone.length === 1 ? "a step" : `${stepsDone.length} steps`} of its plan: ${stepsDone.map((s) => s.id).join(", ")}.`,
        reads,
        { steps: stepsDone.map((s) => s.id) },
      );
      continue;
    }
    const inBranch = recent.filter(
      ({ read: r, link }) => r.branch !== null && link.level !== "weak",
    );
    if (inBranch[0]) {
      const reads = inBranch.map((b) => b.read);
      claim(
        task,
        "partly",
        "likely",
        `${people(reads)} pushed ${quote(reads[0]!.commit)} on the branch ${inBranch[0].read.branch}. It is not merged into ${inBranch[0].read.repo.target} yet.`,
        reads,
        {
          named: inBranch.some(({ link }) => link.level === "named"),
          branch: inBranch[0].read.branch,
        },
      );
      continue;
    }
    const near = real.filter(({ link, shared }) => link.level === "weak" && !shared);
    if (near[0]) {
      const reads = near.map((n) => n.read);
      claim(
        task,
        "done",
        "unsure",
        `${people(reads)} pushed ${quote(reads[0]!.commit)}, which sounds close to this task. Check before closing it.`,
        reads,
      );
      continue;
    }
    const replaced = task.links?.find((l) => l.type === "superseded_by");
    const by = replaced ? byId.get(replaced.to) : undefined;
    if (by?.task.status === "done" && !by.task.dropped)
      claim(
        task,
        "dropped",
        "likely",
        `“${by.task.title}” replaced this task and is finished.`,
        [],
      );
  }
  out.push(...untracked());
  return out;

  function reopened(
    read: TaskRead,
    mine: ReadonlyArray<{ readonly read: Reading; readonly link: TaskLinkRead }>,
  ) {
    const { task } = read;
    const since = task.doneEvidence?.at ?? task.doneAt ?? task.updatedAt;
    const heads = task.doneEvidence?.repos ?? [];
    const hits: Array<{
      readonly read: Reading;
      readonly known: boolean;
      readonly what: PushedCommit | null;
    }> = [];
    for (const repo of repos) {
      const state = undone.get(repo);
      if (!state) continue;
      const isHead = (sha: string) =>
        heads.some((h) => h.name === repo.name && h.head.length >= 7 && sha.startsWith(h.head));
      for (const [sha, by] of state.by) {
        const link = mine.find((m) => m.read.commit.sha === sha);
        if (by.at <= since || (!isHead(sha) && !(link && link.link.level !== "weak"))) continue;
        // The revert itself can have been undone, which puts the work back.
        if (state.by.has(by.sha)) continue;
        const what = repo.commits.find((c) => c.sha === sha) ?? null;
        hits.push({
          read: reading(repo, null)(by),
          known: isHead(sha) || link?.link.level === "named",
          what,
        });
      }
      for (const { sha, by } of state.outside)
        if (by.at > since && isHead(sha) && !state.by.has(by.sha))
          hits.push({ read: reading(repo, null)(by), known: true, what: null });
    }
    const [first] = hits;
    if (!first) return;
    // Pushed again after the revert, by words or by name: it is back.
    if (
      mine.some(
        (m) =>
          m.read.branch === null &&
          !isUndone(m.read) &&
          !isRevert(m.read) &&
          m.link.level !== "weak" &&
          m.read.commit.at > first.read.commit.at,
      )
    )
      return;
    claim(
      task,
      "reopened",
      first.known ? "likely" : "unsure",
      `${first.read.commit.author} took this work back out${first.what ? `: ${quote(first.what)} was undone` : ""}, so a finished task is no longer in the code.`,
      [...new Set(hits.map((h) => h.read))],
    );
  }

  function untracked(): CodeClaim[] {
    // Work from before the board was used was never meant to be on it.
    const began = Math.min(...tasks.map((t) => t.task.createdAt));
    const loose = landed.filter(
      (r) =>
        !claimed.has(r.commit.sha) &&
        r.commit.at >= began &&
        now - r.commit.at <= UNTRACKED_MS &&
        !isSide(r.commit) &&
        !isUndone(r) &&
        !isHousekeeping(r.commit.subject) &&
        !/\[bot\]$/.test(r.commit.author) &&
        !tasks.some((t) => knewOf(t, r.commit)),
    );
    const groups: Array<{ readonly key: string; reads: Reading[] }> = [];
    for (const read of loose.toSorted((a, b) => b.commit.at - a.commit.at)) {
      const { via } = read.commit;
      const key = via
        ? `${read.repo.name}\nvia\n${via.number ?? via.branch ?? via.title}`
        : `${read.repo.name}\n${read.commit.author}\n${commitType(read.commit.subject).scope ?? ""}`;
      const held = groups.findLast((g) => g.key === key);
      const first = held?.reads[0];
      if (held && first && (via || first.commit.at - read.commit.at <= SAME_WORK_MS))
        held.reads.push(read);
      else groups.push({ key, reads: [read] });
    }
    return groups.map(({ reads }): CodeClaim => {
      const lead = reads.toSorted((a, b) => b.commit.files.length - a.commit.files.length)[0]!;
      const via = lead.commit.via;
      const name = (via?.title || commitType(lead.commit.subject).text).replace(/\s*\(#\d+\)$/, "");
      const title = name.charAt(0).toUpperCase() + name.slice(1);
      return {
        verdict: "untracked",
        sure: "likely",
        taskId: null,
        title,
        why: `${people(reads)} pushed ${quote(lead.commit)}${andMore(reads.map((r) => ({ repo: r.repo, commit: r.commit })))}. No task on the board covers it.`,
        evidence: reads.map(({ repo, commit }) => ({ repo, commit })),
        named: false,
        steps: [],
        branch: null,
        parentId: homeOf(reads),
      };
    });
  }

  /** The feature or module whose tasks' files, or whose name, the commits share most. */
  function homeOf(reads: ReadonlyArray<Reading>): string | null {
    let best: { id: string; score: number } | null = null;
    for (const home of tasks) {
      if (levelOf(home.task) === 3 || home.task.status === "done") continue;
      const below = tasks.filter((t) => t.task.parentId === home.task.id);
      let score = 0;
      for (const read of reads) {
        const files = [home, ...below].reduce((n, t) => n + sharedFiles(t, read.commit), 0);
        const o = overlap(home.names[0]?.words ?? [], read.words, w);
        score += files + (o.ofName >= 0.5 ? 2 * o.ofName : 0);
      }
      if (score > (best?.score ?? 1)) best = { id: home.task.id, score };
    }
    return best?.id ?? null;
  }
}

/** A thread on the board made this commit: it changed the task's files while the task was worked. */
const knewOf = (read: TaskRead, commit: PushedCommit): boolean => {
  const { task } = read;
  const until = Math.max(task.doneEvidence?.at ?? 0, task.lastAction?.at ?? 0, task.doneAt ?? 0);
  return commit.at >= task.createdAt && commit.at <= until && sharedFiles(read, commit) > 0;
};

/** A task about docs or tests is finished by a docs or test commit. */
const sideTask = (read: TaskRead) =>
  /\b(?:docs?|documentation|readme|guide|tests?|coverage|ci|pipeline|release|version|changelog|deps|dependenc)/i.test(
    read.task.title,
  );

const removesIt = (commit: PushedCommit) =>
  REMOVING.test((/^\s*(\p{L}+)/u.exec(commitType(commit.subject).text)?.[1] ?? "").toLowerCase());

/** What on the board still says the task is not finished, for the sentence shown; null: nothing. */
function holdsOpen(read: TaskRead, covered: ReadonlySet<string>): string | null {
  const steps = read.steps.filter((s) => !s.done && !covered.has(s.id)).length;
  const musts = read.task.items.filter((i) => i.kind === "mandatory" && !i.done).length;
  const parts = [
    steps && `${steps} plan ${steps === 1 ? "step" : "steps"} open`,
    musts && `${musts} must-${musts === 1 ? "do" : "dos"} open`,
  ].filter(Boolean);
  return parts.length ? parts.join(" and ") : null;
}

/** Open plan steps a commit says it did. Commits read for the task come first, then any other. */
function coveredSteps(
  task: TaskRead,
  own: ReadonlyArray<Reading>,
  all: ReadonlyArray<Reading>,
  heard: number,
  w: Weights,
): Array<{ readonly id: string; readonly read: Reading }> {
  return task.steps.flatMap((step) => {
    if (step.done || step.childId || step.words.length < 2) return [];
    const says = (read: Reading, enough: number) => {
      const o = overlap(step.words, read.words, w);
      return (
        read.commit.at > heard &&
        !isSide(read.commit) &&
        !isUnfinished(read.commit) &&
        o.count >= 2 &&
        o.ofName >= enough &&
        o.ofSaid >= 0.4
      );
    };
    const read = own.find((r) => says(r, 0.6)) ?? all.find((r) => says(r, 0.75));
    return read ? [{ id: step.id, read }] : [];
  });
}

/** The files the task worked on, deleted since: its code is gone from the target branch. */
function codeGone(task: TaskRead, landed: ReadonlyArray<Reading>, heard: number) {
  if (task.files.length === 0 || task.removes) return null;
  const ends = (path: string) => (file: string) => file === path || file.endsWith(`/${path}`);
  const last = new Map<string, { readonly read: Reading; readonly deleted: boolean }>();
  // Newest first, so the first change seen for a file is where it stands.
  for (const read of landed)
    for (const { path, change } of read.commit.files) {
      const file = task.files.find(ends(path.toLowerCase()));
      if (file && !last.has(file)) last.set(file, { read, deleted: change === "deleted" });
    }
  const deleted = [...last.values()].filter((l) => l.deleted && l.read.commit.at > heard);
  if (deleted.length === 0 || deleted.length * 2 < task.files.length) return null;
  const reads = [...new Set(deleted.map((d) => d.read))];
  const all = deleted.length === task.files.length && task.files.length >= 2;
  return {
    all,
    reads,
    why: `${people(reads)} deleted ${all ? "all" : `${deleted.length} of`} ${all ? `${task.files.length} files` : `the ${task.files.length} files`} this task worked on, in ${quote(reads[0]!.commit)}.`,
  };
}
