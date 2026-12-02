import type { BoardChat, BoardDashboard } from "@t3tools/contracts";

/** Project Board fork: what the Dashboard works out from its one read before drawing it. */
export type DashboardTone = "success" | "info" | "warning" | "error";

export type SinceChip =
  | {
      readonly kind:
        | "blockersCleared"
        | "finished"
        | "notPushed"
        | "decisionsAsked"
        | "unseen"
        | "phasesClosed"
        | "decisionsSettled"
        | "softReleases";
      readonly tone: DashboardTone;
      readonly count: number;
    }
  | {
      readonly kind: "added";
      readonly tone: "info";
      readonly count: number;
      readonly feature: string;
      readonly phase: string | null;
    };

/**
 * The chips of "Since you were last here", in the order the card reads; a count of zero is left
 * out. `unseen` is the turns that finished and were not opened, which only this window knows.
 */
export function sinceChips(since: BoardDashboard["since"], unseen: number): SinceChip[] {
  const count = (kind: Exclude<SinceChip["kind"], "added">, tone: DashboardTone, n: number) =>
    n > 0 ? [{ kind, tone, count: n }] : [];
  return [
    ...count("blockersCleared", "success", since.blockersCleared),
    ...since.added.map((row) => ({
      kind: "added" as const,
      tone: "info" as const,
      count: row.count,
      feature: row.feature,
      phase: row.phase,
    })),
    ...count("finished", "success", since.finished),
    ...count("phasesClosed", "success", since.phasesClosed),
    ...count("notPushed", "warning", since.notPushed),
    ...count("decisionsAsked", "error", since.decisionsAsked),
    ...count("decisionsSettled", "success", since.decisionsSettled),
    ...count("softReleases", "info", since.softReleases),
    ...count("unseen", "success", unseen),
  ];
}

type Finished = BoardDashboard["finished"][number];

export interface FinishedStatus {
  /** Where the work is: soft-released at a commit, merged into a branch, or just done. */
  readonly lead:
    | { readonly kind: "softRelease"; readonly sha: string }
    | { readonly kind: "merged"; readonly target: string }
    | { readonly kind: "done" };
  /** What still stands out about it. */
  readonly tail:
    | { readonly kind: "notPushed"; readonly count: number }
    | { readonly kind: "prOpen" }
    | { readonly kind: Finished["proof"] };
  /** null: nothing on record either way, so the badge is plain. */
  readonly tone: DashboardTone | null;
}

/** One finished item's recorded status: unpushed work first, then an open request, then proof. */
export function finishedStatus(row: Finished): FinishedStatus {
  const merged = row.pr?.state === "merged";
  const lead: FinishedStatus["lead"] =
    row.softRelease !== null
      ? { kind: "softRelease", sha: row.softRelease }
      : merged
        ? { kind: "merged", target: row.pr?.target ?? "" }
        : { kind: "done" };
  const failed = row.proof === "check-failed" || row.proof === "review-failed";
  if (failed) return { lead, tail: { kind: row.proof }, tone: "error" };
  if (!merged && (row.notPushed ?? 0) > 0)
    return { lead, tail: { kind: "notPushed", count: row.notPushed ?? 0 }, tone: "warning" };
  if (row.pr?.state === "open") return { lead, tail: { kind: "prOpen" }, tone: "info" };
  return {
    lead,
    tail: { kind: row.proof },
    tone: row.proof === "none" ? (lead.kind === "done" ? null : "info") : "success",
  };
}

/** The board's chats whose thread is pinned in the sidebar, each once, the latest first. */
export function pinnedChats(
  chats: ReadonlyArray<BoardChat>,
  pinnedThreads: ReadonlySet<string>,
): BoardChat[] {
  const seen = new Set<string>();
  return chats
    .filter((chat) => {
      if (chat.threadId === null || !pinnedThreads.has(chat.threadId) || seen.has(chat.sessionId))
        return false;
      seen.add(chat.sessionId);
      return true;
    })
    .toSorted((a, b) => b.updatedAt - a.updatedAt);
}

/** "Retry policy › Ledger": where an item sits, for the small line under its name. */
export const pathLine = (path: ReadonlyArray<{ readonly title: string }>): string =>
  path.map((step) => step.title).join(" › ");
