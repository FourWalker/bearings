import type { BoardBranchStatus, BoardTask, EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon, GitBranchIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { boardEnvironment } from "~/state/board";
import { useEnvironmentQuery } from "~/state/query";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import type { BoardIndex } from "./board.logic";
import { Card, Muted } from "./BoardCard";
import { ChoiceSelect, useBoardEdit } from "./BoardTaskEditors";

/**
 * Project Board fork: a feature's or module's branches. Status is read on demand from git and
 * T3's status reader (never a model), and a row keeps its last good read when it can't be read.
 */
type Row = BoardBranchStatus["rows"][number];

const iso = (ms: number) => new Date(ms).toISOString();

function useBranchStatus(environmentId: EnvironmentId, boardId: string, taskId: string) {
  return useEnvironmentQuery(
    boardEnvironment.branchStatus({ environmentId, input: { boardId, taskId } }),
  );
}

/** Mirrors board-core's softReleaseLine: the one wording of what is pushed. */
function useSoftLine() {
  const gt = useGT();
  return (row: Row) => {
    const r = row.record;
    if (!r) return gt("Not read on this machine yet");
    if (r.pr?.state === "merged") return gt("merged into {branch}", { branch: r.pr.target });
    if (row.gone) return gt("branch deleted, record kept");
    const n = r.ahead ?? 0;
    if (!r.pushed && n === 0) return gt("Nothing pushed yet");
    if (!r.pushed)
      return n === 1
        ? gt("Nothing pushed yet · 1 commit only in {where}", {
            where: r.workspace ?? gt("this copy"),
          })
        : gt("Nothing pushed yet · {count} commits only in {where}", {
            count: n,
            where: r.workspace ?? gt("this copy"),
          });
    return n === 0
      ? gt("Soft release at {sha} · nothing newer locally", { sha: r.pushed })
      : n === 1
        ? gt("Soft release at {sha} · 1 newer commit to push", { sha: r.pushed })
        : gt("Soft release at {sha} · {count} newer commits to push", { sha: r.pushed, count: n });
  };
}

function BranchBadges(props: { readonly row: Row; readonly full: boolean }) {
  const gt = useGT();
  const { record: r, gone, status } = props.row;
  if (!r)
    return (
      <Badge variant="outline">{gone ? gt("no local branch yet") : gt("not read here")}</Badge>
    );
  const merged = r.pr?.state === "merged";
  return (
    <>
      {merged ? (
        <Badge variant="success">
          {gt("merged into {branch}", { branch: r.pr?.target ?? "" })}
        </Badge>
      ) : null}
      {r.pr?.state === "open" ? (
        <Badge variant="info">
          {gt("PR #{n} open → {branch}", { n: r.pr.number, branch: r.pr.target })}
        </Badge>
      ) : null}
      {merged || gone ? null : !r.pushed ? (
        <Badge variant="warning">{gt("not pushed")}</Badge>
      ) : r.ahead ? (
        <Badge variant="warning">{gt("{count} not pushed", { count: r.ahead })}</Badge>
      ) : props.full || !r.dirty ? (
        <Badge variant="success">{gt("pushed")}</Badge>
      ) : null}
      {merged || gone || r.dirty === null ? null : r.dirty > 0 ? (
        <Badge variant="warning">{gt("{count} uncommitted", { count: r.dirty })}</Badge>
      ) : props.full ? (
        <Badge variant="success">{gt("clean")}</Badge>
      ) : null}
      {status === "kept" ? (
        <span className="text-muted-foreground text-xs">
          {gone ? gt("branch deleted, record kept") : gt("last read kept")}
        </span>
      ) : null}
    </>
  );
}

function BranchDetail(props: {
  readonly row: Row;
  readonly item: BoardTask;
  readonly index: BoardIndex;
  readonly onOpenTask: (task: BoardTask) => void;
}) {
  const gt = useGT();
  const { canEdit, edit } = useBoardEdit();
  const soft = useSoftLine();
  const { row } = props;
  const r = row.record;
  const phaseNames = row.phases
    .map((id) => (props.item.phases ?? []).findIndex((p) => p.id === id))
    .filter((i) => i >= 0)
    .map((i) => gt("Phase {n}", { n: i + 1 }));
  return (
    <div className="mt-1 mb-2 grid gap-2 rounded-lg bg-muted/40 p-3">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{gt("Latest local")}</dt>
        <dd>
          {r?.head ? (
            <>
              <span className="font-mono text-xs">{r.head}</span> {r.subject}{" "}
              {r.commitAt > 0 ? (
                <span className="text-muted-foreground text-xs">
                  · {r.author} · {formatRelativeTimeLabel(iso(r.commitAt))}
                </span>
              ) : null}
            </>
          ) : (
            <span className="text-muted-foreground">{gt("Not read on this machine yet")}</span>
          )}
        </dd>
        <dt className="text-muted-foreground">{gt("Pushed")}</dt>
        <dd>{soft(row)}</dd>
        <dt className="text-muted-foreground">{gt("Pull request")}</dt>
        <dd>
          {r?.pr ? (
            <>
              <a
                href={r.pr.url}
                target="_blank"
                rel="noreferrer"
                className="text-info-foreground hover:underline"
              >
                #{r.pr.number}
              </a>{" "}
              {r.pr.state} · {gt("target {branch}", { branch: r.pr.target })}
            </>
          ) : (
            <span className="text-muted-foreground">{gt("None seen.")}</span>
          )}
        </dd>
        <dt className="text-muted-foreground">{gt("Workspace")}</dt>
        <dd>
          {(!row.gone && r?.workspace) || (
            <span className="text-muted-foreground">
              {row.gone
                ? gt("No local branch · deleted, the pull request and commit record are kept")
                : gt("No local copy here")}
            </span>
          )}
          {!row.gone && r?.workspace && ((r.dirty ?? 0) > 0 || (r.ahead ?? 0) > 0) ? (
            <span className="text-muted-foreground text-xs">
              {" "}
              · {gt("reports the local changes")}
            </span>
          ) : null}
        </dd>
        <dt className="text-muted-foreground">{gt("Checked")}</dt>
        <dd className="text-muted-foreground">
          {r
            ? `${formatRelativeTimeLabel(iso(r.checkedAt))} · ${gt("git and provider data, no model")}`
            : gt("Never")}
        </dd>
        <dt className="text-muted-foreground">{gt("Covers")}</dt>
        <dd>
          {phaseNames.length > 0 ? `${phaseNames.join(", ")} · ` : ""}
          {row.tasks.map((t, i) => {
            const task = props.index.byId.get(t.id);
            return (
              <span key={t.id}>
                {i > 0 ? ", " : ""}
                <button
                  type="button"
                  className={cn("hover:underline", t.done && "text-muted-foreground")}
                  disabled={!task}
                  onClick={() => task && props.onOpenTask(task)}
                >
                  {t.title}
                </button>
              </span>
            );
          })}
        </dd>
      </dl>
      {canEdit ? (
        <div>
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => {
              void (async () => {
                for (const t of row.tasks)
                  await edit({ op: "unlinkBranch", repo: row.name, branch: row.branch }, t.id);
              })();
            }}
          >
            {row.tasks.length === 1
              ? gt("Unlink")
              : gt("Unlink from its {count} tasks", { count: row.tasks.length })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function BranchList(props: {
  readonly rows: ReadonlyArray<Row>;
  readonly item: BoardTask;
  readonly index: BoardIndex;
  readonly expand: boolean;
  readonly onOpenTask: (task: BoardTask) => void;
  readonly onPick?: () => void;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const repos = [...new Set(props.rows.map((row) => row.name))];
  return (
    <div className="grid gap-3">
      {repos.map((repo) => (
        <div key={repo} className="grid gap-1">
          <div className="font-semibold text-xs">{repo}</div>
          {props.rows
            .filter((row) => row.name === repo)
            .map((row) => {
              const key = `${row.name}\n${row.branch}`;
              const shown = props.expand && open.has(key);
              return (
                <div key={key}>
                  <button
                    type="button"
                    aria-expanded={props.expand ? shown : undefined}
                    onClick={() => {
                      if (!props.expand) return props.onPick?.();
                      setOpen((now) => {
                        const next = new Set(now);
                        if (!next.delete(key)) next.add(key);
                        return next;
                      });
                    }}
                    className="flex w-full flex-wrap items-center gap-1.5 rounded-md border bg-card px-2 py-1.5 text-start hover:bg-accent"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{row.branch}</span>
                    <BranchBadges row={row} full={false} />
                    <ChevronRightIcon
                      className={cn(
                        "size-4 text-muted-foreground transition-transform",
                        shown && "rotate-90",
                      )}
                    />
                  </button>
                  {shown ? (
                    <BranchDetail
                      row={row}
                      item={props.item}
                      index={props.index}
                      onOpenTask={props.onOpenTask}
                    />
                  ) : null}
                </div>
              );
            })}
        </div>
      ))}
    </div>
  );
}

/** What a teammate can pull today, and what is only in someone's copy. */
function CanPull(props: { readonly rows: ReadonlyArray<Row> }) {
  const gt = useGT();
  const yes: Array<{ key: string; text: string; note: string }> = [];
  const no: Array<{ key: string; text: string; note: string }> = [];
  for (const row of props.rows) {
    const r = row.record;
    const key = `${row.name}\n${row.branch}`;
    if (!r) continue;
    const n = r.ahead ?? 0;
    const where = r.workspace ?? gt("this copy");
    if (r.pr?.state === "merged") yes.push({ key, text: `${row.name} ${r.pr.target}`, note: "" });
    else if (row.gone) continue;
    else if (r.pushed)
      yes.push({
        key,
        text: `${row.name} ${row.branch} @ ${r.pushed}`,
        note: n ? gt("({count} newer only in {where})", { count: n, where }) : "",
      });
    else
      no.push({
        key,
        text: `${row.name} ${row.branch}`,
        note:
          n === 0
            ? gt("(no upstream)")
            : n === 1
              ? gt("(1 commit only in {where})", { where })
              : gt("({count} commits only in {where})", { count: n, where }),
      });
  }
  const list = (items: typeof yes) => (
    <ul className="grid gap-0.5 text-xs">
      {items.map((item) => (
        <li key={item.key}>
          <span className="font-mono">{item.text}</span>{" "}
          {item.note ? <span className="text-muted-foreground">{item.note}</span> : null}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="grid gap-1 border-t border-dashed pt-2.5">
      <p className="font-semibold text-sm">{gt("A teammate can pull today")}</p>
      {yes.length > 0 ? (
        list(yes)
      ) : (
        <p className="text-muted-foreground text-xs">{gt("Nothing is on the remote yet.")}</p>
      )}
      {no.length > 0 ? (
        <>
          <p className="mt-1 text-muted-foreground text-xs">{gt("Not on the remote yet")}</p>
          {list(no)}
        </>
      ) : null}
    </div>
  );
}

function CheckedLabel(props: { readonly at: number | null }) {
  const gt = useGT();
  return (
    <span className="text-muted-foreground normal-case tracking-normal">
      {props.at === null
        ? gt("Checking…")
        : gt("Checked {when}", { when: formatRelativeTimeLabel(iso(props.at)) })}
    </span>
  );
}

function LinkBranchForm(props: {
  readonly item: BoardTask;
  readonly index: BoardIndex;
  readonly repos: ReadonlyArray<string>;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const { edit } = useBoardEdit();
  const below = (id: string): BoardTask[] =>
    props.index.kidsOf(id).flatMap((kid) => [kid, ...below(kid.id)]);
  const targets = [props.item, ...below(props.item.id).filter((t) => t.status !== "done")];
  const [repo, setRepo] = useState(props.repos[0] ?? "");
  const [branch, setBranch] = useState("");
  const [taskId, setTaskId] = useState(props.item.id);
  return (
    <form
      className="grid gap-2 rounded-lg bg-muted p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!repo.trim() || !branch.trim()) return;
        void edit({ op: "linkBranch", repo: repo.trim(), branch: branch.trim() }, taskId).then(
          (ok) => ok && props.onDone(),
        );
      }}
    >
      <p className="font-semibold text-sm">
        {gt("Link a branch that was started outside Bearings")}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          className="w-40"
          value={repo}
          list="board-branch-repos"
          aria-label={gt("Repository")}
          placeholder={gt("Repository")}
          onChange={(event) => setRepo(event.target.value)}
        />
        <datalist id="board-branch-repos">
          {props.repos.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <Input
          className="min-w-40 flex-1"
          value={branch}
          aria-label={gt("Branch name")}
          placeholder={gt("Branch name")}
          onChange={(event) => setBranch(event.target.value)}
        />
        <ChoiceSelect
          value={taskId}
          label={gt("Task")}
          choices={targets.map((t) => [t.id, t.title] as const)}
          onChange={setTaskId}
        />
        <Button size="sm" type="submit">
          {gt("Link")}
        </Button>
        <Button size="sm" variant="outline" type="button" onClick={props.onDone}>
          {gt("Cancel")}
        </Button>
      </div>
    </form>
  );
}

/** The Branches tab of a feature or module. */
export function BranchesTab(props: {
  readonly index: BoardIndex;
  readonly task: BoardTask;
  readonly environmentId: EnvironmentId;
  readonly boardId: string;
  readonly onOpenTask: (task: BoardTask) => void;
}) {
  const gt = useGT();
  const { canEdit } = useBoardEdit();
  const status = useBranchStatus(props.environmentId, props.boardId, props.task.id);
  const [linking, setLinking] = useState(false);
  const rows = status.data?.rows ?? [];
  return (
    <Card
      title={gt("Branches ({count})", { count: rows.length })}
      actions={
        <span className="flex flex-wrap items-center gap-1.5">
          <CheckedLabel at={status.data?.checkedAt ?? null} />
          <Button size="xs" variant="ghost-muted" onClick={() => status.refresh()}>
            <RefreshCwIcon />
            {gt("Check now")}
          </Button>
          {canEdit ? (
            <Button size="xs" variant="outline" onClick={() => setLinking(!linking)}>
              <GitBranchIcon />
              {gt("Link existing branch")}
            </Button>
          ) : null}
        </span>
      }
    >
      {linking ? (
        <LinkBranchForm
          item={props.task}
          index={props.index}
          repos={[...new Set(rows.map((row) => row.name))]}
          onDone={() => {
            setLinking(false);
            status.refresh();
          }}
        />
      ) : null}
      {status.error !== null && rows.length === 0 ? (
        <p className="text-destructive text-sm">{status.error}</p>
      ) : rows.length === 0 ? (
        <Muted>
          {status.data === null
            ? gt("Checking…")
            : gt(
                "No branch yet. A branch is listed here when a thread on one of its tasks uses it, or when you link one.",
              )}
        </Muted>
      ) : (
        <>
          <BranchList
            rows={rows}
            item={props.task}
            index={props.index}
            expand
            onOpenTask={props.onOpenTask}
          />
          <CanPull rows={rows} />
        </>
      )}
      <p className="text-muted-foreground text-xs">
        {gt(
          "Each repository and branch is listed once, with every task and phase that used it. Status comes from git and the provider.",
        )}
      </p>
    </Card>
  );
}

/** The feature overview's Branches card: the rows without detail, and what can be pulled. */
export function BranchesCard(props: {
  readonly index: BoardIndex;
  readonly task: BoardTask;
  readonly environmentId: EnvironmentId;
  readonly boardId: string;
  readonly onOpenTask: (task: BoardTask) => void;
  readonly onOpenTab: () => void;
}) {
  const gt = useGT();
  const status = useBranchStatus(props.environmentId, props.boardId, props.task.id);
  const rows = status.data?.rows ?? [];
  return (
    <Card
      title={gt("Branches ({count})", { count: rows.length })}
      actions={
        <span className="flex items-center gap-1.5">
          <CheckedLabel at={status.data?.checkedAt ?? null} />
          <Button size="xs" variant="ghost-muted" onClick={props.onOpenTab}>
            {gt("Open Branches")}
          </Button>
        </span>
      }
    >
      {rows.length === 0 ? (
        <Muted>
          {status.data === null ? gt("Checking…") : gt("No branch is linked to this feature yet.")}
        </Muted>
      ) : (
        <>
          <BranchList
            rows={rows}
            item={props.task}
            index={props.index}
            expand={false}
            onOpenTask={props.onOpenTask}
            onPick={props.onOpenTab}
          />
          <CanPull rows={rows} />
        </>
      )}
    </Card>
  );
}
