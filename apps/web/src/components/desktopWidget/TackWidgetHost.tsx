import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  type DesktopWidgetEvent,
  type EnvironmentId,
  type ProjectId,
  RuntimeRequestId,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { useScratchProject } from "~/hooks/useScratchProject";
import { useStableCallback } from "~/hooks/useStableCallback";
import { getI18nSnapshot, subscribeI18n } from "~/i18n/runtime";
import { boardEnvironment } from "~/state/board";
import { useQuietThreadProjection } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";

import { useTackChat } from "../board/useTackChat";
import { readRootThemeKey, subscribeRootTheme } from "./statusWidget.logic";
import {
  NO_BOARD,
  type TackWidgetAction,
  type TackWidgetContext,
  type TackWidgetState,
  boardContextKey,
  chipKeys,
  withRecent,
} from "./tackWidget.logic";

const Position = Schema.Struct({ x: Schema.Number, y: Schema.Number });
const TackWidgetSettings = Schema.Struct({
  enabled: Schema.Boolean,
  position: Schema.NullOr(Position),
  current: Schema.String,
  recent: Schema.Array(Schema.String),
  /** The Summon Tack shortcut, an Electron accelerator. Optional: older stored values lack it. */
  shortcut: Schema.optional(Schema.NullOr(Schema.String)),
});
type TackWidgetSettings = typeof TackWidgetSettings.Type;
const DEFAULT_SETTINGS: TackWidgetSettings = {
  enabled: false,
  position: null,
  current: NO_BOARD,
  recent: [],
};
const SETTINGS_KEY = "t3.desktopWidget.tack";

/** Tack on the desktop: on or off, where it sits, the context it is in and the boards used last. */
export function useTackWidgetSettings() {
  return useLocalStorage(SETTINGS_KEY, DEFAULT_SETTINGS, TackWidgetSettings);
}

const ShortcutStatus = Schema.NullOr(
  Schema.Struct({ accelerator: Schema.String, registered: Schema.Boolean }),
);

/** Whether the Summon Tack shortcut could be claimed: another app may already hold it. */
export function useTackShortcutStatus() {
  return useLocalStorage("t3.desktopWidget.tack.shortcutStatus", null, ShortcutStatus);
}

/** The Summon Tack choices, as Electron accelerators. */
export const TACK_SHORTCUTS = [
  "CommandOrControl+Alt+Space",
  "CommandOrControl+Shift+Space",
  "CommandOrControl+Alt+T",
] as const;

/** Turns Tack on the desktop on or off: the keybinding and the View menu. */
export function toggleTackWidget() {
  if (window.desktopBridge?.widgets === undefined) return;
  writeLocalStorageValue(
    SETTINGS_KEY,
    (previous) => ({ ...previous, enabled: !previous.enabled }),
    DEFAULT_SETTINGS,
    TackWidgetSettings,
  );
}

/**
 * Project Board fork: runs in the main window while Tack on the desktop is on. It opens the widget,
 * lists the boards it can switch to, and runs Tack's chat for the context the widget is in.
 */
export function TackWidgetPublisher() {
  const gt = useGT();
  const bridge = window.desktopBridge!.widgets!;
  const [settings, setSettings] = useTackWidgetSettings();
  const [, setShortcutStatus] = useTackShortcutStatus();
  const { environments } = useEnvironments();
  const scratch = useScratchProject();
  const language = useSyncExternalStore(subscribeI18n, getI18nSnapshot).locale;
  const themeKey = useSyncExternalStore(subscribeRootTheme, readRootThemeKey);
  const [boards, setBoards] = useState<Readonly<Record<string, ReadonlyArray<TackWidgetContext>>>>(
    {},
  );
  const capable = environments.filter(
    (env) => env.serverConfig?.environment.capabilities.projectBoard === true,
  );
  const labelOf = (id: EnvironmentId) =>
    environments.length > 1
      ? (environments.find((env) => env.environmentId === id)?.label ?? null)
      : null;
  const contexts: TackWidgetContext[] = [
    { key: NO_BOARD, name: gt("No board"), environment: null },
    ...Object.values(boards).flat(),
  ];
  const current = contexts.some((context) => context.key === settings.current)
    ? settings.current
    : NO_BOARD;
  const base = {
    language,
    theme: JSON.parse(themeKey) as TackWidgetState["theme"],
    contexts,
    chips: chipKeys(settings.recent, contexts),
    current,
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the widget window in the desktop app's main process while Tack on the desktop is on.
  useEffect(() => {
    bridge.show("tack", settings.position);
    return () => bridge.hide("tack");
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the saved position only matters when the window opens; moves are saved back while it is open.
  }, [bridge]);

  const shortcut = settings.shortcut ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- claims the Summon Tack global shortcut in the desktop app's main process while Tack on the desktop is on.
  useEffect(() => {
    bridge.setShortcut("tack", shortcut);
    return () => bridge.setShortcut("tack", null);
  }, [bridge, shortcut]);

  const onEvent = useStableCallback((event: DesktopWidgetEvent) => {
    if (event.kind !== "tack") return;
    if (event.type === "shortcut") {
      setShortcutStatus({ accelerator: event.accelerator, registered: event.registered });
      return;
    }
    if (event.type === "moved") {
      setSettings((previous) => ({ ...previous, position: event.position }));
      return;
    }
    if (event.type === "closed") {
      setSettings((previous) => ({ ...previous, enabled: false }));
      return;
    }
    const action = event.action as TackWidgetAction;
    if (action.type === "switch") {
      setSettings((previous) => ({
        ...previous,
        current: action.key,
        recent: withRecent(previous.recent, action.key),
      }));
    } else if (action.type === "close") {
      setSettings((previous) => ({ ...previous, enabled: false }));
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the widget window's IPC events.
  useEffect(() => bridge.onEvent(onEvent), [bridge, onEvent]);

  const onBoards = useStableCallback(
    (environmentId: EnvironmentId, next: ReadonlyArray<TackWidgetContext>) =>
      setBoards((previous) =>
        JSON.stringify(previous[environmentId]) === JSON.stringify(next)
          ? previous
          : { ...previous, [environmentId]: next },
      ),
  );

  // The local environment first; else a board's environment, when it offers a No project folder.
  const scratchEnvironment = scratch.scratchEnvironmentId(capable[0]?.environmentId ?? null);
  const separator = current.indexOf(":");
  const boardEnvironmentId =
    current === NO_BOARD ? null : (current.slice(0, separator) as EnvironmentId);
  const boardId = current === NO_BOARD ? null : current.slice(separator + 1);
  return (
    <>
      {capable.map((env) => (
        <BoardsOf
          key={env.environmentId}
          environmentId={env.environmentId}
          environment={labelOf(env.environmentId)}
          onBoards={onBoards}
        />
      ))}
      {boardEnvironmentId !== null && boardId !== null ? (
        <BoardTackChat
          key={current}
          environmentId={boardEnvironmentId}
          boardId={boardId}
          boardName={contexts.find((context) => context.key === current)?.name ?? ""}
          base={base}
        />
      ) : scratchEnvironment !== null ? (
        <TackContextChat
          key={`${NO_BOARD}:${scratchEnvironment}`}
          environmentId={scratchEnvironment}
          boardId={null}
          boardName=""
          projectId={null}
          resolveProjectId={async () =>
            (await scratch.openScratchProject(scratchEnvironment))?.id ?? null
          }
          base={base}
        />
      ) : (
        <Unavailable base={base} reason="no-folder" />
      )}
    </>
  );
}

type Base = Pick<TackWidgetState, "language" | "theme" | "contexts" | "chips" | "current">;

/** No environment to run Tack in: the widget still shows the chips, without a chat. */
function Unavailable(props: {
  readonly base: Base;
  readonly reason: NonNullable<TackWidgetState["unavailable"]>;
}) {
  const bridge = window.desktopBridge!.widgets!;
  const state: TackWidgetState = {
    ...props.base,
    canAsk: false,
    unavailable: props.reason,
    bubbles: [],
    busy: false,
    waiting: false,
    mood: "idle",
    approval: null,
    hasThread: false,
  };
  const value = JSON.stringify(state);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends the widget its state over IPC; it is a separate window.
  useEffect(() => bridge.publish("tack", JSON.parse(value)), [bridge, value]);
  return null;
}

/** The boards on one environment, as contexts Tack can switch to. */
function BoardsOf(props: {
  readonly environmentId: EnvironmentId;
  readonly environment: string | null;
  readonly onBoards: (
    environmentId: EnvironmentId,
    boards: ReadonlyArray<TackWidgetContext>,
  ) => void;
}) {
  const boards = useEnvironmentQuery(
    boardEnvironment.boards({ environmentId: props.environmentId, input: {} }),
  );
  const value = JSON.stringify(
    (boards.data ?? []).map((board) => ({
      key: boardContextKey(props.environmentId, board.id),
      name: board.name,
      environment: props.environment,
    })),
  );
  const { onBoards, environmentId } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports this environment's boards to the publisher, which sends them to the widget window.
  useEffect(() => onBoards(environmentId, JSON.parse(value)), [environmentId, value, onBoards]);
  return null;
}

/** A board's Tack: the project its thread lives in comes from the board's workspaces. */
function BoardTackChat(props: {
  readonly environmentId: EnvironmentId;
  readonly boardId: string;
  readonly boardName: string;
  readonly base: Base;
}) {
  const view = useEnvironmentQuery(
    boardEnvironment.view({
      environmentId: props.environmentId,
      input: { boardId: props.boardId },
    }),
  );
  const projectId =
    view.data?.workspaces.find((workspace) => workspace.projectId !== null)?.projectId ?? null;
  if (view.data != null && projectId === null) {
    return <Unavailable base={props.base} reason="no-project" />;
  }
  if (projectId === null) return null;
  return (
    <TackContextChat
      environmentId={props.environmentId}
      boardId={props.boardId}
      boardName={props.boardName}
      projectId={projectId}
      base={props.base}
    />
  );
}

function TackContextChat(props: {
  readonly environmentId: EnvironmentId;
  readonly boardId: string | null;
  readonly boardName: string;
  readonly projectId: ProjectId | null;
  readonly resolveProjectId?: () => Promise<ProjectId | null>;
  readonly base: Base;
}) {
  const router = useRouter();
  const bridge = window.desktopBridge!.widgets!;
  const chat = useTackChat(
    {
      environmentId: props.environmentId,
      boardId: props.boardId,
      boardName: props.boardName,
      projectId: props.projectId,
    },
    {
      follow: true,
      role: "desktop",
      ...(props.resolveProjectId === undefined ? {} : { resolveProjectId: props.resolveProjectId }),
    },
  );
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const projection = useQuietThreadProjection(chat.waiting ? chat.threadRef : null);
  const pending =
    projection === null ? null : derivePendingThreadRequests(projection.projection).approvals[0];
  const state: TackWidgetState = {
    ...props.base,
    canAsk: chat.canAsk,
    unavailable: chat.canAsk ? null : "no-permission",
    bubbles: chat.bubbles,
    busy: chat.busy,
    waiting: chat.waiting,
    mood: chat.mood,
    approval:
      pending == null
        ? null
        : {
            kind: "approval",
            requestId: pending.requestId,
            requestKind: pending.requestKind,
            detail: pending.detail ?? pending.reason ?? "",
            canAnswer: pending.responseCapability === "live",
          },
    hasThread: chat.threadRef !== null,
  };
  const value = JSON.stringify(state);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends the widget its state over IPC; it is a separate window.
  useEffect(() => bridge.publish("tack", JSON.parse(value)), [bridge, value]);

  const onEvent = useStableCallback((event: DesktopWidgetEvent) => {
    if (event.kind !== "tack" || event.type !== "action") return;
    const action = event.action as TackWidgetAction;
    if (action.type === "send") void chat.send(action.text);
    else if (action.type === "reset") chat.reset();
    else if (action.type === "open-thread" && chat.threadRef !== null) {
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(chat.threadRef),
      });
    } else if (action.type === "approve" && chat.threadRef !== null) {
      void respondToApproval({
        environmentId: props.environmentId,
        input: {
          threadId: chat.threadRef.threadId,
          requestId: RuntimeRequestId.make(action.requestId),
          decision: action.decision,
        },
      });
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the widget window's IPC events.
  useEffect(() => bridge.onEvent(onEvent), [bridge, onEvent]);
  return null;
}
