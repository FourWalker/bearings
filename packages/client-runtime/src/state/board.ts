import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import * as Stream from "effect/Stream";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";

/**
 * Project Board fork: the boards on an environment's machine, and one board's tasks and chats.
 * Threads change a board while they work, so the open board refreshes on its own.
 */
export function createBoardEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  // A person's edits to one board apply in order.
  const editScheduler = createAtomCommandScheduler();
  const serialPerBoard = {
    mode: "serial" as const,
    key: ({
      environmentId,
      input,
    }: {
      readonly environmentId: string;
      readonly input: { readonly boardId: string };
    }) => `${environmentId}\u0000${input.boardId}`,
  };
  return {
    boards: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:board:list",
      tag: WS_METHODS.boardList,
    }),
    unassigned: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:board:unassigned",
      tag: WS_METHODS.boardUnassigned,
      refreshIntervalMs: 10_000,
    }),
    view: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:board:view",
      tag: WS_METHODS.boardView,
      refreshIntervalMs: 10_000,
    }),
    /** One task's plan, handoff and decisions, read while its task view is open. */
    taskDetail: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:board:task-detail",
      tag: WS_METHODS.boardTaskDetail,
      refreshIntervalMs: 10_000,
    }),
    /** A feature's or module's branches, read while its Branches tab is open; "Check now" refreshes. */
    branchStatus: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:board:branch-status",
      tag: WS_METHODS.boardBranchStatus,
    }),
    /** The same read, run by hand: the Dashboard's "Check now" asks it for each feature. */
    checkBranches: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:check-branches",
      tag: WS_METHODS.boardBranchStatus,
    }),
    /** The Dashboard's sections, read while it is open; it polls, so a cleared blocker shows unasked. */
    dashboard: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:board:dashboard",
      tag: WS_METHODS.boardDashboard,
      refreshIntervalMs: 10_000,
    }),
    /** The Tack briefing, read apart from the Dashboard so it never holds the Dashboard up. */
    briefing: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:board:briefing",
      tag: WS_METHODS.boardBriefing,
      refreshIntervalMs: 10_000,
    }),
    /** Writes a new briefing now; the same run as Tack's board_briefing tool. */
    refreshBriefing: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:refresh-briefing",
      tag: WS_METHODS.boardRefreshBriefing,
    }),
    /** What the pushed code says about the board; it polls, so a background check shows unasked. */
    codeCheck: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:board:code-check",
      tag: WS_METHODS.boardCodeCheck,
      refreshIntervalMs: 10_000,
    }),
    /** Checks the board against the pushed code now. */
    runCodeCheck: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:run-code-check",
      tag: WS_METHODS.boardRunCodeCheck,
    }),
    /** Accepts, dismisses or takes back a finding; it changes tasks, so it queues with other edits. */
    settleCodeFinding: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:settle-code-finding",
      tag: WS_METHODS.boardSettleCodeFinding,
      scheduler: editScheduler,
      concurrency: serialPerBoard,
    }),
    /** Dev Notes titles, links and pins; another device's edits show within a minute. */
    devNotes: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:dev-notes:list",
      tag: WS_METHODS.devNotesList,
      refreshIntervalMs: 60_000,
    }),
    /** One note's body, read when it opens or is pinned in view; never polled. */
    devNote: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:dev-notes:read",
      tag: WS_METHODS.devNotesRead,
    }),
    createDevNote: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:dev-notes:create",
      tag: WS_METHODS.devNotesCreate,
    }),
    /** Saves as the person types; saves to one note apply in order. */
    saveDevNote: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:dev-notes:save",
      tag: WS_METHODS.devNotesSave,
      scheduler: createAtomCommandScheduler(),
      concurrency: {
        mode: "serial",
        key: ({
          environmentId,
          input,
        }: {
          readonly environmentId: string;
          readonly input: { readonly id: string };
        }) => `${environmentId}\u0000${input.id}`,
      },
    }),
    deleteDevNote: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:dev-notes:delete",
      tag: WS_METHODS.devNotesDelete,
    }),
    pinDevNote: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:dev-notes:pin",
      tag: WS_METHODS.devNotesPin,
    }),
    /** One change to a task; the open board and task view refresh once it's saved. */
    editTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:edit-task",
      tag: WS_METHODS.boardEditTask,
      scheduler: editScheduler,
      concurrency: serialPerBoard,
    }),
    createTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:create-task",
      tag: WS_METHODS.boardCreateTask,
      scheduler: editScheduler,
      concurrency: serialPerBoard,
    }),
    /** A board's settings, read while ⚙ is open. */
    settings: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:board:settings",
      tag: WS_METHODS.boardSettings,
    }),
    archivedThreads: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:archived-threads",
      tag: WS_METHODS.boardArchivedThreads,
    }),
    openFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:open-file",
      tag: WS_METHODS.boardOpenFile,
    }),
    exportFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:export-file",
      tag: WS_METHODS.boardExportFile,
    }),
    editBoard: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:edit-board",
      tag: WS_METHODS.boardEditBoard,
      scheduler: editScheduler,
      concurrency: serialPerBoard,
    }),
    createBoard: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:create-board",
      tag: WS_METHODS.boardCreateBoard,
    }),
    /** The server's T3 projects as workspaces to pick, read while a workspace picker is open. */
    workspaceCandidates: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:board:workspace-candidates",
      tag: WS_METHODS.boardWorkspaceCandidates,
    }),
    /** What the server asks this window to show; every one must arrive. */
    intents: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:board:intents",
      tag: WS_METHODS.boardSubscribeIntents,
      transform: (stream) => stream.pipe(Stream.rechunk(1)),
    }),
    ackIntent: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:ack-intent",
      tag: WS_METHODS.boardAckIntent,
    }),
    /** Puts a new thread on a task before its first turn. */
    linkThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:board:link-thread",
      tag: WS_METHODS.boardLinkThread,
      scheduler: createAtomCommandScheduler(),
      concurrency: {
        mode: "serial",
        key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
      },
    }),
  };
}
