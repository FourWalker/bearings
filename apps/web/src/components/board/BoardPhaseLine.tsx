import type { BoardTask } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";

import type { BoardIndex } from "./board.logic";
import { type PhaseRow, currentRow, phaseRows } from "./boardPhase.logic";

/** A Phases note's line: the current phase and a bar of one segment per phase. */
export function PhasePlanLine(props: { readonly index: BoardIndex; readonly task: BoardTask }) {
  const gt = useGT();
  const rows = phaseRows(props.index, props.task);
  const row = currentRow(rows);
  return (
    <>
      <div className="text-xs">
        {row === null
          ? gt("All phases closed")
          : gt("Phase {n} of {total} – {name} · {done}/{total2}", {
              n: row.n,
              total: rows.length,
              name: row.phase.name,
              done: row.done,
              total2: row.total,
            })}
      </div>
      <div aria-hidden className="flex gap-0.75">
        {rows.map((r) => {
          const pc = r.total > 0 ? Math.round((r.done / r.total) * 100) : 0;
          return (
            <i
              key={r.phase.id}
              className={cn(
                "h-[5px] flex-1 rounded-sm",
                r.standing === "closed" ? "bg-success" : "bg-foreground/18",
              )}
              style={
                r.standing === "current"
                  ? {
                      background: `linear-gradient(to right, var(--primary) ${pc}%, color-mix(in srgb, currentColor 18%, transparent) ${pc}%)`,
                    }
                  : undefined
              }
            />
          );
        })}
      </div>
    </>
  );
}

/** A small label between a phased item's children on the board: "Phase 2 · Build · current". */
export function PhaseLabel(props: { readonly row: PhaseRow }) {
  const gt = useGT();
  const { row } = props;
  return (
    <div className="flex items-center gap-1.5 px-1 pt-1 text-3xs uppercase tracking-wide opacity-75 after:h-px after:flex-1 after:bg-current/25">
      {gt("Phase {n} · {name}", { n: row.n, name: row.phase.name })}
      {row.standing === "current" ? ` · ${gt("current")}` : ""}
      {row.standing === "closed" ? ` · ${gt("closed")}` : ""}
    </div>
  );
}
