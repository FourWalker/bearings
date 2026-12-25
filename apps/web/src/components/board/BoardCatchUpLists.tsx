import type { BoardChat, BoardTask } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";

import { ancestorsOf, type BoardIndex, type BoardTaskTab } from "./board.logic";
import { Card, Muted } from "./BoardCard";
import { BoardDotMark } from "./BoardNotes";
import type { CatchUp, MovingRow, NeedRow } from "./catchUp.logic";

/**
 * Project Board fork: the three lists a person catches up with, on the Catch up view and on a
 * feature's page.
 */
export interface CatchUpActions {
  readonly index: BoardIndex;
  /** The feature whose page these are on: its own name is left out of the rows. */
  readonly within?: BoardTask | undefined;
  readonly onOpenTask: (task: BoardTask, tab?: BoardTaskTab) => void;
  readonly onOpenThread: (chat: BoardChat) => void;
  readonly onOpenGoals: () => void;
}

const SHOWN = 5;
export const ROW = "flex items-start gap-2.5 border-t py-2.5 first:border-t-0 first:pt-1 last:pb-1";
export const LINK = "min-w-0 text-start hover:underline";
export const NOTE = "text-muted-foreground text-xs";

export function useAgo() {
  const m = useMessages();
  return (ms: number) => formatRelativeTimeLabel(new Date(ms).toISOString(), m);
}

export function CountBadge(props: { readonly count: number }) {
  return (
    <span className="rounded-full bg-muted px-2 text-2xs text-muted-foreground tabular-nums">
      {props.count}
    </span>
  );
}

/** The first rows, and the rest once asked for. */
export function Rows<Row>(props: {
  readonly rows: ReadonlyArray<Row>;
  readonly render: (row: Row) => ReactNode;
}) {
  const gt = useGT();
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, props.rows.length - SHOWN);
  // One more row takes no more room than the button that would hide it.
  const cut = hidden > 1;
  return (
    <div>
      {(cut ? props.rows.slice(0, SHOWN) : props.rows).map(props.render)}
      {cut ? (
        <div className="pt-1">
          <Button size="xs" variant="ghost-muted" onClick={() => setAll(true)}>
            {gt`Show ${{ count: hidden }} more`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function Folded(props: {
  readonly title: string;
  readonly count?: number;
  readonly children: ReactNode;
}) {
  return (
    <Collapsible className="group">
      <CollapsibleTrigger className="flex items-center gap-1.5 rounded-sm py-1 text-muted-foreground text-sm outline-none ring-ring hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset">
        <ChevronRightIcon className="size-3.5 group-data-open:rotate-90 rtl:-scale-x-100" />
        {props.title}
        {props.count === undefined ? null : <CountBadge count={props.count} />}
      </CollapsibleTrigger>
      <CollapsiblePanel>{props.children}</CollapsiblePanel>
    </Collapsible>
  );
}

/** The names above a task, for the small line under it. */
const pathOf =
  ({ index, within }: CatchUpActions) =>
  (task: BoardTask | null) =>
    task === null
      ? null
      : ancestorsOf(index, task)
          .filter((above) => above.id !== within?.id)
          .map((above) => above.title)
          .join(" › ") || null;

export function NeedsCard(
  props: CatchUpActions & { readonly id?: string; readonly needs: CatchUp["needs"] },
) {
  const gt = useGT();
  const ago = useAgo();
  const path = pathOf(props);
  const why = (row: NeedRow) => {
    switch (row.kind) {
      case "approval":
        return gt`Waiting for your approval`;
      case "question":
        return gt`Waiting for your answer`;
      case "ship":
        return gt`Ready to ship: say yes in its thread`;
      case "stopped":
        return gt`Stopped on an error`;
      case "decision":
        return row.stops ? gt`Work is stopped until you decide` : gt`Needs your decision`;
      case "closePhase":
        return gt`Everything in this phase is done`;
      case "proposedPhase":
        return gt`An agent proposed this phase`;
      case "goal":
        return gt`This Goal is waiting for you`;
    }
  };
  const title = (row: NeedRow) =>
    row.kind === "closePhase"
      ? gt`Close “${{ phase: row.title }}” and move on?`
      : row.kind === "proposedPhase"
        ? gt`Add the phase “${{ phase: row.title }}”?`
        : row.title || gt`New chat`;
  const act = (row: NeedRow) => {
    if (row.kind === "goal") props.onOpenGoals();
    else if (row.chat !== null && row.chat.threadId !== null) props.onOpenThread(row.chat);
    else if (row.task !== null)
      props.onOpenTask(row.task, row.kind === "decision" ? "decisions" : "overview");
  };
  const action = (row: NeedRow) =>
    row.kind === "decision"
      ? gt`Decide`
      : row.kind === "approval" || row.kind === "question"
        ? gt`Answer`
        : gt`Open`;
  // Where a decision is filed says more than the thread's own name does.
  const where = (row: NeedRow) =>
    row.task === null || row.task.id === props.within?.id
      ? null
      : row.title === row.task.title
        ? path(row.task)
        : [path(row.task), row.task.title].filter(Boolean).join(" › ");
  return (
    <div id={props.id} className="scroll-mt-4">
      <Card
        title={gt`Needs you`}
        actions={props.needs.length > 0 ? <CountBadge count={props.needs.length} /> : undefined}
      >
        {props.needs.length === 0 ? (
          <Muted>{gt`Nothing is waiting for you.`}</Muted>
        ) : (
          <Rows
            rows={props.needs}
            render={(row) => (
              <div key={row.key} className={ROW} data-board-need={row.kind}>
                <span className="flex h-5 items-center">
                  <BoardDotMark dot={row.kind === "stopped" ? "stopped" : "needs"} />
                </span>
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <button
                    type="button"
                    dir="auto"
                    className={cn(LINK, "font-medium text-sm")}
                    onClick={() => act(row)}
                  >
                    {title(row)}
                  </button>
                  <span className={NOTE}>
                    <span className={cn(row.stops && "font-medium text-foreground")}>
                      {why(row)}
                    </span>
                    {[where(row), row.at === null ? null : ago(row.at)]
                      .filter(Boolean)
                      .map((part) => ` · ${part}`)
                      .join("")}
                  </span>
                </div>
                <Button size="xs" variant="outline" onClick={() => act(row)}>
                  {action(row)}
                </Button>
              </div>
            )}
          />
        )}
      </Card>
    </div>
  );
}

export function MovingCard(
  props: CatchUpActions & {
    readonly id?: string;
    readonly moving: CatchUp["moving"];
    readonly quiet: CatchUp["quiet"];
  },
) {
  const gt = useGT();
  const ago = useAgo();
  const path = pathOf(props);
  const state = (row: MovingRow) => {
    switch (row.state) {
      case "working":
        return gt`Working now`;
      case "reply":
        return gt`Reply ready`;
      case "ready":
        return gt`Can start now`;
      case "handedOver":
        return gt`Free to pick up`;
      case "idle":
      case "quiet":
        return ago(row.at);
    }
  };
  const detail = (row: MovingRow) => {
    if (row.state === "ready") return gt`${{ task: row.clearedBy ?? "" }} is finished.`;
    return row.task?.lastAction?.text ?? null;
  };
  const row = (item: MovingRow) => {
    const { chat, task } = item;
    const text = detail(item);
    const next = task?.next?.text ?? null;
    const open = () => {
      if (task !== null) props.onOpenTask(task);
      else if (chat !== null) props.onOpenThread(chat);
    };
    return (
      <div key={item.key} className={ROW} data-board-moving={item.state}>
        <span className="flex h-5 items-center">
          <BoardDotMark
            dot={
              item.state === "working"
                ? "working"
                : item.state === "reply" || item.state === "ready"
                  ? "finished"
                  : item.state === "quiet"
                    ? "offline"
                    : "idle"
            }
          />
        </span>
        <div className="grid min-w-0 flex-1 gap-0.5">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <button
              type="button"
              dir="auto"
              className={cn(LINK, "font-medium text-sm")}
              onClick={open}
            >
              {item.title || gt`New chat`}
            </button>
            <span
              className={cn(
                NOTE,
                (item.state === "working" || item.state === "reply" || item.state === "ready") &&
                  "font-medium text-success-foreground",
              )}
            >
              {state(item)}
            </span>
          </div>
          {text !== null ? (
            <p dir="auto" className="line-clamp-2 text-sm">
              {text}
            </p>
          ) : null}
          <p className={cn(NOTE, "line-clamp-2")}>
            {[path(task), next === null ? null : gt`Next: ${{ text: next }}`]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        {chat !== null && chat.threadId !== null ? (
          <Button size="xs" variant="outline" onClick={() => props.onOpenThread(chat)}>
            {item.state === "reply" ? gt`Read it` : gt`Open thread`}
          </Button>
        ) : null}
      </div>
    );
  };
  return (
    <div id={props.id} className="scroll-mt-4">
      <Card
        title={gt`Moving`}
        actions={props.moving.length > 0 ? <CountBadge count={props.moving.length} /> : undefined}
      >
        {props.moving.length === 0 ? (
          <Muted>{gt`No work in progress right now.`}</Muted>
        ) : (
          <Rows rows={props.moving} render={row} />
        )}
        {props.quiet.length > 0 ? (
          <Folded title={gt`Started, then went quiet`} count={props.quiet.length}>
            {props.quiet.map(row)}
          </Folded>
        ) : null}
      </Card>
    </div>
  );
}

export function DoneCard(
  props: CatchUpActions & {
    readonly id?: string;
    readonly title?: string;
    readonly catchUp: Pick<CatchUp, "done" | "doneCount" | "doneEarlier" | "added">;
  },
) {
  const gt = useGT();
  const ago = useAgo();
  const { done, doneCount, doneEarlier, added } = props.catchUp;
  const newest = added.slice(0, 4);
  return (
    <div id={props.id} className="scroll-mt-4">
      <Card
        title={props.title ?? gt({ context: "finished tasks" })`Done`}
        actions={doneCount > 0 ? <CountBadge count={doneCount} /> : undefined}
      >
        {doneEarlier ? (
          <Muted>
            {done.length > 0
              ? gt`Nothing was finished in this time. The latest before it:`
              : gt`Nothing is finished yet.`}
          </Muted>
        ) : null}
        <Rows
          rows={done}
          render={(group) => (
            <div
              key={group.feature.id}
              className="grid gap-1.5 border-t py-2.5 first:border-t-0 first:pt-1 last:pb-1"
            >
              {group.feature.id === props.within?.id ? null : (
                <button
                  type="button"
                  dir="auto"
                  className={cn(LINK, "font-medium text-sm")}
                  onClick={() => props.onOpenTask(group.feature)}
                >
                  {group.feature.title}
                </button>
              )}
              {group.tasks.map((task) => {
                const result = task.doneNote ?? task.lastAction?.text ?? null;
                return (
                  <div key={task.id} className="flex items-start gap-2.5">
                    <span className="flex h-5 items-center text-success-foreground">
                      <CheckIcon className="size-3.5" aria-hidden />
                    </span>
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                        {task.id === group.feature.id && task.id !== props.within?.id ? (
                          <span className="text-sm">{gt`The whole feature is finished`}</span>
                        ) : (
                          <button
                            type="button"
                            dir="auto"
                            className={cn(LINK, "text-sm")}
                            onClick={() => props.onOpenTask(task)}
                          >
                            {task.title}
                          </button>
                        )}
                        <span className={NOTE}>{ago(task.doneAt ?? task.updatedAt)}</span>
                        {task.problem === undefined ? null : (
                          <Badge variant="error">
                            {task.problem === "review"
                              ? gt`A review found a problem`
                              : gt`Its check failed`}
                          </Badge>
                        )}
                      </div>
                      {result === null || result === task.title ? null : (
                        <p dir="auto" className={cn(NOTE, "line-clamp-2")}>
                          {result}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        />
        {newest.length > 0 ? (
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-t pt-2.5">
            <span className={NOTE}>{gt`New on the board:`}</span>
            {newest.map((task) => (
              <button
                key={task.id}
                type="button"
                dir="auto"
                className={cn(LINK, "text-xs")}
                onClick={() => props.onOpenTask(task)}
              >
                {task.title}
              </button>
            ))}
            {added.length > newest.length ? (
              <span className={NOTE}>
                {gt`and ${{ count: added.length - newest.length }} more`}
              </span>
            ) : null}
          </div>
        ) : null}
      </Card>
    </div>
  );
}
