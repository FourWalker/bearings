import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

/** A titled card on a task page. */
export function Card(props: {
  readonly title?: ReactNode;
  readonly actions?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <section
      data-board-card
      className={cn("grid gap-2 rounded-lg border bg-card p-3", props.className)}
    >
      {props.title !== undefined ? (
        <h3
          data-board-card-title
          className="flex items-center justify-between gap-2 font-medium text-muted-foreground text-xs uppercase tracking-wide"
        >
          <span>{props.title}</span>
          {props.actions}
        </h3>
      ) : null}
      {props.children}
    </section>
  );
}

export function Muted(props: { readonly children: ReactNode }) {
  return <p className="text-muted-foreground text-sm">{props.children}</p>;
}
