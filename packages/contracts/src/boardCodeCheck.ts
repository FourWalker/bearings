import * as Schema from "effect/Schema";

/** Project Board fork: a board checked against the code that was pushed. */
export const BoardCodeCheckInput = Schema.Struct({ boardId: Schema.String });
export type BoardCodeCheckInput = typeof BoardCodeCheckInput.Type;

/** `seen`: the findings are in view, so a check that has grown old is run again in the background. */
export const BoardCodeCheckReadInput = Schema.Struct({
  boardId: Schema.String,
  seen: Schema.Boolean,
});
export type BoardCodeCheckReadInput = typeof BoardCodeCheckReadInput.Type;

/**
 * done: finished in the code. partly: some of it is. dropped: no longer needed. reopened: a
 * finished task's work was taken back out. untracked: work pushed that no task covers.
 */
export const BoardCodeVerdict = Schema.Literals([
  "done",
  "partly",
  "dropped",
  "reopened",
  "untracked",
]);
export type BoardCodeVerdict = typeof BoardCodeVerdict.Type;

export const BoardCodeFinding = Schema.Struct({
  id: Schema.String,
  verdict: BoardCodeVerdict,
  /** sure: a commit names the task and says so. unsure: worth a look, not worth believing. */
  sure: Schema.Literals(["sure", "likely", "unsure"]),
  /** Null for untracked work; `title` is then the name its task would get. */
  taskId: Schema.NullOr(Schema.String),
  title: Schema.String,
  /** One plain sentence on what was pushed and what it means for the task. */
  why: Schema.String,
  /** The newest commits it rests on, and how many there are in all. */
  commits: Schema.Array(
    Schema.Struct({
      repo: Schema.String,
      sha: Schema.String,
      subject: Schema.String,
      author: Schema.String,
      at: Schema.Number,
      url: Schema.NullOr(Schema.String),
    }),
  ),
  commitCount: Schema.Number,
  /** Plan steps that accepting it ticks. */
  steps: Schema.Array(Schema.String),
  /** The pushed branch the work waits on, not merged yet; null once it is merged. */
  branch: Schema.NullOr(Schema.String),
  /** Untracked work: the feature or module it fits, null when it fits none. */
  parent: Schema.NullOr(Schema.Struct({ id: Schema.String, title: Schema.String })),
  /** The person's answer; an answered finding stays listed for a week, so it can be undone. */
  settled: Schema.NullOr(
    Schema.Struct({ action: Schema.Literals(["accept", "dismiss"]), at: Schema.Number }),
  ),
});
export type BoardCodeFinding = typeof BoardCodeFinding.Type;

export const BoardCodeCheck = Schema.Struct({
  /** When the last check finished; null before the first. */
  at: Schema.NullOr(Schema.Number),
  running: Schema.Boolean,
  /** The last check that failed since `at`; the findings stay as they were. */
  failed: Schema.NullOr(Schema.Struct({ at: Schema.Number, detail: Schema.String })),
  /** Why no model read the unclear matches, when that failed; they stay "unsure". */
  unread: Schema.NullOr(Schema.String),
  /** Unanswered findings first, in the order to answer them. */
  findings: Schema.Array(BoardCodeFinding),
  /** Pieces of untracked work beyond the ones listed. */
  more: Schema.Number,
  repos: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      /** The branch finished work lands on. */
      target: Schema.String,
      /** When its remote was last reached; older than `at` means pushes since are not in here. */
      fetchedAt: Schema.NullOr(Schema.Number),
    }),
  ),
});
export type BoardCodeCheck = typeof BoardCodeCheck.Type;

export const BoardSettleCodeFindingInput = Schema.Struct({
  boardId: Schema.String,
  findingId: Schema.String,
  /** accept: change the board as the finding says. undo: take either answer back. */
  action: Schema.Literals(["accept", "dismiss", "undo"]),
});
export type BoardSettleCodeFindingInput = typeof BoardSettleCodeFindingInput.Type;
