import type { BoardTask } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";

import type { BoardIndex } from "./board.logic";
import { Card, Muted } from "./BoardCard";
import { Folded, useAgo } from "./BoardCatchUpLists";
import { BoardDotMark, type BoardNoteActions, BoardStar } from "./BoardNotes";
import { type FeatureRow, featureGroups, type Standing, standingOf } from "./catchUp.logic";

/** Where a feature, module or task stands, in a few words. */
function useStandingText() {
  const gt = useGT();
  const ago = useAgo();
  return (standing: Standing): string => {
    switch (standing.state) {
      case "needs":
        return gt`Needs you`;
      case "working":
        return gt`Working now`;
      case "reply":
        return gt`Reply ready`;
      case "blocked":
        return gt`Waits for ${{ task: standing.blockedBy ?? "" }}`;
      case "idle":
        return gt`Last worked on ${{ time: ago(standing.at) }}`;
      case "notStarted":
        return gt`Not started`;
      case "paused":
        return gt({ context: "work status" })`Paused`;
      case "done":
        return standing.at > 0 ? gt`Finished ${{ time: ago(standing.at) }}` : gt`Finished`;
      case "dropped":
        return gt`Closed as not needed`;
    }
  };
}

const DOTS = {
  needs: "needs",
  working: "working",
  reply: "finished",
  blocked: "offline",
  idle: "idle",
  notStarted: "offline",
  paused: "offline",
  done: "offline",
  dropped: "offline",
} as const;

function StandingBar(props: { readonly standing: Standing }) {
  const gt = useGT();
  const { done, total } = props.standing;
  if (total === 0) return null;
  return (
    <span className="flex items-center gap-2">
      <span aria-hidden className="h-1.5 w-20 overflow-hidden rounded-full bg-muted">
        <span
          className="block h-full rounded-full bg-success"
          style={{ width: `${Math.round((done / total) * 100)}%` }}
        />
      </span>
      <span className="whitespace-nowrap text-muted-foreground text-xs tabular-nums">
        {gt`${{ done }} of ${{ total }} done`}
      </span>
    </span>
  );
}

/** One module or task as a line: its name, where it stands and how much of it is done. */
export function StandingRow(props: {
  readonly index: BoardIndex;
  readonly task: BoardTask;
  readonly onOpenTask: (task: BoardTask) => void;
}) {
  const text = useStandingText();
  const standing = standingOf(props.index, props.task);
  const done = standing.state === "done" || standing.state === "dropped";
  return (
    <button
      type="button"
      data-board-standing={standing.state}
      className="flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md px-2 py-1.5 text-start hover:bg-accent"
      onClick={() => props.onOpenTask(props.task)}
    >
      <BoardDotMark dot={DOTS[standing.state]} />
      <span
        dir="auto"
        className={cn("min-w-0 flex-1 basis-48 truncate text-sm", done && "text-muted-foreground")}
      >
        {props.task.title}
      </span>
      <span className="max-w-full truncate text-muted-foreground text-xs">{text(standing)}</span>
      {done ? null : <StandingBar standing={standing} />}
    </button>
  );
}

function Feature(props: {
  readonly index: BoardIndex;
  readonly row: FeatureRow;
  readonly actions: Pick<BoardNoteActions, "onOpenTask" | "onStar">;
}) {
  const gt = useGT();
  const text = useStandingText();
  const { index } = props;
  const { task, standing, phase } = props.row;
  const modules = index.kidsOf(task.id);
  return (
    <div
      data-board-feature-row
      className="grid gap-1.5 border-t py-3 first:border-t-0 first:pt-1 last:pb-1"
    >
      <div className="flex items-start gap-2">
        <BoardStar index={index} task={task} onStar={props.actions.onStar} />
        <div className="grid min-w-0 flex-1 gap-1">
          <button
            type="button"
            dir="auto"
            className="text-start font-medium text-sm hover:underline"
            onClick={() => props.actions.onOpenTask(task)}
          >
            {task.title}
          </button>
          {task.description ? (
            <p dir="auto" className="line-clamp-2 text-muted-foreground text-sm">
              {task.description}
            </p>
          ) : null}
          <Collapsible className="group/feature">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="flex items-center gap-1.5 text-xs">
                <BoardDotMark dot={DOTS[standing.state]} />
                {text(standing)}
              </span>
              {phase === null ? null : (
                <span className="text-muted-foreground text-xs">
                  {gt`On ${{ phase: phase.name }}, phase ${{ n: phase.n }} of ${{ total: phase.of }}`}
                </span>
              )}
              <StandingBar standing={standing} />
              {modules.length > 0 ? (
                <CollapsibleTrigger className="flex items-center gap-1 rounded-sm text-muted-foreground text-xs outline-none ring-ring hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset">
                  <ChevronRightIcon className="size-3.5 group-data-open/feature:rotate-90 rtl:-scale-x-100" />
                  {gt`What is in it`}
                </CollapsibleTrigger>
              ) : null}
            </div>
            <CollapsiblePanel>
              <div className="-mx-2 grid pt-1">
                {modules.map((module) => (
                  <StandingRow
                    key={module.id}
                    index={index}
                    task={module}
                    onOpenTask={props.actions.onOpenTask}
                  />
                ))}
              </div>
            </CollapsiblePanel>
          </Collapsible>
        </div>
      </div>
    </div>
  );
}

/** Project Board fork: every feature on one page, by how alive it is. */
export function BoardFeatures(props: {
  readonly index: BoardIndex;
  readonly actions: Pick<BoardNoteActions, "onOpenTask" | "onStar">;
}) {
  const gt = useGT();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const groups = featureGroups(props.index, now);
  const rows = (list: ReadonlyArray<FeatureRow>): ReactNode => (
    <div>
      {list.map((row) => (
        <Feature key={row.task.id} index={props.index} row={row} actions={props.actions} />
      ))}
    </div>
  );
  const open = groups.moving.length + groups.quiet.length + groups.paused.length;
  return (
    <div data-board-features className="mx-auto grid w-full max-w-3xl gap-4 pb-16">
      {open === 0 ? (
        <Card title={gt`Features`}>
          <Muted>{gt`No feature in progress. Add one with New task, or ask Tack.`}</Muted>
        </Card>
      ) : null}
      {groups.moving.length > 0 ? <Card title={gt`Moving`}>{rows(groups.moving)}</Card> : null}
      {groups.quiet.length > 0 ? <Card title={gt`Not moving`}>{rows(groups.quiet)}</Card> : null}
      {groups.paused.length > 0 ? (
        <Card title={gt({ context: "features" })`Paused`}>{rows(groups.paused)}</Card>
      ) : null}
      {groups.done.length > 0 ? (
        <Folded title={gt({ context: "features" })`Finished`} count={groups.done.length}>
          <Card className="mt-1">{rows(groups.done)}</Card>
        </Folded>
      ) : null}
    </div>
  );
}
