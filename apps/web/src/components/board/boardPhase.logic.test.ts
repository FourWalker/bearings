import type { BoardTask } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { indexBoard } from "./board.logic";
import { homePhaseOf, phaseOf, phaseRows, resumeOf, unphasedKids } from "./boardPhase.logic";

const task = (id: string, patch: Partial<BoardTask> = {}): BoardTask => ({
  id,
  title: id,
  description: "",
  status: "active",
  level: 1,
  parentId: null,
  kind: null,
  bug: false,
  mainService: null,
  services: [],
  lastAction: null,
  lastActionAt: 0,
  doneAt: null,
  starredAt: null,
  next: null,
  steps: { done: 0, total: 0 },
  chats: [],
  worked: [],
  items: [],
  decisions: [],
  links: [],
  owner: null,
  createdAt: 0,
  updatedAt: 0,
  ownerRoot: null,
  goal: null,
  evidence: null,
  doneNote: null,
  ...patch,
});

const acted = (at: number) => ({ text: "worked", sessionId: "s", workspaceLabel: "main", at });

describe("phaseRows", () => {
  const feature = task("retry", {
    flow: "phases",
    phases: [
      { id: "p1", name: "Schema", goal: "", doneWhen: "", closedAt: 5 },
      { id: "p2", name: "Consumers", goal: "", doneWhen: "" },
      { id: "p3", name: "Queue", goal: "", doneWhen: "" },
      { id: "p4", name: "Rollout", goal: "", doneWhen: "" },
    ],
  });
  const index = indexBoard([
    feature,
    task("schema", { level: 2, parentId: "retry", phaseId: "p1" }),
    task("fields", { level: 3, parentId: "schema" }),
    task("consumer", { level: 2, parentId: "retry", phaseId: "p2" }),
    task("backoff", { level: 3, parentId: "consumer", status: "done" }),
    task("check", { level: 3, parentId: "consumer", lastAction: acted(9), lastActionAt: 9 }),
    task("dlq", { level: 2, parentId: "retry", phaseId: "p3", lastAction: acted(3) }),
    task("loose", { level: 2, parentId: "retry" }),
  ]);

  it("reads closed, current, next and later phases, what holds the current one and early work", () => {
    expect(
      phaseRows(index, feature).map((row) => ({
        n: row.n,
        standing: row.standing,
        done: `${row.done}/${row.total}`,
        open: row.open.map((t) => t.id),
        early: row.early.map((t) => t.id),
      })),
    ).toEqual([
      // A closed phase keeps its open task listed; closing never finished it.
      { n: 1, standing: "closed", done: "0/1", open: ["fields"], early: [] },
      { n: 2, standing: "current", done: "1/2", open: ["check"], early: [] },
      { n: 3, standing: "next", done: "0/1", open: ["dlq"], early: ["dlq"] },
      { n: 4, standing: "later", done: "0/0", open: [], early: [] },
    ]);
    expect(unphasedKids(index, feature).map((t) => t.id)).toEqual(["loose"]);
  });

  it("names an item's phase, its feature-level phase and where to resume", () => {
    const check = index.byId.get("check");
    const dlq = index.byId.get("dlq");
    if (!check || !dlq) throw new Error("fixture");
    expect(phaseOf(index, check)).toBeNull();
    expect(phaseOf(index, dlq)?.n).toBe(3);
    expect(homePhaseOf(index, check)?.phase.name).toBe("Consumers");
    expect(resumeOf(index, feature)?.id).toBe("check");
    // Standard flow: no phases are read, though the records are kept.
    const standard = { ...feature, flow: "standard" as const };
    expect(phaseRows(indexBoard([standard]), standard)).toEqual([]);
  });
});
