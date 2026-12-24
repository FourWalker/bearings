import type { BoardChat, BoardTask, BoardView, EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ArrowRightIcon, PinIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { boardEnvironment } from "~/state/board";
import { useEnvironmentQuery } from "~/state/query";
import { formatDayAwareTimestamp } from "~/timestampFormat";

import type { BoardIndex, BoardTaskTab } from "./board.logic";
import { Card } from "./BoardCard";
import { DoneCard, Folded, MovingCard, NeedsCard } from "./BoardCatchUpLists";
import { BoardCodeFindings, useCodeCheck } from "./BoardCodeFindings";
import { type BoardNoteActions, BoardStar } from "./BoardNotes";
import { BoardRecap } from "./BoardRecap";
import { ChoiceSelect } from "./BoardTaskEditors";
import { catchUpOf, pinnedChats } from "./catchUp.logic";
import { DevNotesCard } from "./DevNotesCard";
import { useHeld } from "./useHeld";
import { usePersonPresent } from "./usePersonPresent";

const DAY_MS = 86_400_000;
const RANGES = { visit: null, "1": DAY_MS, "3": 3 * DAY_MS, "7": 7 * DAY_MS, "30": 30 * DAY_MS };
type Range = keyof typeof RANGES;

/**
 * Project Board fork: the board's opening view. It answers what someone who closed the app and
 * forgot needs to know: what happened, what waits on them, what is moving and what got done.
 */
export function BoardCatchUp(props: {
  readonly environmentId: EnvironmentId;
  readonly board: BoardView;
  readonly index: BoardIndex;
  /** Threads pinned in the sidebar, by id. */
  readonly pinnedThreads: ReadonlySet<string>;
  readonly onOpenTask: (task: BoardTask, tab?: BoardTaskTab) => void;
  readonly onOpenThread: (chat: BoardChat) => void;
  readonly onOpenFeatures: () => void;
  readonly onOpenGoals: () => void;
  /** An answer here changed the board. */
  readonly onChanged: () => void;
  readonly onStar: BoardNoteActions["onStar"];
  /** Opens Dev Notes on a note's id, or `new`. */
  readonly onOpenNotes: (value: string) => void;
}) {
  const m = useMessages();
  const gt = useGT();
  const id = useId();
  const { board, index } = props;
  const seen = usePersonPresent();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const [range, setRange] = useState<Range>("visit");
  const query = useEnvironmentQuery(
    boardEnvironment.dashboard({
      environmentId: props.environmentId,
      input: { boardId: board.id, seen },
    }),
  );
  const code = useCodeCheck(props.environmentId, board.id, seen);
  const visit = useHeld(query.data)?.since ?? null;
  if (visit === null)
    return query.error !== null ? (
      <Card title={gt`Catch up`}>
        <p className="text-destructive text-sm">{query.error}</p>
        <div>
          <Button size="xs" variant="outline" onClick={() => query.refresh()}>
            {gt`Try again`}
          </Button>
        </div>
      </Card>
    ) : (
      <div className="mx-auto grid w-full max-w-3xl gap-4">
        <Skeleton className="h-16" />
        <Skeleton className="h-48" />
        <Skeleton className="h-48" />
      </div>
    );

  const span = RANGES[range];
  const since = span === null ? visit.at : now - span;
  const timeOf = (ms: number) =>
    formatDayAwareTimestamp(new Date(ms).toISOString(), timestampFormat, now, undefined, m);
  const catchUp = catchUpOf({
    index,
    unlinked: board.unlinked,
    goals: board.goals,
    since,
    now,
  });
  const lists = {
    index,
    onOpenTask: props.onOpenTask,
    onOpenThread: props.onOpenThread,
    onOpenGoals: props.onOpenGoals,
  };
  const starred = board.tasks
    .filter((task) => task.starredAt !== null)
    .toSorted((a, b) => (b.starredAt ?? 0) - (a.starredAt ?? 0));
  const pinned = pinnedChats(
    [...board.tasks.flatMap((task) => task.chats), ...board.unlinked],
    props.pinnedThreads,
  );
  const counts = [
    { key: "needs", count: catchUp.needs.length, label: gt`need you` },
    { key: "moving", count: catchUp.moving.length, label: gt`moving` },
    { key: "done", count: catchUp.doneCount, label: gt({ context: "finished tasks" })`done` },
    ...(code.likely.length > 0
      ? [{ key: "code", count: code.likely.length, label: gt`found in the code` }]
      : []),
  ];

  return (
    <div data-board-catch-up className="mx-auto grid w-full max-w-3xl gap-4 pb-16">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-sm">
          {span !== null || visit.first ? null : (
            <>
              <span className="text-muted-foreground">{gt`You were last here`}</span>{" "}
              <span className="font-medium">{timeOf(visit.at)}</span>
            </>
          )}
        </p>
        <ChoiceSelect<Range>
          label={gt`How far back to look`}
          value={range}
          onChange={setRange}
          choices={[
            ["visit", visit.first ? gt`The last day` : gt`Since my last visit`],
            ...(visit.first ? [] : [["1", gt`Last 24 hours`] as const]),
            ["3", gt`Last 3 days`],
            ["7", gt`Last 7 days`],
            ["30", gt`Last 30 days`],
          ]}
        />
      </div>
      <div
        className={cn(
          "grid gap-2",
          counts.length > 3 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3",
        )}
      >
        {counts.map(({ key, count, label }) => (
          <button
            key={key}
            type="button"
            className="flex flex-wrap items-baseline gap-x-2 rounded-lg border bg-card px-3 py-2 text-start hover:bg-accent"
            onClick={() =>
              document.getElementById(`${id}${key}`)?.scrollIntoView({ block: "start" })
            }
          >
            <span
              className={cn(
                "font-semibold text-xl tabular-nums",
                count === 0 && "text-muted-foreground",
              )}
            >
              {count}
            </span>
            <span className="text-muted-foreground text-sm">{label}</span>
          </button>
        ))}
      </div>
      <BoardRecap
        environmentId={props.environmentId}
        boardId={board.id}
        index={index}
        seen={seen}
        since={since}
        picked={span !== null}
        timeOf={timeOf}
        onOpenTask={props.onOpenTask}
      />
      <NeedsCard {...lists} id={`${id}needs`} needs={catchUp.needs} />
      <MovingCard {...lists} id={`${id}moving`} moving={catchUp.moving} quiet={catchUp.quiet} />
      <DoneCard {...lists} id={`${id}done`} catchUp={catchUp} />
      <BoardCodeFindings
        environmentId={props.environmentId}
        boardId={board.id}
        index={index}
        id={`${id}code`}
        code={code}
        onOpenTask={props.onOpenTask}
        onChanged={props.onChanged}
      />
      <DevNotesCard
        environmentId={props.environmentId}
        board={board}
        index={index}
        featureId={null}
        onlyPinned
        onOpen={props.onOpenNotes}
      />
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        {starred.length + pinned.length > 0 ? (
          <Folded title={gt`Starred and pinned`} count={starred.length + pinned.length}>
            <ul className="grid gap-1.5 py-1.5">
              {starred.map((task) => (
                <li key={task.id} className="flex items-center gap-2">
                  <BoardStar index={index} task={task} onStar={props.onStar} />
                  <button
                    type="button"
                    dir="auto"
                    className="truncate text-start text-sm hover:underline"
                    onClick={() => props.onOpenTask(task)}
                  >
                    {task.title}
                  </button>
                </li>
              ))}
              {pinned.map((chat) => (
                <li key={chat.sessionId} className="flex items-center gap-2">
                  <span className="grid size-5 shrink-0 place-items-center text-muted-foreground">
                    <PinIcon className="size-3.5" aria-label={gt`Pinned chat`} />
                  </span>
                  <button
                    type="button"
                    dir="auto"
                    className="truncate text-start text-sm hover:underline"
                    onClick={() => props.onOpenThread(chat)}
                  >
                    {chat.title || gt`New chat`}
                  </button>
                </li>
              ))}
            </ul>
          </Folded>
        ) : (
          <span />
        )}
        <Button size="sm" variant="ghost-muted" onClick={props.onOpenFeatures}>
          {gt`See all features`}
          <ArrowRightIcon className="rtl:-scale-x-100" />
        </Button>
      </div>
    </div>
  );
}
