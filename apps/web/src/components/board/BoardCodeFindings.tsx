import { useAtomValue } from "@effect/atom-react";
import type {
  BoardCodeCheck,
  BoardCodeFinding,
  BoardSettleCodeFindingInput,
  BoardTask,
  EnvironmentId,
} from "@t3tools/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { boardEnvironment } from "~/state/board";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import type { BoardIndex } from "./board.logic";
import { Card, Muted } from "./BoardCard";
import { CountBadge, Folded, LINK, NOTE, ROW, Rows, useAgo } from "./BoardCatchUpLists";
import { useHeld } from "./useHeld";

/** The last check of the board against pushed code; `seen` lets an old one run again. */
export function useCodeCheck(environmentId: EnvironmentId, boardId: string, seen: boolean) {
  const query = useEnvironmentQuery(
    boardEnvironment.codeCheck({ environmentId, input: { boardId, seen } }),
  );
  const check = useHeld<BoardCodeCheck>(query.data);
  const open = check?.findings.filter((finding) => finding.settled === null) ?? [];
  return {
    check,
    error: check === null ? query.error : null,
    refresh: query.refresh,
    open,
    likely: open.filter((finding) => finding.sure !== "unsure"),
    /** Near misses among them: told apart, and never counted as found. */
    unsure: open.filter((finding) => finding.sure === "unsure"),
  };
}

function Commits(props: { readonly finding: BoardCodeFinding }) {
  const gt = useGT();
  const ago = useAgo();
  const { commits, commitCount, branch } = props.finding;
  const newest = commits[0];
  if (newest === undefined) return null;
  const hidden = commitCount - commits.length;
  return (
    <Collapsible className="group/commits">
      <CollapsibleTrigger className="flex items-center gap-1 rounded-sm text-start text-muted-foreground text-xs outline-none ring-ring hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset">
        <ChevronRightIcon className="size-3 shrink-0 group-data-open/commits:rotate-90 rtl:-scale-x-100" />
        {[
          gt`${plural({ count: commitCount }, { one: part`${{ count: commitCount }} commit`, other: part`${{ count: commitCount }} commits` })}`,
          newest.repo,
          ago(newest.at),
          ...(branch === null ? [] : [gt`waiting on ${{ branch }}, not merged`]),
        ].join(" · ")}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <ul className="grid gap-1 py-1.5 ps-4">
          {commits.map((commit) => (
            <li key={`${commit.repo}:${commit.sha}`} className={NOTE}>
              {commit.url === null ? (
                <span dir="auto" className="text-foreground">
                  {commit.subject}
                </span>
              ) : (
                <a
                  href={commit.url}
                  target="_blank"
                  rel="noreferrer"
                  dir="auto"
                  className="text-foreground hover:underline"
                >
                  {commit.subject}
                </a>
              )}
              {` · ${commit.author} · ${commit.repo} ${commit.sha.slice(0, 7)}`}
            </li>
          ))}
          {hidden > 0 ? <li className={NOTE}>{gt`and ${{ count: hidden }} more`}</li> : null}
        </ul>
      </CollapsiblePanel>
    </Collapsible>
  );
}

/**
 * Project Board fork: work that reached the code without going through the board. Each row says
 * what it means for the board; nothing changes until the person agrees, and every answer can be
 * taken back.
 */
export function BoardCodeFindings(props: {
  readonly environmentId: EnvironmentId;
  readonly boardId: string;
  readonly index: BoardIndex;
  readonly id: string;
  readonly code: ReturnType<typeof useCodeCheck>;
  readonly onOpenTask: (task: BoardTask) => void;
  /** An answer changed the board. */
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const ago = useAgo();
  const run = useAtomCommand(boardEnvironment.runCodeCheck, { reportFailure: false });
  const settle = useAtomCommand(boardEnvironment.settleCodeFinding, { reportFailure: false });
  const canRun = useAtomValue(boardEnvironment.runCodeCheck.permissionAtom(props.environmentId));
  const canSettle = useAtomValue(
    boardEnvironment.settleCodeFinding.permissionAtom(props.environmentId),
  );
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const { check, error, open, refresh } = props.code;

  if (check === null)
    return error === null ? null : (
      <Card title={gt`Pushed without the board`}>
        <p className="text-muted-foreground text-sm">{error}</p>
      </Card>
    );
  // A board whose folders are not git repositories has nothing to check.
  if (check.at !== null && check.repos.length === 0 && check.findings.length === 0) return null;

  const busy = asking || check.running;
  const answered = check.findings.filter((finding) => finding.settled !== null);
  const { likely, unsure } = props.code;
  const clear = open.filter((finding) => finding.sure === "sure");
  const stale = check.repos.filter(
    (repo) => check.at !== null && repo.fetchedAt !== null && repo.fetchedAt < check.at - 3_600_000,
  );

  const again = async () => {
    setAsking(true);
    const result = await run({
      environmentId: props.environmentId,
      input: { boardId: props.boardId },
    });
    if (result._tag === "Failure")
      toastManager.add({
        type: "error",
        title: gt`Could not check the pushed code`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    refresh();
    setAsking(false);
  };
  const answer = async (
    findings: ReadonlyArray<BoardCodeFinding>,
    action: BoardSettleCodeFindingInput["action"],
  ) => {
    setSaving(new Set(findings.map((finding) => finding.id)));
    for (const finding of findings) {
      const result = await settle({
        environmentId: props.environmentId,
        input: { boardId: props.boardId, findingId: finding.id, action },
      });
      if (result._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt`Could not save the change`,
          description: formatEnvironmentQueryError(result.cause, m),
        });
        break;
      }
    }
    refresh();
    props.onChanged();
    setSaving(new Set());
  };

  const verdict = (finding: BoardCodeFinding) => {
    const unsure = finding.sure === "unsure";
    switch (finding.verdict) {
      case "done":
        return unsure ? gt`May be finished` : gt`Finished in the code`;
      case "partly":
        return unsure ? gt`May be partly done` : gt`Partly done in the code`;
      case "dropped":
        return unsure ? gt`May no longer be needed` : gt`No longer needed`;
      case "reopened":
        return unsure ? gt`May have been undone` : gt`Was finished, then undone`;
      case "untracked":
        return finding.parent === null
          ? gt`Not on the board`
          : gt`Not on the board, fits ${{ feature: finding.parent.title }}`;
    }
  };
  const agree = (finding: BoardCodeFinding) => {
    switch (finding.verdict) {
      case "done":
        return gt`Mark done`;
      case "partly":
        return finding.steps.length === 0
          ? gt`Note it`
          : gt`Tick ${plural({ count: finding.steps.length }, { one: part`${{ count: finding.steps.length }} step`, other: part`${{ count: finding.steps.length }} steps` })}`;
      case "dropped":
        return gt({ context: "verb, closes a task that is not needed" })`Close it`;
      case "reopened":
        return gt({ context: "verb, opens a finished task again" })`Reopen`;
      case "untracked":
        return gt`Add as done`;
    }
  };
  const name = (finding: BoardCodeFinding, className: string): ReactNode => {
    const task = finding.taskId === null ? undefined : props.index.byId.get(finding.taskId);
    return task === undefined ? (
      <span dir="auto" className={className}>
        {finding.title}
      </span>
    ) : (
      <button
        type="button"
        dir="auto"
        className={cn(LINK, className)}
        onClick={() => props.onOpenTask(task)}
      >
        {finding.title}
      </button>
    );
  };

  const row = (finding: BoardCodeFinding) => (
    <div key={finding.id} className={cn(ROW, "flex-wrap")} data-board-finding={finding.verdict}>
      <div className="grid min-w-0 flex-1 basis-72 gap-0.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          {name(finding, "font-medium text-sm")}
          <span className={cn(NOTE, finding.sure !== "unsure" && "font-medium")}>
            {verdict(finding)}
          </span>
        </div>
        <p dir="auto" className="text-sm">
          {finding.why}
        </p>
        <Commits finding={finding} />
      </div>
      {canSettle ? (
        <div className="flex gap-1.5">
          <Button
            size="xs"
            variant="outline"
            disabled={saving.has(finding.id)}
            onClick={() => void answer([finding], "accept")}
          >
            {agree(finding)}
          </Button>
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={saving.has(finding.id)}
            onClick={() => void answer([finding], "dismiss")}
          >
            {gt`Dismiss`}
          </Button>
        </div>
      ) : null}
    </div>
  );

  return (
    <div id={props.id} className="scroll-mt-4">
      <Card
        title={gt`Pushed without the board`}
        actions={likely.length > 0 ? <CountBadge count={likely.length} /> : undefined}
      >
        {open.length > 0 ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Muted>{gt`Nothing changes on the board until you agree.`}</Muted>
              {canSettle && clear.length > 1 ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={saving.size > 0}
                  onClick={() => void answer(clear, "accept")}
                >
                  {gt`Accept the ${{ count: clear.length }} clear ones`}
                </Button>
              ) : null}
            </div>
            {likely.length > 0 ? <Rows rows={likely} render={row} /> : null}
            {unsure.length > 0 ? (
              <Folded title={gt`Worth a look`} count={unsure.length}>
                <Rows rows={unsure} render={row} />
              </Folded>
            ) : null}
            {check.more > 0 ? (
              <p className={NOTE}>
                {gt`${{ count: check.more }} more pieces of work are not on the board. They show up here as you answer these.`}
              </p>
            ) : null}
          </>
        ) : check.at === null && !busy ? null : (
          <Muted>
            {check.at === null
              ? gt`The code your team pushed is being compared with the board for the first time.`
              : gt`The board matches the pushed code.`}
          </Muted>
        )}
        {answered.length > 0 ? (
          <Folded title={gt`Answered this week`} count={answered.length}>
            {answered.map((finding) => (
              <div key={finding.id} className={cn(ROW, "items-center")}>
                <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                  {name(finding, "text-sm")}
                  <span className={NOTE}>
                    {finding.settled?.action === "accept" ? gt`Accepted` : gt`Dismissed`}
                    {` · ${ago(finding.settled?.at ?? 0)}`}
                  </span>
                </div>
                {canSettle ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={saving.has(finding.id)}
                    onClick={() => void answer([finding], "undo")}
                  >
                    {gt`Undo`}
                  </Button>
                ) : null}
              </div>
            ))}
          </Folded>
        ) : null}
        {check.failed !== null && !busy ? (
          <p className="text-destructive-foreground text-xs">
            {gt`The last check failed ${{ time: ago(check.failed.at) }}: ${{ detail: check.failed.detail }}`}
          </p>
        ) : null}
        {check.unread !== null && open.length > 0 && !busy ? (
          <p className={NOTE}>{gt`No model read the unclear ones: ${{ detail: check.unread }}`}</p>
        ) : null}
        {stale.map((repo) => (
          <p key={repo.name} className={NOTE}>
            {gt`${{ repo: repo.name }} was last fetched ${{ time: ago(repo.fetchedAt ?? 0) }}. Anything pushed after that is not in here.`}
          </p>
        ))}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
          {check.at === null ? null : <span>{gt`Checked ${{ time: ago(check.at) }}`}</span>}
          {canRun ? (
            <Button size="xs" variant="ghost-muted" disabled={busy} onClick={() => void again()}>
              <RefreshCwIcon />
              {busy ? gt`Checking…` : gt`Check now`}
            </Button>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
