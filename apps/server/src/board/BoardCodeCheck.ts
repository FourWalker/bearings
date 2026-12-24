/**
 * Checks a board against the code its developers pushed. One run per board at a time, shared by
 * every window; a seen read starts one nobody waits for once the last is old.
 * @module board/BoardCodeCheck
 */
import {
  type BoardCodeCheck as BoardCodeCheckRow,
  type BoardCodeCheckInput,
  type BoardCodeCheckReadInput,
  BoardEditFailure,
  type BoardEditResult,
  BoardReadError,
  type BoardSettleCodeFindingInput,
} from "@t3tools/contracts";
import {
  BoardEditError,
  type BoardGit,
  BoardStore,
  type CodeGit,
  failCodeCheck,
  NO_READER,
  readCodeCheck,
  runCodeCheck,
  settleCodeFinding,
} from "@t3tools/board-core";
import {
  commitUrl,
  defaultBoardHome,
  nodeCodeGit,
  nodeGit,
  nodeIO,
} from "@t3tools/board-core/node";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { resolveBoardBriefingModelSelection } from "@t3tools/shared/serverSettings";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";

/** A check this old is run again when the findings are in view. */
const STALE_MS = 30 * 60_000;

export class BoardCodeCheck extends Context.Service<
  BoardCodeCheck,
  {
    /** The last check. A `seen` read starts a new one in the background when it is old. */
    readonly read: (
      input: BoardCodeCheckReadInput,
    ) => Effect.Effect<BoardCodeCheckRow, BoardReadError>;
    /** Checks now, or joins the check already running. */
    readonly run: (input: BoardCodeCheckInput) => Effect.Effect<BoardCodeCheckRow, BoardReadError>;
    /** The person's answer to a finding: the only thing here that changes a task. */
    readonly settle: (
      input: BoardSettleCodeFindingInput,
    ) => Effect.Effect<BoardEditResult, BoardEditFailure>;
  }
>()("t3/board/BoardCodeCheck") {}

const failed = (cause: unknown) =>
  new BoardReadError({
    reason: "failed",
    detail: `The pushed code could not be checked: ${String(cause)}`,
  });

interface Run {
  readonly done: Deferred.Deferred<void, BoardReadError>;
  readonly asks: boolean;
}

export const make = Effect.fn("BoardCodeCheck.make")(function* (
  store: BoardStore,
  git: BoardGit,
  code: CodeGit,
  ask: (prompt: string) => Effect.Effect<string, { readonly message: string }>,
) {
  // A run outlives the request that started it: its reader has already had the last check.
  const scope = yield* Effect.scope;
  const locks = yield* KeyedLock.make<string>();
  const runs = new Map<string, Run>();

  const check = Effect.fn("BoardCodeCheck.check")(function* (boardId: string, asks: boolean) {
    const context = yield* Effect.context<never>();
    const found = yield* Effect.tryPromise({
      try: () =>
        runCodeCheck(store, boardId, {
          git,
          code,
          reader: asks
            ? { ask: (prompt) => Effect.runPromiseWith(context)(ask(prompt)) }
            : NO_READER,
          saving: (save) =>
            Effect.runPromiseWith(context)(
              locks.withLock(boardId, Effect.tryPromise({ try: save, catch: failed })),
            ),
        }),
      catch: failed,
    }).pipe(
      Effect.tapError((error) =>
        locks.withLock(
          boardId,
          Effect.promise(() => failCodeCheck(store, boardId, error.detail).catch(() => null)),
        ),
      ),
    );
    if (found === null)
      return yield* new BoardReadError({ reason: "not-found", detail: "No such board." });
  });

  /** The board's run in progress, or a new one started in the background. */
  const start = (boardId: string, asks: boolean): Effect.Effect<Run> =>
    Effect.suspend(() => {
      const held = runs.get(boardId);
      if (held) return Effect.succeed(held);
      const run: Run = { done: Deferred.makeUnsafe<void, BoardReadError>(), asks };
      runs.set(boardId, run);
      // Out of the map before waiters wake, so the answer they read says it is no longer running.
      return check(boardId, asks).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => runs.delete(boardId)).pipe(
            Effect.andThen(Deferred.done(run.done, exit)),
          ),
        ),
        Effect.forkIn(scope),
        Effect.as(run),
      );
    });

  const row = Effect.fn("BoardCodeCheck.row")(function* (boardId: string) {
    const { repos, findings, ...last } = yield* Effect.tryPromise({
      try: () => readCodeCheck(store, boardId),
      catch: failed,
    });
    const urls = new Map(repos.map((repo) => [repo.name, repo.url]));
    return {
      ...last,
      running: runs.has(boardId),
      repos: repos.map(({ name, target, fetchedAt }) => ({ name, target, fetchedAt })),
      findings: findings.map(({ shas, files: _, parentId: __, commits, ...finding }) => ({
        ...finding,
        commitCount: shas.length,
        commits: commits.map((commit) => ({
          ...commit,
          url: commitUrl(urls.get(commit.repo) ?? null, commit.sha),
        })),
      })),
    } satisfies BoardCodeCheckRow;
  });

  const read = Effect.fn("BoardCodeCheck.read")(function* ({
    boardId,
    seen,
  }: BoardCodeCheckReadInput) {
    const last = yield* row(boardId);
    const now = yield* Clock.currentTimeMillis;
    if (!seen || last.running || now - Math.max(last.at ?? 0, last.failed?.at ?? 0) < STALE_MS)
      return last;
    const registry = yield* Effect.tryPromise({ try: () => store.loadRegistry(), catch: failed });
    const board = registry.boards.find((candidate) => candidate.id === boardId);
    if (!board) return last;
    // Turning the daily briefing off means no model runs on its own; checking by hand still asks.
    yield* start(boardId, !board.dailyBriefingOff);
    return { ...last, running: true };
  });

  const run = Effect.fn("BoardCodeCheck.run")(function* ({ boardId }: BoardCodeCheckInput) {
    const joined = yield* start(boardId, true);
    yield* Deferred.await(joined.done);
    if (!joined.asks)
      yield* Effect.flatMap(start(boardId, true), (next) => Deferred.await(next.done));
    return yield* row(boardId);
  });

  const settle = Effect.fn("BoardCodeCheck.settle")(function* (input: BoardSettleCodeFindingInput) {
    const { message } = yield* locks.withLock(
      input.boardId,
      Effect.tryPromise({
        try: () =>
          settleCodeFinding(store, input.boardId, input.findingId, input.action, {
            by: "T3 Code",
          }),
        catch: (cause) =>
          cause instanceof BoardEditError
            ? new BoardEditFailure({ reason: "invalid", detail: cause.message })
            : new BoardEditFailure({
                reason: "failed",
                detail: `The board could not be saved: ${String(cause)}`,
              }),
      }),
    );
    return { message, createdId: null };
  });

  return BoardCodeCheck.of({ read, run, settle });
});

/** One question to the model that writes the board's briefing. */
const makeAsk = Effect.gen(function* () {
  const textGeneration = yield* TextGeneration.TextGeneration;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  return Effect.fn("BoardCodeCheck.ask")(function* (prompt: string) {
    const settings = yield* settingsService.getSettings;
    // Providers run in a working directory; the question holds all the model may read.
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-board-code-check-" });
    const { briefing } = yield* textGeneration.generateBoardBriefing({
      cwd,
      prompt,
      modelSelection: resolveBoardBriefingModelSelection(settings),
    });
    return briefing;
  }, Effect.scoped);
});

export const layer = Layer.effect(
  BoardCodeCheck,
  Effect.flatMap(makeAsk, (ask) =>
    make(new BoardStore(defaultBoardHome(), nodeIO), nodeGit, nodeCodeGit, ask),
  ),
);
