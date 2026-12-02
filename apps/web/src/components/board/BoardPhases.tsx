import type { BoardTask } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { cn } from "~/lib/utils";

import { type BoardIndex, dotOf } from "./board.logic";
import {
  type PhaseRow,
  type PhaseStanding,
  currentRow,
  isPhased,
  phaseOf,
  phaseRows,
  unphasedKids,
} from "./boardPhase.logic";
import { Card } from "./BoardCard";
import { BoardDotMark } from "./BoardNotes";
import { AddRow, EditableText, useBoardEdit } from "./BoardTaskEditors";

/**
 * Project Board fork: a feature's or module's phases. A phase is a record on the item; only the
 * owner closes one, and a closed phase can be reopened.
 */
const closedDay = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function useStandingLabel() {
  const gt = useGT();
  return (row: PhaseRow) =>
    row.standing === "closed"
      ? gt("Closed {day}", { day: closedDay(row.phase.closedAt ?? 0) })
      : row.standing === "current"
        ? gt("Current")
        : row.standing === "next"
          ? gt("Next")
          : gt("Later");
}

const standingVariant = (standing: PhaseStanding) =>
  standing === "closed" ? "success" : standing === "current" ? "info" : "secondary";

function PhaseNumber(props: { readonly row: PhaseRow }) {
  return (
    <span
      className={cn(
        "grid size-5.5 shrink-0 place-items-center rounded-full font-semibold text-xs",
        props.row.standing === "closed"
          ? "bg-success text-white"
          : props.row.standing === "current"
            ? "bg-primary text-primary-foreground"
            : "bg-muted",
      )}
    >
      {props.row.standing === "closed" ? <CheckIcon className="size-3" /> : props.row.n}
    </span>
  );
}

const kidWord = (gt: ReturnType<typeof useGT>, item: BoardTask) =>
  item.level === 1 ? gt("module") : gt("task");

export function FlowCard(props: { readonly task: BoardTask }) {
  const gt = useGT();
  const { canEdit, edit } = useBoardEdit();
  const phases = props.task.flow === "phases";
  const kids = props.task.level === 1 ? gt("Modules") : gt("Tasks");
  return (
    <Card title={gt("Flow")}>
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label={gt("Flow")} className="flex rounded-md border p-0.5">
          {(["standard", "phases"] as const).map((flow) => (
            <Button
              key={flow}
              size="xs"
              variant={(flow === "phases") === phases ? "default" : "ghost-muted"}
              aria-pressed={(flow === "phases") === phases}
              disabled={!canEdit}
              onClick={() => void edit({ op: "setFlow", flow })}
            >
              {flow === "standard" ? gt("Standard") : gt("Phases")}
            </Button>
          ))}
        </div>
        <p className="min-w-0 flex-1 basis-64 text-muted-foreground text-sm">
          {phases
            ? gt(
                "{kids} are grouped into phases, listed in phase order and worked in that order. The current phase moves on only when you close it.",
                { kids },
              )
            : gt("{kids} are one group. Order does not matter and nothing is current, as today.", {
                kids,
              })}
        </p>
      </div>
    </Card>
  );
}

/** The owner's confirm before a phase closes: what stays open, and what becomes current. */
function CloseConfirm(props: {
  readonly item: BoardTask;
  readonly rows: ReadonlyArray<PhaseRow>;
  readonly row: PhaseRow;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const { edit } = useBoardEdit();
  const { row } = props;
  const after = props.rows.find((r) => r.n > row.n && r.standing !== "closed");
  const open = row.open.length;
  return (
    <div className="grid gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3">
      <div>
        <p className="font-semibold text-sm">
          {gt("Close Phase {n}: {name}?", { n: row.n, name: row.phase.name })}
        </p>
        <p className="text-sm">
          {open === 0
            ? gt("Every task in it is done.")
            : open === 1
              ? gt("1 task is still open. It stays in Phase {n} and stays listed as open.", {
                  n: row.n,
                })
              : gt(
                  "{count} tasks are still open. They stay in Phase {n} and stay listed as open.",
                  { count: open, n: row.n },
                )}
          {after !== undefined && row.standing === "current"
            ? ` ${gt("Phase {n}, {name}, becomes current.", { n: after.n, name: after.phase.name })}`
            : ""}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() =>
            void edit({ op: "closePhase", phaseId: row.phase.id }, props.item.id).then(props.onDone)
          }
        >
          {gt("Close phase")}
        </Button>
        <Button size="sm" variant="outline" onClick={props.onDone}>
          {gt("Cancel")}
        </Button>
      </div>
    </div>
  );
}

function PhaseTrack(props: { readonly rows: ReadonlyArray<PhaseRow> }) {
  const gt = useGT();
  const label = useStandingLabel();
  return (
    <ol className="grid gap-2.5 @2xl/task:auto-cols-fr @2xl/task:grid-flow-col @2xl/task:gap-0">
      {props.rows.map((row) => {
        const sub =
          row.standing === "current"
            ? gt("Current · {done}/{total}", { done: row.done, total: row.total })
            : row.standing === "closed"
              ? label(row)
              : `${row.standing === "next" ? gt("Next") : gt("Not started")}${
                  row.early.length > 0
                    ? ` · ${gt("{count} started early", { count: row.early.length })}`
                    : ""
                }`;
        return (
          <li
            key={row.phase.id}
            className="relative grid min-w-0 gap-px ps-6 @2xl/task:ps-0 @2xl/task:pe-2.5 @2xl/task:pt-5.5"
          >
            <span
              aria-hidden
              className={cn(
                "absolute inset-x-0 top-[7px] hidden h-0.5 @2xl/task:block",
                row.standing === "closed" ? "bg-success" : "bg-border",
              )}
            />
            <span
              aria-hidden
              className={cn(
                "absolute start-0 top-0.5 grid size-4 place-items-center rounded-full border-2 @2xl/task:top-0",
                row.standing === "closed"
                  ? "border-success bg-success text-white"
                  : row.standing === "current"
                    ? "border-primary bg-card ring-3 ring-primary/25"
                    : "border-input bg-card",
              )}
            >
              {row.standing === "closed" ? (
                <CheckIcon className="size-2.5" strokeWidth={3.5} />
              ) : null}
            </span>
            <span
              className={cn(
                "truncate text-sm",
                row.standing === "current" || row.standing === "closed"
                  ? "font-semibold"
                  : "font-medium text-muted-foreground",
              )}
            >
              {row.n} · {row.phase.name}
            </span>
            <span
              className={cn(
                "text-xs",
                row.standing === "current" ? "text-primary" : "text-muted-foreground",
              )}
            >
              {sub}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Where the work stands: the phase track and what holds the current phase open. */
export function WhereCard(props: {
  readonly index: BoardIndex;
  readonly task: BoardTask;
  readonly onTab: (tab: "handoff") => void;
  readonly onOpenTask: (task: BoardTask) => void;
}) {
  const gt = useGT();
  const { canEdit } = useBoardEdit();
  const { index, task } = props;
  const [confirm, setConfirm] = useState(false);
  const stepsLink =
    task.steps.total > 0 ? (
      <button
        type="button"
        className="normal-case tracking-normal hover:underline"
        onClick={() => props.onTab("handoff")}
      >
        {gt("{done} of {total} plan steps complete", task.steps)}
      </button>
    ) : undefined;
  if (!isPhased(task)) {
    const leaves = index.kidsOf(task.id).flatMap((kid) => {
      const below = index.kidsOf(kid.id);
      return below.length > 0 ? below : [kid];
    });
    const done = leaves.filter((t) => t.status === "done").length;
    return (
      <Card title={gt("Where we are")} actions={stepsLink}>
        <p className="text-sm">
          <span className="font-semibold">
            {gt("{done} of {total} tasks done", { done, total: leaves.length })}
          </span>{" "}
          <span className="text-muted-foreground">
            {gt("· standard flow, no order between {kids}", {
              kids: task.level === 1 ? gt("modules") : gt("tasks"),
            })}
          </span>
        </p>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: `${Math.round((done / Math.max(1, leaves.length)) * 100)}%` }}
          />
        </div>
        <p className="text-muted-foreground text-xs">
          {task.next !== null
            ? gt("Planned work: {id} {text}", { id: task.next.id, text: task.next.text })
            : gt("Planned work: open the plan")}
        </p>
      </Card>
    );
  }
  const rows = phaseRows(index, task);
  const row = currentRow(rows);
  let hold: ReactNode;
  if (row === null)
    hold = (
      <div className="rounded-lg border border-success/45 bg-success/10 p-3 font-semibold text-sm">
        {gt("Every phase is closed.")}
      </div>
    );
  else if (confirm)
    hold = <CloseConfirm item={task} rows={rows} row={row} onDone={() => setConfirm(false)} />;
  else if (row.open.length > 0)
    hold = (
      <div className="grid gap-1.5 rounded-lg border border-warning/50 bg-warning/10 p-3">
        <p className="font-semibold text-sm">
          {gt("Holds Phase {n} open ({count})", { n: row.n, count: row.open.length })}
        </p>
        {row.open.map((open) => (
          <div key={open.id} className="flex min-w-0 items-center gap-1.5 text-sm">
            <BoardDotMark dot={dotOf(index, open)} />
            <button
              type="button"
              className="truncate font-medium hover:underline"
              onClick={() => props.onOpenTask(open)}
            >
              {open.title}
            </button>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              ·{" "}
              {open.next !== null
                ? gt("next {id} – {text}", { id: open.next.id, text: open.next.text })
                : open.status === "paused"
                  ? gt("paused")
                  : gt("not finished")}
            </span>
          </div>
        ))}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground text-xs">
            {gt("Work started in a later phase does not move the phase on. You close it.")}
          </span>
          {canEdit ? (
            <Button size="xs" variant="outline" onClick={() => setConfirm(true)}>
              {gt("Close Phase {n}…", { n: row.n })}
            </Button>
          ) : null}
        </div>
      </div>
    );
  else
    hold = (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/45 bg-success/10 p-3">
        <p className="text-sm">
          <span className="font-semibold">
            {gt("Every task in Phase {n} is done.", { n: row.n })}
          </span>
          {row.phase.doneWhen ? ` ${gt("Done when: {text}", { text: row.phase.doneWhen })}` : ""}
        </p>
        {canEdit ? (
          <Button size="sm" onClick={() => setConfirm(true)}>
            {gt("Close Phase {n}…", { n: row.n })}
          </Button>
        ) : null}
      </div>
    );
  return (
    <Card
      title={gt("Where we are")}
      actions={
        stepsLink ?? (
          <span className="normal-case tracking-normal">
            {gt("Phase {n} of {total}", { n: row?.n ?? rows.length, total: rows.length })}
          </span>
        )
      }
    >
      <PhaseTrack rows={rows} />
      {hold}
    </Card>
  );
}

/** A Phases item's children, one section per phase in working order; closed phases start shut. */
export function PhaseSections(props: {
  readonly index: BoardIndex;
  readonly task: BoardTask;
  readonly render: (kids: ReadonlyArray<BoardTask>) => ReactNode;
}) {
  const gt = useGT();
  const { edit } = useBoardEdit();
  const label = useStandingLabel();
  const rows = phaseRows(props.index, props.task);
  const loose = unphasedKids(props.index, props.task);
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const kid = kidWord(gt, props.task);
  const flip = (id: string) =>
    setToggled((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const empty = (
    <p className="px-2 text-muted-foreground text-sm">{gt("Nothing in this phase yet.")}</p>
  );
  return (
    <>
      {rows.map((row) => {
        const shut = (row.standing === "closed") !== toggled.has(row.phase.id);
        return (
          <div key={row.phase.id} id={`phase-${row.phase.id}`} className="grid gap-2">
            <button
              type="button"
              aria-expanded={!shut}
              onClick={() => flip(row.phase.id)}
              className={cn(
                "flex flex-wrap items-center gap-2 rounded-lg border bg-card px-2 py-1.5 text-start",
                row.standing === "current" && "border-primary/55",
              )}
            >
              <ChevronRightIcon
                className={cn(
                  "size-4 text-muted-foreground transition-transform",
                  !shut && "rotate-90",
                )}
              />
              <PhaseNumber row={row} />
              <span className="font-semibold text-sm">{row.phase.name}</span>
              <Badge variant={standingVariant(row.standing)}>{label(row)}</Badge>
              <span className="flex-1" />
              <span className="text-muted-foreground text-xs tabular-nums">
                {gt("{kids} · {done}/{total} done", {
                  kids:
                    props.task.level === 1
                      ? row.kids.length === 1
                        ? gt("1 module")
                        : gt("{count} modules", { count: row.kids.length })
                      : row.kids.length === 1
                        ? gt("1 task")
                        : gt("{count} tasks", { count: row.kids.length }),
                  done: row.done,
                  total: row.total,
                })}
              </span>
            </button>
            {shut ? null : (
              <>
                {row.standing === "current" && (row.phase.goal || row.phase.doneWhen) ? (
                  <p className="px-2 text-muted-foreground text-xs">
                    {row.phase.goal ? (
                      <>
                        <b>{gt("Goal:")}</b> {row.phase.goal}{" "}
                      </>
                    ) : null}
                    {row.phase.doneWhen ? (
                      <>
                        <b>{gt("Done when:")}</b> {row.phase.doneWhen}
                      </>
                    ) : null}
                  </p>
                ) : null}
                {row.kids.length > 0 ? props.render(row.kids) : empty}
                <AddRow
                  placeholder={gt("New {kid} in Phase {n}…", { kid, n: row.n })}
                  button={gt("Add {kid}", { kid })}
                  onAdd={(title) => edit({ op: "createChild", title, phaseId: row.phase.id })}
                />
              </>
            )}
          </div>
        );
      })}
      {loose.length > 0 ? (
        <div className="grid gap-2">
          <p className="px-2 font-medium text-muted-foreground text-xs uppercase tracking-wide">
            {gt("Not in a phase ({count})", { count: loose.length })}
          </p>
          {props.render(loose)}
        </div>
      ) : null}
    </>
  );
}

/** The Plan tab's phase records: goal, done-when, order, add, close and reopen. */
export function PhasesCard(props: {
  readonly index: BoardIndex;
  readonly task: BoardTask;
  readonly onOpenTask: (task: BoardTask) => void;
}) {
  const gt = useGT();
  const { canEdit, edit } = useBoardEdit();
  const label = useStandingLabel();
  const { task } = props;
  const rows = phaseRows(props.index, task);
  const [closing, setClosing] = useState<string | null>(null);
  const kid = kidWord(gt, task);
  return (
    <Card
      title={gt("Phases")}
      actions={
        <span className="normal-case tracking-normal">
          {gt("One record per phase. The board, this page and the plan all read it.")}
        </span>
      }
    >
      {rows.map((row, i) => (
        <div key={row.phase.id} className="grid gap-2 border-t pt-2">
          <div className="flex items-start gap-2.5">
            {canEdit ? (
              <div className="grid gap-0.5">
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("Move phase up")}
                  disabled={i === 0}
                  onClick={() => void edit({ op: "movePhase", phaseId: row.phase.id, to: i - 1 })}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("Move phase down")}
                  disabled={i === rows.length - 1}
                  onClick={() => void edit({ op: "movePhase", phaseId: row.phase.id, to: i + 1 })}
                >
                  <ArrowDownIcon />
                </Button>
              </div>
            ) : null}
            <div className="grid min-w-0 flex-1 gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <PhaseNumber row={row} />
                <div className="min-w-0">
                  <EditableText
                    value={row.phase.name}
                    label={gt("Phase name")}
                    onSave={(name) => void edit({ op: "updatePhase", phaseId: row.phase.id, name })}
                  >
                    <span className="font-semibold text-sm">{row.phase.name}</span>
                  </EditableText>
                </div>
                <Badge variant={standingVariant(row.standing)}>{label(row)}</Badge>
                <span className="flex-1" />
                {canEdit && row.standing === "current" ? (
                  <Button size="xs" variant="outline" onClick={() => setClosing(row.phase.id)}>
                    {gt("Close phase…")}
                  </Button>
                ) : null}
                {canEdit && row.standing === "closed" ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => void edit({ op: "reopenPhase", phaseId: row.phase.id })}
                  >
                    {gt("Reopen")}
                  </Button>
                ) : null}
                {canEdit ? (
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt("Remove phase {name}", { name: row.phase.name })}
                    title={gt("Remove phase: its {kid}s move to the phase before it", { kid })}
                    onClick={() => void edit({ op: "removePhase", phaseId: row.phase.id })}
                  >
                    <XIcon />
                  </Button>
                ) : null}
              </div>
              <EditableText
                value={row.phase.goal}
                label={gt("Goal")}
                multiline
                onSave={(goal) => void edit({ op: "updatePhase", phaseId: row.phase.id, goal })}
              >
                <p className="text-sm">
                  <span className="text-muted-foreground">{gt("Goal")}</span>{" "}
                  {row.phase.goal || (
                    <i className="text-muted-foreground">{gt("Not written yet.")}</i>
                  )}
                </p>
              </EditableText>
              <EditableText
                value={row.phase.doneWhen}
                label={gt("Done when")}
                multiline
                onSave={(doneWhen) =>
                  void edit({ op: "updatePhase", phaseId: row.phase.id, doneWhen })
                }
              >
                <p className="text-sm">
                  <span className="text-muted-foreground">{gt("Done when")}</span>{" "}
                  {row.phase.doneWhen || (
                    <i className="text-muted-foreground">{gt("Not written yet.")}</i>
                  )}
                </p>
              </EditableText>
              <p className="flex flex-wrap gap-x-1.5 text-muted-foreground text-xs">
                {row.kids.length === 0
                  ? gt("No {kid} yet", { kid })
                  : row.kids.map((k, j) => (
                      <span key={k.id}>
                        {j > 0 ? "· " : ""}
                        <button
                          type="button"
                          className={cn(
                            "hover:underline",
                            k.status === "done" ? "line-through" : "text-foreground",
                          )}
                          onClick={() => props.onOpenTask(k)}
                        >
                          {k.title}
                        </button>
                      </span>
                    ))}
              </p>
            </div>
          </div>
          {closing === row.phase.id ? (
            <CloseConfirm item={task} rows={rows} row={row} onDone={() => setClosing(null)} />
          ) : null}
        </div>
      ))}
      {(task.proposedPhases ?? []).map((proposal) => (
        <div
          key={proposal.id}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-info/45 bg-info/8 p-3"
        >
          <p className="min-w-0 flex-1 basis-64 text-sm">
            <Badge variant="info">{gt("Proposed")}</Badge> <b>{proposal.name}</b>
            {proposal.why ? <span className="text-muted-foreground"> · {proposal.why}</span> : null}
            {proposal.from ? (
              <span className="text-muted-foreground">
                {" "}
                ·{" "}
                {gt("by a thread on {task}", {
                  task: props.index.byId.get(proposal.from)?.title ?? proposal.from,
                })}
              </span>
            ) : null}
          </p>
          {canEdit ? (
            <div className="flex gap-2">
              <Button
                size="xs"
                onClick={() => void edit({ op: "acceptProposedPhase", proposalId: proposal.id })}
              >
                {gt("Add to the plan")}
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void edit({ op: "dismissProposedPhase", proposalId: proposal.id })}
              >
                {gt("Dismiss")}
              </Button>
            </div>
          ) : null}
        </div>
      ))}
      <AddRow
        placeholder={gt("New phase…")}
        button={gt("Add phase")}
        onAdd={(name) => edit({ op: "addPhase", name })}
      />
    </Card>
  );
}

/** The header chip of an item in a phase, with a menu to move it to another phase. */
export function PhaseChip(props: { readonly index: BoardIndex; readonly task: BoardTask }) {
  const gt = useGT();
  const { canEdit, edit } = useBoardEdit();
  const found = phaseOf(props.index, props.task);
  const own = isPhased(props.task) ? currentRow(phaseRows(props.index, props.task)) : null;
  const total = props.task.phases?.length ?? 0;
  const chip =
    found === null ? null : canEdit ? (
      <Menu>
        <MenuTrigger
          render={<Badge variant="info" render={<button type="button" />} />}
          title={gt("Move to another phase")}
        >
          {gt("Phase {n} · {name}", { n: found.n, name: found.phase.name })} ▾
        </MenuTrigger>
        <MenuPopup align="start">
          {(found.parent.phases ?? []).map((phase, i) => (
            <MenuItem
              key={phase.id}
              disabled={phase.id === found.phase.id}
              onClick={() => void edit({ op: "setPhase", phaseId: phase.id })}
            >
              {gt("Phase {n} · {name}", { n: i + 1, name: phase.name })}
            </MenuItem>
          ))}
          <MenuItem onClick={() => void edit({ op: "setPhase", phaseId: "" })}>
            {gt("Not in a phase")}
          </MenuItem>
        </MenuPopup>
      </Menu>
    ) : (
      <Badge variant="info">
        {gt("Phase {n} · {name}", { n: found.n, name: found.phase.name })}
      </Badge>
    );
  return (
    <>
      {chip}
      {isPhased(props.task) ? (
        <Badge variant="secondary">
          {own === null
            ? gt("Phase flow · all {total} closed", { total })
            : gt("Phase flow · Phase {n} of {total}", { n: own.n, total })}
        </Badge>
      ) : null}
    </>
  );
}
