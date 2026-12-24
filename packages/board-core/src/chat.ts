// oxlint-disable effecttsgo/global-date -- board-core is plain TypeScript shared with the CLI and desktop, with no Effect runtime.
/* oxlint-disable t3code/no-em-dash-copy -- "## Phase A — name" is the plan.md format. */
/**
 * One T3 thread on the board: its record, its context, its tools.
 *
 * @module board-core/chat
 */
import {
  BoardEditError,
  type EditActor,
  type TaskEdit,
  addDecision,
  createTask,
  editTask,
  findDecision,
  holdingDecisions,
  KNOWLEDGE_KIND,
  KNOWLEDGE_ENTRIES,
  keywordRefusal,
  knowledgeRefusal,
  moveKnowledgeUp,
  moveUpRefusal,
  moveUpTarget,
  noteFoundBy,
  moveTask,
  normalKeyword,
  promoteTask,
  repoNames,
  repoStates,
  setSessionTask,
  setSlot,
  setTaskLink,
  settleDecision,
  dropWorked,
  markWorked,
  stampTicks,
  stampProgress,
  syncDelegatedSteps,
} from "./edit.ts";
import type { BoardGit } from "./io.ts";
import { handoffBrief } from "./handoffBrief.ts";
import { hiddenBranchesOf, noteBranches, setBranchLink, softReleaseLine } from "./branch.ts";
import {
  PHASE_NAME_CHARS,
  PHASE_TEXT_CHARS,
  currentPhase,
  flowOf,
  phaseLine,
  phaseNamed,
} from "./phase.ts";
import {
  type Goal,
  type GoalDecision,
  type GoalGroup,
  goalDrift,
  goalLedger,
  goalOpen,
  listGoals,
  loadGoal,
  nextGoalTask,
  nextGroupTask,
  planGroups,
  saveGoal,
  scopeTasks,
} from "./goal.ts";
import {
  type Piece,
  agreesToShip,
  coordinatorLedger,
  lastCheckHere,
  piecesUnder,
  reposOf,
  shipProblems,
  shipSummary,
  waitingDecisions,
} from "./coordinate.ts";
import {
  nextStep,
  objectiveLine,
  planPhases,
  planProgress,
  setStepDone,
  tickStep,
} from "./plan.ts";
import {
  resumeHint,
  type T3OnDemandRule,
  t3AssistantRules,
  coordinatedTaskBrief,
  t3CoordinatorRules,
  t3GoalRules,
  t3GoalWorkerRules,
  t3OnDemandRule,
  t3Rules,
} from "./protocol.ts";
import {
  BoardStore,
  DECISION_TYPES,
  LEVEL_NAME,
  decisionType,
  findBoard,
  levelOf,
  mergeOf,
  readAll,
} from "./store.ts";
import {
  type ContextBlocks,
  contextBlocks,
  contextDelta,
  seenAfterOwnChange,
} from "./seenContext.ts";
import { BOARD_TOOL_NAMES } from "./tools.ts";
import { findOnBoard, namedTask, queryWords, type SearchHit, wholeWord } from "./search.ts";
import { type DoneCheck, doneEvidence, evidenceLine, verifyDone } from "./verify.ts";
import { checksForTask, liveOf } from "./view.ts";
import {
  base,
  clip,
  firstPara,
  isInside,
  norm,
  parent,
  safeFileName,
  sameRoot,
  slug,
  stamp,
} from "./text.ts";
import type {
  Board,
  CheckResult,
  Decision,
  ItemKind,
  Level,
  LinkType,
  MergeMode,
  PendingWrite,
  RepoState,
  Service,
  Session,
  SessionSource,
  Task,
} from "./types.ts";

/** What a board tool or command returns: text for the agent, plus an optional toast for the UI. */
export interface BoardReply {
  readonly text: string;
  readonly toast?: string | undefined;
  /** Extra context for the agent alongside the reply (commands only). */
  readonly context?: ReadonlyArray<string> | undefined;
}

export interface OpenChatInput {
  readonly sessionId: string;
  readonly cwd: string;
  /**
   * The project folder `cwd` belongs to, when it can sit outside it (a T3 worktree): the chat
   * goes on that folder's board when `cwd` itself is on none.
   */
  readonly projectRoot?: string | undefined;
  /** The host app's own id for the chat, when it can give the same chat a new engine id. */
  readonly hostSessionId?: string | undefined;
  readonly surface?: string | undefined;
  readonly source?: SessionSource | undefined;
  /** The thread this one came from, read once: a fork goes on with its task, a helper serves it. */
  readonly parent?: { readonly sessionId: string; readonly kind: "fork" | "helper" } | undefined;
}

/** What a thread is told ahead of its next turn, and the note that the provider took it. */
export interface TurnContext {
  readonly text: string;
  readonly sent: () => void;
}

/** What a thread was told last: its place on the board, the context by block, and the rules. */
interface Seen {
  readonly place: string;
  readonly blocks: ContextBlocks;
  readonly rules: string;
}

// VS Code's placeholder folder for untrusted workspaces, and similar: never reported.
const IGNORED = /\/globalStorage\/|\/untrusted-start(\/|$)/i;
/** How many recently active tasks an unlinked chat sees; the rest are a board_find away. */
const UNLINKED_TASKS = 8;
/** Who wrote a living handoff and when, in the header `writeLiving` gives it. */
const HANDOFF_WRITER = /^<!-- living handoff[^\n]*? · last by ([^\n]+?)(?: · [^\n]*)? -->/;
/** The living handoff's share of a T3 thread's resume summary. */
const RESUME_HANDOFF_CHARS = 4000;
/** Its share of a board_read, which a thread calls when that was not enough. */
const READ_HANDOFF_CHARS = 8000;
/** How many matches a search shows; the rest are a narrower query away. */
const SEARCH_HITS = 5;
/** How many changed files a task keeps as done evidence. */
const TASK_FILES = 200;
/** A task's documents kind for what its threads produced; listed with no word from the model. */
export const OUTPUT_KIND = "Output";
const TASK_OUTPUTS = 20;
/** Knowledge is stamped as shown at most this often. */
const KNOWLEDGE_STAMP_MS = 86_400_000;
/** Knowledge lines a linked thread starts with: its own item's in full, then its parents'. */
const KNOWN_LINES = KNOWLEDGE_ENTRIES + 5;

/** The Knowledge entries of a task and its parents, first the task's own, as a block of lines. */
function knowledgeLines(chain: ReadonlyArray<Task>): string[] {
  const known = chain.flatMap((owner, index) =>
    (owner.docs ?? [])
      .filter((d) => d.kind === KNOWLEDGE_KIND)
      .map((d) => {
        const from = index === 0 ? "" : `from ${LEVEL_NAME[levelOf(owner)]} "${owner.title}"`;
        return `- ${d.title}: ${d.note}${d.ref ? ` · where: ${d.ref}` : ""}${d.workspace ? ` (on ${d.workspace})` : ""}${d.checkedAt ? ` · checked ${stamp(d.checkedAt).slice(0, 10)}` : ""}${from ? ` · ${from}` : ""} (${d.id})`;
      }),
  );
  return known.length > 0
    ? [
        "Known here (facts earlier threads saved; check one before relying on it):",
        ...known.slice(0, KNOWN_LINES),
      ]
    : [];
}
/** Items whose instructions one thread carries; a Goal spanning more names the rest. */
const INSTRUCTED_ITEMS = 4;

/**
 * The person's standing instructions on the features and modules above the given tasks,
 * features first so the module's come last and read as the narrower word.
 */
function instructionsBlock(chains: ReadonlyArray<ReadonlyArray<Task>>): string {
  const seen = new Map<string, Task>();
  for (const chain of chains)
    for (const item of chain)
      if (item.instructions?.trim() && levelOf(item) <= 2) seen.set(item.id, item);
  if (seen.size === 0) return "";
  const items = [...seen.values()].toSorted((a, b) => levelOf(a) - levelOf(b));
  const shown = items.slice(0, INSTRUCTED_ITEMS);
  const name = (item: Task) =>
    levelOf(item) === 2 ? "Module" : item.kind === "backlog" ? "Backlog" : "Feature";
  return [
    "\n\n## Standing instructions from the person",
    "Code gates and the person's words this turn come first. Where these disagree, a module's instructions win over its feature's, and a feature's over the board's Project rules.",
    ...shown.map((item) => `### ${name(item)} "${item.title}"\n${item.instructions!.trim()}`),
    items.length > shown.length &&
      `Instructions on ${items.length - shown.length} more item(s) (${items
        .slice(shown.length)
        .map((item) => item.id)
        .join(", ")}): board_read the one you start on.`,
  ]
    .filter(Boolean)
    .join("\n");
}

const OUTPUT_FILE = /\.(?:mdx?|docx?|pdf|xlsx?|csv|pptx?|html?|txt|rtf|odt)$/i;
const ANSWER_LINK = /\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)]+)\)/g;
const ANSWER_LINKS = 3;
/** A message or question-card answer that opens with a yes. */
const PERSON_YES =
  /^\s*(yes|yep|yeah|y|ok|okay|sure|confirm(ed)?|approve(d)?|proceed|go ahead|do it|please do|(create|save|keep|move|add) it)\b/i;
/** Refused writes remembered at once, each waiting for its own yes. */
const PENDING_WRITES = 5;
const isShipment = ({ key }: Pick<PendingWrite, "key">) => key.startsWith("board_coordinate:");
/** How a refused write tells the agent to get the person's yes, so its retry can succeed. */
const askFirst = (tool: string) =>
  `The person's own yes is needed: a chat reply or a question-card answer that opens with yes, ok, proceed or "save it" given after this refusal (an earlier yes does not count). Then call ${tool} again with exactly the same arguments.`;

const reply = (text: string, toast?: string): BoardReply => (toast ? { text, toast } : { text });
const str = (v: unknown, fallback = ""): string =>
  v === undefined || v === null ? fallback : String(v);

export const repoLine = (r: RepoState): string =>
  `${r.name} · ${r.branch} @ ${r.head} · ${!r.upstream ? "not pushed (no upstream)" : r.ahead ? `${r.ahead} commit(s) not pushed` : "pushed"}${r.behind ? `, ${r.behind} behind` : ""} · ${r.dirty ? `${r.dirty} uncommitted` : "clean"}${r.target ? ` · ${r.aheadOfTarget === null || r.aheadOfTarget === undefined ? `no branch ${r.target} here` : r.aheadOfTarget ? `${r.aheadOfTarget} commit(s) not in ${r.target}` : `merged into ${r.target}`}` : ""}`;

/** The build a task's work is in, and for a bug the build it was found in; "" when neither is known. */
export const buildLine = (board: Board | null, t: Task): string => {
  const slots = (board?.slots ?? []).filter((slot) => t.inSlots?.includes(slot.id));
  return [
    t.foundIn && `Found in build ${t.foundIn}.`,
    t.landedIn &&
      `Landed in build ${t.landedIn}${slots.length ? `; in the build of ${slots.map((slot) => `"${slot.name}"`).join(", ")}` : ""}.`,
  ]
    .filter(Boolean)
    .join(" ");
};

/** Each slot and the build in it, one per line. */
export const slotLines = (board: Board | null): string[] =>
  (board?.slots ?? []).map(
    (slot) =>
      `- ${slot.name}: ${slot.version ? `${slot.version}${slot.ref ? ` @ ${slot.ref}${slot.repo ? ` (${slot.repo})` : ""}` : ""}, set ${stamp(slot.at)}${slot.note ? ` – ${slot.note}` : ""}` : "empty"}`,
  );

/** How a task's finished work reaches its target branch, as its thread is told. */
export const mergeLine = (board: Board | null, chain: ReadonlyArray<Task>): string => {
  const merge = mergeOf(board, chain);
  if (!merge) return "";
  const request = chain.find((t) => t.mergeRequest && levelOf(t) !== 3)?.mergeRequest;
  return `Merging: finished work ${merge.mode === "request" ? `reaches ${merge.target} through a merge request, never merged straight in` : `is merged directly into ${merge.target}`} (${merge.from ? `set on "${merge.from.title}"` : "the board's mode"}). This says how, not when: push, open the request or merge only when the person asks in that turn.${request ? ` Open merge request: ${request}` : ""}`;
};

interface Checkout {
  readonly cwd: string;
  readonly repo: { readonly repo: string; readonly name: string } | null;
}

/** The task's files under the repos named: other checkouts of a repo hold them under other paths. */
const filesAsIn = (
  t: Task,
  repos: ReadonlyArray<{ readonly repo: string; readonly name: string }>,
  worked: ReadonlyArray<Checkout>,
): string[] => [
  ...new Set(
    (t.files ?? []).map((file) => {
      if (repos.some(({ repo }) => isInside(file, repo))) return file;
      const from = worked.find(({ repo }) => repo && isInside(file, repo.repo))?.repo;
      const to = from && repos.find(({ name }) => name === from.name);
      return from && to ? `${to.repo}${file.slice(from.repo.length)}` : file;
    }),
  ),
];

interface PendingCheckpoint {
  readonly boardId: string;
  readonly taskId: string;
  readonly step: string | null;
  readonly living: boolean;
}

const checkpointMarker = (ref: string | undefined, runId: string | undefined): string =>
  ref ? ` · checkpoint ${ref}` : runId ? ` · awaiting checkpoint ${encodeURIComponent(runId)}` : "";

// What a finished task's check found, by board, task and the asking chat's folder.
const doneChecks = new Map<
  string,
  { readonly at: number; readonly evidenceAt: number | undefined; readonly check: DoneCheck }
>();

// What a coordinator found in the checkouts of its tasks' threads, by folder.
const leftStates = new Map<string, { readonly at: number; readonly state: RepoState | null }>();

export class BoardChat {
  readonly store: BoardStore;
  readonly git: BoardGit;

  board: Board | null = null;
  sess: Session | null = null;
  ignored = false;
  /** The context section the agent gets; "" when there is nothing to say. */
  context = "";
  /** T3 threads: the rules that don't change with the task's state, sent apart from `context`. */
  rules = "";
  /** T3 threads: what the agent has been told; null when it has nothing, or lost it. */
  private seen: Seen | null = null;
  /** The provider compacted the history: a long turn needs the board again before the next one. */
  private compacted = false;
  /** One line naming the task an unlinked thread's first prompt plainly mentions. */
  private related = "";
  /** The way to save another name for an item is explained at a thread's first missed search. */
  private aliasTold = false;
  private knowledgeTold = false;
  private readonly told = new Set<T3OnDemandRule>();
  /** A chat is written only once the person has spoken in it (or it was linked or set up). */
  reported = false;
  lastActionSetThisTurn = false;
  private readonly warnedServices = new Set<string>();
  /** Said once in the next tool reply after the chat was put on a task by its own work. */
  private adoptedNote = "";
  private claimOnLink = true;
  private projectRoot: string | undefined;

  constructor(store: BoardStore, git: BoardGit) {
    this.store = store;
    this.git = git;
  }

  private now(): number {
    return this.store.clock.now();
  }
  private get boardId(): string {
    return this.board?.id ?? "";
  }
  private loadTask(id: string) {
    return this.board ? this.store.loadTask(this.board.id, id) : Promise.resolve(null);
  }

  private async lookupTask(id: string): Promise<Task | null> {
    const safeId = safeFileName(id);
    const exact =
      id === safeId && safeId && safeId !== "." && safeId !== ".." ? await this.loadTask(id) : null;
    return exact ?? this.loadTask(slug(id));
  }
  private saveTask(t: Task) {
    return this.store.saveTask(this.boardId, t);
  }
  /** Stamps the steps ticked on `t` and lists this chat on it when it ticked one; the caller saves. */
  private worked(t: Task, before: string, after: string) {
    stampTicks(t, before, after, this.now());
    if (this.sess && !this.sess.assistant) markWorked(t, this.sess, before, after, this.now());
  }
  /** The tasks this chat ticked a step on and is not linked to, the latest tick first. */
  async workedOn(): Promise<Task[]> {
    const s = this.sess;
    if (!s || !this.board) return [];
    const at = (t: Task) => t.sessions.find((r) => r.sessionId === s.sessionId)?.ticked?.at ?? 0;
    return (await this.listTasks())
      .filter((t) => t.id !== s.taskId && at(t) > 0)
      .toSorted((a, b) => at(b) - at(a));
  }
  /** The person took the chat off a task it only worked on. */
  async dropWorked(taskId: string): Promise<void> {
    if (this.sess && this.board) await dropWorked(this.store, this.board.id, taskId, this.sess);
  }
  private listTasks() {
    return this.board ? this.store.listTasks(this.board.id) : Promise.resolve([] as Task[]);
  }
  private readPlan(id: string) {
    return this.store.readText(this.store.planPath(this.boardId, id));
  }
  private livingPath(id: string) {
    return this.store.livingPath(this.boardId, id);
  }
  private masterPath(id: string) {
    return this.store.masterPath(this.boardId, id);
  }
  private svcName(id: string): string {
    return this.board?.services?.find((x) => x.id === id)?.name ?? id;
  }
  private currentBoard(): Board | null {
    return this.board;
  }
  get boardModeOn(): boolean {
    return !!this.board?.boardMode && !!this.sess?.taskId && !this.sess.boardModeOff;
  }
  async save(patch: Partial<Session>): Promise<void> {
    if (!this.sess || this.ignored) return;
    if (
      this.reported &&
      this.board &&
      patch.taskId === undefined &&
      patch.linkDeclined === undefined
    ) {
      const saved = await this.store.readSession(this.board.id, this.sess.sessionId);
      if (saved)
        this.sess = { ...this.sess, taskId: saved.taskId, linkDeclined: saved.linkDeclined };
    }
    this.sess = { ...this.sess, ...patch, updatedAt: this.now(), heartbeatAt: this.now() };
    if (this.reported) await this.store.writeSession(this.board?.id ?? null, this.sess);
  }

  /** Places the chat on its board (or leaves it unassigned). */
  async resolve(): Promise<void> {
    if (!this.sess) return;
    const reg = await this.store.loadRegistry();
    const hit =
      findBoard(reg, this.sess.cwd) ??
      (this.projectRoot === undefined ? null : findBoard(reg, this.projectRoot));
    const wasUnassigned = !this.board;
    const oldPath = this.store.sessionPath(this.board?.id ?? null, this.sess.sessionId);
    this.board = hit?.board ?? null;
    if (hit) {
      const rp = norm(hit.root.path);
      const sub = isInside(this.sess.cwd, rp)
        ? norm(this.sess.cwd).slice(rp.length).replace(/^\//, "")
        : "";
      this.sess = {
        ...this.sess,
        projectId: hit.board.id,
        workspace: rp,
        workspaceLabel: hit.root.label,
        subfolder: sub,
      };
      // Coming from unassigned: mark that record moved and carry its fields into the board.
      if (wasUnassigned) {
        const un = await this.store.readJson<Session | null>(oldPath, null);
        if (un && !un.movedTo) {
          await this.store.writeJson(oldPath, { ...un, movedTo: hit.board.id });
          this.sess = {
            ...this.sess,
            title: this.sess.title || un.title,
            lastPrompt: this.sess.lastPrompt || un.lastPrompt,
            lastAnswer: this.sess.lastAnswer || un.lastAnswer,
          };
          this.reported = true;
        }
      }
    } else {
      const sug = await this.suggestRoot(this.sess.cwd);
      this.sess = {
        ...this.sess,
        projectId: null,
        workspace: this.sess.cwd,
        workspaceLabel: base(this.sess.cwd),
        subfolder: "",
        suggestedRoot: sug.root,
        suggestedName: sug.name,
      };
    }
  }

  /** Nearest folder at or above the chat's folder holding a *.code-workspace file, else its repo. */
  private async suggestRoot(cwd: string): Promise<{ root: string; name: string }> {
    for (let d = cwd; d; d = parent(d)) {
      try {
        const ws = (await this.store.io.list(d)).find(
          (f) => f.kind === "file" && /\.code-workspace$/i.test(f.name),
        );
        if (ws) {
          const n = ws.name
            .replace(/\.code-workspace$/i, "")
            .replace(/[-_ .]*(copy|\d+)$/i, "")
            .trim();
          return { root: d, name: n.length <= 5 ? n.toUpperCase() : n };
        }
      } catch {}
    }
    const top = await this.git.root(cwd).catch(() => null);
    const r = top ? norm(top) : cwd;
    return { root: r, name: base(r).replace(/[-_ .]*(copy|\d+)$/i, "") || base(r) };
  }

  /** Session start: load or create the chat's record and build its context. */
  async open(input: OpenChatInput): Promise<void> {
    const where = norm(input.cwd);
    this.projectRoot = input.projectRoot;
    this.ignored = IGNORED.test(where + "/");
    if (this.ignored) return;
    const { sessionId, hostSessionId } = input;
    this.board = null;
    this.sess = {
      sessionId,
      projectId: null,
      taskId: null,
      linkDeclined: false,
      cwd: where,
      workspace: where,
      workspaceLabel: base(where),
      subfolder: "",
      branch: await this.git.branch(where).catch(() => ""),
      status: "idle",
      title: "",
      lastPrompt: "",
      lastAnswer: "",
      turnStartedAt: 0,
      updatedAt: this.now(),
      heartbeatAt: this.now(),
      hostSessionId,
      surface: input.surface,
      source: input.source,
    };
    await this.resolve();
    // resolve() sets the board; read it fresh, not through the `null` assigned above.
    const board = this.currentBoard();
    let prev = await this.store.readSession(board?.id ?? null, sessionId);
    this.reported = prev !== null && !prev.movedTo;
    // The host can give the same chat a new engine id (after /clear, a restart): carry the
    // earlier record's task link over and mark that record as replaced by this one.
    if (board && hostSessionId) {
      const boardId = board.id;
      const older = (await this.store.listSessions(boardId))
        .filter(
          (o) => o.sessionId !== sessionId && o.hostSessionId === hostSessionId && !o.supersededBy,
        )
        .toSorted((a, b) => b.updatedAt - a.updatedAt);
      for (const o of older) {
        prev = prev ?? o;
        await this.store.writeSession(boardId, { ...o, status: "ended", supersededBy: sessionId });
        if (!o.taskId) continue;
        const t = await this.store.loadTask(boardId, o.taskId);
        if (!t) continue;
        t.sessions = t.sessions.filter(
          (x) => x.sessionId !== o.sessionId && x.sessionId !== sessionId,
        );
        t.sessions.push({
          sessionId,
          linkedAt: this.now(),
          workspaceLabel: this.sess.workspaceLabel,
        });
        if (t.lastAction?.sessionId === o.sessionId) t.lastAction.sessionId = sessionId;
        await this.store.saveTask(boardId, t);
      }
      if (older.length) this.reported = true;
    }
    if (prev)
      this.sess = {
        ...this.sess,
        taskId: prev.taskId ?? null,
        linkDeclined: prev.linkDeclined ?? false,
        title: prev.title ?? "",
        lastPrompt: prev.lastPrompt ?? "",
        lastAnswer: prev.lastAnswer ?? "",
        boardModeOff: prev.boardModeOff,
        pickupNote: prev.pickupNote,
        // What the thread is on the board outlives the server process that opened it.
        goalId: prev.goalId,
        goalGroup: prev.goalGroup,
        assistant: prev.assistant,
        pendingWrites: prev.pendingWrites,
        autoLinked: prev.autoLinked,
        turnStartedAt: prev.turnStartedAt ?? 0,
        helps: prev.helps,
      };
    await this.save({});
    if (!prev && input.parent) await this.inherit(input.parent);
    await this.rebuildContext();
  }

  /**
   * Carries the task of the thread this one came from. A fork holds that thread's history, which
   * says it is on the task, so it is; a helper (a delegated child, a side chat, a workflow step)
   * serves the task without taking it.
   */
  private async inherit(parent: NonNullable<OpenChatInput["parent"]>): Promise<void> {
    const s = this.sess;
    if (!s || !this.board) return;
    const from = await this.store.readSession(this.boardId, parent.sessionId);
    // A child of a helper serves the same task.
    const taskId = from?.taskId ?? from?.helps?.taskId;
    // A Goal's executor hands out groups, each named in its brief, not the task in its own hands.
    if (!from || !taskId || from.goalId || from.assistant) return;
    const t = await this.loadTask(taskId);
    if (!t || t.status === "done") return;
    if (parent.kind === "helper" || !from.taskId) {
      await this.save({ helps: { sessionId: from.sessionId, taskId } });
      return;
    }
    this.claimOnLink = false;
    await this.linkTask({ taskId }).finally(() => (this.claimOnLink = true));
  }

  /** The task a helper serves, while it is on none of its own. */
  private async helpedTask(): Promise<Task | null> {
    const s = this.sess;
    return s?.helps && !s.taskId && this.board ? this.loadTask(s.helps.taskId) : null;
  }

  /**
   * A turn started. Host notices (`<task-notification>` …) and prompts `fromPerson` is false for
   * (wakes, agents' messages) are not the person's words and never count as their yes.
   */
  async turnStart(text: string, fromPerson = true): Promise<void> {
    if (!this.sess || this.ignored) return;
    this.lastActionSetThisTurn = false;
    const t = text.trim();
    this.sess.branch = await this.git.branch(this.sess.cwd).catch(() => this.sess?.branch ?? "");
    if (!this.board) await this.resolve().catch(() => {}); // a board may have been created meanwhile
    const isNotice = /^<[a-z][\w-]*[\s>]/i.test(t);
    if (!isNotice && t) this.reported = true;
    // Only the first prompt is matched, and only against whole titles and aliases.
    if (this.board && !this.sess.taskId && !isNotice && t && !this.sess.lastPrompt) {
      const named = namedTask(await this.listTasks(), t);
      if (named) this.related = `Possibly related: ${named.id} "${named.title}".`;
    }
    const title = this.sess.title;
    const at = this.now();
    const person = fromPerson && !isNotice && t;
    await this.save(
      isNotice
        ? { status: "working", turnStartedAt: at, title: /^</.test(title) ? "" : title }
        : {
            status: "working",
            turnStartedAt: at,
            ...(person ? { pendingWrites: this.writesAfter(t) } : {}),
            lastPrompt: clip(t, 500),
            title: (!/^</.test(title) && title) || clip(t.split("\n")[0] ?? "", 90),
          },
    ).catch(() => {});
    await this.rebuildContext().catch(() => {});
  }

  /**
   * A turn finished: the answer's first paragraph is the last action unless a tool set one.
   * `busy`: the chat is not done (a newer turn runs, or background work it waits on).
   */
  async turnComplete(answer: string, busy = false): Promise<void> {
    if (!this.sess || this.ignored) return;
    const summary = clip(firstPara(answer), 300);
    await this.save({ status: busy ? "working" : "idle", lastAnswer: clip(answer, 800) }).catch(
      () => {},
    );
    if (!this.board || !this.sess.taskId) return;
    // A document the answer links to (an artifact, a shared doc) is something the task produced.
    const links = [...answer.matchAll(ANSWER_LINK)]
      .slice(0, ANSWER_LINKS)
      .map((match) => ({ ref: match[2] ?? "", title: match[1] ?? "" }));
    const setsAction = !this.lastActionSetThisTurn && !!summary;
    if (!setsAction && links.length === 0) return;
    const t = await this.loadTask(this.sess.taskId);
    if (!t) return;
    // A task finished before this turn keeps the last action it ended with: it is also its done note.
    const sets = setsAction && !(t.status === "done" && (t.doneAt ?? 0) < this.sess.turnStartedAt);
    const listed = t.status !== "done" && this.addOutputs(t, links);
    if (!sets && !listed) return;
    if (sets)
      t.lastAction = {
        text: summary,
        sessionId: this.sess.sessionId,
        workspaceLabel: this.sess.workspaceLabel,
        at: this.now(),
      };
    await this.saveTask(t).catch(() => {});
  }

  /** Lists what a thread produced among the task's documents; true when anything was new. */
  private addOutputs(t: Task, found: ReadonlyArray<{ ref: string; title: string }>): boolean {
    const known = new Set([...(t.docs ?? []).map((doc) => doc.ref), ...(t.outputsDropped ?? [])]);
    const fresh = found.filter((output) => output.ref && !known.has(output.ref));
    if (fresh.length === 0) return false;
    const docs = [
      ...(t.docs ?? []),
      ...fresh.map((output, i) => ({
        id: `${this.newId("doc-")}${i}`,
        kind: OUTPUT_KIND,
        title: output.title.trim() || base(output.ref),
        ref: output.ref,
        note: "",
        at: this.now(),
        by: this.sess?.sessionId,
      })),
    ];
    // The oldest listed outputs make room; documents a person or a tool mapped always stay.
    const extra = docs.filter((doc) => doc.kind === OUTPUT_KIND).length - TASK_OUTPUTS;
    let dropped = 0;
    t.docs = docs.filter((doc) => doc.kind !== OUTPUT_KIND || dropped++ >= extra);
    return true;
  }

  /** What the host sees the chat doing now, when that differs from the last turn event. */
  async setLive(busy: boolean): Promise<void> {
    const s = this.sess;
    if (!s || this.ignored || s.status === "ended") return;
    if (busy === (s.status === "working")) return;
    await this.save(
      busy
        ? { status: "working", turnStartedAt: s.turnStartedAt || this.now() }
        : { status: "idle" },
    ).catch(() => {});
  }

  /** A chat on no task, free to be put on one: "stay unlinked" is the person's and wins. */
  private get free(): boolean {
    const s = this.sess;
    return !!s && !this.ignored && !s.taskId && !s.linkDeclined && !s.assistant && !s.goalId;
  }

  /**
   * Puts a chat on no task onto the item it just created or records work on by id, so the item
   * leads back to the conversation behind it and the board shows who is on it.
   */
  private async adopt(taskId: string, why: "created it" | "recorded work on it"): Promise<void> {
    const s = this.sess;
    const made = why === "created it";
    if (!s || !this.board || !(this.free || (made && s.autoLinked))) return;
    const saved = await this.store.readSession(this.board.id, s.sessionId);
    if (saved?.linkDeclined || (saved?.taskId ?? null) !== s.taskId) return;
    const t = await this.lookupTask(taskId);
    if (!t || t.status === "done") return;
    // Creating an item is not working on it: the module is claimed when its work is taken up.
    this.claimOnLink = !made;
    await this.linkTask({ taskId: t.id }).finally(() => (this.claimOnLink = true));
    if (this.sess?.taskId !== t.id) return;
    if (made) await this.save({ autoLinked: true });
    const chat = "thread";
    this.adoptedNote = `Board: this ${chat} is now linked to ${t.id} "${t.title}", because it ${why}. Its plan and rules come with the next turn (board_read has them now). If the person wants it kept off the item, call board_link with decline: true.`;
  }

  async end(resumeId?: string): Promise<void> {
    await this.save({ status: "ended", resumeId }).catch(() => {});
  }

  async recordCheck(check: CheckResult): Promise<void> {
    const taskId = this.sess?.taskId ?? this.sess?.helps?.taskId;
    if (!taskId || !this.board) return;
    const task = await this.loadTask(taskId);
    if (!task || task.checks?.some((previous) => previous.id === check.id)) return;
    task.checks = [{ ...check, by: this.sess?.sessionId }, ...(task.checks ?? [])].slice(0, 20);
    await this.saveTask(task);
  }

  /** Heartbeat: hosts that can't see a chat's liveness call this every ~30 seconds. */
  async heartbeat(): Promise<void> {
    if (this.sess && this.sess.status !== "ended") await this.save({});
  }
  /** The service whose folder pattern the path contains (the longest pattern wins). */
  serviceOfPath(file: string): Service | null {
    const f = "/" + norm(file).toLowerCase() + "/";
    let best: Service | null = null;
    let bestLen = 0;
    for (const svc of this.board?.services ?? [])
      for (const m of svc.match) {
        const pat = "/" + m.toLowerCase().replace(/^\/+|\/+$/g, "") + "/";
        if (f.includes(pat) && pat.length > bestLen) {
          best = svc;
          bestLen = pat.length;
        }
      }
    return best;
  }

  /**
   * A file the agent changed: tag the linked task with its service. Returns a note for the agent
   * the first time the work reaches a service outside the task's services so far.
   */
  /** Records the files a turn changed on the linked task: the evidence a later "done" rests on. */
  async filesChanged(files: ReadonlyArray<string>): Promise<void> {
    // What a helper changes is work on the task it serves: that task's done evidence rests on it.
    const taskId = this.sess?.taskId ?? this.sess?.helps?.taskId;
    if (!this.board || !this.sess || !taskId || this.ignored || files.length === 0) return;
    // Work has begun on the item: what the chat creates from here is other work.
    if (this.sess.autoLinked) await this.save({ autoLinked: undefined });
    const t = await this.loadTask(taskId);
    // A turn's checkpoint lists its files after the task may be done; those are not its work.
    if (!t || t.status === "done") return;
    const s = this.sess;
    const copy = !isInside(s.cwd, s.workspace) ? s.cwd : s.workspace;
    const paths = files
      .map((file) => norm(/^([A-Za-z]:)?[/\\]/.test(file) ? file : `${copy}/${file}`))
      .filter((path) => !path.includes("/.local-run/"));
    if (paths.length === 0) return;
    const had = t.files ?? [];
    if (paths.every((path) => had.includes(path))) return;
    t.files = [...new Set([...paths, ...had])].slice(0, TASK_FILES);
    this.addOutputs(
      t,
      paths.filter((path) => OUTPUT_FILE.test(path)).map((ref) => ({ ref, title: base(ref) })),
    );
    await this.saveTask(t);
  }

  /**
   * Whether a finished task can be relied on from this workspace. Cached briefly for every chat in
   * the same folder, as it runs git: a thread's link and its first turn each ask.
   */
  async doneCheck(
    t: Task,
    known?: ReadonlyArray<{ readonly repo: string; readonly name: string }>,
  ): Promise<DoneCheck> {
    const key = `${this.boardId}/${t.id}@${this.sess?.cwd ?? ""}`;
    const cached = doneChecks.get(key);
    if (cached && cached.evidenceAt === t.doneEvidence?.at && this.now() - cached.at < 60_000)
      return cached.check;
    // Most finished tasks are settled from their record alone; only a git check needs the repos.
    let repos: Promise<ReadonlyArray<{ readonly repo: string; readonly name: string }>> | undefined;
    const check = await verifyDone(
      this.git,
      t,
      async (name, recorded) =>
        (known ?? (await (repos ??= this.repoNamesHere(t)))).find((r) => r.name === name)?.repo ??
        recorded,
    );
    if (doneChecks.size > 500) doneChecks.clear();
    doneChecks.set(key, { at: this.now(), evidenceAt: t.doneEvidence?.at, check });
    return check;
  }
  forgetDoneCheck(t: Task): void {
    doneChecks.delete(`${this.boardId}/${t.id}@${this.sess?.cwd ?? ""}`);
  }

  async fileChanged(file: string): Promise<string | null> {
    if (!this.board || !this.sess?.taskId || this.ignored) return null;
    const svc = this.serviceOfPath(file);
    if (!svc) return null;
    const t = await this.loadTask(this.sess.taskId);
    if (!t) return null;
    const had = t.services ?? [];
    if (had.includes(svc.id)) return null;
    t.services = [...had, svc.id];
    await this.saveTask(t);
    await this.rebuildContext();
    if (!had.length || this.warnedServices.has(svc.id)) return null;
    this.warnedServices.add(svc.id);
    const thread = "thread";
    return `Board: this edit is in ${svc.name}, outside this task's services so far (${had.map((x) => this.svcName(x)).join(", ")}). If it is a bug or extra work beyond this task's scope, stop and follow the out-of-scope protocol (ask: new task in another ${thread} / fix here with recorded scope / task for later). If it is genuinely part of this task, carry on; the task is now tagged ${svc.name}.`;
  }
  /** Ownership lives on modules and master tasks; a task belongs to its module's owner. */
  private async ownerNodeOf(t: Task): Promise<Task> {
    if (levelOf(t) === 3 && t.parentId) return (await this.loadTask(t.parentId)) ?? t;
    return t;
  }
  async ownerHolder(t: Task): Promise<Task | null> {
    let cur: Task | null = await this.ownerNodeOf(t);
    for (let i = 0; i < 3 && cur; i++) {
      if (cur.owner) return cur;
      cur = cur.parentId ? await this.loadTask(cur.parentId) : null;
    }
    return null;
  }
  private ownerHistory(
    t: Task,
    type: string,
    extra: { from?: string | undefined; to?: string | undefined },
  ) {
    t.ownerHistory = [
      ...(t.ownerHistory ?? []),
      { type, at: this.now(), by: this.sess?.sessionId, ...extra },
    ].slice(-30);
  }
  /** A one-time override counts for the chat that received it (and the task it was given on). */
  private hasOverride(t: Task): boolean {
    return (t.overrides ?? []).some((o) => o.session === this.sess?.sessionId);
  }

  /** The service folders of a task's module tree, in this chat's copy of the workspace. */
  private async foldersOf(t: Task): Promise<Array<{ dir: string; service: string }>> {
    const node = await this.ownerNodeOf(t);
    const all = await this.listTasks();
    const desc = (id: string): Task[] =>
      all.filter((x) => x.parentId === id).flatMap((k) => [k, ...desc(k.id)]);
    const tree = [node, ...desc(node.id)];
    const ids = new Set(
      tree.flatMap((x) => [...(x.services ?? []), ...(x.mainService ? [x.mainService] : [])]),
    );
    // A worktree outside the board's root holds its own copy of each service folder.
    const s = this.sess;
    const copy = s && !isInside(s.cwd, s.workspace) ? s.cwd : s?.workspace;
    return (this.board?.services ?? [])
      .filter((svc) => ids.has(svc.id))
      .flatMap((svc) => svc.match.map((m) => ({ dir: `${copy}/${m}`, service: svc.id })));
  }

  /** The repos a task's module works in here: its tree's service folders, else the chat's repo. */
  private async reposHere(t: Task): Promise<RepoState[]> {
    const found = await repoStates(this.store.io, this.git, await this.foldersOf(t));
    if (found.length > 0 || !this.sess) return found;
    const st = await this.git.state(this.sess.cwd);
    return st ? [st] : [];
  }

  /** As reposHere, naming each repo only. */
  private async repoNamesHere(
    t: Task,
  ): Promise<ReadonlyArray<{ readonly repo: string; readonly name: string }>> {
    const found = await repoNames(this.store.io, this.git, await this.foldersOf(t));
    if (found.length > 0 || !this.sess) return found;
    const own = await (this.git.repo ?? this.git.state)(this.sess.cwd).catch(() => null);
    return own ? [own] : [];
  }

  /** As reposHere, with how far each is ahead of the branch finished work merges into. */
  async reposFor(t: Task): Promise<RepoState[]> {
    const seen = await this.reposHere(t);
    const merge = mergeOf(this.board, [t, ...(await this.store.ancestorsOf(this.boardId, t))]);
    const aheadOf = this.git.aheadOf;
    if (!merge || !aheadOf) return seen;
    return Promise.all(
      seen.map(async (st) => ({
        ...st,
        target: merge.target,
        aheadOfTarget: await aheadOf(st.repo, merge.target).catch(() => null),
      })),
    );
  }
  /** The item's phase line; reads the board only when a phase is in force. */
  async phaseLineOf(t: Task, anc: ReadonlyArray<Task>): Promise<string> {
    const parent = anc[0] ?? null;
    if (flowOf(t) !== "phases" && !(parent && flowOf(parent) === "phases" && t.phaseId)) return "";
    return phaseLine(t, parent, flowOf(t) === "phases" ? await this.listTasks() : []);
  }

  async describeTask(t: Task, full: boolean): Promise<string> {
    const plan = await this.readPlan(t.id);
    const next = nextStep(plan);
    const living = await this.store.readText(this.livingPath(t.id));
    const ho = living ? null : await this.store.latestHandoff(this.boardId, t.id);
    const open = t.items.filter((i) => !i.done);
    const anc = await this.store.ancestorsOf(this.boardId, t);
    const kids = await this.store.childrenOf(this.boardId, t.id);
    const lv = levelOf(t);
    const crumb = [...anc]
      .reverse()
      .map((a) => a.title)
      .concat(t.title)
      .join(" › ");
    const lines = [
      `Task "${t.title}" (Level ${lv} ${LEVEL_NAME[lv]}, id: ${t.id}, status: ${t.status}) on the ${this.board?.name ?? "?"} board.`,
      anc.length ? `Path: ${crumb}` : "",
      await this.phaseLineOf(t, anc),
      t.description
        ? `Purpose: ${t.description}`
        : "Purpose: (not written yet — ask or infer, then save it with board_update.description)",
      next
        ? `Next step: ${next.id} – ${next.text}`
        : plan
          ? "Every plan step is ticked."
          : "No plan saved yet.",
      t.lastAction ? `Last action (${t.lastAction.workspaceLabel}): ${t.lastAction.text}` : "",
      `Living handoff: ${this.livingPath(t.id)}${living ? "" : " (not written yet)"}`,
    ];
    if (open.length)
      lines.push("Open items:", ...open.map((i) => `- [${i.kind}] ${i.text} (id ${i.id})`));
    // Binding decisions first: a long list of open questions must never push a verdict out.
    const decs: string[] = [];
    for (const d of t.decisions ?? [])
      if (d.status === "decided")
        decs.push(`- ${d.id} [L${d.level}, decided] ${d.title} → ${clip(d.verdict, 140)}`);
    for (const a of anc)
      for (const d of a.decisions ?? [])
        if (d.status === "decided")
          decs.push(
            `- ${d.id} [L${d.level} on "${a.title}", decided] ${d.title} → ${clip(d.verdict, 140)}`,
          );
    for (const d of t.decisions ?? [])
      if (d.status === "open")
        decs.push(
          `- ${d.id} [L${d.level}, open${decisionType(d) === "blocker" ? " blocker" : ""}] ${d.title}${d.raisedFrom ? ` (raised in ${d.raisedFrom.title})` : ""}`,
        );
    for (const a of anc)
      for (const d of a.decisions ?? [])
        if (d.status === "open")
          decs.push(
            `- ${d.id} [L${d.level} on "${a.title}", open${decisionType(d) === "blocker" ? " blocker" : ""}] ${d.title}${d.raisedFrom?.id === t.id ? " (raised here)" : ""}`,
          );
    if (decs.length)
      lines.push(
        "Decisions bearing on this task (decided ones are binding; open ones are not settled):",
        ...decs.slice(0, 20),
      );
    const instructions = instructionsBlock([[t, ...anc]]).trim();
    if (instructions) lines.push(instructions);
    if (lv === 1)
      lines.push(
        `Kind: ${t.kind === "backlog" ? "service backlog (a service's own bugs and gaps)" : "feature"}${t.mainService ? ` · main service: ${this.svcName(t.mainService)}` : ""}`,
      );
    if (t.services?.length)
      lines.push(`Services touched: ${t.services.map((x) => this.svcName(x)).join(", ")}`);
    const holder = await this.ownerHolder(t);
    if (holder?.owner) {
      const o = holder.owner;
      const here = sameRoot(o.root, this.sess?.workspace);
      const who = "thread";
      lines.push(
        `Ownership: "${holder.title}" is ${o.state === "soft" ? "soft-released by" : "owned by"} workspace ${o.label}${here ? " (this one)" : ""}.${!here && o.state === "owned" ? (this.hasOverride(t) ? ` This ${who} works here by a one-time override the person gave — coordinate branches with that copy.` : ` This ${who} must not change it unless the person agrees to an override.`) : ""}${here && o.state === "soft" ? " Reclaim it (board_release reclaim) before continuing here, or let another workspace take over." : ""}`,
      );
    }
    const merging = this.shippingLine([t, ...anc]);
    if (merging) lines.push(merging);
    const build = buildLine(this.board, t);
    if (build) lines.push(build);
    const slots = slotLines(this.board);
    if (slots.length) lines.push("Build slots (which build is where):", ...slots);
    if (t.repoState?.length)
      lines.push(
        "Repo state at the last checkpoint:",
        ...t.repoState.map((r) => `- ${repoLine(r)}`),
      );
    if (t.bug) lines.push("This task fixes a bug found after the original work was done.");
    const linkLines: string[] = [];
    for (const l of t.links ?? []) {
      const o = await this.loadTask(l.to);
      if (!o) {
        linkLines.push(`- ${l.type} ${l.to} (missing/archived)`);
        continue;
      }
      const nx = nextStep(await this.readPlan(o.id));
      if (l.type === "blocked_by")
        linkLines.push(
          o.status === "done"
            ? `- Blocker resolved: "${o.title}" (${o.id}) is done.`
            : `- BLOCKED BY "${o.title}" (${o.id}, ${o.status}${nx ? `, next: ${nx.id} – ${nx.text}` : ""}). Don't start work that depends on it.`,
        );
      else if (l.type === "fixes")
        linkLines.push(
          `- Fixes "${o.title}" (${o.id}, ${o.status}) — its living handoff: ${this.livingPath(o.id)}`,
        );
      else
        linkLines.push(
          `- ${l.type === "found_during" ? "Found during" : "Related to"} "${o.title}" (${o.id}, ${o.status})${l.note ? ` — ${clip(l.note, 80)}` : ""}`,
        );
    }
    for (const o of await this.listTasks())
      for (const l of o.links ?? [])
        if (l.to === t.id) {
          if (l.type === "fixes") {
            if (o.status !== "done")
              linkLines.push(`- Open fix: "${o.title}" (${o.id}) fixes a bug in this work.`);
            continue;
          }
          linkLines.push(
            l.type === "blocked_by"
              ? `- Blocks "${o.title}" (${o.id}, ${o.status}) — finishing this unblocks it.`
              : l.type === "found_during"
                ? `- Led to "${o.title}" (${o.id}, ${o.status}), found during this work.`
                : `- Related to "${o.title}" (${o.id}, ${o.status})`,
          );
        }
    if (linkLines.length) lines.push("Linked tasks:", ...linkLines.slice(0, 15));
    if (kids.length) {
      lines.push(`Subtasks (Level ${lv + 1}):`);
      for (const k of kids) {
        const nx = nextStep(await this.readPlan(k.id));
        lines.push(
          `- ${k.id}: ${k.title} [${k.status}]${nx ? ` next: ${nx.id} – ${nx.text}` : ""}`,
        );
      }
    }
    const master = lv === 1 ? t : anc[anc.length - 1];
    if (master) {
      const mp = await this.store.readText(this.masterPath(master.id));
      if (mp && master.id !== t.id)
        lines.push(
          `Master plan of "${master.title}": ${this.masterPath(master.id)} — ${clip(objectiveLine(mp), 160)} (read it when this task's scope is unclear)`,
        );
      else if (!mp && master.id === t.id)
        lines.push(
          `Master plan: not written yet (${this.masterPath(t.id)}). Planning threads write it first with board_master_plan, unless the person brings their own.`,
        );
    }
    // Knowledge comes first, with its facts and its own budget, so listed outputs never push it out.
    const docLines: string[] = [];
    const outputs: string[] = [];
    for (const owner of [t, ...anc])
      for (const d of owner.docs ?? []) {
        const from = owner === t ? "" : `from ${LEVEL_NAME[levelOf(owner)]} "${owner.title}"`;
        if (d.kind !== KNOWLEDGE_KIND)
          (d.kind === OUTPUT_KIND ? outputs : docLines).push(
            from
              ? `- [${d.kind}, ${from}] ${d.title}: ${d.ref}`
              : `- [${d.kind}] ${d.title}: ${d.ref}${d.note ? ` — ${clip(d.note, 100)}` : ""}`,
          );
      }
    lines.push(...knowledgeLines([t, ...anc]), ...(await this.moveUpLines(t)));
    const listed = [...docLines, ...outputs];
    if (listed.length)
      lines.push(
        "Docs and references (read one only when the current step needs it):",
        ...listed.slice(0, 25),
      );
    if (anc.length || t.origin?.length) {
      lines.push("Parent context (read a parent's handoff file only when the next step needs it):");
      for (const a of anc) {
        const aplan = nextStep(await this.readPlan(a.id));
        const ah = await this.store.readText(this.livingPath(a.id));
        lines.push(
          `- Level ${levelOf(a)} "${a.title}" (id ${a.id}): ${a.description || "no purpose written"}${aplan ? ` · next: ${aplan.id} – ${aplan.text}` : ""}${ah ? ` · handoff ${this.livingPath(a.id)} — ${clip(objectiveLine(ah), 160)}` : ""}`,
        );
      }
      for (const o of t.origin ?? [])
        lines.push(`- Former parent "${o.title}" (id ${o.id}) · handoff ${this.livingPath(o.id)}`);
    }
    if (full) {
      if (lv === 1) {
        const mp = await this.store.readText(this.masterPath(t.id));
        if (mp) lines.push("", "### Master plan (masterplan.md)", clip(mp, 6000));
      }
      if (plan) lines.push("", "### Plan (plan.md)", clip(plan, 7000));
      if (living)
        lines.push("", "### Living handoff (handoff.md)", handoffBrief(living, READ_HANDOFF_CHARS));
      else if (ho) lines.push("", `### Latest step note (${ho.step})`, handoffBrief(ho.text, 3500));
    }
    return lines.filter(Boolean).join("\n");
  }

  async unassignedHelp(): Promise<string> {
    const reg = await this.store.loadRegistry();
    const s = this.sess;
    const list = reg.boards.map(
      (b) =>
        `- ${b.name} (id ${b.id}; workspaces: ${b.roots.map((r) => `${r.label} = ${r.path}`).join(", ")})`,
    );
    const where = "thread's";
    return `This ${where} folder (${s?.cwd}) is not on any board yet.
Suggested root for it: ${s?.suggestedRoot} — suggested board name: ${s?.suggestedName}.
${list.length ? `Existing boards:\n${list.join("\n")}` : "There are no boards yet."}
Before creating any task, ask the person ONE question: create a new board (ask for its name, offering "${s?.suggestedName}" and root ${s?.suggestedRoot}), or add this workspace to one of the existing boards (if one looks like the same project, say so). Then call board_setup with their answer. Never create a board without asking.`;
  }

  private async buildContext(): Promise<void> {
    const s = this.sess;
    const b = this.board;
    if (!s || this.ignored) {
      this.context = "";
      return;
    }
    const chat = "thread";
    const chats = "threads";
    if (!b) {
      this.context = `## Claude Project Board\nThis thread's folder (${s.cwd}) is not on a board. Only if the person asks to track work: call board_find for the setup steps, and never create a board without asking.`;
      return;
    }
    const where = `workspace "${s.workspaceLabel}" (${s.workspace})${s.subfolder ? `, folder ${s.subfolder}` : ""}${s.branch ? `, branch ${s.branch}` : ""}`;
    const others = b.roots.filter((r) => r.label !== s.workspaceLabel).map((r) => r.label);
    const head = `## Claude Project Board\nThis ${chat} runs in ${where} of the ${b.name} board.${others.length > 0 ? ` Other ${chats} may work on the same board in its other workspace copies: ${others.join(", ")}.` : ""}`;
    const goal = await this.myGoal();
    if (goal) {
      const t = s.taskId ? await this.loadTask(s.taskId) : null;
      this.context = `${head}\nThis ${chat} is the executor of a Goal.\n\n${goalLedger(goal, await this.listTasks())}${t && t.status !== "done" ? `\n\nTask in hand:\n${await this.resumeSummary(t)}` : ""}`;
      return;
    }
    const work = await this.myWork();
    if (work) {
      const tasks = await this.listTasks();
      const byId = new Map(tasks.map((task) => [task.id, task]));
      const t = s.taskId ? byId.get(s.taskId) : undefined;
      const next = nextGroupTask(work.group, tasks);
      const settled = work.goal.decisions.filter((decision) => decision.settled);
      this.context = [
        `${head}\nThis ${chat} works group ${work.group.id} of Goal ${work.goal.id} ("${work.goal.title}") for its executor.`,
        `Group ${work.group.id}. ${work.group.title}:\n${work.group.taskIds.map((id) => `- [${byId.get(id)?.status === "done" ? "x" : " "}] ${id} "${byId.get(id)?.title ?? id}"`).join("\n")}`,
        settled.length > 0 &&
          `Decisions of the Goal to respect:\n${settled.map((d) => `- ${d.id} ${d.title} → ${d.settled}`).join("\n")}`,
        next
          ? `Next task: ${next.id} "${next.title}". Take it with board_goal {action: "task", taskId: "${next.id}"}.`
          : 'The group is finished: call board_goal {action: "report", note}.',
        t && t.status !== "done" && `Task in hand:\n${await this.resumeSummary(t)}`,
      ]
        .filter(Boolean)
        .join("\n\n");
      return;
    }
    if (s.taskId) {
      const t = await this.loadTask(s.taskId);
      if (t && this.coordinates(t)) {
        this.context = `${head}\nThis ${chat} coordinates the item below.\n\n${await this.ledgerOf(t)}\n\n${await this.resumeSummary(t)}`;
        return;
      }
      if (t) {
        const linked = `${head}\nThis ${chat} is linked to a task. Continue from the plan and the latest handoff below without asking the person to re-explain them.`;
        this.context = `${linked}\n\n${await this.resumeSummary(t)}`;
        return;
      }
    }
    if (s.assistant) {
      const open = (await this.listTasks()).filter((t) => t.status !== "done");
      const goals = (await listGoals(this.store, this.boardId)).filter((g) => g.status !== "done");
      this.context = `${head}\nThis ${chat} is the board's Assistant. The board has ${open.length} open item(s)${goals.length > 0 ? ` and ${goals.length} open Goal(s): ${goals.map((g) => `${g.id} (${g.status})`).join(", ")}` : ""}.`;
      return;
    }
    if (s.linkDeclined) {
      this.context = `${head}\nThis ${chat} is not linked to a board task (the person chose not to). Don't ask about linking again; board_link is there if they ask.`;
      return;
    }
    const helped = await this.helpedTask();
    if (helped && helped.status !== "done") {
      this.context = `${head}\n${await this.helperSummary(helped)}`;
      return;
    }
    // Finding a task shouldn't cost what working on one does: the most recent few, and search.
    const tasks = (await this.listTasks())
      .filter((t) => t.status !== "done")
      .toSorted((a, b) => b.updatedAt - a.updatedAt);
    const recent = await Promise.all(
      tasks.slice(0, UNLINKED_TASKS).map(async (t) => {
        const nx = nextStep(await this.readPlan(t.id));
        return `- ${t.id}: ${t.title}${nx ? ` (next: ${nx.id} – ${nx.text})` : ""}`;
      }),
    );
    const more =
      tasks.length > recent.length
        ? `\n…and ${tasks.length - recent.length} more: search them with board_find before creating one.`
        : "";
    this.context = `${head}
This ${chat} is not linked to a board task yet.${recent.length ? `\nRecently active tasks on the board:\n${recent.join("\n")}${more}` : " The board has no active tasks."}
Use the standard conversation workflow for questions, debugging and planning. Keep this ${chat} unlinked until the person asks you to take or work on a board task, or to create one. Do not prompt them to link just because the discussion involves multi-step work.
When the person asks to create board items, use board_create_task to create features, modules, tasks or bugs with the requested parent hierarchy. This ${chat} is linked to the last item it creates. When they ask you to take a task, call board_link with its taskId and continue from its plan and handoff.
When linked, the tool returns the task's plan and handoff: continue from them.${
      this.related
        ? `
${this.related}`
        : ""
    }`;
  }

  /** What a helper needs of the task it serves: what binds its part, not the task's own upkeep. */
  private async helperSummary(t: Task): Promise<string> {
    const anc = await this.store.ancestorsOf(this.boardId, t);
    const decided = [t, ...anc]
      .flatMap((x) => (x.decisions ?? []).filter((d) => d.status === "decided"))
      .slice(0, 10)
      .map((d) => `- ${d.title} → ${clip(d.verdict || "decided", 200)}`);
    return [
      `This thread was started by thread ${this.sess?.helps?.sessionId}, which works on the item below, to do a part of it. Do what your brief asks and answer in your reply: that thread keeps the item's plan, handoff and status. If your brief names a board task for you, take that one with board_link first.`,
      `Item: ${t.title} (id ${t.id}, ${LEVEL_NAME[levelOf(t)]})${t.description ? `: ${clip(t.description, 350)}` : ""}`,
      anc.length > 0 && `Under: ${anc.map((a) => a.title).join(" › ")}`,
      decided.length > 0 && `Binding decisions:\n${decided.join("\n")}`,
      knowledgeLines([t, ...anc]).join("\n"),
    ]
      .filter(Boolean)
      .join("\n");
  }

  /**
   * Notes that a thread started with these Knowledge entries listed, at most once a day each: an
   * entry no thread has started with for long is offered to the person for removal.
   */
  private async stampShown(chain: ReadonlyArray<Task>): Promise<void> {
    const now = this.now();
    for (const owner of chain) {
      const due = (owner.docs ?? []).filter(
        (d) => d.kind === KNOWLEDGE_KIND && now - (d.shownAt ?? 0) > KNOWLEDGE_STAMP_MS,
      );
      if (due.length === 0) continue;
      for (const d of due) d.shownAt = now;
      await this.store.saveTask(this.boardId, owner, false).catch(() => {});
    }
  }

  /**
   * A linked T3 thread's resume summary: what the next turn needs to act, with the rest a
   * board_read away. Blockers, binding decisions and the next action lead; the living handoff
   * follows within a fixed budget.
   */
  private async resumeSummary(t: Task): Promise<string> {
    const plan = await this.readPlan(t.id);
    const next = nextStep(plan);
    const anc = await this.store.ancestorsOf(this.boardId, t);
    await this.stampShown([t, ...anc]);
    const owner = (await this.ownerHolder(t))?.owner;
    const blockers = (
      await Promise.all(
        (t.links ?? [])
          .filter((l) => l.type === "blocked_by")
          .map(async (l) => {
            const o = await this.loadTask(l.to);
            if (o?.status === "done") {
              // A finished dependency still blocks when its work isn't here, or changed since.
              const check = await this.doneCheck(o);
              return check.state === "verified"
                ? null
                : `- Depends on "${o.title}" (${l.to}): ${check.text}`;
            }
            const ws = o ? (await this.ownerHolder(o))?.owner?.label : undefined;
            return `- Blocked by "${o?.title ?? l.to}" (${l.to}${ws ? `, workspace ${ws}` : ""})${l.note ? ` — ${clip(l.note, 120)}` : ""}`;
          }),
      )
    ).filter((x) => x !== null);
    const decided = [t, ...anc]
      .flatMap((x) => (x.decisions ?? []).filter((d) => d.status === "decided"))
      .slice(0, 10)
      .map((d) => `- ${d.title} → ${clip(d.verdict || "decided", 200)}`);
    const required = t.items
      .filter((i) => !i.done && i.kind === "mandatory")
      .slice(0, 5)
      .map((i) => `- ${clip(i.text, 180)}`);
    const saved = await this.store.readText(this.livingPath(t.id));
    const living = saved.replace(/<!--[\s\S]*?-->/g, "").trim();
    const writer = HANDOFF_WRITER.exec(saved)?.[1];
    const ho = living ? null : await this.store.latestHandoff(this.boardId, t.id);
    const progress = planProgress(plan);
    const phases = planPhases(plan);
    const delegated = phases
      .flatMap((phase) => phase.steps)
      .filter((step) => step.done && step.childId !== null)
      .slice(-5);
    // As with its last action below: a thread knows the checks it ran itself.
    const checks = (await checksForTask(this.store, this.boardId, t, phases))
      .filter((check) => check.by !== this.sess?.sessionId)
      .slice(0, 5);
    const lines = [
      `### Task: ${t.title} (id ${t.id}, Level ${levelOf(t)}, ${t.status})`,
      t.description && `Purpose: ${clip(t.description, 350)}`,
      anc.length > 0 && `Under: ${anc.map((a) => a.title).join(" › ")}`,
      await this.phaseLineOf(t, anc),
      owner && `Owner: workspace ${owner.label}${owner.state === "soft" ? " (soft-released)" : ""}`,
      this.shippingLine([t, ...anc]),
      buildLine(this.board, t),
      // A coordinator's next action is its ledger's, not a step of the item's own plan.
      this.coordinates(t)
        ? false
        : next
          ? `Next action: ${next.id} – ${next.text} (step ${progress.done + 1} of ${progress.total}). The plan's checklist is authoritative if the handoff below disagrees.`
          : plan
            ? "Next action: every plan step is done; confirm with the person what's left."
            : !(await this.myGoal()) &&
              !(await this.myWork()) &&
              "No plan yet: write one with board_plan before starting multi-step work.",
      delegated.length > 0 &&
        `Completed delegated steps:\n${delegated.map((step) => `- ${step.id} – ${step.text} (task ${step.childId})`).join("\n")}`,
      blockers.length > 0 && `Open blockers:\n${blockers.slice(0, 5).join("\n")}`,
      decided.length > 0 && `Binding decisions:\n${decided.join("\n")}`,
      required.length > 0 && `Must-dos:\n${required.join("\n")}`,
      knowledgeLines([t, ...anc]).join("\n"),
      checks.length > 0 &&
        `Recorded check results:\n${checks
          .map((check) => `- ${check.taskTitle}: ${check.command} exited ${check.exitCode}`)
          .join("\n")}`,
      // The thread's own answers are in its history already, and would change this every turn.
      t.lastAction &&
        t.lastAction.sessionId !== this.sess?.sessionId &&
        `Last action (${t.lastAction.workspaceLabel}): ${clip(t.lastAction.text, 260)}`,
      living
        ? `### Living handoff\n${handoffBrief(living, RESUME_HANDOFF_CHARS)}`
        : ho && `### Latest step note (${ho.step})\n${handoffBrief(ho.text, RESUME_HANDOFF_CHARS)}`,
      `More with board_read: the full plan, open decisions, step notes, parents. Living handoff: ${this.livingPath(t.id)}${writer ? `, last written by ${writer}` : ""}`,
    ];
    return lines.filter(Boolean).join("\n");
  }

  async rebuildContext(): Promise<void> {
    await this.buildContext();
    const b = this.board;
    if (this.context && this.sess?.pickupNote)
      this.context += `\n\n### Pickup point\n${this.sess.pickupNote}`;
    const chainsOf = async (tasks: ReadonlyArray<Task>) =>
      Promise.all(tasks.map(async (x) => [x, ...(await this.store.ancestorsOf(this.boardId, x))]));
    let instructions = "";
    const extras = () => {
      if (!b) return "";
      const services = b.services?.length
        ? `\nServices on this board (folder patterns): ${b.services.map((x) => `${x.id}=${x.match.join("|")}`).join(", ")}`
        : "";
      const rules = b.rules?.trim()
        ? `\n\n## Project rules for the ${b.name} board\n${b.rules.trim()}`
        : "";
      const registers = b.registers?.length
        ? `\nExisting registers: ${b.registers.map((r) => `${r.topic} → ${r.url}`).join("; ")}`
        : "";
      return `${services}${rules}${registers}${instructions}`;
    };
    const t = this.sess?.taskId && b ? await this.loadTask(this.sess.taskId) : null;
    const goal = await this.myGoal();
    if (goal && this.context) {
      instructions = instructionsBlock(
        await chainsOf(scopeTasks(await this.listTasks(), goal.scope)),
      );
      this.rules = `${t3GoalRules(goal.mode)}${extras()}`;
      return;
    }
    if (this.sess?.assistant && this.context) {
      this.rules = t3AssistantRules();
      return;
    }
    const work = await this.myWork();
    if (work && this.context) {
      const tasks = await Promise.all(work.group.taskIds.map((id) => this.loadTask(id)));
      instructions = instructionsBlock(await chainsOf(tasks.filter((x) => x !== null)));
      this.rules = `${t3GoalWorkerRules()}${extras()}`;
      return;
    }
    const helped = await this.helpedTask();
    if (helped && this.context) {
      instructions = instructionsBlock(await chainsOf([helped]));
      this.rules = `${t3Rules({ linked: false, boardMode: false, planning: false })}${b?.boardMode ? extras() : ""}`;
      return;
    }
    if (t) instructions = instructionsBlock(await chainsOf([t]));
    if (t && this.coordinates(t) && this.context) {
      this.rules = `${t3CoordinatorRules()}${extras()}`;
      return;
    }
    this.rules = this.context
      ? `${t3Rules({ linked: !!t, boardMode: this.boardModeOn, planning: !!t && levelOf(t) <= 2 })}${this.boardModeOn ? extras() : ""}`
      : "";
  }

  /** Makes this thread the board's Assistant, before its first turn. */
  async becomeAssistant(): Promise<void> {
    this.reported = true;
    await this.save({ assistant: true });
    await this.rebuildContext();
  }

  /**
   * A write that steers later threads waits for the person. It goes through when the same call
   * was refused before and the person has since said yes, in a message or a question-card
   * answer; otherwise it is recorded and refused. A yes given before the refusal, a wake or an
   * agent's message or answer never counts.
   */
  private async confirmedByPerson(name: string, args: Record<string, unknown>): Promise<boolean> {
    const s = this.sess;
    if (!s) return false;
    const key = `${name}:${JSON.stringify(Object.entries(args).toSorted(([a], [b]) => a.localeCompare(b)))}`;
    const pending = s.pendingWrites ?? [];
    const asked = pending.find((write) => write.key === key);
    if (asked?.agreed) {
      await this.save({ pendingWrites: pending.filter((write) => write !== asked) });
      return true;
    }
    if (!asked || asked.stale) {
      // A shipment asked about again replaces the one before: a yes is for what was shown last.
      const others = pending.filter((write) => !(isShipment({ key }) && isShipment(write)));
      await this.save({ pendingWrites: [...others, { key }].slice(-PENDING_WRITES) });
    }
    return false;
  }

  /**
   * What still waits after a message of the person's. One that isn't a yes withdraws every write
   * but a shipment, which a plain "ship it" can still release later.
   */
  private writesAfter(text: string): Session["pendingWrites"] {
    const waiting = (this.sess?.pendingWrites ?? []).flatMap((write): PendingWrite[] => {
      if (!isShipment(write)) return PERSON_YES.test(text) ? [{ ...write, agreed: true }] : [];
      return agreesToShip(text, write.stale)
        ? [{ key: write.key, agreed: true }]
        : [{ key: write.key, stale: true }];
    });
    return waiting.length > 0 ? waiting : undefined;
  }

  /**
   * The person answered a question card mid-turn. An answer that opens with a yes agrees to
   * every write refused so far; any other answer leaves them waiting.
   */
  async personAnswered(answers: ReadonlyArray<string>): Promise<void> {
    const pending = this.sess?.pendingWrites;
    if (!pending?.length || this.ignored) return;
    const agreed = (write: PendingWrite) =>
      answers.some((answer) =>
        isShipment(write) ? agreesToShip(answer, write.stale) : PERSON_YES.test(answer),
      );
    if (!pending.some(agreed)) return;
    await this.save({
      pendingWrites: pending.map((write) =>
        agreed(write) ? { key: write.key, agreed: true } : write,
      ),
    });
  }

  /** The Goal this thread is running, if it is still its executor. */
  private async myGoal(): Promise<Goal | null> {
    const id = this.sess?.goalId;
    if (!id || !this.board) return null;
    const goal = await loadGoal(this.store, this.boardId, id);
    return goal?.executor === this.sess?.sessionId ? goal : null;
  }

  /** The group this thread works for a Goal's executor, while it is still the group's worker. */
  private async myWork(): Promise<{ goal: Goal; group: GoalGroup } | null> {
    const s = this.sess;
    if (!s?.goalId || !s.goalGroup || !this.board) return null;
    const goal = await loadGoal(this.store, this.boardId, s.goalId);
    const group = goal?.groups.find((g) => g.id === s.goalGroup);
    return goal && group?.delegated && group.worker === s.sessionId ? { goal, group } : null;
  }

  async goalTool(a: Record<string, unknown>): Promise<BoardReply> {
    const s = this.sess;
    if (!s || this.ignored) return reply("The board is not available in this folder.");
    if (!this.board) return reply(await this.unassignedHelp());
    const all = await this.listTasks();
    const byId = new Map(all.map((task) => [task.id, task]));
    const action = str(a.action);
    // A Goal takes its tasks one at a time: the item this thread created last is not in hand.
    if (s.autoLinked && (action === "start" || action === "resume" || action === "work")) {
      this.sess = await setSessionTask(
        this.store,
        this.boardId,
        { ...s, autoLinked: undefined },
        null,
      );
      await this.save({ linkDeclined: false });
      return this.goalTool(a);
    }
    const withRules = () => `${this.context}\n\n${this.rules}`;

    if (action === "start") {
      const scope = Array.isArray(a.scope) ? a.scope.map(String) : [];
      const tasks = scopeTasks(all, scope);
      if (tasks.length === 0)
        return reply(
          "Not started: the scope has no open tasks. Pass scope as task, module or feature ids (board_find lists them).",
        );
      const taken = (await listGoals(this.store, this.boardId)).filter(goalOpen).flatMap((other) =>
        other.groups
          .flatMap((group) => group.taskIds)
          .filter((id) => tasks.some((task) => task.id === id))
          .map((id) => `${id} (Goal ${other.id})`),
      );
      if (taken.length > 0)
        return reply(
          `Not started: a task belongs to one active Goal at a time. Already in a Goal: ${taken.join(", ")}. Resume that Goal, or leave those tasks out.`,
        );
      const title = str(a.title, tasks[0]?.title ?? "Goal");
      let id = `g-${slug(title)}`;
      for (let n = 2; await loadGoal(this.store, this.boardId, id); n++)
        id = `g-${slug(title)}-${n}`;
      const at = this.now();
      const goal: Goal = {
        id,
        title,
        scope,
        groups: planGroups(all, tasks),
        decisions: [],
        mode: a.mode === "auto" ? "auto" : "ask",
        status: "running",
        executor: s.sessionId,
        executors: [s.sessionId],
        baseline: Object.fromEntries(tasks.map((task) => [task.id, { status: task.status, at }])),
        createdAt: at,
        updatedAt: at,
      };
      await saveGoal(this.store, this.boardId, goal);
      this.reported = true;
      await this.save({ goalId: id });
      await this.rebuildContext();
      return reply(
        `Started Goal ${id} with this thread as its executor.\n\n${withRules()}`,
        `Board: Goal ${title}`,
      );
    }

    if (action === "resume" || action === "status") {
      const id = str(a.goalId || s.goalId);
      const goal = id ? await loadGoal(this.store, this.boardId, id) : null;
      if (!goal) {
        const open = (await listGoals(this.store, this.boardId)).filter(goalOpen);
        return reply(
          `No Goal "${id}". ${open.length ? `Goals on this board: ${open.map((g) => `${g.id} (${g.title}, ${g.status})`).join(", ")}.` : "This board has no open Goals."}`,
        );
      }
      const drift = goalDrift(goal, all);
      const changes = [...drift.notes];
      for (const taskId of drift.doneElsewhere) {
        const task = byId.get(taskId);
        if (task)
          changes.push(
            `- ${taskId} "${task.title}": finished in another thread. ${(await this.doneCheck(task)).text}`,
          );
      }
      if (action === "status")
        return reply(
          `${goalLedger(goal, all)}${changes.length ? `\n\nChanged outside the Goal:\n${changes.join("\n")}` : ""}`,
        );
      if (goal.status === "done") return reply(`Goal ${goal.id} is finished.`);
      if (goal.status === "ended")
        return reply(
          `Goal ${goal.id} was ended by the person and can't be resumed. Its open tasks are back on the board: start a new Goal over them if asked.`,
        );
      if (goal.executor && goal.executor !== s.sessionId) {
        const other = await this.store.readSession(this.boardId, goal.executor);
        if (other?.status === "working")
          return reply(
            `Goal ${goal.id} is running in another thread ("${other.title}") right now. A Goal has one executor: open that thread, or pause it there first.`,
          );
      }
      const at = this.now();
      for (const group of goal.groups)
        group.taskIds = group.taskIds.filter((taskId) => !drift.removed.includes(taskId));
      goal.executor = s.sessionId;
      goal.executors = [...new Set([...goal.executors, s.sessionId])];
      goal.status = "running";
      delete goal.pausedReason;
      goal.baseline = Object.fromEntries(
        goal.groups
          .flatMap((group) => group.taskIds)
          .map((taskId) => [taskId, { status: byId.get(taskId)?.status ?? "active", at }]),
      );
      await saveGoal(this.store, this.boardId, goal);
      this.reported = true;
      await this.save({ goalId: goal.id });
      await this.rebuildContext();
      const summary = changes.length
        ? `Changed while it was paused:\n${changes.join("\n")}${goal.mode === "auto" ? '\nAuto mode: carry on, and record how you handled these with board_goal {action: "decide"}.' : "\nTell the person about these before you continue."}`
        : "Nothing changed while it was paused.";
      return reply(`Resumed Goal ${goal.id}. ${summary}\n\n${withRules()}`);
    }

    if (action === "work") {
      const found = await loadGoal(this.store, this.boardId, str(a.goalId));
      const group = found?.groups.find((g) => g.id === str(a.group));
      if (!found || !group || !group.delegated || found.status !== "running")
        return reply("That group is not waiting for a child thread.");
      if (found.executor === s.sessionId)
        return reply("The executor hands a group to a child thread; it doesn't work it as one.");
      const holder =
        group.worker && group.worker !== s.sessionId
          ? await this.store.readSession(this.boardId, group.worker)
          : null;
      if (holder?.status === "working")
        return reply(`Group ${group.id} is already being worked in "${holder.title}".`);
      group.worker = s.sessionId;
      found.executors = [...new Set([...found.executors, s.sessionId])];
      await saveGoal(this.store, this.boardId, found);
      this.reported = true;
      await this.save({ goalId: found.id, goalGroup: group.id });
      await this.rebuildContext();
      return reply(`Working group ${group.id} of Goal ${found.id}.\n\n${withRules()}`);
    }

    const work = await this.myWork();
    const goal = (await this.myGoal()) ?? work?.goal;
    if (!goal && action === "finish") {
      const closed = a.goalId ? await loadGoal(this.store, this.boardId, str(a.goalId)) : null;
      if (closed?.status === "done") return reply(`Goal ${closed.id} is already finished.`);
    }
    if (!goal)
      return reply(
        'This thread is not running a Goal. Start one with board_goal {action: "start", scope: [...]}, or take one over with {action: "resume", goalId}.',
      );
    if (work && action !== "task" && action !== "done" && action !== "report")
      return reply(
        'A worker takes its group\'s tasks, finishes them and reports once: board_goal {action: "task" | "done" | "report"}. Questions and anything outside the group go in the report.',
      );
    const inGoal = (id: string) =>
      (work ? [work.group] : goal.groups).some((group) => group.taskIds.includes(id));
    const nextLine = (tasks: ReadonlyArray<Task>) => {
      const next = work ? nextGroupTask(work.group, tasks) : nextGoalTask(goal, tasks);
      return next
        ? `Next task: ${next.id} "${next.title}". Take it with board_goal {action: "task", taskId: "${next.id}"}.`
        : work
          ? 'The group is finished: call board_goal {action: "report", note}.'
          : "No task is ready.";
    };

    if (action === "report") {
      if (!work)
        return reply("Only a Goal's child thread reports; the executor pauses or finishes.");
      const note = str(a.note).trim();
      if (!note) return reply("Say in `note` what was done, what is left and why.");
      // The executor may have written the Goal meanwhile: change only this group, on a fresh copy.
      const fresh = (await loadGoal(this.store, this.boardId, goal.id)) ?? goal;
      const group = fresh.groups.find((g) => g.id === work.group.id);
      if (group) {
        group.report = clip(note, 600);
        group.delegated = false;
        delete group.worker;
        await saveGoal(this.store, this.boardId, fresh);
      }
      const inHand = s.taskId ? byId.get(s.taskId) : undefined;
      await this.save({ goalId: undefined, goalGroup: undefined });
      await this.rebuildContext();
      return reply(
        `Reported to Goal ${goal.id}. End your turn now with one line; the executor reads the board.${inHand && inHand.status !== "done" ? ` ${inHand.id} is unfinished: write its living handoff with board_checkpoint first.` : ""}`,
      );
    }

    if (action === "delegate") {
      const wanted = str(a.group).trim().toLowerCase();
      const group = goal.groups.find(
        (g) => g.id.toLowerCase() === wanted || g.title.toLowerCase() === wanted,
      );
      const open = group?.taskIds.filter((id) => byId.get(id)?.status !== "done") ?? [];
      if (!group || open.length === 0)
        return reply(
          `No open group "${str(a.group)}". Groups: ${goal.groups.map((g) => `${g.id} (${g.title})`).join(", ")}.`,
        );
      const waits = group.dependsOn.filter((id) =>
        goal.groups
          .find((g) => g.id === id)
          ?.taskIds.some((taskId) => byId.get(taskId)?.status !== "done"),
      );
      if (waits.length > 0)
        return reply(`Group ${group.id} waits on ${waits.join(", ")}: finish those first.`);
      if (s.taskId && open.includes(s.taskId))
        return reply(
          `${s.taskId} is in your hands: finish it, or checkpoint it, before handing the group over.`,
        );
      group.delegated = true;
      delete group.report;
      delete group.worker;
      await saveGoal(this.store, this.boardId, goal);
      await this.rebuildContext();
      const others = goal.groups.filter((g) => g.delegated && g.id !== group.id).length;
      return reply(
        `Group ${group.id} waits for a child thread. Start it with delegate_task${others > 0 ? ', isolation "worktree" since another group is out too' : ""}, and this as its task:\n\nYou work one group of a Goal on the ${this.board.name} board. First call board_goal {action: "work", goalId: "${goal.id}", group: "${group.id}"}: it gives you the tasks and the rules. Tasks: ${open.join(", ")}.\n\nCarry on with groups that don't rest on it, or end your turn: you are woken when the child finishes.`,
      );
    }

    if (action === "finish") {
      const left = goal.groups
        .flatMap((group) => group.taskIds)
        .filter((id) => byId.get(id)?.status !== "done");
      if (left.length > 0) return reply(`Not finished: ${left.join(", ")} still open.`);
      goal.status = "done";
      goal.executor = null;
      await this.releaseGoalHolds(goal);
      await saveGoal(this.store, this.boardId, goal);
      await this.save({ goalId: undefined });
      await this.rebuildContext();
      return reply(
        `Goal ${goal.id} is finished. Report to the person with the decisions you settled.`,
      );
    }

    if (action === "task") {
      const id = str(a.taskId);
      const task = byId.get(id);
      if (!task || !inGoal(id))
        return reply(`${id || "That task"} is not in this Goal. ${nextLine(all)}`);
      // One runner per task: work started on it directly outranks the Goal.
      const busy = (await this.store.listSessions(this.boardId)).find(
        (other) =>
          other.taskId === id && other.sessionId !== s.sessionId && other.status === "working",
      );
      if (busy)
        return reply(
          `${id} is being worked on in another thread ("${busy.title}"). Leave it to that thread and take another task; check it again with board_goal {action: "status"}.`,
        );
      const heldBefore = (await this.ownerHolder(task))?.owner;
      const linked = await this.linkTask({ taskId: id });
      if (!linked.text.startsWith("Linked")) return linked;
      // The Goal holds a module it claimed, or took back after its own pause released it.
      const holder = await this.ownerHolder(task);
      if (holder?.owner && sameRoot(holder.owner.root, s.workspace)) {
        if (holder.owner.state === "soft") {
          const { softAt: _softAt, pickup: _pickup, ...owned } = holder.owner;
          holder.owner = { ...owned, state: "owned" };
          this.ownerHistory(holder, "reclaim", { to: holder.owner.label });
          await this.saveTask(holder);
        }
        if (!heldBefore || heldBefore.state === "soft")
          goal.claimed = [...new Set([...(goal.claimed ?? []), holder.id])];
      }
      // A worker leaves the Goal record to its executor, which may be writing it now.
      if (!work) {
        goal.baseline[id] = { status: task.status, at: this.now() };
        await saveGoal(this.store, this.boardId, goal);
      }
      await this.rebuildContext();
      return reply(`Working on ${id} for Goal ${goal.id}.\n\n${await this.resumeSummary(task)}`);
    }

    if (action === "done") {
      const id = str(a.taskId || s.taskId);
      if (!id || !inGoal(id)) return reply(`${id || "That task"} is not in this Goal.`);
      if (s.taskId !== id)
        return reply(`Take ${id} first with board_goal {action: "task", taskId: "${id}"}.`);
      const inHand = byId.get(id);
      const held = inHand ? this.heldFromDone(inHand, all) : null;
      if (held) return reply(`${held} Leave it open and take the next task. ${nextLine(all)}`);
      const plan = await this.readPlan(id);
      // A step named in `open` stays unticked: a question left for the person is not finished work.
      const leaveOpen = new Set(Array.isArray(a.open) ? a.open.map(String) : []);
      const ticked = planPhases(plan)
        .flatMap((phase) => phase.steps)
        .filter((step) => !step.done && !leaveOpen.has(step.id))
        .reduce((text, step) => setStepDone(text, step.id, true), plan);
      if (ticked !== plan) await this.store.io.write(this.store.planPath(this.boardId, id), ticked);
      const note = str(a.note, "Finished in the Goal.");
      const finished = await this.updateTask({ taskId: id, status: "done", lastAction: note });
      const saved = await this.store.loadTask(this.boardId, id);
      if (saved) {
        this.worked(saved, plan, ticked);
        saved.doneNote = note;
        await this.store.saveTask(this.boardId, saved);
      }
      // The parent's plan can name this task on several steps; only the thread knows which are done.
      const parentId = byId.get(id)?.parentId;
      const pointing = parentId
        ? planPhases(await this.readPlan(parentId))
            .flatMap((phase) => phase.steps)
            .filter((step) => !step.done && step.text.includes(id))
            .map((step) => step.id)
        : [];
      const updated =
        pointing.length > 0
          ? {
              ...finished,
              text: `${finished.text}\nSteps ${pointing.join(", ")} of ${parentId} name this task and are still open: tick the ones now finished with board_goal {action: "step", taskId: "${parentId}", step}.`,
            }
          : finished;
      const tasks = await this.listTasks();
      if (work) {
        await this.rebuildContext();
        return reply(`${updated.text}\n${nextLine(tasks)}`);
      }
      goal.baseline[id] = { status: "done", at: this.now() };
      const left = goal.groups
        .flatMap((group) => group.taskIds)
        .filter((taskId) => tasks.find((task) => task.id === taskId)?.status !== "done");
      if (left.length === 0) {
        goal.status = "done";
        goal.executor = null;
        await saveGoal(this.store, this.boardId, goal);
        await this.save({ goalId: undefined });
        await this.rebuildContext();
        return reply(
          `${updated.text}\nGoal ${goal.id} is finished: every task is done. Run the full checks once more, then report to the person with the decisions you settled.`,
        );
      }
      await saveGoal(this.store, this.boardId, goal);
      await this.rebuildContext();
      return reply(`${updated.text}\n${left.length} task(s) left. ${nextLine(tasks)}`);
    }

    if (action === "decide") {
      const type = a.type === "blocker" || a.type === "optional" ? a.type : undefined;
      // A blocker is the person's to decide, in Auto mode too.
      const settled = type === "blocker" ? "" : str(a.settled).trim();
      if (!str(a.title).trim()) return reply("Give the decision a title.");
      if (settled && goal.mode !== "auto")
        return reply(
          "This Goal asks before deciding: record the question without `settled` and carry on with the tasks it doesn't block.",
        );
      const decision: GoalDecision = {
        id: `G${goal.decisions.length + 1}`,
        title: str(a.title),
        settled,
        by: "model",
        taskIds: Array.isArray(a.taskIds) ? a.taskIds.map(String) : [],
        at: this.now(),
      };
      const raisedOn =
        byId.get(decision.taskIds[0] ?? "") ??
        byId.get(s.taskId ?? "") ??
        byId.get(goal.groups[0]?.taskIds[0] ?? "");
      if (raisedOn) {
        // Also in the board's register, so the person sees it with every other decision and can
        // decide or overrule it there.
        const filed = await addDecision(
          this.store,
          this.boardId,
          raisedOn,
          {
            title: decision.title,
            description: `Raised in Goal ${goal.id} as ${decision.id}.`,
            type,
          },
          this.actor(),
        );
        if (settled) {
          settleDecision(
            this.store,
            filed.decision,
            "decide",
            `${settled} (settled by the model in Goal ${goal.id})`,
          );
          await this.store.saveTask(this.boardId, filed.owner);
        }
        decision.decisionId = filed.decision.id;
      }
      goal.decisions.push(decision);
      await saveGoal(this.store, this.boardId, goal);
      await this.rebuildContext();
      return reply(
        settled
          ? `Recorded ${decision.id} as settled by the model. The person reviews it later; carry on.`
          : type === "blocker"
            ? `Recorded ${decision.id} as a blocker for the person. ${decision.taskIds.length > 0 ? `${decision.taskIds.join(", ")} wait on it. ` : ""}Carry on with the other tasks; pause when none is left.`
            : `Recorded ${decision.id} as an open question for the person. Carry on with the tasks it doesn't block.`,
      );
    }

    if (action === "step") {
      const stepId = str(a.step).trim();
      const id = str(a.taskId || s.taskId);
      const parents = new Set<string>();
      for (const taskId of goal.groups.flatMap((group) => group.taskIds))
        for (
          let up = byId.get(taskId)?.parentId;
          up && !parents.has(up);
          up = byId.get(up)?.parentId
        )
          parents.add(up);
      if (!id || !(inGoal(id) || parents.has(id)))
        return reply(`${id || "That task"} is not in this Goal, nor a parent of one of its tasks.`);
      const plan = await this.readPlan(id);
      const steps = planPhases(plan).flatMap((phase) => phase.steps);
      if (!steps.some((step) => step.id === stepId))
        return reply(
          `No step "${stepId}" in the plan of ${id}. Its steps: ${steps.map((step) => step.id).join(", ") || "none"}.`,
        );
      const done = a.done !== false;
      const next = setStepDone(plan, stepId, done);
      const stepped = next === plan ? null : await this.store.loadTask(this.boardId, id);
      if (stepped) {
        await this.store.io.write(this.store.planPath(this.boardId, id), next);
        this.worked(stepped, plan, next);
        stampProgress(stepped, next, this.now());
        await this.saveTask(stepped);
      }
      return reply(`Step ${stepId} of ${id} is ${done ? "done" : "open"}.`);
    }

    if (action === "include") {
      const ids = (Array.isArray(a.taskIds) ? a.taskIds.map(String) : []).filter(
        (id) => byId.has(id) && !inGoal(id),
      );
      if (ids.length === 0) return reply("No new tasks to include.");
      const at = this.now();
      for (const id of ids) {
        const task = byId.get(id);
        if (!task) continue;
        const home = goal.groups.find((group) =>
          group.taskIds.some((other) => byId.get(other)?.parentId === task.parentId),
        );
        if (home) home.taskIds.push(id);
        else
          goal.groups.push({
            id: String.fromCharCode(65 + (goal.groups.length % 26)),
            title: (task.parentId ? byId.get(task.parentId)?.title : undefined) ?? task.title,
            taskIds: [id],
            dependsOn: [],
          });
        goal.baseline[id] = { status: task.status, at };
      }
      await saveGoal(this.store, this.boardId, goal);
      await this.rebuildContext();
      return reply(`Included ${ids.join(", ")}. ${nextLine(all)}`);
    }

    if (action === "pause") {
      const reason = str(a.reason, "paused").trim() || "paused";
      goal.status = "paused";
      goal.pausedReason = reason;
      goal.executor = null;
      const kept = await this.releaseGoalHolds(goal);
      await saveGoal(this.store, this.boardId, goal);
      const inHand = s.taskId ? byId.get(s.taskId) : undefined;
      await this.save({ goalId: undefined });
      await this.rebuildContext();
      return reply(
        `Paused Goal ${goal.id}: ${reason}. It resumes in any thread with board_goal {action: "resume", goalId: "${goal.id}"}.${inHand && inHand.status !== "done" ? ` ${inHand.id} is unfinished: tick the plan steps already finished with board_goal {action: "step", step}, and write its living handoff now with board_checkpoint.` : ""}${kept.length > 0 ? `\n${kept.join("\n")}` : ""}`,
      );
    }
    return reply(`Unknown action "${action}".`);
  }

  /** Whether this thread is the one that integrates and ships `item`. */
  private coordinates(item: Task): boolean {
    return (
      levelOf(item) < 3 &&
      this.sess?.taskId === item.id &&
      item.coordinator?.sessionId === this.sess.sessionId
    );
  }

  /** How the task's finished work ships: through its item's coordinator when it has one. */
  private shippingLine(chain: ReadonlyArray<Task>): string {
    const item = chain.find((x) => x.coordinator && levelOf(x) < 3);
    if (!item?.coordinator || item.coordinator.sessionId === this.sess?.sessionId)
      return mergeLine(this.board, chain);
    return `Integration: thread ${item.coordinator.sessionId} coordinates "${item.title}": it merges its tasks' branches and ships them as one. Commit your work on the branch you are on, record its checks and mark the task done. Don't merge it, push to the target or open a merge request yourself.`;
  }

  /** Every task under `item` and where it stands in this checkout, finished ones first, oldest first. */
  private async piecesOf(item: Task, here: ReadonlyArray<RepoState>): Promise<Piece[]> {
    const all = await this.listTasks();
    const [sessions, goals] = await Promise.all([
      this.store.listSessions(this.boardId),
      listGoals(this.store, this.boardId),
    ]);
    const checked =
      here.every((repo) => repo.dirty === 0) && lastCheckHere(item, here)?.exitCode === 0;
    // A thread that only filed a task has done nothing on it: the task is still anyone's.
    const threads = sessions
      .filter((x) => !x.supersededBy && !x.autoLinked && x.sessionId !== this.sess?.sessionId)
      .toSorted((a, b) => b.updatedAt - a.updatedAt);
    const running = goals.filter((goal) => goal.status === "running");
    const finishedAt = (t: Task) => t.doneEvidence?.at ?? t.doneAt ?? 0;
    const tasks = piecesUnder(all, item.id);
    const ordered = [
      ...tasks.filter((t) => t.status === "done").toSorted((a, b) => finishedAt(a) - finishedAt(b)),
      ...tasks.filter((t) => t.status !== "done"),
    ];
    return readAll(ordered, (t) =>
      t.status === "done"
        ? this.finishedPiece(t, here, checked)
        : this.openPiece(
            t,
            all,
            here,
            threads.filter((x) => x.taskId === t.id),
            running.find((goal) => goal.groups.some((group) => group.taskIds.includes(t.id))),
          ),
    );
  }

  /** `checked`: the coordinator's full checks passed on what is checked out here now. */
  private async finishedPiece(
    task: Task,
    here: ReadonlyArray<RepoState>,
    checked: boolean,
  ): Promise<Piece> {
    const evidence = task.doneEvidence;
    const review = evidence?.review;
    const copyOf = (name: string) => here.find((r) => r.name === name);
    // Read and found to hold at the very commit checked out here: nothing later can have undone it.
    if (
      review?.ok &&
      review.repos.length > 0 &&
      review.repos.every((r) => copyOf(r.name)?.head === r.head)
    )
      return { task, state: "in", text: "" };
    const repos = reposOf(task);
    if (!evidence || repos.length === 0)
      return { task, state: "verify", text: "no commit recorded for it" };
    const absent = repos.find((r) => !copyOf(r.name));
    if (absent)
      return {
        task,
        state: "elsewhere",
        text: `${absent.name} ${absent.branch} @ ${absent.head}`,
      };
    const check = await this.doneCheck(task, here);
    // Its own check passed and its files changed since: a later pass here covers the change.
    if (check.state === "verified" || (check.state === "recheck" && checked))
      return { task, state: "in", text: "" };
    const at = repos.map((r) => `${r.name} ${r.branch} @ ${r.head}`).join(", ");
    const doubt =
      review && !review.ok
        ? `a review found it does not hold: ${review.note}`
        : evidence.check?.exitCode === 0
          ? ""
          : "no passing check recorded";
    if (repos.some((r) => r.dirty > 0) && !review) return { task, state: "uncommitted", text: at };
    const held = await Promise.all(
      check.state === "unverified"
        ? repos.map((r) => this.git.contains?.(copyOf(r.name)?.repo ?? r.repo, r.head, "HEAD"))
        : [check.state !== "not-merged"],
    );
    if (held.some((has) => has !== true))
      return { task, state: "merge", text: [at, doubt].filter(Boolean).join(" · ") };
    return { task, state: "verify", text: doubt || `its files changed since ${at}` };
  }

  /** Where a thread left its work: its checkout as it stands now, and what of it is not here. */
  private async leftBy(
    thread: Session,
    here: ReadonlyArray<RepoState>,
  ): Promise<{ readonly text: string; readonly holds: boolean }> {
    const nothing = { text: "", holds: false };
    // Work left in the coordinator's own checkout is told once, on its branch line.
    if (thread.cwd === this.sess?.cwd) return nothing;
    const cached = leftStates.get(thread.cwd);
    const state =
      cached && this.now() - cached.at < 60_000
        ? cached.state
        : await this.git.state(thread.cwd).catch(() => null);
    if (state !== cached?.state) {
      if (leftStates.size > 500) leftStates.clear();
      leftStates.set(thread.cwd, { at: this.now(), state });
    }
    const mine = here.find((repo) => repo.name === state?.name);
    if (!state || !mine || state.repo === mine.repo) return nothing;
    const isHere = (await this.git.contains?.(mine.repo, state.head, "HEAD")) === true;
    if (isHere && state.dirty === 0) return nothing;
    const text = [
      `${state.name} ${state.branch} @ ${state.head}`,
      state.dirty > 0 && `${state.dirty} uncommitted`,
      isHere ? "no commits of its own" : "commits not in this branch",
    ];
    return { text: text.filter(Boolean).join(", "), holds: true };
  }

  private async openPiece(
    task: Task,
    all: ReadonlyArray<Task>,
    repos: ReadonlyArray<RepoState>,
    threads: ReadonlyArray<Session>,
    goal: Goal | undefined,
  ): Promise<Piece> {
    const named = (x: Session) =>
      `thread ${x.sessionId}${x.title ? ` "${clip(x.title, 60)}"` : ""}`;
    const here = threads.some((x) => x.cwd === this.sess?.cwd);
    const busy = threads.find((x) => liveOf(x, this.now()) === "working");
    if (busy)
      return {
        task,
        state: "working",
        text: `${named(busy)}${busy.cwd === this.sess?.cwd ? ", in this checkout" : ""}`,
        here,
      };
    if (goal) return { task, state: "working", text: `Goal ${goal.id} is running it` };
    const waits = [
      ...(task.status === "paused" ? ["paused by the person"] : []),
      ...(task.links ?? [])
        .filter((link) => link.type === "blocked_by")
        .filter((link) => all.some((other) => other.id === link.to && other.status !== "done"))
        .map((link) => `blocked by ${link.to}`),
      ...holdingDecisions(task, all)
        .filter((decision) => decisionType(decision) === "blocker")
        .map((decision) => `open blocker ${decision.id} "${clip(decision.title, 80)}"`),
    ];
    if (waits.length > 0) return { task, state: "held", text: waits.join("; ") };
    const plan = await this.readPlan(task.id);
    const step = nextStep(plan);
    const next = step ? `next: ${step.id} – ${clip(step.text, 100)}` : "";
    const thread = threads.find((x) => x.source?.kind === "t3-thread");
    const left = thread ? (await this.leftBy(thread, repos)).text : "";
    const text = [thread && named(thread), left, next].filter(Boolean).join(" · ");
    const { done, total } = planProgress(plan);
    if (total > 0 && done === total) return { task, state: "built", text, here };
    return thread ? { task, state: "send", text, here } : { task, state: "start", text };
  }

  /** The coordinated item as git, the threads and the evidence have it now. */
  private async standingOf(item: Task) {
    const [known, parents] = await Promise.all([
      this.reposFor(item),
      this.store.ancestorsOf(this.boardId, item),
    ]);
    const pieces = await this.piecesOf(item, known);
    // The repos the work is in; every repo of the item while no finished task names one.
    const used = new Set(pieces.flatMap(({ task }) => reposOf(task).map(({ name }) => name)));
    const touched = known.filter((r) => used.has(r.name));
    const repos = touched.length > 0 ? touched : known;
    const merge = mergeOf(this.board, [item, ...parents]);
    return { item, pieces, repos, merge, behind: await this.behindTarget(repos, merge) };
  }

  /** The repos whose merge target has commits this branch lacks, as of the last fetch. */
  private async behindTarget(
    repos: ReadonlyArray<RepoState>,
    merge: MergeMode | null,
  ): Promise<string[]> {
    const { contains } = this.git;
    if (!merge || !contains) return [];
    const lines = await Promise.all(
      repos
        .filter((repo) => repo.branch !== merge.target)
        .map(async (repo) => {
          const remote = `origin/${merge.target}`;
          const [onRemote, local] = await Promise.all([
            contains(repo.repo, `refs/remotes/${remote}`, "HEAD"),
            contains(repo.repo, `refs/heads/${merge.target}`, "HEAD"),
          ]);
          // A request is made against the remote branch; the local one counts when it is merged into.
          const missing = [
            onRemote === false && remote,
            local === false && (merge.mode === "direct" || onRemote === null) && merge.target,
          ].filter(Boolean);
          return missing.length > 0
            ? `${repo.name}: ${missing.join(" and ")} has commits that are not in this branch.`
            : "";
        }),
    );
    return lines.filter(Boolean);
  }

  private async ledgerOf(item: Task): Promise<string> {
    const [standing, all] = await Promise.all([this.standingOf(item), this.listTasks()]);
    return coordinatorLedger({ ...standing, decisions: waitingDecisions(all, item) });
  }

  async coordinateTool(a: Record<string, unknown>): Promise<BoardReply> {
    const s = this.sess;
    if (!s || this.ignored) return reply("The board is not available in this folder.");
    if (!this.board) return reply(await this.unassignedHelp());
    const action = str(a.action);
    if (action === "start") return this.startCoordinating(s, str(a.taskId) || (s.taskId ?? ""));

    const item = s.taskId ? await this.loadTask(s.taskId) : null;
    if (!item || !this.coordinates(item))
      return reply(
        'This thread coordinates nothing. When the person asks for it, call board_coordinate {action: "start", taskId} with a feature or module.',
      );

    if (action === "stop") {
      delete item.coordinator;
      await this.saveTask(item);
      await this.rebuildContext();
      return reply(
        `This thread no longer coordinates "${item.title}". Its tasks ship on their own again, by the item's merge mode.`,
      );
    }

    const all = await this.listTasks();
    // A merge made a moment ago must count: the cached checks are from before it.
    for (const task of piecesUnder(all, item.id)) this.forgetDoneCheck(task);
    leftStates.clear();
    if (action === "status") {
      await this.rebuildContext();
      return reply(await this.ledgerOf(item));
    }
    if (action !== "ship") return reply(`Unknown action "${action}".`);

    const leaveOut = (Array.isArray(a.leaveOut) ? a.leaveOut.map(String) : []).toSorted();
    const standing = await this.standingOf(item);
    const { pieces, repos, merge } = standing;
    const held = this.heldFromDone(item, all);
    const problems = [...shipProblems({ ...standing, leaveOut }), ...(held ? [held] : [])];
    if (problems.length > 0)
      return reply(
        `Not ready to ship "${item.title}":\n${problems.map((p) => `- ${p}`).join("\n")}`,
      );

    const from = repos.map((r) => `${r.name} ${r.branch} @ ${r.head}`).join(", ");
    const each = repos.length > 1 ? " in each repository" : "";
    const how = !merge
      ? "No merge mode is set on the board: the person says which branch it goes to, and whether through a merge request."
      : merge.mode === "request"
        ? `It goes to ${merge.target} through one merge request${each}.`
        : `It is merged directly into ${merge.target}.`;
    const summary = shipSummary(pieces, leaveOut);
    // The yes is for these commits: more work merged after it needs another.
    const yes = await this.confirmedByPerson("board_coordinate", {
      ship: item.id,
      leaveOut,
      heads: repos.map((r) => r.head),
    });
    if (!yes)
      return reply(
        `Ready to ship "${item.title}" from ${from}. ${how}\n${summary}\nNothing is pushed or merged yet. Tell the person in plain words what they get and where it goes, and ask. Any clear yes of theirs after this will do ("yes", "ship it", "merge it"): never ask for particular words. Then call board_coordinate again with exactly the same arguments.`,
      );
    const act = !merge
      ? "Push it where the person said."
      : merge.mode === "request"
        ? `Push this branch, open ONE merge request${each} with what it holds as its text, and record its link with board_update {mergeRequest: "<link>"}.`
        : `Merge this branch into ${merge.target} and push it.`;
    return reply(
      `The person agreed to ship "${item.title}" from ${from}. ${how} ${act}\n${summary}\nOnce it has landed${leaveOut.length > 0 ? ", keep the item open for what was left out" : ', call board_update {status: "done"}'}.`,
      `Board: shipping ${item.title}`,
    );
  }

  private async startCoordinating(s: Session, id: string): Promise<BoardReply> {
    if ((await this.myGoal()) || (await this.myWork()))
      return reply("This thread runs a Goal: coordinate from another thread, or pause it first.");
    const asked = id ? await this.lookupTask(id) : null;
    const item =
      asked && levelOf(asked) === 3 && asked.parentId ? await this.loadTask(asked.parentId) : asked;
    if (!item || levelOf(item) === 3)
      return reply("Name the feature or module to coordinate in taskId; board_find lists them.");
    const all = await this.listTasks();
    if (piecesUnder(all, item.id).length === 0)
      return reply(
        `"${item.title}" has no tasks to bring together. Take it with board_link instead, or split it into tasks first.`,
      );
    // One coordinator for any task: not one here and another above or below.
    const above = (t: Task): string[] => {
      const up = all.find((x) => x.id === t.parentId);
      return up ? [up.id, ...above(up)] : [];
    };
    const near = all.filter(
      (t) => t.id === item.id || above(item).includes(t.id) || above(t).includes(item.id),
    );
    let from = "";
    for (const t of near) {
      const holder = t.coordinator?.sessionId;
      if (!holder || holder === s.sessionId) continue;
      const other = await this.store.readSession(this.boardId, holder);
      if (t.id !== item.id || (other && liveOf(other, this.now()) === "working"))
        return reply(
          `Not started: thread ${holder}${other?.title ? ` "${clip(other.title, 60)}"` : ""} already coordinates "${t.title}". Carry on in that thread, or have the person stop it on the item's Coordinator card first.`,
        );
      from = ` It took over from thread ${holder}, which is idle.`;
    }
    if (s.taskId !== item.id || s.autoLinked) {
      const led = s.taskId ? await this.loadTask(s.taskId) : null;
      // It may start on a part of the item it leads: the role moves there.
      if (led && this.coordinates(led)) {
        delete led.coordinator;
        await this.saveTask(led);
      }
      const linked = await this.linkTask({ taskId: item.id });
      if (!linked.text.startsWith("Linked")) return linked;
    }
    const fresh = (await this.loadTask(item.id)) ?? item;
    fresh.coordinator = { sessionId: s.sessionId, since: this.now() };
    await this.saveTask(fresh);
    await this.rebuildContext();
    return reply(
      `This thread now coordinates "${item.title}".${from}\n\n${this.context}\n\n${this.rules}`,
      `Board: coordinating ${item.title}`,
    );
  }

  /** The thread lost its history (compaction): nothing it was told can be assumed any more. */
  forgetSeen(): void {
    this.seen = null;
    this.compacted = true;
    this.told.clear();
  }

  private toldNow(): Seen {
    const s = this.sess;
    return {
      place: [this.boardId, s?.goalId, s?.goalGroup, s?.taskId, s?.assistant, s?.linkDeclined].join(
        "\n",
      ),
      blocks: contextBlocks(this.context),
      rules: this.rules.trim(),
    };
  }

  /**
   * What to put ahead of the next turn: everything for a thread that has nothing yet, else only
   * the blocks that changed without it. `fresh`: the provider's thread has no turns.
   */
  async turnContext(fresh: boolean): Promise<TurnContext> {
    // Plans, handoffs and links can change between turns (other threads, the board app).
    await this.rebuildContext();
    const now = this.toldNow();
    const seen = fresh || this.seen?.place !== now.place ? null : this.seen;
    const text = [
      seen
        ? contextDelta(seen.blocks, now.blocks)
        : [this.context.trim(), await this.repoDrift()].filter(Boolean).join("\n"),
      !fresh && this.seen?.rules === now.rules ? "" : now.rules,
    ]
      .filter(Boolean)
      .join("\n\n");
    return {
      text,
      sent: () => {
        this.seen = now;
        this.compacted = false;
      },
    };
  }

  /**
   * How the repos stand against the handoff's checkpoint, for a thread about to continue from it:
   * the check it would otherwise spend its first commands on.
   */
  private async repoDrift(): Promise<string> {
    const t = this.sess?.taskId ? await this.loadTask(this.sess.taskId) : null;
    if (!t?.repoState?.length || t.status === "done") return "";
    const here = await this.reposHere(t).catch(() => []);
    const rows = t.repoState.map((then) => {
      const now = here.find((r) => r.name === then.name);
      if (!now) return { same: false, text: `- ${then.name}: not found from this folder` };
      const same = now.branch === then.branch && now.head === then.head && now.dirty === then.dirty;
      const line = `${now.name} ${now.branch} @ ${now.head}, ${now.dirty ? `${now.dirty} uncommitted` : "clean"}`;
      return {
        same,
        text: same
          ? line
          : `- ${line}; the handoff was written at ${then.branch} @ ${then.head}, ${then.dirty ? `${then.dirty} uncommitted` : "clean"}`,
      };
    });
    return rows.every((row) => row.same)
      ? `Repos checked just now, as the handoff's checkpoint left them: ${rows.map((row) => row.text).join("; ")}.`
      : `Repos checked just now, NOT as the handoff's checkpoint left them (reconcile first):\n${rows.map((row) => (row.same ? `- ${row.text}, as it was` : row.text)).join("\n")}`;
  }

  /** Adds a situational rule to a tool's reply, the first time a T3 thread meets the situation. */
  private once(rule: T3OnDemandRule, text: string): string {
    // A Goal's executor works to the Goal's rules, not the per-task ones.
    if (this.sess?.goalId || this.told.has(rule)) return text;
    this.told.add(rule);
    return `${text}\n\n${t3OnDemandRule(rule)}`;
  }
  async setupBoard(a: Record<string, unknown>): Promise<BoardReply> {
    const s = this.sess;
    if (!s || this.ignored) return reply("The board is not available in this folder.");
    const reg = await this.store.loadRegistry();
    const rootPath = norm(str(a.root || s.suggestedRoot || s.cwd));
    const label = str(a.label || base(rootPath));
    if (!isInside(s.cwd, rootPath))
      return reply(`The root ${rootPath} must contain this chat's folder (${s.cwd}).`);
    let b: Board | undefined;
    if (a.action === "attach") {
      const key = str(a.boardId || a.name).toLowerCase();
      b = reg.boards.find((x) => x.id === key || x.name.toLowerCase() === key);
      if (!b)
        return reply(
          `No board "${str(a.boardId || a.name)}". Boards: ${reg.boards.map((x) => x.name).join(", ") || "none"}.`,
        );
      if (!b.roots.some((r) => sameRoot(r.path, rootPath))) b.roots.push({ path: rootPath, label });
    } else {
      const name = str(a.name).trim();
      if (!name)
        return reply(
          "Ask the person for the board name first, then call board_setup again with name.",
        );
      const dup = reg.boards.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (dup)
        return reply(
          `A board named "${dup.name}" already exists. To add this workspace to it, call board_setup with action "attach".`,
        );
      let id = slug(name);
      for (let n = 2; reg.boards.some((x) => x.id === id); n++) id = `${slug(name)}-${n}`;
      b = { id, name, roots: [{ path: rootPath, label }], createdAt: this.now() };
      reg.boards.push(b);
    }
    await this.store.saveRegistry(reg);
    this.reported = true;
    await this.resolve();
    await this.save({});
    await this.rebuildContext();
    const attach = a.action === "attach";
    return reply(
      `${attach ? `Added workspace "${label}" (${rootPath}) to` : "Created"} the ${b.name} board. Workspaces: ${b.roots.map((r) => `${r.label} = ${r.path}`).join(", ")}. You can now create or link tasks with board_link.`,
      `Board: ${attach ? "added this workspace to" : "created"} ${b.name}`,
    );
  }

  async linkTask(a: Record<string, unknown>): Promise<BoardReply> {
    const s = this.sess;
    if (!s || this.ignored) return reply("The board is not available in this folder.");
    if (!this.board) return reply(await this.unassignedHelp());
    const chat = "thread";
    if (a.decline) {
      this.reported = true;
      await this.unlink();
      return reply(`Noted: this ${chat} stays unlinked.`);
    }
    let t: Task | null = null;
    if (a.taskId) t = await this.lookupTask(str(a.taskId));
    if (!t && a.taskId && !a.newTaskTitle) {
      const all = await this.listTasks();
      t = all.find((x) => x.title.toLowerCase() === str(a.taskId).toLowerCase()) ?? null;
      if (!t)
        return reply(
          `No task "${str(a.taskId)}". Active tasks: ${all.map((x) => `${x.id} (${x.title})`).join(", ") || "none"}. Pass newTaskTitle to create one.`,
        );
    }
    if (!t) {
      const title = str(a.newTaskTitle ?? a.taskId, "Untitled task");
      const id = await this.store.freeTaskId(this.boardId, slug(title));
      t = {
        id,
        title,
        description: str(a.description),
        status: "active",
        createdAt: this.now(),
        updatedAt: this.now(),
        lastAction: null,
        items: [],
        sessions: [],
        level: 1,
        parentId: null,
      };
    }
    const led = s.taskId ? await this.loadTask(s.taskId) : null;
    if (led && this.coordinates(led)) {
      const above = await this.store.ancestorsOf(this.boardId, t);
      if (above.some(({ id }) => id === led.id))
        return reply(
          `Not linked: this thread coordinates "${led.title}" and stays the person's chat about it. "${t.title}" gets a thread of its own: call delegate_task with this as its task:\n\n${coordinatedTaskBrief(t.id)}`,
        );
    }
    // Ownership: a module/feature worked on by another workspace copy is blocked unless the
    // person overrides once or takes over; a soft-released one is taken over freely.
    let ownerNote = "";
    let pickupNote = s.taskId === t.id ? s.pickupNote : undefined;
    const holder = await this.ownerHolder(t);
    if (holder?.owner && !sameRoot(holder.owner.root, s.workspace)) {
      const o = holder.owner;
      const said = str(a.personSaid).trim();
      if (a.override && o.state !== "soft" && said.length < 2)
        return reply(
          `BLOCKED: overriding "${holder.title}" (owned by workspace ${o.label}) needs the person's approval. Ask them, then call board_link again with override and personSaid set to their words.`,
        );
      if (o.state === "soft" || a.override === "takeover") {
        const from = o.label;
        if (o.state === "soft" && o.pickup?.length)
          pickupNote = `Picked up "${holder.title}" from workspace ${from}, soft-released at:\n${o.pickup.map((r) => `- ${r.name} · ${r.branch} · ${softReleaseLine(r)} (${repoLine(r)})`).join("\n")}\nBefore continuing: in this workspace, for each repo fetch and check out that branch, confirm HEAD matches (or is a fast-forward of) that commit, and stop if there are uncommitted changes or the branch has diverged. Then continue with the next step.`;
        this.ownerHistory(holder, o.state === "soft" ? "takeover-after-soft-release" : "takeover", {
          from,
          to: s.workspaceLabel,
        });
        holder.owner = {
          root: s.workspace,
          label: s.workspaceLabel,
          state: "owned",
          since: this.now(),
        };
        if (holder !== t) await this.saveTask(holder);
        ownerNote = `Ownership of "${holder.title}" moved from ${from} to ${s.workspaceLabel}.`;
      } else if (a.override === "once") {
        t.overrides = [
          ...(t.overrides ?? []),
          {
            workspace: s.workspaceLabel,
            at: this.now(),
            session: s.sessionId,
            said: said || "via /task --override",
          },
        ];
        ownerNote = `Working here by a one-time override: "${holder.title}" stays owned by workspace ${o.label}. Coordinate branches with that copy.`;
      } else {
        const blocked = `BLOCKED: "${holder.title}" is owned by workspace ${o.label} (since ${new Date(o.since).toISOString().slice(0, 10)}). ${chat === "thread" ? "Threads" : "Chats"} in ${s.workspaceLabel} can't pick it up without the person's say-so. Ask them: (1) override once — call board_link again with override "once"; (2) take over — override "takeover" (ownership moves here); (3) leave it.`;
        return reply(this.board.boardMode ? this.once("ownership", blocked) : blocked);
      }
    } else if (!holder && this.claimOnLink) {
      const node = await this.ownerNodeOf(t);
      // Only modules are claimed automatically; a master task is owned only when set on purpose.
      if (levelOf(node) === 2) {
        const target = node.id === t.id ? t : node;
        target.owner = {
          root: s.workspace,
          label: s.workspaceLabel,
          state: "owned",
          since: this.now(),
        };
        this.ownerHistory(target, "claimed", { to: s.workspaceLabel });
        if (target !== t) await this.saveTask(target);
      }
    }
    this.reported = true;
    if (a.description && !t.description) t.description = str(a.description);
    const left = s.taskId && s.taskId !== t.id ? await this.loadTask(s.taskId) : null;
    if (left && this.coordinates(left))
      ownerNote = `${ownerNote} It no longer coordinates "${left.title}".`.trim();
    this.sess = await setSessionTask(
      this.store,
      this.boardId,
      { ...s, pickupNote, autoLinked: undefined, heartbeatAt: this.now() },
      t,
    );
    await this.rebuildContext();
    const linkedLine = `Linked this ${chat} to the task.${ownerNote ? ` ${ownerNote}` : ""}`;
    // The rest of this turn needs the rules now, not at the next turn.
    const drift = await this.repoDrift();
    const text = `${linkedLine}\n\n${this.context}${drift ? `\n${drift}` : ""}\n\n${this.rules}`;
    return reply(
      ownerNote && this.boardModeOn ? this.once("ownership", text) : text,
      `Board: linked to ${t.title}`,
    );
  }

  /** Unlinks the chat from its task (the person's `/task off`, or the UI's unlink). */
  async unlink(): Promise<BoardReply> {
    if (this.sess && this.board && !this.ignored) {
      this.sess = await setSessionTask(
        this.store,
        this.board.id,
        { ...this.sess, heartbeatAt: this.now() },
        null,
      );
    } else {
      await this.save({ taskId: null, linkDeclined: true });
    }
    await this.rebuildContext();
    return reply(`This thread is no longer linked to a task.`);
  }

  private async requireTask(a: Record<string, unknown>): Promise<Task | string> {
    if (!this.board)
      return "This chat is not on a board yet: ask the person, then call board_setup.";
    const id = a.taskId ? str(a.taskId) : this.sess?.taskId;
    if (!id) return "This chat is not linked to a task: call board_link first.";
    const t = await this.lookupTask(id);
    if (!t) return `No task "${id}".`;
    // Writes respect ownership too: another workspace's module needs an override for this chat.
    const holder = await this.ownerHolder(t);
    if (
      holder?.owner &&
      holder.owner.state === "owned" &&
      !sameRoot(holder.owner.root, this.sess?.workspace) &&
      !this.hasOverride(t)
    )
      return `BLOCKED: "${holder.title}" is owned by workspace ${holder.owner.label}. This chat (workspace ${this.sess?.workspaceLabel}) may not change it unless the person agrees to an override — ask them, then call board_link with override and personSaid.`;
    return t;
  }

  private lastAction(text: string) {
    return {
      text: clip(text, 300),
      sessionId: this.sess?.sessionId ?? "",
      workspaceLabel: this.sess?.workspaceLabel ?? "",
      at: this.now(),
    };
  }

  /** The folders the task's threads worked in, the latest first, with the repo each one is in. */
  private async checkoutsOf(t: Task): Promise<ReadonlyArray<Checkout>> {
    const refs = new Set(t.sessions.map(({ sessionId }) => sessionId));
    const threads = (await this.store.listSessions(this.boardId))
      .filter((x) => x.taskId === t.id || refs.has(x.sessionId))
      .toSorted((a, b) => b.updatedAt - a.updatedAt);
    const folders = [...new Set(threads.map(({ cwd }) => cwd))];
    return Promise.all(
      folders.map(async (cwd) => ({
        cwd,
        repo: (await this.git.repo?.(cwd).catch(() => null)) ?? null,
      })),
    );
  }

  /**
   * The repos a task is finished in. Another thread marking it done (its coordinator) stands on
   * its own branch, which says nothing about the work: the checkout it was done in does.
   */
  private async doneRepos(t: Task, worked: ReadonlyArray<Checkout>): Promise<RepoState[]> {
    const mine = await this.reposFor(t);
    if (this.sess?.taskId === t.id) return mine;
    const left = worked.find(({ repo }) => repo && mine.some(({ name }) => name === repo.name));
    if (!left?.repo || mine.some(({ repo }) => repo === left.repo?.repo)) return mine;
    const state = await this.git.state(left.cwd).catch(() => null);
    return state ? mine.map((repo) => (repo.name === state.name ? state : repo)) : mine;
  }

  /** Why `t` can't be marked done yet, or null: open blocker and mandatory decisions hold it. */
  private heldFromDone(t: Task, all: ReadonlyArray<Task>): string | null {
    const holding = holdingDecisions(t, all);
    if (holding.length === 0) return null;
    return `Not done: "${t.title}" has open decisions to settle first: ${holding
      .slice(0, 5)
      .map((d) => `${d.id} "${clip(d.title, 80)}" (${decisionType(d)})`)
      .join(
        "; ",
      )}. A blocker needs the person's verdict; a mandatory one can also be skipped when the person says so (board_decision {action: "skip", id}).`;
  }

  /** The person stopped this thread's Goal from the app: let go of what the thread held for it. */
  async leaveGoal(goal: Goal): Promise<void> {
    if (this.sess?.goalId !== goal.id) return;
    if (goal.executor === this.sess.sessionId) await this.releaseGoalHolds(goal);
    await this.save({ goalId: undefined, goalGroup: undefined });
    await this.rebuildContext();
  }

  private actor(): EditActor {
    return { by: this.sess?.sessionId ?? "t3" };
  }

  private newId(prefix: string, upper = false, suffixMax = 0): string {
    const t = this.now().toString(36);
    return `${prefix}${upper ? t.toUpperCase() : t}${suffixMax ? this.store.clock.random(suffixMax) : ""}`;
  }

  /** Reading finished work changes none of it, so another workspace's module takes a review too. */
  private async reviewDone(id: string, review: Record<string, unknown>): Promise<BoardReply> {
    const t = this.board ? await this.lookupTask(id) : null;
    if (!t) return reply(`No task "${id}".`);
    if (t.status !== "done") return reply(`"${t.title}" is not done: there is nothing to review.`);
    const note = clip(str(review.note).trim(), 300);
    if (typeof review.ok !== "boolean" || !note)
      return reply("A review needs ok (true or false) and a note saying what was found.");
    const repos = (await this.reposFor(t)).map(({ repo, name, head }) => ({ repo, name, head }));
    const at = this.now();
    t.doneEvidence = {
      ...(t.doneEvidence ?? { repos: [], files: t.files ?? [], at }),
      review: { ok: review.ok, note, repos, at, by: this.sess?.sessionId },
    };
    await this.saveTask(t);
    this.forgetDoneCheck(t);
    return reply(`Review recorded for "${t.title}": ${(await this.doneCheck(t)).text}`);
  }

  async updateTask(a: Record<string, unknown>): Promise<BoardReply> {
    if (typeof a.review === "object" && a.review !== null)
      return this.reviewDone(
        str(a.taskId) || (this.sess?.taskId ?? ""),
        a.review as Record<string, unknown>,
      );
    const t = await this.requireTask(a);
    if (typeof t === "string") return reply(t);
    const by = this.sess?.sessionId;
    if (a.lastAction) {
      t.lastAction = this.lastAction(str(a.lastAction));
      this.lastActionSetThisTurn = true;
    }
    if (a.description) t.description = str(a.description);
    if (a.title) t.title = str(a.title);
    const wasDone = t.status === "done";
    if (a.status === "done" && !wasDone) {
      const held = this.heldFromDone(t, await this.listTasks());
      if (held) return reply(held);
    }
    if (a.status === "active" || a.status === "paused" || a.status === "done") t.status = a.status;
    let evidence = "";
    if (!wasDone && t.status === "done") {
      const worked = await this.checkoutsOf(t);
      const repos = await this.doneRepos(t, worked);
      t.doneEvidence = doneEvidence(
        { ...t, files: filesAsIn(t, repos, worked) },
        repos,
        this.now(),
      );
      leftStates.clear();
      evidence = evidenceLine(t.doneEvidence);
    } else if (wasDone && t.status !== "done") delete t.doneEvidence;
    const delegated =
      wasDone !== (t.status === "done")
        ? await syncDelegatedSteps(
            this.store,
            this.boardId,
            t,
            this.sess?.assistant ? null : this.sess,
          )
        : [];
    if (Array.isArray(a.services)) t.services = [...new Set(a.services.map(String))];
    if (a.mainService !== undefined) t.mainService = a.mainService ? str(a.mainService) : null;
    if (a.kind === "feature" || a.kind === "backlog") t.kind = a.kind;
    if (typeof a.foundIn === "string") {
      if (a.foundIn.trim()) t.foundIn = a.foundIn.trim();
      else delete t.foundIn;
    }
    let linked = "";
    if (typeof a.branch === "object" && a.branch !== null) {
      const b = a.branch as Record<string, unknown>;
      const done = setBranchLink(
        t,
        str(b.repo),
        str(b.branch),
        b.remove !== true,
        this.now(),
        hiddenBranchesOf(this.board ?? undefined),
      );
      if (typeof done === "string") return reply(done);
      linked = ` ${done.message}`;
    }
    let proposed = "";
    if (typeof a.proposePhase === "object" && a.proposePhase !== null) {
      const p = a.proposePhase as Record<string, unknown>;
      const name = str(p.name).trim().slice(0, PHASE_NAME_CHARS);
      if (!name) return reply("proposePhase needs a name.");
      const chain = [t, ...(await this.store.ancestorsOf(this.boardId, t))];
      const holder = chain.find((x) => levelOf(x) < 3 && flowOf(x) === "phases");
      if (!holder)
        return reply("Not proposed: no feature or module above this task runs in Phases flow.");
      holder.proposedPhases = [
        ...(holder.proposedPhases ?? []),
        {
          id: this.newId("pp-", false, 99),
          name,
          why: str(p.why).trim().slice(0, PHASE_TEXT_CHARS),
          from: t.id,
          at: this.now(),
        },
      ];
      if (holder !== t) await this.saveTask(holder);
      proposed = ` Proposed phase "${name}" on "${holder.title}": it waits for the person to add or dismiss it.`;
    }
    if (typeof a.mergeRequest === "string") {
      const url = a.mergeRequest.trim();
      if (url && !/^https?:\/\/\S+$/.test(url))
        return reply("mergeRequest takes the merge request's link.");
      // A task's request is its module's: one request carries the module's branch.
      const up = levelOf(t) === 3 ? (await this.store.ancestorsOf(this.boardId, t))[0] : undefined;
      const holder = up ?? t;
      if (url) holder.mergeRequest = url;
      else delete holder.mergeRequest;
      if (up) await this.saveTask(up);
    }
    for (const it of (Array.isArray(a.add) ? a.add : []) as Array<{
      kind?: unknown;
      text?: unknown;
    }>) {
      if (it.kind === "decision") {
        t.decisions = [
          ...(t.decisions ?? []),
          {
            id: this.newId("D-", true, 9),
            title: str(it.text),
            description: "",
            level: levelOf(t),
            raisedFrom: null,
            refs: [],
            options: "",
            verdict: "",
            status: "open",
            at: this.now(),
            by,
          },
        ];
        continue;
      }
      const kind: ItemKind = it.kind === "mandatory" ? "mandatory" : "todo";
      t.items.push({
        id: this.newId(kind[0] ?? "t", false, 99),
        kind,
        text: str(it.text),
        done: false,
        at: this.now(),
        by,
      });
    }
    for (const id of (Array.isArray(a.resolve) ? a.resolve : []) as unknown[]) {
      const it = t.items.find((i) => i.id === id);
      if (it) it.done = true;
    }
    if (a.lastAction || a.status || (Array.isArray(a.resolve) && a.resolve.length > 0))
      stampProgress(t, await this.readPlan(t.id), this.now());
    await this.saveTask(t);
    await this.rebuildContext();
    return reply(
      `Board updated for "${t.title}". Open items: ${t.items.filter((i) => !i.done).length}.${linked}${proposed}${delegated.length ? ` ${t.status === "done" ? "Ticked" : "Reopened"} the parent step it took over (${delegated.join(", ")}).` : ""}${evidence ? ` ${evidence}` : ""}${!wasDone && t.status === "done" ? `${await this.leftoversOf(t)}${await this.moveUpAtDone(t)}${this.knowledgeHint()}` : ""}`,
    );
  }

  async savePlan(a: Record<string, unknown>): Promise<BoardReply> {
    const t = await this.requireTask(a);
    if (typeof t === "string") return reply(t);
    const md = str(a.markdown);
    if (!md.trim()) return reply("markdown is empty: nothing saved.");
    this.worked(t, await this.readPlan(t.id), md);
    await this.store.io.write(this.store.planPath(this.boardId, t.id), md);
    stampProgress(t, md, this.now());
    await this.saveTask(t);
    await this.rebuildContext();
    const nx = nextStep(md);
    return reply(`Plan saved for "${t.title}".${nx ? ` Next step: ${nx.id} – ${nx.text}.` : ""}`);
  }

  private byLine(): string {
    const s = this.sess;
    return `thread ${s?.sessionId ?? "?"} in ${s?.workspaceLabel ?? "?"}${s?.subfolder ? `/${s.subfolder}` : ""}`;
  }

  /**
   * Finishes a plan step in one call: the step note, the rewritten living handoff (when given)
   * and the tick, so an interrupted chat never leaves the checklist and the handoff pointing at
   * different next actions. Safe to retry: every write replaces, and ticking is idempotent.
   */
  async writeHandoff(
    a: Record<string, unknown>,
    t3Checkpoint?: string,
    t3RunId?: string,
  ): Promise<BoardReply> {
    if (a.taskId) await this.adopt(str(a.taskId), "recorded work on it");
    if (this.sess?.autoLinked) await this.save({ autoLinked: undefined });
    const t = await this.requireTask(a);
    if (typeof t === "string") return reply(t);
    const step = safeFileName(str(a.step)) || `note-${this.now()}`;
    const s = this.sess;
    const living = str(a.handoff).trim();
    if (t3RunId) await this.notePendingCheckpoint(t3RunId, t.id, step, !!living);
    const header = `<!-- by ${this.byLine()}${s?.branch ? ` (${s.branch})` : ""}, ${stamp(this.now())}${checkpointMarker(t3Checkpoint, t3RunId)} -->\n`;
    await this.store.io.write(
      this.store.stepHandoffPath(this.boardId, t.id, step),
      header + str(a.markdown),
    );
    const repos = living ? await this.writeLiving(t, living, t3Checkpoint, t3RunId) : [];
    let plan = await this.readPlan(t.id);
    if (plan && a.markStepDone !== false) {
      const before = plan;
      plan = tickStep(plan, step);
      this.worked(t, before, plan);
      await this.store.io.write(this.store.planPath(this.boardId, t.id), plan);
    }
    t.lastAction = this.lastAction(
      str(a.lastAction ?? `Finished ${step}: ${firstPara(str(a.markdown))}`),
    );
    this.lastActionSetThisTurn = true;
    stampProgress(t, plan, this.now());
    await this.saveTask(t);
    await this.rebuildContext();
    const nx = nextStep(plan);
    return reply(
      `Handoff ${step} saved.${nx ? ` Next step: ${nx.id} – ${nx.text}.` : ` No unticked steps left.${await this.lastStepHint(t)}`}${
        living
          ? ` Living handoff rewritten: ${this.livingPath(t.id)}.${repos.length ? `\nRepo state recorded:\n${repos.map((r) => `- ${repoLine(r)}`).join("\n")}` : ""}`
          : " The living handoff was not rewritten and still describes the state before this step: pass handoff next time, or rewrite it now with board_checkpoint."
      }${this.knowledgeHint()}`,
    );
  }

  /** A task whose steps are all ticked still counts as open until someone marks it done. */
  private async lastStepHint(t: Task): Promise<string> {
    if (t.status === "done" || levelOf(t) < 3) return "";
    const above = await this.store.ancestorsOf(this.boardId, t);
    const commit = above.some((x) => x.coordinator) ? "commit it and " : "";
    return ` If the task is complete, ${commit}mark it done with board_update {status: "done"}; if not, add what is left as a step.`;
  }

  /** At done, the item's own facts help no thread unless they move up to where work goes on. */
  private async moveUpAtDone(t: Task): Promise<string> {
    const own = (t.docs ?? []).filter((d) => d.kind === KNOWLEDGE_KIND);
    const parent = own.length && t.parentId ? await this.loadTask(t.parentId) : null;
    if (!parent) return "";
    const full = moveUpRefusal(parent);
    return `
Its Knowledge (${own.map((d) => `${d.id} "${d.title}"`).join(", ")}) reaches no thread once it is done: ask the person which, if any, to move up to ${LEVEL_NAME[levelOf(parent)]} "${parent.title}" (board_doc action "move", id).${full ? ` ${full}` : ""}`;
  }

  /** Once per thread, where work ends a step: a reusable find is worth keeping for the next. */
  private knowledgeHint(): string {
    if (this.knowledgeTold) return "";
    this.knowledgeTold = true;
    return `\nIf this work found a reusable fact (where a kit, account or cert lives, what is already live), offer to keep it as Knowledge: board_doc kind "${KNOWLEDGE_KIND}", level 2 for its module.`;
  }

  /** Files a finished task touched outside every folder of the board: leftovers later work can't find. */
  private async leftoversOf(t: Task): Promise<string> {
    // The checkouts of the task's threads (worktrees) are the board's folder under other paths.
    const copies = (await this.checkoutsOf(t)).map(({ cwd }) => cwd);
    const own = this.sess ? [this.sess.cwd] : [];
    const roots = [...(this.board?.roots ?? []).map((root) => root.path), ...copies, ...own];
    const outside = (t.files ?? []).filter((file) => !roots.some((root) => isInside(file, root)));
    if (outside.length === 0) return "";
    return `\n${outside.length} file(s) it touched are outside the board's folders (${outside.slice(0, 3).join(", ")}${outside.length > 3 ? ", …" : ""}): offer to move them into the kit, or record where they are as Knowledge.`;
  }

  async createTask(a: Record<string, unknown>): Promise<BoardReply> {
    if (!this.board) return reply(await this.unassignedHelp());
    // Work with no place in the tree is how boards fill with unmapped tasks.
    if (!a.parentId && !a.topLevel)
      return reply(
        "Not created: a new item needs a parent. Pass parentId (board_find lists the features and modules), or topLevel: true when the person wants a new feature or master task.",
      );
    // A step handed to a subtask matches its own step; anything else is checked for a duplicate.
    if (!a.createAnyway && !a.fromStep) {
      // Every word of the title has to be there: "Add mode()" is not "Add max()".
      const { lines } = await findOnBoard(this.store, this.boardId, str(a.title), { every: true });
      const similar = lines.slice(0, 3);
      if (similar.length > 0)
        return reply(
          `Not created: the board may already have this.\n${similar.join("\n")}\nIf one of these is it, link or extend it (a planned step becomes a task with fromStep). If none is, call board_create_task again with createAnyway: true.`,
        );
    }
    let t: Task;
    try {
      t = await createTask(
        this.store,
        this.boardId,
        {
          title: str(a.title),
          parentId: a.parentId ? str(a.parentId) : null,
          description: str(a.description),
          kind: a.kind === "backlog" ? "backlog" : undefined,
          services: Array.isArray(a.services) ? a.services.map(String) : undefined,
          mainService: a.mainService ? str(a.mainService) : undefined,
          bug: !!a.bug,
          fixes: a.fixes ? str(a.fixes) : undefined,
          plan: a.plan ? str(a.plan) : undefined,
          fromStep: a.fromStep ? str(a.fromStep) : undefined,
          phase: a.phase ? str(a.phase) : undefined,
          foundDuring: this.sess?.taskId,
        },
        this.actor(),
      );
    } catch (error) {
      if (error instanceof BoardEditError) return reply(error.message);
      throw error;
    }
    const level = levelOf(t);
    const par = t.parentId ? await this.loadTask(t.parentId) : null;
    this.reported = true;
    // A chat on no task moves along the items it creates: a module, then the task under it.
    await this.adopt(t.id, "created it");
    await this.rebuildContext();
    const pickUp =
      this.sess?.taskId === t.id ? "" : ` Start it with Continue in new thread on task ${t.id}.`;
    const created = `Created Level ${level} ${LEVEL_NAME[level]} "${t.title}" (id ${t.id})${par ? ` under "${par.title}"` : ""}.${pickUp}`;
    return reply(this.boardModeOn ? this.once("outOfScope", created) : created);
  }

  async promoteTask(a: Record<string, unknown>): Promise<BoardReply> {
    const t = await this.requireTask(a);
    if (typeof t === "string") return reply(t);
    let par: Task | null;
    try {
      par = await promoteTask(this.store, this.boardId, t);
    } catch (error) {
      if (error instanceof BoardEditError) return reply(error.message);
      throw error;
    }
    await this.rebuildContext();
    return reply(
      `Promoted "${t.title}" to Level ${levelOf(t)} (${LEVEL_NAME[levelOf(t)]})${t.parentId ? ` under ${t.parentId}` : ""}. It keeps its plan, handoffs and chats; ${par ? `"${par.title}" stays reachable as a former parent. ` : ""}You can now create subtasks under it with board_create_task (fromStep turns a plan step into one).`,
    );
  }

  /**
   * Rewrites the living handoff. `t3Checkpoint` is the T3 checkpoint ref of the turn it was
   * written in, when the host has one; it goes in the header so the handoff points at exact code.
   */
  async checkpoint(
    a: Record<string, unknown>,
    t3Checkpoint?: string,
    t3RunId?: string,
  ): Promise<BoardReply> {
    if (a.taskId) await this.adopt(str(a.taskId), "recorded work on it");
    const t = await this.requireTask(a);
    if (typeof t === "string") return reply(t);
    const md = str(a.markdown).trim();
    if (!md) return reply("markdown is empty: nothing saved.");
    if (t3RunId) await this.notePendingCheckpoint(t3RunId, t.id, null, true);
    const repos = await this.writeLiving(t, md, t3Checkpoint, t3RunId);
    if (a.lastAction) {
      t.lastAction = this.lastAction(str(a.lastAction));
      this.lastActionSetThisTurn = true;
    }
    await this.saveTask(t);
    await this.rebuildContext();
    return reply(
      `Living handoff saved: ${this.livingPath(t.id)}${repos.length ? `\nRepo state recorded:\n${repos.map((r) => `- ${repoLine(r)}`).join("\n")}` : ""}\n${resumeHint(t.id)}`,
    );
  }

  /** Rewrites the living handoff and records repo state on `t` (the caller saves the task). */
  private async writeLiving(
    t: Task,
    md: string,
    t3Checkpoint?: string,
    t3RunId?: string,
  ): Promise<RepoState[]> {
    const header = `<!-- living handoff, rewritten in place · last by ${this.byLine()}, ${stamp(this.now())}${checkpointMarker(t3Checkpoint, t3RunId)} -->\n`;
    await this.store.io.write(this.livingPath(t.id), header + md + "\n");
    const repos = await this.reposFor(t).catch(() => [] as RepoState[]);
    if (repos.length) t.repoState = repos;
    noteBranches(t, repos, this.sess?.workspaceLabel, this.now());
    if (this.sess?.pickupNote) await this.save({ pickupNote: undefined });
    return repos;
  }

  private async notePendingCheckpoint(
    runId: string,
    taskId: string,
    step: string | null,
    living: boolean,
  ) {
    const path = this.pendingCheckpointPath(runId);
    const notes = await this.store.readJson<PendingCheckpoint[]>(path, []);
    notes.push({ boardId: this.boardId, taskId, step, living });
    await this.store.writeJson(path, notes);
  }

  private pendingCheckpointPath(runId: string): string {
    return `${this.store.home}/pending-handoff-checkpoints/${encodeURIComponent(runId)}.json`;
  }

  async attachCheckpoint(runId: string, checkpoint: string | null): Promise<void> {
    const path = this.pendingCheckpointPath(runId);
    const notes = await this.store.readJson<PendingCheckpoint[] | null>(path, null);
    if (notes === null) return;
    const files = new Set(
      notes.flatMap(({ boardId, taskId, step, living }) => [
        ...(step ? [this.store.stepHandoffPath(boardId, taskId, safeFileName(step))] : []),
        ...(living ? [this.store.livingPath(boardId, taskId)] : []),
      ]),
    );
    const marker = checkpointMarker(undefined, runId);
    for (const file of files) {
      const text = await this.store.readText(file);
      const end = text.indexOf(" -->\n");
      if (text.startsWith("<!-- ") && end >= 0 && text.slice(0, end).endsWith(marker))
        await this.store.io.write(
          file,
          text.slice(0, end - marker.length) +
            checkpointMarker(checkpoint ?? undefined, undefined) +
            text.slice(end),
        );
    }
    await this.store.io.remove?.(path);
  }

  async fileDecision(a: Record<string, unknown>): Promise<BoardReply> {
    const cur = await this.requireTask(a);
    if (typeof cur === "string") return reply(cur);
    if (a.action === "add" || !a.action) {
      let filed: { readonly decision: Decision; readonly owner: Task };
      try {
        filed = await addDecision(
          this.store,
          this.boardId,
          cur,
          {
            title: str(a.title),
            description: str(a.description),
            options: str(a.options),
            refs: Array.isArray(a.refs) ? a.refs.map(String) : [],
            level: Number(a.level ?? levelOf(cur)),
            type: DECISION_TYPES.find((type) => type === a.type),
            recommendation: a.recommendation
              ? {
                  r: a.r ? str(a.r) : undefined,
                  area: str(a.area),
                  lldCheck: str(a.lldCheck),
                  register: a.register ? str(a.register) : null,
                }
              : undefined,
          },
          this.actor(),
        );
      } catch (error) {
        if (error instanceof BoardEditError) return reply(error.message);
        throw error;
      }
      const { decision: d, owner } = filed;
      await this.rebuildContext();
      return reply(
        this.once(
          "decisions",
          d.rec
            ? `Recommendation ${d.rec.r} (${d.id}) recorded at Level ${d.level} on "${owner.title}"${d.rec.register ? ` — also add it to the ${d.rec.register} register as ${d.rec.r}` : ""}. Name ${d.rec.r} in your reply. It stays open until the person records the team's decision.`
            : `Decision ${d.id} filed at Level ${d.level} on "${owner.title}"${d.raisedFrom ? `, mapped to "${cur.title}" where it was raised` : ""}. It is open until the person records a verdict.`,
        ),
      );
    }
    // decide / update / drop: find it on this task, its parents, or (by id) anywhere on the board
    const id = str(a.id);
    const found = await findDecision(this.store, this.boardId, cur, id);
    if (!found) return reply(`No decision "${id}".`);
    const { decision: d, owner } = found;
    if (a.title) d.title = str(a.title);
    if (a.description) d.description = str(a.description);
    if (a.options) d.options = str(a.options);
    if (Array.isArray(a.refs)) d.refs = a.refs.map(String);
    const type = DECISION_TYPES.find((known) => known === a.type);
    if (type) d.type = type;
    if (a.action === "implemented") {
      if (!d.rec) return reply("Only recommendations have a How implemented record.");
      const opt = (k: string) => (a[k] === undefined ? undefined : str(a[k]));
      d.rec.implemented = {
        problem: opt("problem"),
        approach: opt("approach"),
        api: opt("api"),
        code: opt("code"),
        tests: opt("tests"),
        at: this.now(),
      };
    }
    if (a.action === "skip" && decisionType(d) === "blocker")
      return reply("A blocker can't be skipped: it needs the person's verdict.");
    if (
      a.action === "decide" ||
      a.action === "drop" ||
      a.action === "skip" ||
      a.action === "reopen"
    )
      settleDecision(this.store, d, a.action, str(a.verdict));
    await this.saveTask(owner);
    await this.rebuildContext();
    return reply(`Decision ${d.id} on "${owner.title}" is now ${d.status}.`);
  }

  async saveMasterPlan(a: Record<string, unknown>): Promise<BoardReply> {
    const t = await this.requireTask(a);
    if (typeof t === "string") return reply(t);
    const anc = await this.store.ancestorsOf(this.boardId, t);
    const master = levelOf(t) === 1 ? t : (anc[anc.length - 1] ?? t);
    const md = str(a.markdown).trim();
    if (!md) return reply("markdown is empty: nothing saved.");
    await this.store.io.write(this.masterPath(master.id), md + "\n");
    await this.saveTask(master);
    await this.rebuildContext();
    return reply(
      `Master plan saved for "${master.title}": ${this.masterPath(master.id)}. Break it down with board_create_task (modules, then tasks), each tied to a part of this plan.`,
    );
  }

  /** Offers to move up this item's entries that other branches of its parent keep looking up. */
  private async moveUpLines(t: Task): Promise<string[]> {
    const own = (t.docs ?? []).filter(
      (d) => d.kind === KNOWLEDGE_KIND && (d.foundBy?.length ?? 0) > 1,
    );
    if (own.length === 0) return [];
    const byId = new Map((await this.listTasks()).map((x) => [x.id, x]));
    return own.flatMap((d) => {
      const parent = moveUpTarget(d, t, byId);
      if (!parent) return [];
      const full = moveUpRefusal(parent);
      return [
        `Move up? Threads under ${d.foundBy?.length} other items found "${d.title}" (${d.id}) by search: offer the person to move it to ${LEVEL_NAME[levelOf(parent)]} "${parent.title}", where they all start with it (board_doc action "move", id ${d.id}).${full ? ` ${full}` : ""}`,
      ];
    });
  }

  /** Moves a Knowledge entry, wherever on the board it is, up to its item's parent, on the person's yes. */
  private async moveKnowledge(a: Record<string, unknown>): Promise<BoardReply> {
    const id = str(a.id).trim();
    const owner = (await this.listTasks()).find((t) =>
      (t.docs ?? []).some((d) => d.id === id && d.kind === KNOWLEDGE_KIND),
    );
    if (!owner) return reply(`No knowledge entry "${id}". board_read shows an item's entries.`);
    const parent = owner.parentId ? await this.loadTask(owner.parentId) : null;
    if (!parent) return reply(`"${owner.title}" is a top item: there is no parent to move it to.`);
    const replace = str(a.replace).trim() || undefined;
    const capped = moveUpRefusal(parent, replace);
    if (capped) return reply(capped);
    const title = (owner.docs ?? []).find((d) => d.id === id)?.title ?? id;
    if (!(await this.confirmedByPerson("board_doc", a)))
      return reply(
        `Not moved yet: the person has to agree first. Ask them whether to move "${title}" from "${owner.title}" up to ${LEVEL_NAME[levelOf(parent)]} "${parent.title}"${replace ? `, replacing ${replace}` : ""}. ${askFirst("board_doc")}`,
      );
    try {
      await moveKnowledgeUp(this.store, this.boardId, owner, id, {
        replace,
        note: str(a.note).trim() || undefined,
      });
    } catch (error) {
      if (error instanceof BoardEditError) return reply(error.message);
      throw error;
    }
    await this.rebuildContext();
    return reply(
      `Moved knowledge "${title}" up to ${LEVEL_NAME[levelOf(parent)]} "${parent.title}"${replace ? ` in place of ${replace}` : ""}; every thread under it starts with it.`,
    );
  }

  async mapDoc(a: Record<string, unknown>): Promise<BoardReply> {
    if (a.action === "move") return this.moveKnowledge(a);
    const cur = await this.requireTask(a);
    if (typeof cur === "string") return reply(cur);
    const chain = [cur, ...(await this.store.ancestorsOf(this.boardId, cur))];
    if (a.action === "remove") {
      for (const t of chain)
        if ((t.docs ?? []).some((d) => d.id === a.id)) {
          t.docs = (t.docs ?? []).filter((d) => d.id !== a.id);
          await this.saveTask(t);
          await this.rebuildContext();
          return reply(`Removed ${str(a.id)} from "${t.title}".`);
        }
      return reply(`No doc "${str(a.id)}".`);
    }
    if (a.kind === KNOWLEDGE_KIND) return this.saveKnowledge(cur, chain, a);
    const ref = str(a.ref).trim();
    if (!ref) return reply("ref (a path or URL) is required.");
    const want = Number(a.level ?? levelOf(cur));
    const owner = chain.find((x) => levelOf(x) <= want) ?? chain[chain.length - 1] ?? cur;
    const title = str(a.title).trim() || ref.split(/[\\/]/).pop() || ref;
    const d = {
      id: this.newId("doc-"),
      kind: str(a.kind, "Reference"),
      title,
      ref,
      note: str(a.note),
      at: this.now(),
      by: this.sess?.sessionId,
    };
    owner.docs = [...(owner.docs ?? []), d];
    await this.saveTask(owner);
    await this.rebuildContext();
    return reply(
      `Mapped [${d.kind}] ${title} to ${LEVEL_NAME[levelOf(owner)]} "${owner.title}" (${d.id}).`,
    );
  }

  /**
   * A fact every thread under an item starts with: saved, or rewritten in place by `id` wherever
   * on the chain it lives, only on the person's yes, since it steers every later thread there.
   * A rewrite keeps what it leaves out.
   */
  private async saveKnowledge(
    cur: Task,
    chain: ReadonlyArray<Task>,
    a: Record<string, unknown>,
  ): Promise<BoardReply> {
    const replaces = str(a.id).trim() || undefined;
    const kept = (task: Task) => (task.docs ?? []).find((d) => d.id === replaces);
    const found = replaces ? chain.find(kept) : undefined;
    if (replaces && !found)
      return reply(`No knowledge entry "${replaces}" on "${cur.title}" or the items above it.`);
    const old = found && kept(found);
    const want = Number(a.level ?? levelOf(cur));
    const owner = found ?? chain.find((x) => levelOf(x) <= want) ?? chain[chain.length - 1] ?? cur;
    const ref = str(a.ref).trim() || old?.ref || "";
    const title = str(a.title).trim() || old?.title || ref.split(/[\\/]/).pop() || "";
    if (!title) return reply("A knowledge entry needs a title, or a ref to name it by.");
    const note = str(a.note).trim() || old?.note?.trim() || "";
    const refused = knowledgeRefusal(owner, { note, title, ref, replaces });
    if (refused) return reply(refused);
    if (!(await this.confirmedByPerson("board_doc", a)))
      return reply(
        `Not saved yet: the person has to agree first. Show them the entry ("${title}": ${note}) and ask whether to keep it on ${LEVEL_NAME[levelOf(owner)]} "${owner.title}". ${askFirst("board_doc")}`,
      );
    const entry = {
      id: replaces ?? this.newId("doc-"),
      kind: KNOWLEDGE_KIND,
      title,
      ref,
      note,
      at: this.now(),
      by: this.sess?.sessionId,
      workspace: this.sess?.workspaceLabel || undefined,
      checkedAt: this.now(),
    };
    owner.docs = replaces
      ? (owner.docs ?? []).map((d) => (d.id === replaces ? entry : d))
      : [...(owner.docs ?? []), entry];
    await this.saveTask(owner);
    await this.rebuildContext();
    return reply(
      `${replaces ? "Rewrote" : "Saved"} knowledge "${title}" on ${LEVEL_NAME[levelOf(owner)]} "${owner.title}" (${entry.id}); threads under it start with it.`,
    );
  }

  async linkTasks(a: Record<string, unknown>): Promise<BoardReply> {
    const cur = await this.requireTask(a);
    if (typeof cur === "string") return reply(cur);
    let linked: { readonly from: Task; readonly to: Task; readonly type: LinkType };
    try {
      linked = await setTaskLink(
        this.store,
        this.boardId,
        cur,
        {
          to: str(a.to),
          type: str(a.type, "related"),
          note: str(a.note),
          remove: a.action === "remove",
        },
        this.actor(),
      );
    } catch (error) {
      if (error instanceof BoardEditError)
        return reply(
          error.message.startsWith("No task")
            ? `${error.message} Use board_find to look it up.`
            : error.message,
        );
      throw error;
    }
    await this.rebuildContext();
    return reply(
      a.action === "remove"
        ? "Removed the link."
        : `Linked: "${linked.from.title}" ${linked.type.replace("_", " ")} "${linked.to.title}".`,
    );
  }

  /** Points a slot at a build made in this chat's checkout. */
  async setSlot(a: Record<string, unknown>): Promise<BoardReply> {
    if (!this.board || !this.sess) return reply("This chat is on no board.");
    try {
      const { message } = await setSlot(
        this.store,
        this.boardId,
        {
          slot: str(a.slot),
          version: str(a.version),
          ref: a.ref === undefined ? undefined : str(a.ref),
          dir: this.sess.cwd,
          note: a.note === undefined ? undefined : str(a.note),
        },
        this.actor(),
        this.git,
      );
      const fresh = (await this.store.loadRegistry()).boards.find((b) => b.id === this.boardId);
      this.board.slots = fresh?.slots;
      await this.rebuildContext();
      return reply(message);
    } catch (error) {
      if (error instanceof BoardEditError) return reply(error.message);
      throw error;
    }
  }

  async moveTask(a: Record<string, unknown>): Promise<BoardReply> {
    const t = await this.requireTask(a);
    if (typeof t === "string") return reply(t);
    let par: Task | null;
    try {
      par = await moveTask(this.store, this.boardId, t, a.parentId ? str(a.parentId) : null);
    } catch (error) {
      if (error instanceof BoardEditError) return reply(error.message);
      throw error;
    }
    await this.rebuildContext();
    return reply(
      `Moved "${t.title}" to ${par ? `"${par.title}" (now Level ${t.level})` : "the top level (master task)"}.`,
    );
  }

  /** The person's phase controls from the board, for a thread; closing or removing one waits for their yes. */
  async phasesTool(a: Record<string, unknown>): Promise<BoardReply> {
    const action = str(a.action);
    const t = await this.requireTask(a);
    if (typeof t === "string") return reply(t);
    const run = async (taskId: string, edit: TaskEdit): Promise<string | null> => {
      try {
        const done = await editTask(this.store, this.boardId, taskId, edit, { by: "t3-thread" });
        await this.rebuildContext();
        return done.message;
      } catch (error) {
        if (error instanceof BoardEditError) return error.message;
        throw error;
      }
    };
    if (action === "assign") {
      if (a.phase === undefined)
        return reply('assign needs phase: its id, number or name ("" for none).');
      if (levelOf(t) === 1) return reply("A feature is in no phase; its modules and tasks are.");
      return reply(`"${t.title}": ${await run(t.id, { op: "setPhase", phaseId: str(a.phase) })}`);
    }
    const holder = levelOf(t) === 3 && t.parentId ? await this.loadTask(t.parentId) : t;
    if (!holder) return reply(`No parent of "${t.title}".`);
    const phases = holder.phases ?? [];
    const asked = str(a.phase);
    const phase = asked ? phaseNamed(holder, asked, phases) : undefined;
    const needPhase = () =>
      reply(
        asked
          ? `"${holder.title}" has no phase "${asked}"; board_phases list shows them.`
          : `${action} needs phase: its id, number or name.`,
      );
    const text = (key: string) => (a[key] === undefined ? undefined : str(a[key]));
    let edit: TaskEdit;
    switch (action) {
      case "list": {
        const now = currentPhase(holder);
        const rows = phases.map(
          (p, i) =>
            `${i + 1}. "${p.name}" [${p.id}]${p.closedAt ? " closed" : p.id === now?.id ? " current" : ""}${p.goal ? ` · goal: ${p.goal}` : ""}${p.doneWhen ? ` · done when: ${p.doneWhen}` : ""}`,
        );
        const proposed = (holder.proposedPhases ?? []).map(
          (p) => `proposed "${p.name}" [${p.id}]: ${p.why}`,
        );
        return reply(
          [
            `"${holder.title}" (${holder.id}) runs in ${flowOf(holder) === "phases" ? "Phases" : "Standard"} flow.`,
            ...(rows.length ? rows : ["No phases yet."]),
            ...proposed,
          ].join("\n"),
        );
      }
      case "flow":
        if (a.flow !== "phases" && a.flow !== "standard")
          return reply('flow needs flow: "phases" or "standard".');
        edit = { op: "setFlow", flow: a.flow };
        break;
      case "add":
        if (!str(a.name).trim()) return reply("add needs a name.");
        edit = {
          op: "addPhase",
          name: str(a.name),
          goal: text("goal"),
          doneWhen: text("doneWhen"),
        };
        break;
      case "update":
        if (!phase) return needPhase();
        edit = {
          op: "updatePhase",
          phaseId: phase.id,
          name: text("name"),
          goal: text("goal"),
          doneWhen: text("doneWhen"),
        };
        break;
      case "move":
        if (!phase) return needPhase();
        if (typeof a.to !== "number")
          return reply(`move needs to: a position from 1 to ${phases.length}.`);
        edit = { op: "movePhase", phaseId: phase.id, to: a.to - 1 };
        break;
      case "remove":
      case "close":
        if (!phase) return needPhase();
        if (!(await this.confirmedByPerson("board_phases", a)))
          return reply(
            `Not done yet: the person has to agree first. Ask them whether to ${action} phase "${phase.name}" of "${holder.title}". ${askFirst("board_phases")}`,
          );
        edit = { op: action === "close" ? "closePhase" : "removePhase", phaseId: phase.id };
        break;
      case "reopen":
        if (!phase) return needPhase();
        edit = { op: "reopenPhase", phaseId: phase.id };
        break;
      case "accept":
      case "dismiss": {
        const proposal = holder.proposedPhases?.find((p) => p.id === str(a.proposalId));
        if (!proposal) return reply(`${action} needs a proposalId; board_phases list shows them.`);
        if (!(await this.confirmedByPerson("board_phases", a)))
          return reply(
            `Not done yet: the person has to agree first. Ask them whether to ${action} the proposed phase "${proposal.name}" on "${holder.title}". ${askFirst("board_phases")}`,
          );
        edit = {
          op: action === "accept" ? "acceptProposedPhase" : "dismissProposedPhase",
          proposalId: proposal.id,
        };
        break;
      }
      default:
        return reply(`Unknown action "${action}".`);
    }
    return reply(`"${holder.title}": ${await run(holder.id, edit)}`);
  }

  /** One line per search hit: where it sits, its state, and any plan steps that matched. */
  private searchBoard(
    query: string,
    service = "",
    level?: Level,
  ): Promise<{ lines: string[]; all: Task[]; hits: SearchHit[] }> {
    return findOnBoard(this.store, this.boardId, query, { service, level });
  }

  /**
   * Records which item's thread a search showed a Knowledge entry to, when that item is outside
   * the entry's own (whose threads start with it): the evidence that moves a fact up.
   */
  private async noteFound(shown: ReadonlyArray<SearchHit>, all: ReadonlyArray<Task>) {
    const here = this.sess?.taskId;
    if (!here) return;
    const byId = new Map(all.map((t) => [t.id, t]));
    const now = this.now();
    for (const hit of shown) {
      // The hit line names its first matched entry only; the rest go unseen.
      const [entry] = hit.entries;
      const owner = entry && all.find((t) => t.docs?.includes(entry));
      if (!entry || !owner) continue;
      let up = byId.get(here);
      while (up && up.id !== owner.id) up = up.parentId ? byId.get(up.parentId) : undefined;
      if (up || !noteFoundBy(entry, here, now)) continue;
      await this.store.saveTask(this.boardId, owner, false).catch(() => {});
    }
  }

  async findTasks(a: Record<string, unknown>): Promise<BoardReply> {
    if (!this.board) return reply(await this.unassignedHelp());
    const alias = str(a.alias).trim().toLowerCase();
    const keyword = normalKeyword(str(a.keyword));
    if (alias || keyword) {
      const item = a.taskId ? await this.loadTask(slug(str(a.taskId))) : null;
      if (!item)
        return reply(`${alias ? "An alias" : "A keyword"} needs the taskId of the item it names.`);
      const refused = alias ? null : keywordRefusal(item, keyword);
      if (refused) return reply(refused);
      // Words that steer every later search are the person's to choose, not the model's.
      if (!(await this.confirmedByPerson("board_find", a)))
        return reply(
          `Not saved yet: the person has to agree first. Ask them whether "${alias || keyword}" should be ${alias ? "another name" : "a keyword"} for "${item.title}". ${askFirst("board_find")}`,
        );
      if (alias) {
        item.aliases = [...new Set([...(item.aliases ?? []), alias])];
        await this.saveTask(item);
        return reply(`Saved "${alias}" as another name for "${item.title}" (${item.id}).`);
      }
      item.keywords = [...(item.keywords ?? []), keyword];
      await this.saveTask(item);
      const whole = wholeWord(keyword);
      const others = (await this.listTasks()).filter(
        (t) =>
          t.id !== item.id &&
          [t.title, ...(t.aliases ?? []), ...(t.keywords ?? [])].some((name) =>
            whole.test(name.toLowerCase()),
          ),
      );
      return reply(
        `Saved keyword "${keyword}" on "${item.title}" (${item.id}).${
          others.length >= 2
            ? ` ${others.length} other items are named by it too (${others
                .slice(0, 3)
                .map((t) => t.id)
                .join(", ")}), so it narrows a search little.`
            : ""
        }`,
      );
    }
    const query = str(a.query);
    const level = a.level === 1 || a.level === 2 || a.level === 3 ? a.level : undefined;
    const { lines, all, hits } = await this.searchBoard(
      query,
      a.service ? str(a.service).toLowerCase() : "",
      level,
    );
    await this.noteFound(hits.slice(0, SEARCH_HITS), all);
    // A listing keeps to open work unless asked; a search shows finished work as reference.
    const listing = queryWords(query).length === 0;
    const shown = listing && !a.includeDone ? lines.filter((l) => !l.includes(", done: ")) : lines;
    const limit = listing ? 25 : SEARCH_HITS;
    const found = shown.length
      ? `${shown.slice(0, limit).join("\n")}${shown.length > limit ? `\n…and ${shown.length - limit} more: add a word to narrow it. board_read shows a task in full.` : ""}`
      : listing || this.aliasTold
        ? "No matching tasks."
        : "No matching tasks. If the person points at the item this should have found, offer to save their word as another name for it; once they agree, call board_find with alias and taskId.";
    if (shown.length === 0 && !listing) this.aliasTold = true;
    return reply(this.boardModeOn ? this.once("outOfScope", found) : found);
  }

  async releaseOwnership(a: Record<string, unknown>): Promise<BoardReply> {
    const t = await this.requireTask(a);
    if (typeof t === "string") return reply(t);
    const holder = await this.ownerHolder(t);
    if (!holder?.owner) return reply("Nobody owns this module or master task.");
    if (!sameRoot(holder.owner.root, this.sess?.workspace))
      return reply(
        `Only workspace ${holder.owner.label} (the owner) can release "${holder.title}".`,
      );
    if (a.action === "reclaim") {
      const { softAt: _softAt, ...owned } = holder.owner;
      holder.owner = { ...owned, state: "owned" };
      this.ownerHistory(holder, "reclaim", { to: holder.owner.label });
      await this.saveTask(holder);
      await this.rebuildContext();
      return reply(`"${holder.title}" is owned by ${holder.owner.label} again.`);
    }
    if (a.action === "free") {
      this.ownerHistory(holder, "release", { from: holder.owner.label });
      holder.owner = null;
      await this.saveTask(holder);
      await this.rebuildContext();
      return reply(`Released "${holder.title}": the next workspace to link claims it.`);
    }
    const { repos, problems } = await this.softReleaseState(holder);
    if (problems.length)
      return reply(`Not ready for a soft release:\n${problems.map((x) => `- ${x}`).join("\n")}`);
    holder.owner = { ...holder.owner, state: "soft", softAt: this.now(), pickup: repos };
    this.ownerHistory(holder, "soft-release", { from: holder.owner.label });
    await this.saveTask(holder);
    await this.rebuildContext();
    return reply(
      `Soft-released "${holder.title}". Another workspace can take over from:\n${repos.map((r) => `- ${r.name} · ${r.branch} · ${softReleaseLine(r)}`).join("\n")}\nThis thread should stop working on it unless it reclaims it (board_release reclaim).`,
    );
  }

  /** Soft release needs everything pushed, clean and checkpointed after the last commit. */
  private async softReleaseState(
    holder: Task,
  ): Promise<{ repos: RepoState[]; problems: string[] }> {
    const repos = await this.reposFor(holder);
    const problems: string[] = [];
    if (!repos.length) problems.push("no repos found — tag the services it touches first");
    for (const r of repos) {
      if (!r.upstream) problems.push(`${r.name}: branch ${r.branch} has no upstream — push it`);
      else if (r.ahead) problems.push(`${r.name}: ${r.ahead} commit(s) on ${r.branch} not pushed`);
      if (r.dirty) problems.push(`${r.name}: ${r.dirty} uncommitted change(s)`);
    }
    const all = await this.listTasks();
    const desc = (id: string): Task[] =>
      all.filter((x) => x.parentId === id).flatMap((k) => [k, ...desc(k.id)]);
    let handoffAt = 0;
    for (const x of [holder, ...desc(holder.id)]) {
      try {
        handoffAt = Math.max(handoffAt, (await this.store.io.stat(this.livingPath(x.id))).mtimeMs);
      } catch {}
    }
    const lastCommit = Math.max(0, ...repos.map((r) => r.lastCommitAt));
    if (repos.length && handoffAt < lastCommit)
      problems.push("the living handoff is older than the last commit — checkpoint first");
    return { repos, problems };
  }

  /**
   * A paused Goal holds nothing: the modules it claimed are soft-released where their work can be
   * picked up elsewhere. Returns what stays owned, and why.
   */
  private async releaseGoalHolds(goal: Goal): Promise<string[]> {
    const kept: string[] = [];
    for (const id of goal.claimed ?? []) {
      const holder = await this.loadTask(id);
      const owner = holder?.owner;
      if (!holder || owner?.state !== "owned" || !sameRoot(owner.root, this.sess?.workspace))
        continue;
      const { repos, problems } = await this.softReleaseState(holder);
      if (problems.length > 0) {
        kept.push(`"${holder.title}" stays owned by ${owner.label}: ${problems.join("; ")}.`);
        continue;
      }
      holder.owner = { ...owner, state: "soft", softAt: this.now(), pickup: repos };
      this.ownerHistory(holder, "soft-release", { from: owner.label });
      await this.saveTask(holder);
    }
    return kept;
  }

  async readTask(a: Record<string, unknown>): Promise<BoardReply> {
    const t = await this.requireTask(a);
    if (typeof t === "string") return reply(t);
    let text = await this.describeTask(t, true);
    if (t.status === "done") text += `\n\n### Done check\n${(await this.doneCheck(t)).text}`;
    if (a.step) {
      const h = await this.store.readText(
        this.store.stepHandoffPath(this.boardId, t.id, safeFileName(str(a.step))),
      );
      text += `\n\n### Handoff ${str(a.step)}\n${h || "(none)"}`;
    }
    return reply(text);
  }

  /** Runs a board tool by its name (`board_link`, …); null for a name that isn't a board tool. */
  runTool(
    name: string,
    args: Record<string, unknown>,
    extra?: { readonly t3Checkpoint?: string | undefined; readonly t3RunId?: string | undefined },
  ): Promise<BoardReply> | null {
    if (!BOARD_TOOL_NAMES.includes(name)) return this.dispatch(name, args, extra);
    return this.runBoardTool(name, args, extra);
  }

  private async runBoardTool(
    name: string,
    args: Record<string, unknown>,
    extra?: { readonly t3Checkpoint?: string | undefined; readonly t3RunId?: string | undefined },
  ): Promise<BoardReply> {
    const reads = name === "board_read" || name === "board_find";
    // What others changed since the thread was last told is not the tool's doing: read it first.
    if (this.seen && !reads) await this.rebuildContext();
    const before = this.toldNow();
    let result = (await this.dispatch(name, args, extra)) ?? reply(`${name} is not a board tool.`);
    if (this.adoptedNote) {
      // The linked task's context stays unseen, so the next turn brings it.
      const note = this.adoptedNote;
      this.adoptedNote = "";
      return { ...result, text: `${result.text}\n\n${note}` };
    }
    // A long turn goes on after a compaction with no new message to bring the board back.
    if (this.compacted && this.board && !(this.context && result.text.includes(this.context)))
      result = {
        ...result,
        text: `${result.text}\n\nYour history was compacted; this is the board as it stands:\n\n${this.context}\n\n${this.rules}`,
      };
    const now = this.toldNow();
    const rulesTold = !!this.rules && result.text.includes(this.rules);
    if (this.context && result.text.includes(this.context)) {
      this.seen = { ...now, rules: rulesTold ? now.rules : (this.seen?.rules ?? "") };
      if (rulesTold || !this.rules) this.compacted = false;
    } else if (this.seen && !reads)
      // What a tool changed on the board, the agent that called it already knows.
      this.seen = {
        place: now.place,
        blocks:
          now.place === before.place
            ? seenAfterOwnChange(this.seen.blocks, before.blocks, now.blocks)
            : now.blocks,
        rules: rulesTold ? now.rules : this.seen.rules,
      };
    return result;
  }

  private dispatch(
    name: string,
    args: Record<string, unknown>,
    extra?: { readonly t3Checkpoint?: string | undefined; readonly t3RunId?: string | undefined },
  ): Promise<BoardReply> | null {
    if (this.sess?.assistant) {
      if (name === "board_create_task")
        return this.confirmedByPerson(name, args).then((yes) =>
          yes
            ? this.createTask(args)
            : reply(
                `Not created yet: the person has to agree first. Ask them to confirm creating "${str(args.title)}"${args.parentId ? ` under ${str(args.parentId)}` : " as a new feature"}. ${askFirst("board_create_task")}`,
              ),
        );
      if (name !== "board_find" && name !== "board_read" && BOARD_TOOL_NAMES.includes(name))
        return Promise.resolve(
          reply(
            "The Board Assistant finds, reads and shows; it takes no task and changes nothing else. Show the person the task and let them start a thread on it.",
          ),
        );
    }
    switch (name) {
      case "board_setup":
        return this.setupBoard(args);
      case "board_link":
        return this.linkTask(args);
      case "board_update":
        return this.updateTask(args);
      case "board_plan":
        return this.savePlan(args);
      case "board_handoff":
        return this.writeHandoff(args, extra?.t3Checkpoint, extra?.t3RunId);
      case "board_create_task":
        return this.createTask(args);
      case "board_decision":
        return this.fileDecision(args);
      case "board_master_plan":
        return this.saveMasterPlan(args);
      case "board_doc":
        return this.mapDoc(args);
      case "board_release":
        return this.releaseOwnership(args);
      case "board_slot":
        return this.setSlot(args);
      case "board_link_task":
        return this.linkTasks(args);
      case "board_move":
        return this.moveTask(args);
      case "board_phases":
        return this.phasesTool(args);
      case "board_find":
        return this.findTasks(args);
      case "board_goal":
        return this.goalTool(args);
      case "board_coordinate":
        return this.coordinateTool(args);
      case "board_promote":
        return this.promoteTask(args);
      case "board_checkpoint":
        return this.checkpoint(args, extra?.t3Checkpoint, extra?.t3RunId);
      case "board_read":
        return this.readTask(args);
      default:
        return null;
    }
  }
}
