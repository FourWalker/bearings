import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { buildPendingUserInputAnswers } from "@t3tools/client-runtime/state/pending-user-input";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  type BoardTask,
  type DesktopWidgetEvent,
  type EnvironmentId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { part, plural, useGT } from "gt-react";
import { memo, useEffect, useState, useSyncExternalStore } from "react";

import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { useStableCallback } from "~/hooks/useStableCallback";
import { getI18nSnapshot, subscribeI18n } from "~/i18n/runtime";
import { newMessageId } from "~/lib/utils";
import { boardEnvironment } from "~/state/board";
import {
  readProject,
  readThreadShell,
  useHiddenThreadKeys,
  useQuietThreadProjection,
  useQuietThreadShells,
} from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { useUiStateStore } from "~/uiStateStore";
import { buildThreadRouteParams } from "~/threadRoutes";

import { indexBoard } from "../board/board.logic";
import { boardAttentionOf, isThreadWaiting } from "../board/boardAttention.logic";
import { useBoardPin, usePinCatch } from "../board/BoardPinBar";
import { pinViewOf } from "../board/boardPin.logic";
import type { SidebarThreadSummary } from "../../types";
import {
  type StatusWidgetAction,
  type StatusWidgetState,
  type WidgetChat,
  type WidgetPin,
  type WidgetRequest,
  chatKeyOf,
  readRootThemeKey,
  subscribeRootTheme,
  widgetPinOf,
  widgetRequestOf,
  widgetStatusOf,
} from "./statusWidget.logic";
import { TackWidgetPublisher, useTackWidgetSettings } from "./TackWidgetHost";

const Position = Schema.Struct({ x: Schema.Number, y: Schema.Number });
const StatusWidgetSettings = Schema.Struct({
  enabled: Schema.Boolean,
  hideWhenQuiet: Schema.Boolean,
  position: Schema.NullOr(Position),
});
type StatusWidgetSettings = typeof StatusWidgetSettings.Type;
const DEFAULT_SETTINGS: StatusWidgetSettings = {
  enabled: false,
  hideWhenQuiet: false,
  position: null,
};

const SETTINGS_KEY = "t3.desktopWidget.status";

/** The status widget's settings on this device; the main window owns them. */
export function useStatusWidgetSettings() {
  return useLocalStorage(SETTINGS_KEY, DEFAULT_SETTINGS, StatusWidgetSettings);
}

/** Turns the status widget on or off: the keybinding and the View menu. */
export function toggleStatusWidget() {
  if (window.desktopBridge?.widgets === undefined) return;
  writeLocalStorageValue(
    SETTINGS_KEY,
    (previous) => ({ ...previous, enabled: !previous.enabled }),
    DEFAULT_SETTINGS,
    StatusWidgetSettings,
  );
}

/**
 * Project Board fork: runs in the main window of the desktop app. Opens the status widget while it
 * is turned on, publishes what it shows from state the window already holds, and runs what was done
 * in it. Only asking chats and pinned boards are read beyond that.
 */
export function DesktopWidgetHost() {
  const bridge = window.desktopBridge?.widgets;
  const [settings] = useStatusWidgetSettings();
  const [tack] = useTackWidgetSettings();
  if (bridge === undefined) return null;
  return (
    <>
      {settings.enabled ? <StatusWidgetPublisher /> : null}
      {tack.enabled ? <TackWidgetPublisher /> : null}
    </>
  );
}

function StatusWidgetPublisher() {
  const gt = useGT();
  const router = useRouter();
  const bridge = window.desktopBridge!.widgets!;
  const [settings, setSettings] = useStatusWidgetSettings();
  const [catchMode, setCatchMode] = usePinCatch();
  const threads = useQuietThreadShells();
  const hidden = useHiddenThreadKeys();
  const { environments } = useEnvironments();
  const language = useSyncExternalStore(subscribeI18n, getI18nSnapshot).locale;
  const themeKey = useSyncExternalStore(subscribeRootTheme, readRootThemeKey);
  const [pending, setPending] = useState<Readonly<Record<string, WidgetRequest | null>>>({});
  const [pins, setPins] = useState<Readonly<Record<string, ReadonlyArray<WidgetPin>>>>({});
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToUserInput = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const dismissUserInput = useAtomCommand(threadEnvironment.dismissUserInput, {
    reportFailure: false,
  });
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  const labelOf = new Map(environments.map((env) => [env.environmentId, env.label]));
  const environmentName = (id: EnvironmentId) =>
    environments.length > 1 ? (labelOf.get(id) ?? null) : null;
  const allPins = Object.values(pins).flat();
  const pinOfChat = new Map(
    allPins.flatMap((pin) => (pin.chatKey === null ? [] : [[pin.chatKey, pin.key] as const])),
  );

  const listed = threads.flatMap((thread) => {
    if (thread.archivedAt !== null || thread.deletedAt !== null) return [];
    if (hidden.has(threadKey(scopeThreadRef(thread.environmentId, thread.id)))) return [];
    const status = widgetStatusOf(thread);
    return status === null ? [] : [{ thread, status }];
  });
  const chats: WidgetChat[] = listed.map(({ thread, status }) => {
    const key = chatKeyOf(thread.environmentId, thread.id);
    return {
      key,
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: thread.title,
      project: readProject(scopeProjectRef(thread.environmentId, thread.projectId))?.title ?? "",
      environment: environmentName(thread.environmentId),
      status,
      detail: detailOf(thread, status, gt),
      since: sinceOf(thread, status),
      pinKey: pinOfChat.get(key) ?? null,
    };
  });
  const asking = listed.filter(
    ({ status }) => status === "approval" || status === "input" || status === "plan",
  );
  const requests: Record<string, WidgetRequest> = {};
  for (const { thread, status } of listed) {
    const key = chatKeyOf(thread.environmentId, thread.id);
    const request =
      status === "approval" || status === "input" || status === "plan"
        ? (pending[key] ?? null)
        : widgetRequestOf(status, thread, null);
    if (request !== null) requests[key] = request;
  }
  const state: StatusWidgetState = {
    chats,
    pins: allPins,
    requests,
    catchMode,
    hideWhenQuiet: settings.hideWhenQuiet,
    language,
    theme: JSON.parse(themeKey),
  };
  const published = JSON.stringify(state);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the widget window in the desktop app's main process while the widget is turned on.
  useEffect(() => {
    bridge.show("status", settings.position);
    return () => bridge.hide("status");
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the saved position only matters when the window opens; moves are saved back while it is open.
  }, [bridge]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends the widget its state over IPC; it is a separate window.
  useEffect(() => {
    bridge.publish("status", JSON.parse(published));
  }, [bridge, published]);

  const run = useStableCallback(async (action: StatusWidgetAction) => {
    const current = chats;
    const pinsNow = allPins;
    const chat = "key" in action ? current.find((entry) => entry.key === action.key) : undefined;
    const pin = "key" in action ? pinsNow.find((entry) => entry.key === action.key) : undefined;
    switch (action.type) {
      case "open-chat":
        if (chat === undefined) return;
        await router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(chat.environmentId, chat.threadId)),
        });
        return;
      case "open-pin":
        if (pin === undefined) return;
        await router.navigate({
          to: "/board",
          search: {
            env: pin.environmentId,
            board: pin.boardId,
            open:
              pin.why === "blocked" && pin.blockerTaskId !== null ? pin.blockerTaskId : pin.taskId,
          },
        });
        return;
      case "open-app":
        return;
      case "stop":
        if (chat === undefined) return;
        await interruptTurn({
          environmentId: chat.environmentId,
          input: { threadId: chat.threadId },
        });
        return;
      case "approve":
        if (chat === undefined) return;
        await respondToApproval({
          environmentId: chat.environmentId,
          input: {
            threadId: chat.threadId,
            requestId: RuntimeRequestId.make(action.requestId),
            decision: action.decision,
          },
        });
        return;
      case "answer": {
        if (chat === undefined) return;
        const request = requests[chat.key];
        if (request?.kind !== "input" || request.requestId !== action.requestId) return;
        const answers = buildPendingUserInputAnswers(
          request.questions.map((question) => ({ ...question, required: true })),
          Object.fromEntries(
            Object.entries(action.answers).map(([id, answer]) => [
              id,
              {
                selectedOptionValues: answer.selected,
                ...(answer.text.trim() === "" ? {} : { customAnswer: answer.text }),
              },
            ]),
          ),
        );
        if (answers === null) return;
        await respondToUserInput({
          environmentId: chat.environmentId,
          input: {
            threadId: chat.threadId,
            requestId: RuntimeRequestId.make(action.requestId),
            answers,
          },
        });
        return;
      }
      case "dismiss":
        if (chat === undefined) return;
        await dismissUserInput({
          environmentId: chat.environmentId,
          input: { threadId: chat.threadId, requestId: RuntimeRequestId.make(action.requestId) },
        });
        return;
      case "reply": {
        if (chat === undefined || action.text.trim() === "") return;
        const shell = readThreadShell(scopeThreadRef(chat.environmentId, chat.threadId));
        if (shell === null) return;
        await startTurn({
          environmentId: chat.environmentId,
          input: {
            threadId: chat.threadId,
            message: {
              messageId: newMessageId(),
              role: "user",
              text: action.text.trim(),
              attachments: [],
            },
            runtimeMode: shell.runtimeMode,
            interactionMode: shell.interactionMode,
            createdAt: new Date().toISOString(),
          },
        });
        return;
      }
      case "set-hide-when-quiet":
        setSettings((previous) => ({ ...previous, hideWhenQuiet: action.value }));
        return;
      case "set-catch":
        setCatchMode(action.value);
        return;
      case "close":
        setSettings((previous) => ({ ...previous, enabled: false }));
        return;
    }
  });
  const onEvent = useStableCallback((event: DesktopWidgetEvent) => {
    if (event.kind !== "status") return;
    if (event.type === "moved") {
      setSettings((previous) => ({ ...previous, position: event.position }));
    } else if (event.type === "closed") {
      setSettings((previous) => ({ ...previous, enabled: false }));
    } else if (
      event.type === "action" &&
      typeof event.action === "object" &&
      event.action !== null
    ) {
      void run(event.action as StatusWidgetAction);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the widget window's IPC events.
  useEffect(() => bridge.onEvent(onEvent), [bridge, onEvent]);

  const onRead = useStableCallback((key: string, request: WidgetRequest | null) =>
    setPending((previous) =>
      JSON.stringify(previous[key]) === JSON.stringify(request)
        ? previous
        : { ...previous, [key]: request },
    ),
  );
  const onPins = useStableCallback((environmentId: EnvironmentId, next: ReadonlyArray<WidgetPin>) =>
    setPins((previous) =>
      JSON.stringify(previous[environmentId]) === JSON.stringify(next)
        ? previous
        : { ...previous, [environmentId]: next },
    ),
  );
  const capable = environments.filter(
    (env) => env.serverConfig?.environment.capabilities.projectBoard === true,
  );
  return (
    <>
      {asking.map(({ thread }) => (
        <PendingRequestReader
          key={chatKeyOf(thread.environmentId, thread.id)}
          thread={thread}
          status={widgetStatusOf(thread)}
          onRead={onRead}
        />
      ))}
      {capable.map((env) => (
        <PinnedBoards
          key={env.environmentId}
          environmentId={env.environmentId}
          environment={environmentName(env.environmentId)}
          threads={threads}
          onPins={onPins}
        />
      ))}
    </>
  );
}

/** Reads one asking chat's request or plan: only these chats' details are followed. */
const PendingRequestReader = memo(function PendingRequestReader(props: {
  readonly thread: SidebarThreadSummary;
  readonly status: ReturnType<typeof widgetStatusOf>;
  readonly onRead: (key: string, request: WidgetRequest | null) => void;
}) {
  const { thread, status, onRead } = props;
  const projection = useQuietThreadProjection(scopeThreadRef(thread.environmentId, thread.id));
  const key = chatKeyOf(thread.environmentId, thread.id);
  const plan = projection?.projection.turnItems.findLast((item) => item.type === "proposed_plan");
  const request =
    status === null || projection === null
      ? null
      : widgetRequestOf(status, thread, {
          ...derivePendingThreadRequests(projection.projection),
          planMarkdown: plan?.type === "proposed_plan" ? plan.markdown : null,
        });
  const value = JSON.stringify(request);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports this chat's request to the publisher, which sends it to the widget window.
  useEffect(() => {
    onRead(key, JSON.parse(value));
  }, [key, value, onRead]);
  return null;
});

/** The pinned item of each board on one environment that has one, as the widget's cards. */
function PinnedBoards(props: {
  readonly environmentId: EnvironmentId;
  readonly environment: string | null;
  readonly threads: ReadonlyArray<SidebarThreadSummary>;
  readonly onPins: (environmentId: EnvironmentId, pins: ReadonlyArray<WidgetPin>) => void;
}) {
  const boards = useEnvironmentQuery(
    boardEnvironment.boards({ environmentId: props.environmentId, input: {} }),
  );
  const [found, setFound] = useState<Readonly<Record<string, WidgetPin | null>>>({});
  const [pinIds] = useLocalStorage("t3.board.pin", NO_PINS, PinsSchema);
  const pinned = (boards.data ?? []).filter((board) => pinIds[board.id] !== undefined);
  const onPin = useStableCallback((boardId: string, pin: WidgetPin | null) =>
    setFound((previous) =>
      JSON.stringify(previous[boardId]) === JSON.stringify(pin)
        ? previous
        : { ...previous, [boardId]: pin },
    ),
  );
  const next = pinned.flatMap((board) => {
    const pin = found[board.id];
    return pin == null ? [] : [pin];
  });
  const value = JSON.stringify(next);
  const { onPins, environmentId } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports this environment's pins to the publisher, which sends them to the widget window.
  useEffect(() => {
    onPins(environmentId, JSON.parse(value));
  }, [environmentId, value, onPins]);
  return (
    <>
      {pinned.map((board) => (
        <PinnedBoard
          key={board.id}
          environmentId={props.environmentId}
          environment={props.environment}
          boardId={board.id}
          board={board.name}
          threads={props.threads}
          onPin={onPin}
        />
      ))}
    </>
  );
}

const PinsSchema = Schema.Record(Schema.String, Schema.String);
const NO_PINS: Readonly<Record<string, string>> = {};

function PinnedBoard(props: {
  readonly environmentId: EnvironmentId;
  readonly environment: string | null;
  readonly boardId: string;
  readonly board: string;
  readonly threads: ReadonlyArray<SidebarThreadSummary>;
  readonly onPin: (boardId: string, pin: WidgetPin | null) => void;
}) {
  const { environmentId, boardId, threads } = props;
  const [pinnedId] = useBoardPin(boardId);
  const view = useEnvironmentQuery(boardEnvironment.view({ environmentId, input: { boardId } }));
  const localVisits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const board = view.data;
  let pin: WidgetPin | null = null;
  if (board != null && pinnedId !== null) {
    const index = indexBoard(board.tasks, {
      attention: boardAttentionOf(
        environmentId,
        [
          ...board.tasks.flatMap((task) => task.chats),
          ...board.unlinked,
          ...board.goals.flatMap((goal) => goal.chats),
        ],
        threads,
        localVisits,
      ),
      goals: board.goals,
    });
    const task: BoardTask | undefined = board.tasks.find((candidate) => candidate.id === pinnedId);
    if (task !== undefined) {
      const waitingThreads = new Set(
        threads.flatMap((thread) =>
          thread.environmentId === environmentId && isThreadWaiting(thread) ? [thread.id] : [],
        ),
      );
      const waiting = new Set(
        [...board.tasks.flatMap((entry) => entry.chats), ...board.unlinked].flatMap((chat) =>
          chat.threadId !== null && waitingThreads.has(ThreadId.make(chat.threadId))
            ? [chat.sessionId]
            : [],
        ),
      );
      pin = widgetPinOf({
        environmentId,
        boardId,
        board: props.board,
        environment: props.environment,
        index,
        task,
        view: pinViewOf(index, task, waiting),
      });
    }
  }
  const value = JSON.stringify(pin);
  const { onPin } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports this board's pin to the publisher, which sends it to the widget window.
  useEffect(() => {
    onPin(boardId, JSON.parse(value));
  }, [boardId, value, onPin]);
  return null;
}

function detailOf(
  thread: SidebarThreadSummary,
  status: NonNullable<ReturnType<typeof widgetStatusOf>>,
  gt: ReturnType<typeof useGT>,
): string {
  const provider = thread.runtime?.providerName ?? "";
  switch (status) {
    case "request":
      return gt`${plural({ count: thread.pendingGuestMessageCount ?? 1 }, { one: part`${{ count: thread.pendingGuestMessageCount ?? 1 }} guest message`, other: part`${{ count: thread.pendingGuestMessageCount ?? 1 }} guest messages` })}`;
    case "waiting":
      return thread.blockedOnThreadWait === true ? gt`on another chat` : gt`on background work`;
    case "failed":
      return thread.runtime?.lastError ?? provider;
    case "limited": {
      const reset = thread.runtime?.usageLimitResetAt ?? thread.limitRecovery?.resetAt ?? null;
      return reset === null
        ? provider
        : gt`Retry after ${{ time: new Date(reset).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) }}`;
    }
    default:
      return provider;
  }
}

function sinceOf(
  thread: SidebarThreadSummary,
  status: NonNullable<ReturnType<typeof widgetStatusOf>>,
): string | null {
  if (status === "input") return thread.pendingUserInputAt ?? thread.updatedAt;
  if (status === "working" || status === "connecting") {
    return thread.runtime?.activityStartedAt ?? thread.runtime?.updatedAt ?? thread.updatedAt;
  }
  return thread.runtime?.updatedAt ?? thread.updatedAt;
}
