/**
 * Finding existing work on a board from a question's words: titles, aliases, plan step names,
 * decisions, docs, purposes and touched files, ranked, so a question needn't use a task's exact
 * wording.
 *
 * @module board-core/search
 */
import { activePhases } from "./phase.ts";
import { KNOWLEDGE_KIND } from "./edit.ts";
import { planPhases } from "./plan.ts";
import { type BoardStore, levelOf } from "./store.ts";
import { base, clip, stamp } from "./text.ts";
import type { Level, Task, TaskDoc } from "./types.ts";

// Words of the question itself, not of what it asks about.
const STOP = new Set(
  "a an and any are do does for have in is it of on our plan plans task tasks the there to touched we which with".split(
    " ",
  ),
);

/** Matching tasks under one parent, from this many up, come back as the parent. */
const ROLL_UP = 3;

/** A board with fewer tasks than this has no folder name common enough to ignore. */
const COMMON_NAME_MIN = 4;

export interface SearchDoc {
  readonly task: Task;
  readonly plan: string;
  /** Ids and names of the task's services. */
  readonly services?: ReadonlyArray<string>;
}

// Folder and file names too common to tell one task from another.
const NAME_NOISE = new Set(
  "src lib app apps packages dist build out main java com org test tests __tests__ components utils index".split(
    " ",
  ),
);

/**
 * A file's name and its two folders, lower-cased: ".../secrets/round-2-certs/client.pem". Folders
 * above the board root it lies in are not the file's own names.
 */
export function fileNames(file: string, roots: ReadonlyArray<string> = []): string {
  const slashed = (path: string) => path.toLowerCase().replace(/\\/g, "/");
  const path = slashed(file);
  const root = roots
    .map((candidate) => slashed(candidate).replace(/\/+$/, ""))
    .find((candidate) => candidate && path.startsWith(`${candidate}/`));
  return (root ? path.slice(root.length) : path)
    .split("/")
    .filter(Boolean)
    .slice(-3)
    .filter((part) => !NAME_NOISE.has(part))
    .join(" ");
}

/** Matches a word only whole: "certs" and "round-2" in "round-2-certs", not "cert" in "certs". */
export const wholeWord = (word: string) =>
  new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^\\p{L}\\p{N}])`,
    "u",
  );

export interface SearchHit {
  readonly task: Task;
  readonly score: number;
  /** How many of the query's words the task matched. */
  readonly matched: number;
  /** Plan steps that matched: work planned here but maybe not yet a task of its own. */
  readonly steps: ReadonlyArray<{ readonly id: string; readonly text: string }>;
  /** Files of the task that matched a path in the query. */
  readonly files: ReadonlyArray<string>;
  /** Knowledge entries of the task that matched: the answer may be one of them. */
  readonly entries: ReadonlyArray<TaskDoc>;
  /** Superseded tasks that matched; this task replaced them. */
  readonly replaces: ReadonlyArray<string>;
  /** Matching tasks below this one, when they were rolled up into it. */
  readonly below: ReadonlyArray<string>;
}

export function queryWords(query: string): string[] {
  const words = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter(Boolean);
  const kept = words.filter((word) => !STOP.has(word));
  // "the plan" is still a query: with nothing else to go on, its words count.
  return [...new Set(kept.length > 0 ? kept : words)];
}

/** File paths and names in a query ("src/refund.ts", "refund.ts"), lower-cased with forward slashes. */
export function queryPaths(query: string): string[] {
  return [
    ...new Set(
      query
        .split(/\s+/)
        .map((token) =>
          token
            .replace(/^[`'"(]+|[`'"),;:!?]+$/g, "")
            .replace(/\.$/, "")
            .replace(/\\/g, "/")
            .toLowerCase(),
        )
        .filter((token) => /\//.test(token) || /[^./]\.[a-z0-9]{1,5}$/.test(token)),
    ),
  ];
}

interface Row extends Pick<SearchHit, "task" | "matched" | "steps" | "files" | "entries"> {
  /** Each term's weight here: 3 title, 2 plan step, 1 elsewhere, 0 no match. */
  readonly weights: ReadonlyArray<number>;
}

const filesOf = (task: Task): string[] => [
  ...new Set([...(task.files ?? []), ...(task.doneEvidence?.files ?? [])]),
];

const replacementOf = (task: Task): string | undefined =>
  task.links?.find((link) => link.type === "superseded_by")?.to;

/**
 * Ranked matches: most words matched first, then open before done, then where they matched. A
 * superseded task is answered with its replacement, and several matches under one parent with the
 * parent, unless `level` asks for one level only. `every` keeps only tasks matching every word:
 * a question may be loose, a duplicate check may not.
 */
export function searchTasks(
  docs: ReadonlyArray<SearchDoc>,
  query: string,
  level?: Level,
  every = false,
  roots: ReadonlyArray<string> = [],
): SearchHit[] {
  const paths = queryPaths(query);
  const pathWords = new Set(paths.flatMap((path) => queryWords(path)));
  const all = queryWords(query);
  // A path counts once, as a path, not as the words inside it.
  const words = paths.length > 0 ? all.filter((word) => !pathWords.has(word)) : all;
  const terms = words.length + paths.length;
  if (terms === 0) return [];
  const need = every ? terms : Math.ceil(terms / 2);
  const byId = new Map(docs.map((doc) => [doc.task.id, doc.task]));
  const wholes = new Map(words.map((word) => [word, wholeWord(word)]));
  // A question may name where the work went; a duplicate check compares only what it is.
  const asked = !every;
  const namesOf = new Map(
    docs.map(({ task }) => [
      task.id,
      asked ? filesOf(task).map((file) => ({ file, names: fileNames(file, roots) })) : [],
    ]),
  );
  // A folder name most tasks share ("board" in a repo of board work) tells none of them apart.
  const common = new Set<string>();
  if (docs.length >= COMMON_NAME_MIN)
    for (const [word, whole] of wholes) {
      let tasks = 0;
      for (const named of namesOf.values())
        if (named.some(({ names }) => whole.test(names))) tasks += 1;
      if (tasks * 2 > docs.length) common.add(word);
    }
  const rows: Row[] = [];
  for (const { task, plan, services } of docs) {
    if (level !== undefined && levelOf(task) !== level) continue;
    // A duplicate check compares what a task is called, not the words saved to find it by.
    const title =
      `${task.title} ${task.id} ${(task.aliases ?? []).join(" ")} ${every ? "" : (task.keywords ?? []).join(" ")}`.toLowerCase();
    const steps = planPhases(plan).flatMap((phase) => phase.steps);
    const files = filesOf(task);
    const notes = [
      ...(task.decisions ?? []).map((decision) => decision.title),
      ...(task.docs ?? []).map((doc) => doc.title),
      task.description,
    ]
      .join(" ")
      .toLowerCase();
    // A finished task's done note and its service names match as whole words: "port" is not
    // "support". Its last action is the done note when it was finished outside a Goal.
    const said = asked
      ? [
          task.doneNote ?? (task.status === "done" ? (task.lastAction?.text ?? "") : ""),
          ...(services ?? []),
        ]
          .join(" ")
          .toLowerCase()
      : "";
    // A saved fact is found by what it says and where it points, not only by its title.
    const entries = asked
      ? (task.docs ?? [])
          .filter((d) => d.kind === KNOWLEDGE_KIND)
          .map((entry) => ({
            entry,
            title: entry.title.toLowerCase(),
            said: `${entry.note} ${fileNames(entry.ref, roots)}`.toLowerCase(),
            ref: entry.ref.toLowerCase().replace(/\\/g, "/"),
          }))
      : [];
    const named = namesOf.get(task.id) ?? [];
    const weights: number[] = [];
    const stepHits = new Map<string, { readonly id: string; readonly text: string }>();
    const fileHits = new Set<string>();
    const entryHits = new Set<TaskDoc>();
    for (const word of words) {
      const inSteps = steps.filter((step) => step.text.toLowerCase().includes(word));
      const whole = wholes.get(word) ?? wholeWord(word);
      const inNames = common.has(word)
        ? []
        : named.filter(({ names }) => whole.test(names)).map(({ file }) => file);
      const inEntries = entries.filter(
        (known) => known.title.includes(word) || whole.test(known.said),
      );
      const weight = title.includes(word)
        ? 3
        : inSteps.length > 0
          ? 2
          : notes.includes(word) || whole.test(said) || inNames.length > 0 || inEntries.length > 0
            ? 1
            : 0;
      weights.push(weight);
      if (weight === 0) continue;
      if (weight === 2) for (const step of inSteps) stepHits.set(step.id, step);
      if (weight === 1) for (const file of inNames) fileHits.add(file);
      for (const known of inEntries) entryHits.add(known.entry);
    }
    for (const path of paths) {
      const ends = (lower: string) => lower === path || lower.endsWith(`/${path}`);
      const found = files.filter((file) => ends(file.toLowerCase()));
      const known = entries.filter((entry) => ends(entry.ref));
      weights.push(found.length > 0 || known.length > 0 ? 3 : 0);
      for (const file of found) fileHits.add(file);
      for (const entry of known) entryHits.add(entry.entry);
    }
    const matched = weights.filter((weight) => weight > 0).length;
    if (matched < need) continue;
    rows.push({
      task,
      weights,
      matched,
      steps: [...stepHits.values()],
      files: [...fileHits],
      entries: [...entryHits],
    });
  }
  // A word few tasks match tells more than one most do: "Run-Cp6Postman" outweighs "script".
  const rarity = Array.from({ length: terms }, (_, index) => {
    const tasks = rows.filter((row) => (row.weights[index] ?? 0) > 0).length;
    // The floor keeps a title match above a note match when every task has the word.
    return tasks === 0 ? 0 : Math.log(docs.length / tasks) + 0.1;
  });
  const hits = new Map<string, SearchHit>();
  for (const { weights, ...row } of rows) {
    const score = weights.reduce((sum, weight, index) => sum + weight * (rarity[index] ?? 0), 0);
    const hit = { ...row, score };
    const { task } = row;
    const replacement = byId.get(replacementOf(task) ?? "");
    if (!replacement) {
      const had = hits.get(task.id);
      hits.set(task.id, { ...hit, replaces: had?.replaces ?? [], below: [] });
      continue;
    }
    const had = hits.get(replacement.id);
    hits.set(replacement.id, {
      ...(had ?? { ...hit, task: replacement, steps: [], files: [], entries: [] }),
      replaces: [...(had?.replaces ?? []), task.id],
      below: [],
    });
  }
  const rolled = level === undefined ? rollUp([...hits.values()], byId) : [...hits.values()];
  const open = (hit: SearchHit) => (hit.task.status === "done" ? 1 : 0);
  return rolled.toSorted(
    (a, b) =>
      b.matched - a.matched ||
      open(a) - open(b) ||
      b.score - a.score ||
      b.task.updatedAt - a.task.updatedAt,
  );
}

function rollUp(hits: ReadonlyArray<SearchHit>, byId: ReadonlyMap<string, Task>): SearchHit[] {
  const kids = new Map<string, SearchHit[]>();
  for (const hit of hits) {
    const parentId = hit.task.parentId;
    if (parentId && byId.has(parentId)) kids.set(parentId, [...(kids.get(parentId) ?? []), hit]);
  }
  const out = new Map(hits.map((hit) => [hit.task.id, hit]));
  for (const [parentId, group] of kids) {
    const parent = byId.get(parentId);
    if (group.length < ROLL_UP || !parent) continue;
    for (const hit of group) out.delete(hit.task.id);
    const own = out.get(parentId);
    out.set(parentId, {
      task: parent,
      score: Math.max(own?.score ?? 0, ...group.map((hit) => hit.score)),
      matched: Math.max(own?.matched ?? 0, ...group.map((hit) => hit.matched)),
      steps: own?.steps ?? [],
      files: own?.files ?? [],
      entries: own?.entries ?? [],
      replaces: own?.replaces ?? [],
      below: group.map((hit) => hit.task.id),
    });
  }
  return [...out.values()];
}

/**
 * The open task a prompt most plainly names: its whole title or one of its aliases appears in
 * the prompt as words. One-word titles are too common to count; aliases are chosen, so they do.
 */
export function namedTask(tasks: ReadonlyArray<Task>, prompt: string): Task | null {
  const text = ` ${prompt
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter(Boolean)
    .join(" ")} `;
  const phrase = (value: string) =>
    value
      .toLowerCase()
      .split(/[^\p{L}\p{N}_-]+/u)
      .filter(Boolean);
  let best: { readonly task: Task; readonly length: number } | null = null;
  for (const task of tasks) {
    if (task.status === "done" || replacementOf(task)) continue;
    const title = phrase(task.title);
    const names = [...(title.length > 1 ? [title] : []), ...(task.aliases ?? []).map(phrase)];
    for (const name of names) {
      if (name.length === 0 || !text.includes(` ${name.join(" ")} `)) continue;
      const length = name.join(" ").length;
      if (!best || length > best.length) best = { task, length };
    }
  }
  return best?.task ?? null;
}

/** The fact a hit was found by, on the hit's own line: a search answers where it holds and when. */
function knownOf(entries: ReadonlyArray<TaskDoc>): string {
  const [entry] = entries;
  if (!entry) return "";
  return ` · knows "${entry.title}": ${clip(entry.note.replace(/\s+/g, " "), 120)}${entry.ref ? ` · where: ${entry.ref}` : ""}${entry.workspace ? ` (on ${entry.workspace})` : ""}${entry.checkedAt ? ` · checked ${stamp(entry.checkedAt).slice(0, 10)}` : ""} (${entry.id})${entries.length > 1 ? ` · ${entries.length - 1} more known: board_read` : ""}`;
}

/**
 * A board search as lines for a person or an agent to read: one per match, best first. With no
 * words in the query it lists the board, or one service's tasks.
 */
export async function findOnBoard(
  store: BoardStore,
  boardId: string,
  query: string,
  options: {
    readonly service?: string | undefined;
    readonly level?: Level | undefined;
    readonly every?: boolean | undefined;
  } = {},
): Promise<{ lines: string[]; all: Task[]; hits: SearchHit[] }> {
  const all = await store.listTasks(boardId);
  const byId = new Map(all.map((x) => [x.id, x]));
  const pathOf = (x: Task) => {
    const p: string[] = [];
    let c: Task | undefined = x;
    for (let i = 0; i < 3 && c; i++) {
      p.unshift(c.title);
      c = c.parentId ? byId.get(c.parentId) : undefined;
    }
    return p.join(" › ");
  };
  const phaseOf = (x: Task) => {
    const parent = x.parentId ? byId.get(x.parentId) : undefined;
    const phases = parent ? activePhases(parent) : [];
    const at = phases.findIndex((ph) => ph.id === x.phaseId);
    return at < 0 ? "" : ` · phase ${at + 1} "${phases[at]?.name}"`;
  };
  const line = (
    x: Task,
    steps: ReadonlyArray<{ id: string; text: string }> = [],
    more: Partial<Pick<SearchHit, "files" | "replaces" | "below" | "entries">> = {},
  ) =>
    `- ${x.id} [L${levelOf(x)}${levelOf(x) === 1 ? ` ${x.kind ?? "feature"}` : ""}, ${x.dropped ? "closed as not needed: not built" : x.status === "done" ? "done: reference only" : x.status}] ${pathOf(x)}${phaseOf(x)}${x.services?.length ? ` · services: ${x.services.join(", ")}` : ""}${steps.length ? ` · planned as ${steps.map((step) => `${step.id} – ${clip(step.text, 60)}`).join("; ")}` : ""}${more.files?.length ? ` · touched ${more.files.slice(0, 3).map(base).join(", ")}` : ""}${more.replaces?.length ? ` · replaces ${more.replaces.join(", ")} (superseded)` : ""}${more.below?.length ? ` · ${more.below.length} matching tasks below: ${more.below.slice(0, 5).join(", ")}` : ""}${knownOf(more.entries ?? [])}`;
  const service = options.service ?? "";
  const inService = all.filter(
    (x) => !service || (x.services ?? []).includes(service) || x.mainService === service,
  );
  if (queryWords(query).length === 0)
    return { lines: inService.map((x) => line(x)), all, hits: [] };
  const board = (await store.loadRegistry()).boards.find((b) => b.id === boardId);
  const serviceName = new Map((board?.services ?? []).map((s) => [s.id, s.name]));
  const docs = await Promise.all(
    inService.map(async (task) => ({
      task,
      plan: await store.readText(store.planPath(boardId, task.id)),
      services: [...(task.services ?? []), ...(task.mainService ? [task.mainService] : [])].flatMap(
        (id) => [id, serviceName.get(id) ?? ""],
      ),
    })),
  );
  const hits = searchTasks(
    docs,
    query,
    options.level,
    options.every,
    (board?.roots ?? []).map((root) => root.path),
  );
  return { lines: hits.map((hit) => line(hit.task, hit.steps, hit)), all, hits };
}
