import type { BoardTask } from "@t3tools/contracts";
import { useGT } from "gt-react";

import type { BoardIndex } from "./board.logic";
import { coordinatedRows, coordinatorNeeds } from "./boardThreadLinks.logic";

/**
 * Where a coordinated feature or module stands for the person: what it needs from them, each a way
 * in, then what is moving and what is finished. `inThread`: shown beside the coordinator's own chat.
 */
export function CoordinatorStanding(props: {
  readonly index: BoardIndex;
  readonly item: BoardTask;
  readonly inThread?: boolean;
  readonly onDecide: (task: BoardTask) => void;
  readonly onAnswer?: (() => void) | undefined;
}) {
  const gt = useGT();
  const rows = coordinatedRows(props.index, props.item);
  const needs = coordinatorNeeds(props.index, props.item);
  const count = (standing: (typeof rows)[number]["standing"]) =>
    rows.filter((row) => row.standing === standing).length;
  const working = count("working");
  const built = count("built");
  const asks =
    needs.inChat === "ship"
      ? props.inThread
        ? gt`Ready to ship: say yes in this chat`
        : gt`Ready to ship: say yes in its thread`
      : props.inThread
        ? gt`The last message waits for your answer`
        : gt`Its thread waits for your answer`;
  return (
    <div data-coordinator-standing className="grid gap-1.5 text-xs">
      {needs.inChat !== null || needs.decisions.length > 0 ? (
        <div
          data-coordinator-needs
          className="grid gap-1 rounded-md border border-warning/50 bg-warning/10 px-2 py-1.5"
        >
          <span className="font-medium">{gt`Needs you`}</span>
          <ul className="grid gap-1">
            {needs.inChat !== null ? (
              <li>
                {props.onAnswer === undefined ? (
                  asks
                ) : (
                  <button
                    type="button"
                    className="text-start underline decoration-border underline-offset-2 hover:decoration-foreground"
                    onClick={props.onAnswer}
                  >
                    {asks}
                  </button>
                )}
              </li>
            ) : null}
            {needs.decisions.map(({ on, decision }) => (
              <li key={decision.id}>
                <button
                  type="button"
                  className="line-clamp-3 text-start underline decoration-border underline-offset-2 hover:decoration-foreground"
                  onClick={() => props.onDecide(on)}
                >
                  {gt`Decide: ${{ title: decision.title }}`}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="text-2xs text-muted-foreground">
        {[
          needs.inChat === null && needs.decisions.length === 0 && props.item.status !== "done"
            ? gt`Nothing needed from you`
            : null,
          working > 0 ? gt`${{ count: working }} being worked on` : null,
          built > 0 ? gt`${{ count: built }} built, not marked done` : null,
          gt`${{ done: count("done") }} of ${{ total: rows.length }} finished`,
        ]
          .filter((part) => part !== null)
          .join(" · ")}
      </p>
    </div>
  );
}
