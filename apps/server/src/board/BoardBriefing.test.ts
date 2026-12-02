// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { BoardStore, createTask, norm, readBriefing } from "@t3tools/board-core";
import { nodeIO } from "@t3tools/board-core/node";
import { ProviderInstanceId, TextGenerationError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as BoardBriefing from "./BoardBriefing.ts";

const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4-mini" };

const seedBoard = Effect.promise(async () => {
  const tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-briefing-"));
  const store = new BoardStore(NodePath.join(tmp, "board"), nodeIO);
  await store.saveRegistry({
    version: 1,
    boards: [
      {
        id: "pay",
        name: "Payments",
        createdAt: 0,
        roots: [{ path: norm(NodePath.join(tmp, "ws")), label: "main" }],
      },
    ],
  });
  await createTask(store, "pay", { title: "Retry policy", kind: "feature" }, { by: "t3-app" });
  return store;
});

const withGeneration = (
  store: BoardStore,
  reply: (prompt: string) => Effect.Effect<{ briefing: string }, TextGenerationError>,
) =>
  Layer.effect(BoardBriefing.BoardBriefing, BoardBriefing.make(store)).pipe(
    Layer.provide(
      Layer.mock(TextGeneration.TextGeneration)({
        generateBoardBriefing: (input) => reply(input.prompt),
      }),
    ),
    Layer.provide(ServerSettings.layerTest({ textGenerationModelSelection: selection })),
    Layer.provide(NodeServices.layer),
  );

it.effect("writes one briefing from the board snapshot and stores it with its time and model", () =>
  Effect.gen(function* () {
    const store = yield* seedBoard;
    const prompts = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = withGeneration(store, (prompt) =>
      Ref.update(prompts, (all) => [...all, prompt]).pipe(
        Effect.as({ briefing: "  **Retry policy** has\nnothing done yet.  " }),
      ),
    );
    const written = yield* Effect.gen(function* () {
      const briefing = yield* BoardBriefing.BoardBriefing;
      return yield* briefing.refresh({ boardId: "pay" });
    }).pipe(Effect.provide(layer));

    expect(written).toMatchObject({
      text: "**Retry policy** has nothing done yet.",
      model: { instanceId: "codex", model: "gpt-5.4-mini" },
      failed: null,
    });
    expect(written.at).toBeTypeOf("number");
    const [prompt] = yield* Ref.get(prompts);
    expect(prompt).toContain("<board_snapshot>");
    expect(prompt).toContain("Retry policy");
    // Stored per board: a fresh read after the service is gone gives the same record.
    expect(yield* Effect.promise(() => readBriefing(store, "pay"))).toEqual(written);
  }),
);

it.effect("a failed generation keeps the previous briefing and its time", () =>
  Effect.gen(function* () {
    const store = yield* seedBoard;
    const first = yield* Effect.gen(function* () {
      return yield* (yield* BoardBriefing.BoardBriefing).refresh({ boardId: "pay" });
    }).pipe(
      Effect.provide(withGeneration(store, () => Effect.succeed({ briefing: "First briefing." }))),
    );
    const failing = withGeneration(store, () =>
      Effect.fail(
        new TextGenerationError({ operation: "generateBoardBriefing", detail: "Rate limited." }),
      ),
    );
    const second = yield* Effect.gen(function* () {
      return yield* (yield* BoardBriefing.BoardBriefing).refresh({ boardId: "pay" });
    }).pipe(Effect.provide(failing));

    expect(second).toMatchObject({ text: "First briefing.", at: first.at, model: first.model });
    expect(second.failed).toMatchObject({ detail: "Rate limited." });
    const missing = yield* Effect.gen(function* () {
      return yield* Effect.flip((yield* BoardBriefing.BoardBriefing).refresh({ boardId: "nope" }));
    }).pipe(Effect.provide(failing));
    expect(missing.reason).toBe("not-found");
  }),
);
