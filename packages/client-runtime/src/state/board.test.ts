import { EnvironmentId, WS_METHODS, type BoardDashboard, type BoardView } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AtomRegistry, Atom } from "effect/reactivity";
import { vi } from "vite-plus/test";

import {
  AVAILABLE_CONNECTION_STATE,
  type PreparedConnection,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createBoardEnvironmentAtoms } from "./board.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const makeBoardRuntime = Effect.fn("makeBoardRuntime")(function* (client: WsRpcProtocolClient) {
  const session: RpcSession = {
    client,
    initialConfig: Effect.never,
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online",
      phase: "connected",
      attempt: 1,
      generation: 1,
    }),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    run: (_environmentId, effect) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    followStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
  } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const runtime = Atom.runtime(
    Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
  );
  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
    Effect.sync(() => registry.dispose()),
  );
  return { atoms: createBoardEnvironmentAtoms(runtime), registry };
});

it.effect("an open Dashboard shows a blocker that cleared without being reopened", () =>
  Effect.gen(function* () {
    // The server's answer before and after the blocking task is finished elsewhere.
    let cleared = false;
    const answer = () =>
      ({
        attention: cleared ? [{ kind: "blockerCleared", taskId: "retry-check" }] : [],
      }) as unknown as BoardDashboard;
    const client = {
      [WS_METHODS.boardDashboard]: () => Effect.sync(answer),
    } as unknown as WsRpcProtocolClient;
    vi.useFakeTimers();
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
    const { atoms, registry } = yield* makeBoardRuntime(client);
    const dashboard = atoms.dashboard({
      environmentId: TARGET.environmentId,
      input: { boardId: "pay", seen: true },
    });
    const unmount = registry.mount(dashboard);
    yield* Effect.addFinalizer(() => Effect.sync(unmount));
    expect((yield* AtomRegistry.getResult(registry, dashboard)).attention).toEqual([]);

    cleared = true;
    yield* Effect.promise(() => vi.advanceTimersByTimeAsync(10_000));
    expect((yield* AtomRegistry.getResult(registry, dashboard)).attention).toMatchObject([
      { kind: "blockerCleared", taskId: "retry-check" },
    ]);
  }),
);

it.effect("an open board keeps what it shows while the server has nothing newer", () =>
  Effect.gen(function* () {
    let revision = "r1";
    const asked: Array<string | undefined> = [];
    const client = {
      [WS_METHODS.boardView]: ({ known }: { readonly known?: string }) =>
        Effect.sync(() => {
          asked.push(known);
          return known === revision ? null : ({ revision, tasks: [] } as unknown as BoardView);
        }),
    } as unknown as WsRpcProtocolClient;
    vi.useFakeTimers();
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
    const { atoms, registry } = yield* makeBoardRuntime(client);
    const view = atoms.view({ environmentId: TARGET.environmentId, input: { boardId: "pay" } });
    const unmount = registry.mount(view);
    yield* Effect.addFinalizer(() => Effect.sync(unmount));
    const first = yield* AtomRegistry.getResult(registry, view);

    yield* Effect.promise(() => vi.advanceTimersByTimeAsync(10_000));
    expect(yield* AtomRegistry.getResult(registry, view)).toBe(first);
    revision = "r2";
    yield* Effect.promise(() => vi.advanceTimersByTimeAsync(10_000));
    expect((yield* AtomRegistry.getResult(registry, view)).revision).toBe("r2");
    expect(asked).toEqual([undefined, "r1", "r1"]);
  }),
);
