import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { BoardChat, BoardTask, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, SquareKanbanIcon } from "lucide-react";
import type { ReactNode } from "react";

import { boardEnvironment } from "~/state/board";
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { buildThreadRouteParams } from "~/threadRoutes";

import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { ancestorsOf, type BoardTaskTab, indexBoard } from "./board.logic";
import { BoardDotMark } from "./BoardNotes";
import {
  boardLinesOf,
  coordinatedBy,
  coordinatedRows,
  type CoordinatedRow,
  type CoordinatedStanding,
  coordinatorAbove,
} from "./boardThreadLinks.logic";

const COORDINATED_SHOWN = 8;

function TextLink(props: { readonly onClick: () => void; readonly children: ReactNode }) {
  return (
    <button
      type="button"
      className="min-w-0 truncate text-start text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

/** One task under the item this thread coordinates, with the ways into it. */
function CoordinatedTask(props: {
  readonly row: CoordinatedRow;
  readonly onOpen: (taskId: string, tab?: BoardTaskTab) => void;
  readonly onOpenThread: (chat: BoardChat) => void;
}) {
  const gt = useGT();
  const { task, standing, chat } = props.row;
  const says: Record<CoordinatedStanding, string> = {
    decide: gt`needs your decision`,
    hand: gt`in hand`,
    working: gt`being worked on`,
    idle: gt`its thread is idle`,
    open: gt`not begun`,
    waiting: gt`waiting`,
    done: gt`finished`,
  };
  return (
    <li data-standing={standing} className="flex min-w-0 items-start gap-2 px-2 py-1 text-xs">
      <span aria-hidden className="flex h-4 w-3 shrink-0 items-center justify-center">
        {standing === "done" ? (
          <CheckIcon className="size-3 text-success" />
        ) : (
          <BoardDotMark
            dot={
              standing === "decide"
                ? "needs"
                : standing === "hand" || standing === "working"
                  ? "working"
                  : standing === "idle"
                    ? "idle"
                    : "offline"
            }
          />
        )}
      </span>
      <div className="grid min-w-0 flex-1">
        <button
          type="button"
          className="min-w-0 truncate text-start hover:underline"
          onClick={() => props.onOpen(task.id)}
        >
          {task.title}
        </button>
        <div className="flex min-w-0 flex-wrap gap-x-2 text-2xs text-muted-foreground">
          <span>{says[standing]}</span>
          {standing === "decide" ? (
            <TextLink onClick={() => props.onOpen(task.id, "decisions")}>{gt`Decide`}</TextLink>
          ) : null}
          {chat !== null ? (
            <TextLink onClick={() => props.onOpenThread(chat)}>{gt`Thread`}</TextLink>
          ) : null}
          {standing === "open" ? null : (
            <TextLink onClick={() => props.onOpen(task.id, "handoff")}>{gt`Handoff`}</TextLink>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * Project Board fork: the board items a thread is on, in its details panel. The task in hand shows
 * under its feature and module; each name opens that item on the board. The thread that coordinates
 * an item gets that item with every task under it instead.
 */
export function ThreadBoardLinks(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const shell = useQuietThreadShell(scopeThreadRef(props.environmentId, props.threadId));
  const links = (shell?.issues ?? []).filter((link) => link.tracker === "board");
  const { lines } = boardLinesOf(links, 6);
  const boardId = links[0]?.scope ?? null;
  // The board's own read, shared with the board screen, gives the feature and module above a task.
  const view = useEnvironmentQuery(
    boardId === null
      ? null
      : boardEnvironment.view({ environmentId: props.environmentId, input: { boardId } }),
  );
  if (boardId === null || lines.length === 0) return null;
  const index = view.data ? indexBoard(view.data.tasks) : null;
  const open = (taskId: string, tab?: BoardTaskTab) =>
    void navigate({
      to: "/board",
      search: { env: props.environmentId, board: boardId, task: taskId, tab },
    });
  const openThread = ({ threadId }: BoardChat) => {
    if (threadId === null) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({ environmentId: props.environmentId, threadId }),
    });
  };
  const levelName = (level: 1 | 2 | 3 | null) =>
    level === 1 ? gt`Feature` : level === 2 ? gt`Module` : level === 3 ? gt`Task` : null;
  const marked = lines.find((line) => line.inHand) ?? null;
  // Links written before the hand mark existed: the board's own record says which task holds this chat.
  const boardHand =
    marked === null
      ? (view.data?.tasks.find((task) =>
          task.chats.some((chat) => chat.threadId === props.threadId),
        ) ?? null)
      : null;
  const handKey = marked?.key ?? boardHand?.id ?? null;
  const handTask = handKey === null ? null : (index?.byId.get(handKey) ?? null);
  const inHand =
    handKey === null
      ? null
      : {
          key: handKey,
          title: marked?.title ?? handTask?.title ?? "",
          level: marked?.level ?? handTask?.level ?? null,
        };
  const led = index === null ? null : coordinatedBy(index, props.threadId);
  const rows = index === null || led === null ? [] : coordinatedRows(index, led, props.threadId);
  const topTask = led ?? handTask;
  const top = led === null ? inHand : { key: led.id, title: led.title, level: led.level };
  const openDecisions = led?.decisions.filter(({ status }) => status === "open").length ?? 0;
  const coordinator =
    index === null || led !== null || handTask === null ? null : coordinatorAbove(index, handTask);
  const others = lines
    .filter((line) => line.key !== top?.key && !rows.some(({ task }) => task.id === line.key))
    .map((line) => ({ ...line, level: line.level ?? index?.byId.get(line.key)?.level ?? null }));
  const path: ReadonlyArray<BoardTask> =
    index !== null && topTask !== null ? ancestorsOf(index, topTask) : [];

  return (
    <ThreadDetailsSection headingId="thread-details-board-heading" title={gt`Board`}>
      <div data-thread-board-links className="flex flex-col gap-1 px-1">
        {top !== null ? (
          <div
            data-thread-board-hand
            data-status={topTask?.status}
            className="relative grid gap-0.5 overflow-hidden rounded-md border border-border/70 bg-card py-1.5 ps-3 pe-2"
          >
            <span
              aria-hidden
              className="absolute inset-y-0 start-0 w-[3px] bg-(--app-theme-accent,var(--primary))"
            />
            {path.length > 0 ? (
              <nav
                aria-label={gt`Where this task sits`}
                className="flex min-w-0 flex-wrap items-center gap-x-0.5 text-2xs text-muted-foreground"
              >
                {path.map((parent) => (
                  <span key={parent.id} className="flex min-w-0 items-center gap-0.5">
                    <button
                      type="button"
                      className="min-w-0 truncate hover:text-foreground hover:underline"
                      aria-label={`${levelName(parent.level) ?? ""} ${parent.title}`.trim()}
                      onClick={() => open(parent.id)}
                    >
                      {parent.title}
                    </button>
                    <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
                  </span>
                ))}
              </nav>
            ) : null}
            <button
              type="button"
              className="min-w-0 truncate text-start font-medium text-sm hover:underline"
              onClick={() => open(top.key)}
            >
              {top.title}
            </button>
            <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
              {levelName(top.level) ? <span>{levelName(top.level)}</span> : null}
              <span className="font-medium text-foreground">
                {led === null ? gt`in hand` : gt`coordinated by this thread`}
              </span>
              {topTask?.status === "paused" ? <span>· {gt`paused`}</span> : null}
              {topTask?.status === "done" ? <span>· {gt`done`}</span> : null}
            </div>
            {led !== null ? (
              <div className="flex flex-wrap gap-x-2 text-2xs text-muted-foreground">
                <span>
                  {gt`${{ done: rows.filter(({ standing }) => standing === "done").length }} of ${{ total: rows.length }} finished`}
                </span>
                <TextLink onClick={() => open(led.id, "decisions")}>
                  {openDecisions > 0 ? gt`Decisions (${{ count: openDecisions }})` : gt`Decisions`}
                </TextLink>
                <TextLink onClick={() => open(led.id, "handoff")}>{gt`Handoff`}</TextLink>
              </div>
            ) : null}
            {coordinator !== null ? (
              <div className="flex text-2xs">
                <TextLink onClick={() => openThread(coordinator)}>
                  {gt`Coordinator: ${{ thread: coordinator.title || gt`Thread` }}`}
                </TextLink>
              </div>
            ) : null}
          </div>
        ) : null}
        {led !== null && rows.length > 0 ? (
          <ul data-thread-board-coordinated className="flex flex-col">
            {rows.slice(0, COORDINATED_SHOWN).map((row) => (
              <CoordinatedTask
                key={row.task.id}
                row={row}
                onOpen={open}
                onOpenThread={openThread}
              />
            ))}
            {rows.length > COORDINATED_SHOWN ? (
              <li className="flex px-2 ps-7 text-2xs">
                <TextLink onClick={() => open(led.id, "subtasks")}>
                  {gt`${{ count: rows.length - COORDINATED_SHOWN }} more`}
                </TextLink>
              </li>
            ) : null}
          </ul>
        ) : null}
        {others.length > 0 ? (
          <ul className="flex flex-col">
            {others.map((line) => (
              <li key={line.key}>
                <button
                  type="button"
                  onClick={() => open(line.key)}
                  className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-start text-xs hover:bg-accent"
                >
                  <SquareKanbanIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  {levelName(line.level) ? (
                    <span className="shrink-0 text-muted-foreground">{levelName(line.level)}</span>
                  ) : null}
                  <span className="min-w-0 flex-1 truncate">{line.title}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
