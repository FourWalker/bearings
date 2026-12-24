import { useAtomValue } from "@effect/atom-react";
import type { BoardBriefing, BoardTask, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowRightIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { getDisplayModelName } from "~/components/chat/providerIconUtils";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { boardEnvironment } from "~/state/board";
import { useEnvironmentProviders } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { type BoardIndex, type BoardTaskTab, holdsDone } from "./board.logic";
import { Card, Muted } from "./BoardCard";
import { useAgo } from "./BoardCatchUpLists";
import { useHeld } from "./useHeld";

/**
 * Project Board fork: what happened while the person was away, told in a few lines by a model. It
 * is its own read, so the live lists under it never wait for it.
 */
export function BoardRecap(props: {
  readonly environmentId: EnvironmentId;
  readonly boardId: string;
  readonly index: BoardIndex;
  /** The person is at the page: coming back after a while starts a new one. */
  readonly seen: boolean;
  /** The time the page looks back to, and whether the person picked it over their last visit. */
  readonly since: number;
  readonly picked: boolean;
  readonly timeOf: (ms: number) => string;
  readonly onOpenTask: (task: BoardTask, tab?: BoardTaskTab) => void;
}) {
  const gt = useGT();
  const ago = useAgo();
  const query = useEnvironmentQuery(
    boardEnvironment.briefing({
      environmentId: props.environmentId,
      input: { boardId: props.boardId, seen: props.seen },
    }),
  );
  const refreshBriefing = useAtomCommand(boardEnvironment.refreshBriefing);
  const canRefresh = useAtomValue(
    boardEnvironment.refreshBriefing.permissionAtom(props.environmentId),
  );
  const providers = useEnvironmentProviders().get(props.environmentId);
  const [asking, setAsking] = useState(false);
  const data = useHeld<BoardBriefing>(query.data);
  const busy = asking || data?.running === true;

  const write = async () => {
    setAsking(true);
    await refreshBriefing({
      environmentId: props.environmentId,
      input: { boardId: props.boardId, ...(props.picked ? { since: props.since } : {}) },
    });
    query.refresh();
    setAsking(false);
  };
  const modelName = (model: NonNullable<BoardBriefing["model"]>) => {
    const found = providers
      ?.find((provider) => provider.instanceId === model.instanceId)
      ?.models.find((candidate) => candidate.slug === model.model);
    return found ? getDisplayModelName(found, { preferShortName: true }) : model.model;
  };
  const taskOf = (id: string | null) => (id === null ? null : (props.index.byId.get(id) ?? null));

  const at = data?.at ?? null;
  const since = data?.since ?? null;
  // One written before recaps is text alone, with its feature names in **.
  const recap =
    data?.recap ??
    (data?.text != null
      ? { headline: data.text.replaceAll("**", ""), points: [], start: null }
      : null);
  // The one on screen is about another stretch of time than the lists under it.
  const other =
    at !== null &&
    (props.picked ? Math.abs((since ?? 0) - props.since) > 3_600_000 : at < props.since);
  const startTask = taskOf(recap?.start?.taskId ?? null);
  const startTab =
    startTask !== null && startTask.decisions.some((d) => d.status === "open" && holdsDone(d))
      ? "decisions"
      : undefined;

  return (
    <Card title={gt`What happened`}>
      <div data-board-recap className="grid gap-3">
        {data === null && query.error !== null ? (
          <p className="text-destructive text-sm">{query.error}</p>
        ) : data === null || (busy && (recap === null || other)) ? (
          <div className="grid gap-2" role="status">
            <Muted>{busy ? gt`Reading what happened…` : gt`Loading…`}</Muted>
            <Skeleton className="h-5 w-4/5" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : recap === null ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Muted>{gt`A model can read the board and tell you what happened in a few lines.`}</Muted>
            {canRefresh ? (
              <Button size="sm" onClick={() => void write()}>
                {gt`Tell me what happened`}
              </Button>
            ) : null}
          </div>
        ) : (
          <div className={cn("grid gap-3", busy && "opacity-50")}>
            <p dir="auto" className="text-pretty font-medium text-base">
              {recap.headline}
            </p>
            {recap.points.length > 0 ? (
              <ul className="grid gap-2">
                {recap.points.map((point) => {
                  const task = taskOf(point.taskId);
                  return (
                    <li key={point.text} className="flex items-baseline gap-2.5 text-sm">
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 -translate-y-0.5 rounded-full bg-muted-foreground/50"
                      />
                      {task === null ? (
                        <span dir="auto">{point.text}</span>
                      ) : (
                        <button
                          type="button"
                          dir="auto"
                          className="text-start hover:underline"
                          onClick={() => props.onOpenTask(task)}
                        >
                          {point.text}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {recap.start !== null ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-muted/60 px-3 py-2.5">
                <div className="grid min-w-0 flex-1 basis-60 gap-0.5">
                  <span className="font-medium text-muted-foreground text-xs">
                    {gt`Start here`}
                  </span>
                  <span dir="auto" className="text-sm">
                    {recap.start.text}
                  </span>
                </div>
                {startTask !== null ? (
                  <Button size="sm" onClick={() => props.onOpenTask(startTask, startTab)}>
                    {gt({ context: "verb, opens a task" })`Open`}
                    <ArrowRightIcon className="rtl:-scale-x-100" />
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
        {data?.failed != null && !busy ? (
          <p className="text-destructive-foreground text-xs">
            {gt`Writing a new one failed ${{ time: ago(data.failed.at) }}: ${{ detail: data.failed.detail }}`}
          </p>
        ) : null}
        {recap !== null && at !== null && !(busy && other) ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
            <Tooltip>
              <TooltipTrigger render={<span />}>
                {since === null
                  ? gt`Written ${{ time: ago(at) }}`
                  : gt`Looks back to ${{ from: props.timeOf(since) }} · written ${{ time: ago(at) }}`}
              </TooltipTrigger>
              <TooltipPopup>
                {data?.model == null
                  ? gt`Written from the board, not from your chats`
                  : gt`Written by ${{ model: modelName(data.model) }} from the board, not from your chats`}
              </TooltipPopup>
            </Tooltip>
            {canRefresh ? (
              <Button
                size="xs"
                variant={other ? "outline" : "ghost-muted"}
                disabled={busy}
                onClick={() => void write()}
              >
                <RefreshCwIcon />
                {busy
                  ? gt`Reading…`
                  : other
                    ? gt`Write one for this time`
                    : gt({ context: "write the summary again" })`Update`}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
