import type {
  BoardChat,
  BoardDashboard as Dashboard,
  BoardTask,
  BoardView,
  EnvironmentId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { PinIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useState, useSyncExternalStore } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";
import { boardEnvironment } from "~/state/board";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { type BoardIndex, type BoardPanel, type BoardTaskTab, subtreeOf } from "./board.logic";
import { BoardBriefingCard } from "./BoardBriefingCard";
import { DevNotesCard } from "./DevNotesCard";
import { Card, Muted } from "./BoardCard";
import {
  type DashboardTone,
  finishedStatus,
  pathLine,
  pinnedChats,
  sinceChips,
} from "./boardDashboard.logic";
import { attentionDot, BoardDotMark, BoardStar, type BoardNoteActions } from "./BoardNotes";

const iso = (ms: number) => new Date(ms).toISOString();
const when = (ms: number) => formatRelativeTimeLabel(iso(ms));

const subscribeVisible = (notify: () => void) => {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
};
/** Whether the page is in view: only then does a Dashboard read count as a visit. */
const usePageVisible = () =>
  useSyncExternalStore(
    subscribeVisible,
    () => document.visibilityState === "visible",
    () => true,
  );

const ROW = "flex items-start gap-2 border-t py-2 first:border-t-0 first:pt-0 last:pb-0";
const LINK = "min-w-0 text-start hover:underline disabled:no-underline";
const NOTE = "text-muted-foreground text-xs";
const PLAIN = "normal-case tracking-normal font-normal";

function Tone(props: { readonly tone: DashboardTone | null; readonly children: ReactNode }) {
  return <Badge variant={props.tone ?? "outline"}>{props.children}</Badge>;
}

/**
 * Project Board fork: the board's opening view. Every card is live board, git and thread data from
 * one read (`board.dashboard`) plus what this window knows of its threads; only the Tack briefing
 * card, its own read, ever asks a model.
 */
export function BoardDashboard(props: {
  readonly environmentId: EnvironmentId;
  readonly board: BoardView;
  readonly index: BoardIndex;
  readonly panel: BoardPanel;
  /** Threads pinned in the sidebar, by id. */
  readonly pinnedThreads: ReadonlySet<string>;
  readonly onOpenTask: (task: BoardTask, tab?: BoardTaskTab) => void;
  readonly onOpenThread: (chat: BoardChat) => void;
  readonly onStar: BoardNoteActions["onStar"];
  /** Opens Dev Notes on a note's id, or `new`. */
  readonly onOpenNotes: (value: string) => void;
}) {
  const gt = useGT();
  const { board, index } = props;
  const seen = usePageVisible();
  const query = useEnvironmentQuery(
    boardEnvironment.dashboard({
      environmentId: props.environmentId,
      input: { boardId: board.id, seen },
    }),
  );
  const checkBranches = useAtomCommand(boardEnvironment.checkBranches, { reportFailure: false });
  const [checking, setChecking] = useState(false);
  const data = query.data;
  if (data === null)
    return query.error !== null ? (
      <Card title={gt("Dashboard")}>
        <p className="text-destructive text-sm">{query.error}</p>
        <div>
          <Button size="xs" variant="outline" onClick={() => query.refresh()}>
            {gt("Try again")}
          </Button>
        </div>
      </Card>
    ) : (
      <div className="grid gap-4">
        <Skeleton className="h-16" />
        <Skeleton className="h-48" />
        <Skeleton className="h-48" />
      </div>
    );

  const open = (id: string, tab?: BoardTaskTab) => {
    const task = index.byId.get(id);
    if (task !== undefined) props.onOpenTask(task, tab);
  };
  const taskLink = (id: string, title: string, tab?: BoardTaskTab, className?: string) => (
    <button
      type="button"
      className={cn(LINK, className)}
      disabled={!index.byId.has(id)}
      onClick={() => open(id, tab)}
    >
      {title}
    </button>
  );
  const chatDot = (chat: BoardChat | null) =>
    chat === null ? "offline" : attentionDot(index.attention.get(chat.sessionId), chat.live);
  const stepLine = (next: { readonly id: string; readonly text: string } | null) =>
    next === null ? null : gt("Next: {id} – {text}", { id: next.id, text: next.text });
  const phaseName = (phase: { readonly n: number; readonly name: string } | null) =>
    phase === null ? null : gt("Phase {n} · {name}", { n: phase.n, name: phase.name });

  const recheck = async () => {
    setChecking(true);
    // The live read the Branches tab makes, once per feature that has a branch.
    await Promise.all(
      data.features
        .filter((feature) => feature.branches.count > 0)
        .map((feature) =>
          checkBranches({
            environmentId: props.environmentId,
            input: { boardId: board.id, taskId: feature.id },
          }),
        ),
    );
    query.refresh();
    setChecking(false);
  };

  const chips = sinceChips(data.since, props.panel.finished.length);
  const chipText = (chip: (typeof chips)[number]): string => {
    const n = chip.count;
    switch (chip.kind) {
      case "blockersCleared":
        return n === 1 ? gt("1 blocker cleared") : gt("{count} blockers cleared", { count: n });
      case "added": {
        const where = chip.phase === null ? chip.feature : `${chip.feature} · ${chip.phase}`;
        return n === 1
          ? gt("1 task added to {where}", { where })
          : gt("{count} tasks added to {where}", { count: n, where });
      }
      case "finished":
        return n === 1 ? gt("1 task finished") : gt("{count} tasks finished", { count: n });
      case "phasesClosed":
        return n === 1 ? gt("1 phase closed") : gt("{count} phases closed", { count: n });
      case "notPushed":
        return n === 1 ? gt("1 commit not pushed") : gt("{count} commits not pushed", { count: n });
      case "decisionsAsked":
        return n === 1 ? gt("1 decision asked") : gt("{count} decisions asked", { count: n });
      case "decisionsSettled":
        return n === 1 ? gt("1 decision settled") : gt("{count} decisions settled", { count: n });
      case "softReleases":
        return n === 1 ? gt("1 soft release") : gt("{count} soft releases", { count: n });
      case "unseen":
        return n === 1
          ? gt("1 turn finished, not seen")
          : gt("{count} turns finished, not seen", { count: n });
    }
  };

  const since = (
    <Card
      title={gt("Since you were last here")}
      actions={
        <span className={cn(NOTE, PLAIN)}>
          {data.since.first ? gt("the last 24 hours") : when(data.since.at)}
          {" · "}
          {gt("live board and git data, no model")}
        </span>
      }
    >
      {chips.length === 0 ? (
        <Muted>{gt("Nothing has changed.")}</Muted>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {chips.map((chip) => (
            <Tone
              key={chip.kind === "added" ? `added:${chip.feature}:${chip.phase}` : chip.kind}
              tone={chip.tone}
            >
              {chipText(chip)}
            </Tone>
          ))}
        </div>
      )}
    </Card>
  );

  const work = data.resume;
  const resumeButton = (chat: BoardChat | null, primary: boolean) =>
    chat === null || chat.threadId === null ? null : (
      <Button
        size={primary ? "sm" : "xs"}
        variant={primary ? "default" : "outline"}
        onClick={() => props.onOpenThread(chat)}
      >
        {primary ? gt("Resume thread") : gt("Resume")}
      </Button>
    );
  const continueCard = (
    <Card title={gt("Continue working")}>
      {work === null ? (
        <Muted>{gt("No thread has reported on an open task yet.")}</Muted>
      ) : (
        <>
          <div>
            {taskLink(work.id, work.title, undefined, "font-semibold text-[15px]")}
            <div className={NOTE}>
              {[pathLine(work.path), phaseName(work.phase)].filter(Boolean).join(" · ")}
            </div>
          </div>
          <dl className="grid grid-cols-[84px_minmax(0,1fr)] gap-x-2.5 gap-y-1.5 text-sm">
            <dt className={cn(NOTE, "pt-px")}>{gt("Last action")}</dt>
            <dd>
              {work.lastAction === null ? (
                <span className="text-muted-foreground">{gt("Nothing yet")}</span>
              ) : (
                <>
                  {work.lastAction.text}{" "}
                  <span className={NOTE}>
                    · {work.lastAction.workspaceLabel} · {when(work.lastAction.at)}
                  </span>
                </>
              )}
            </dd>
            <dt className={cn(NOTE, "pt-px")}>{gt("Next step")}</dt>
            <dd>
              {work.next === null ? (
                <span className="text-muted-foreground">{gt("No plan yet")}</span>
              ) : (
                <>
                  <span className="font-mono text-xs">{work.next.id}</span> {work.next.text}
                </>
              )}
            </dd>
          </dl>
          <div className="flex flex-wrap gap-2">
            {resumeButton(work.chat, true)}
            <Button size="sm" variant="outline" onClick={() => open(work.id)}>
              {gt("Open task")}
            </Button>
          </div>
        </>
      )}
      {data.also.length > 0 ? (
        <div className="grid border-t pt-2">
          <div className="mb-1.5 font-medium text-muted-foreground text-xs uppercase tracking-wide">
            {gt("Also in progress")}
          </div>
          {data.also.map((item) => (
            <div key={item.id} className={cn(ROW, "items-center")}>
              <BoardDotMark dot={chatDot(item.chat)} />
              <div className="grid min-w-0 flex-1">
                {taskLink(item.id, item.title, undefined, "truncate font-medium text-sm")}
                <span className={cn(NOTE, "truncate")}>
                  {[
                    item.path[0]?.title,
                    phaseName(item.phase),
                    item.next === null
                      ? gt("no plan yet")
                      : gt("next {id} – {text}", { id: item.next.id, text: item.next.text }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
              {resumeButton(item.chat, false)}
            </div>
          ))}
        </div>
      ) : null}
    </Card>
  );

  const FEATURE_GRID =
    "grid grid-cols-[20px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 @3xl/board:grid-cols-[20px_minmax(0,1.15fr)_minmax(0,1.5fr)_minmax(0,1.3fr)_minmax(0,.9fr)]";
  const BELOW = "col-start-2 @3xl/board:col-auto";
  const featuresCard = (
    <Card
      title={gt("Where each feature stands")}
      actions={
        <span className={cn(NOTE, PLAIN)}>
          {data.features.length === 1
            ? gt("1 feature")
            : gt("{count} features", { count: data.features.length })}
        </span>
      }
    >
      {data.features.length === 0 ? (
        <Muted>{gt("No feature yet.")}</Muted>
      ) : (
        <div>
          <div
            className={cn(
              FEATURE_GRID,
              "hidden px-1 pb-1.5 text-2xs text-muted-foreground uppercase tracking-wide @3xl/board:grid",
            )}
          >
            <span />
            <span>{gt("Feature")}</span>
            <span>{gt("Where it is")}</span>
            <span>{gt("Held open by")}</span>
            <span>{gt("Branches")}</span>
          </div>
          {data.features.map((feature) => {
            const task = index.byId.get(feature.id);
            const working =
              task !== undefined &&
              subtreeOf(index, task).some((under) =>
                under.chats.some((chat) => chat.live === "working"),
              );
            const held = feature.open.slice(0, 2).map((item) => item.title);
            const more = feature.openCount - held.length;
            const pc = feature.total > 0 ? Math.round((feature.done / feature.total) * 100) : 0;
            const { branches } = feature;
            return (
              <div
                key={feature.id}
                role="button"
                tabIndex={0}
                data-board-dashboard-feature
                className={cn(
                  FEATURE_GRID,
                  "cursor-pointer rounded-md border-t px-1 py-2.5 outline-none ring-ring hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset",
                )}
                onClick={() => open(feature.id, "overview")}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    open(feature.id, "overview");
                  }
                }}
              >
                {task === undefined ? (
                  <span />
                ) : (
                  <BoardStar index={index} task={task} onStar={props.onStar} />
                )}
                <div className="grid min-w-0">
                  <span className="truncate font-medium text-sm">{feature.title}</span>
                  <span className={NOTE}>
                    {when(feature.lastActionAt)}
                    {working ? ` · ${gt("working")}` : ""}
                  </span>
                </div>
                <div className={cn("grid min-w-0 gap-1", BELOW)}>
                  <span className="text-sm">
                    {feature.phases.length > 0
                      ? feature.phase === null
                        ? gt("All phases closed")
                        : gt("Phase {n} of {total} – {name}", {
                            n: feature.phase.n,
                            total: feature.phases.length,
                            name: feature.phase.name,
                          })
                      : feature.kind === "backlog"
                        ? gt("Service backlog")
                        : gt("Standard flow")}{" "}
                    {feature.phases.length === 0 || feature.phase !== null ? (
                      <span className={cn(NOTE, "tabular-nums")}>
                        · {gt("{done}/{total} tasks", { done: feature.done, total: feature.total })}
                      </span>
                    ) : null}
                  </span>
                  {feature.phases.length > 0 ? (
                    <div aria-hidden className="flex gap-0.75">
                      {feature.phases.map((standing, at) => (
                        <i
                          // oxlint-disable-next-line react/no-array-index-key -- a phase bar's segments are its phases in order, with no id in the read
                          key={at}
                          className={cn(
                            "h-[5px] flex-1 rounded-sm",
                            standing === "closed" ? "bg-success" : "bg-foreground/18",
                          )}
                          style={
                            standing === "current"
                              ? {
                                  background: `linear-gradient(to right, var(--primary) ${pc}%, color-mix(in srgb, currentColor 18%, transparent) ${pc}%)`,
                                }
                              : undefined
                          }
                        />
                      ))}
                    </div>
                  ) : (
                    <div aria-hidden className="h-1 overflow-hidden rounded-full bg-foreground/15">
                      <i
                        className="block h-full rounded-full bg-foreground/60"
                        style={{ width: `${pc}%` }}
                      />
                    </div>
                  )}
                </div>
                <div className={cn("min-w-0 text-xs", BELOW, held.length === 0 && NOTE)}>
                  {held.length === 0
                    ? gt("Nothing open")
                    : `${held.join(", ")}${more > 0 ? ` +${more}` : ""}`}
                </div>
                <div className={cn("flex flex-wrap gap-1.5", BELOW)}>
                  {branches.notPushed > 0 ? (
                    <Tone tone="warning">
                      {gt("{count} not pushed", { count: branches.notPushed })}
                    </Tone>
                  ) : null}
                  {branches.uncommitted > 0 ? (
                    <Tone tone="warning">
                      {gt("{count} uncommitted", { count: branches.uncommitted })}
                    </Tone>
                  ) : null}
                  {branches.prOpen > 0 ? (
                    <Tone tone="info">{gt("{count} PR open", { count: branches.prOpen })}</Tone>
                  ) : null}
                  {branches.notPushed + branches.uncommitted + branches.prOpen >
                  0 ? null : branches.count > 0 ? (
                    <Tone tone="success">{gt("all pushed")}</Tone>
                  ) : (
                    <span className={NOTE}>{gt("No branches")}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );

  const repos = [...new Set(data.notRemote.map((row) => row.name))];
  const notRemote = (
    <Card
      title={gt("Not on the remote yet")}
      actions={
        <span className="flex flex-wrap items-center gap-1.5">
          <span className={cn(NOTE, PLAIN)}>
            {checking
              ? gt("Checking…")
              : data.branchesCheckedAt === null
                ? gt("From the last checkpoints")
                : gt("Checked {when}", { when: when(data.branchesCheckedAt) })}
          </span>
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={checking}
            onClick={() => void recheck()}
          >
            <RefreshCwIcon />
            {gt("Check now")}
          </Button>
        </span>
      }
    >
      {data.notRemote.length === 0 ? (
        <Muted>{gt("Every recorded branch is on the remote.")}</Muted>
      ) : (
        <div className="grid gap-3">
          {repos.map((repo) => (
            <div key={repo} className="grid gap-1">
              <div className="font-semibold text-xs">{repo}</div>
              {data.notRemote
                .filter((row) => row.name === repo)
                .map((row) => (
                  <button
                    key={`${row.featureId}\n${row.branch}`}
                    type="button"
                    className="flex w-full flex-wrap items-center gap-1.5 rounded-md border bg-card px-2 py-1.5 text-start hover:bg-accent"
                    onClick={() => open(row.featureId, "branches")}
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{row.branch}</span>
                    <span className={NOTE}>{row.feature}</span>
                    {row.pr?.state === "open" ? (
                      <Tone tone="info">
                        {gt("PR #{n} open → {branch}", { n: row.pr.number, branch: row.pr.target })}
                      </Tone>
                    ) : null}
                    {!row.pushed ? (
                      <Tone tone="warning">{gt("not pushed")}</Tone>
                    ) : (row.ahead ?? 0) > 0 ? (
                      <Tone tone="warning">
                        {gt("{count} not pushed", { count: row.ahead ?? 0 })}
                      </Tone>
                    ) : null}
                    {(row.dirty ?? 0) > 0 ? (
                      <Tone tone="warning">
                        {gt("{count} uncommitted", { count: row.dirty ?? 0 })}
                      </Tone>
                    ) : null}
                    {row.pushed && row.pushed !== row.head ? (
                      <span className={NOTE}>
                        {gt("pullable @ {commit}", { commit: row.pushed.slice(0, 7) })}
                      </span>
                    ) : null}
                    {row.source === "checkpoint" ? (
                      <span className={NOTE}>{gt("at its last checkpoint")}</span>
                    ) : null}
                  </button>
                ))}
            </div>
          ))}
          {data.notRemoteCount > data.notRemote.length ? (
            <span className={NOTE}>
              {gt("and {count} more", { count: data.notRemoteCount - data.notRemote.length })}
            </span>
          ) : null}
        </div>
      )}
      <p className={NOTE}>
        {gt(
          "Only branches with local work are listed here. Each feature page lists every branch it touches.",
        )}
      </p>
    </Card>
  );

  const attentionRow = (row: {
    readonly key: string;
    readonly dot: "needs" | "finished" | "idle";
    readonly label: string;
    readonly badge?: ReactNode;
    readonly text: ReactNode;
    readonly detail: string;
    readonly action: string;
    readonly onAction: () => void;
  }) => (
    <div key={row.key} className={ROW} data-board-dashboard-attention={row.dot}>
      <span className="pt-1.5">
        <BoardDotMark dot={row.dot} />
      </span>
      <div className="grid min-w-0 flex-1 gap-px">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold text-sm">{row.label}</span>
          {row.badge}
        </div>
        <div className="text-sm">{row.text}</div>
        <div className={NOTE}>{row.detail}</div>
      </div>
      <Button size="xs" variant="outline" onClick={row.onAction}>
        {row.action}
      </Button>
    </div>
  );
  const unseen = props.panel.finished;
  const attentionTotal = data.attentionCount + unseen.length;
  const attention = (
    <Card
      title={gt("Needs attention")}
      actions={
        <span className={cn("rounded-full bg-muted px-2 text-2xs", PLAIN)}>{attentionTotal}</span>
      }
    >
      {attentionTotal === 0 ? (
        <Muted>{gt("Nothing needs you right now.")}</Muted>
      ) : (
        <div>
          {data.attention.map((row) => {
            const where = [pathLine(row.path), when(row.at)].filter(Boolean).join(" · ");
            const next = stepLine(row.next);
            if (row.kind === "decision")
              return attentionRow({
                key: `decision:${row.decision?.id}`,
                dot: "needs",
                label: gt("Decision asked"),
                badge:
                  row.decision?.type === "blocker" ? (
                    <Tone tone="error">{gt("blocker")}</Tone>
                  ) : (
                    <Tone tone={null}>{gt("mandatory")}</Tone>
                  ),
                text: row.decision?.title ?? "",
                detail: [
                  row.title,
                  row.decision?.raisedFrom && row.decision.raisedFrom.id !== row.taskId
                    ? gt("raised in {task}", { task: row.decision.raisedFrom.title })
                    : null,
                  when(row.at),
                ]
                  .filter(Boolean)
                  .join(" · "),
                action: gt("Answer"),
                onAction: () => open(row.taskId, "decisions"),
              });
            if (row.kind === "blockerCleared")
              return attentionRow({
                key: `cleared:${row.taskId}`,
                dot: "finished",
                label: gt("Blocker cleared"),
                text: [
                  gt("{blocker} is done. {task} can go on.", {
                    blocker: row.blocker?.title ?? "",
                    task: row.title,
                  }),
                  next,
                ]
                  .filter(Boolean)
                  .join(" "),
                detail: where,
                action: gt("Open"),
                onAction: () => open(row.taskId),
              });
            return attentionRow({
              key: `handoff:${row.taskId}`,
              dot: "idle",
              label: gt("Handoff waiting"),
              text: [
                gt("{task} was soft-released from {workspace}.", {
                  task: row.title,
                  workspace: row.handoff?.from ?? "",
                }),
                row.handoff?.released,
                next,
              ]
                .filter(Boolean)
                .join(" "),
              detail: where,
              action: gt("Pick up"),
              onAction: () => open(row.taskId, "handoff"),
            });
          })}
          {unseen.map(({ chat, task, attention: seenAt }) =>
            attentionRow({
              key: `unseen:${chat.sessionId}`,
              dot: "finished",
              label: gt("Turn finished, not seen"),
              text: task?.title ?? (chat.title || gt("New chat")),
              detail: [
                task !== null && chat.title ? chat.title : null,
                seenAt.kind === "finished" ? when(seenAt.at) : null,
              ]
                .filter(Boolean)
                .join(" · "),
              action: gt("Open"),
              onAction: () =>
                task === null ? props.onOpenThread(chat) : props.onOpenTask(task, "threads"),
            }),
          )}
          {data.attentionCount > data.attention.length ? (
            <div className={cn(ROW, NOTE)}>
              {gt("and {count} more open decisions, in the side panel", {
                count: data.attentionCount - data.attention.length,
              })}
            </div>
          ) : null}
        </div>
      )}
    </Card>
  );

  // Threads halted on the person: the side panel lists them too, but it starts closed here.
  const needsYouCard =
    props.panel.needsYou.length === 0 ? null : (
      <Card
        title={gt("Needs you")}
        actions={
          <span className={cn("rounded-full bg-muted px-2 text-2xs", PLAIN)}>
            {props.panel.needsYou.length}
          </span>
        }
      >
        <div>
          {props.panel.needsYou.map(({ chat, task, attention: wants }) =>
            attentionRow({
              key: `needs:${chat.sessionId}`,
              dot: "needs",
              label:
                wants.kind === "needs"
                  ? wants.why === "approval"
                    ? gt("Waiting for your approval")
                    : gt("Waiting for your answer")
                  : gt("Stopped on an error"),
              text: task?.title ?? (chat.title || gt("New chat")),
              detail: task !== null && chat.title ? chat.title : "",
              action: gt("Open thread"),
              onAction: () => props.onOpenThread(chat),
            }),
          )}
        </div>
      </Card>
    );

  const levelLabel = (level: 1 | 2 | 3) =>
    level === 1 ? gt("Feature") : level === 2 ? gt("Module") : gt("Task");
  const pinned = pinnedChats(
    [...board.tasks.flatMap((task) => task.chats), ...board.unlinked],
    props.pinnedThreads,
  );
  const starredCard = (
    <Card title={gt("Starred and pinned")}>
      {data.starred.length + pinned.length === 0 ? (
        <Muted>{gt("Star an item or pin a chat and it is listed here.")}</Muted>
      ) : (
        <div>
          {data.starred.map((item) => {
            const task = index.byId.get(item.id);
            return (
              <div key={item.id} className={cn(ROW, "items-center")}>
                {task === undefined ? null : (
                  <BoardStar index={index} task={task} onStar={props.onStar} />
                )}
                <div className="grid min-w-0 flex-1">
                  {taskLink(item.id, item.title, undefined, "truncate text-sm")}
                  <span className={cn(NOTE, "truncate")}>
                    {[levelLabel(item.level), item.path[0]?.title].filter(Boolean).join(" · ")}
                  </span>
                </div>
              </div>
            );
          })}
          {pinned.map((chat) => (
            <div key={chat.sessionId} className={cn(ROW, "items-center")}>
              <span className="grid size-5 shrink-0 place-items-center text-muted-foreground">
                <PinIcon className="size-3.5" aria-hidden />
              </span>
              <div className="grid min-w-0 flex-1">
                <button
                  type="button"
                  className={cn(LINK, "truncate text-sm")}
                  onClick={() => props.onOpenThread(chat)}
                >
                  {chat.title || gt("New chat")}
                </button>
                <span className={NOTE}>{gt("Pinned chat")}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );

  const threadsCard = (
    <Card title={gt("Recent threads")}>
      {data.threads.length === 0 ? (
        <Muted>{gt("No open thread on this board.")}</Muted>
      ) : (
        <div>
          {data.threads.map((chat) => {
            const task = chat.taskId === null ? undefined : index.byId.get(chat.taskId);
            return (
              <div key={chat.sessionId} className={cn(ROW, "items-center")}>
                <BoardDotMark dot={chatDot(chat)} />
                <div className="grid min-w-0 flex-1">
                  <button
                    type="button"
                    className={cn(LINK, "truncate text-sm")}
                    disabled={chat.threadId === null}
                    onClick={() => props.onOpenThread(chat)}
                  >
                    {chat.title || gt("New chat")}
                  </button>
                  <span className={cn(NOTE, "truncate")}>
                    {task === undefined ? gt("Standalone") : <>→ {taskLink(task.id, task.title)}</>}
                    {" · "}
                    {when(chat.updatedAt)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );

  const proofText = (proof: Dashboard["finished"][number]["proof"]) =>
    proof === "reviewed"
      ? gt("reviewed")
      : proof === "check-passed"
        ? gt("check passed")
        : proof === "check-failed"
          ? gt("check failed")
          : proof === "review-failed"
            ? gt("a review found a problem")
            : gt("unverified");
  const finishedCard = (
    <Card title={gt("Recently finished")}>
      {data.finished.length === 0 ? (
        <Muted>{gt("Nothing is finished yet.")}</Muted>
      ) : (
        <div>
          {data.finished.map((row) => {
            const status = finishedStatus(row);
            const lead =
              status.lead.kind === "softRelease"
                ? gt("Soft release at {sha}", { sha: status.lead.sha })
                : status.lead.kind === "merged"
                  ? gt("Merged into {target}", { target: status.lead.target })
                  : gt("Done");
            const tail =
              status.tail.kind === "notPushed"
                ? status.tail.count === 1
                  ? gt("in 1 commit not pushed")
                  : gt("in {count} commits not pushed", { count: status.tail.count })
                : status.tail.kind === "prOpen"
                  ? gt("PR open")
                  : proofText(status.tail.kind);
            return (
              <div key={row.id} className={ROW}>
                <div className="grid min-w-0 flex-1 gap-1">
                  {taskLink(row.id, `${row.bug ? "🐞 " : ""}${row.title}`, undefined, "text-sm")}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Tone tone={status.tone}>
                      {lead} · {tail}
                    </Tone>
                    <span className={NOTE}>{when(row.at)}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );

  return (
    <div data-board-dashboard className="grid gap-4">
      {since}
      <div className="grid items-start gap-4 @5xl/board:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-4">
          <BoardBriefingCard environmentId={props.environmentId} boardId={board.id} seen={seen} />
          {continueCard}
          {featuresCard}
          {notRemote}
        </div>
        <div className="grid min-w-0 gap-4">
          <DevNotesCard
            environmentId={props.environmentId}
            board={board}
            index={index}
            featureId={null}
            onOpen={props.onOpenNotes}
          />
          {needsYouCard}
          {attention}
          {starredCard}
          {threadsCard}
          {finishedCard}
        </div>
      </div>
    </div>
  );
}
