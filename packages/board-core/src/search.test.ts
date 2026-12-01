import { describe, expect, it } from "@effect/vitest";

import { fileNames, searchTasks, type SearchDoc } from "./search.ts";
import type { Task } from "./types.ts";

const task = (id: string, extra: Partial<Task> = {}): Task =>
  ({
    id,
    title: id.replace(/-/g, " "),
    status: "active",
    items: [],
    sessions: [],
    updatedAt: 0,
    ...extra,
  }) as Task;
const doc = (t: Task): SearchDoc => ({ task: t, plan: "" });
const ids = (hits: ReadonlyArray<{ task: Task }>) => hits.map((hit) => hit.task.id);

describe("search", () => {
  it("names a file by the folders under its board root, not the ones above it", () => {
    const root = "C:/Claude-Works/t3code-board";
    expect(fileNames(`${root}/package.json`, [root])).toBe("package.json");
    expect(fileNames(`${root}/kit/certs/round-2/client.pem`, [root])).toBe(
      "certs round-2 client.pem",
    );
    const docs = [doc(task("setup", { files: [`${root}/package.json`] }))];
    expect(searchTasks(docs, "t3code-board", undefined, false, [root])).toEqual([]);
    expect(searchTasks(docs, "claude works", undefined, false, [root])).toEqual([]);
  });

  it("matches a done note and services as whole words, so a done task does not outrank an open one", () => {
    const docs = [
      doc(
        task("payments-rollout", {
          status: "done",
          lastAction: {
            text: "Added support for the refund endpoint",
            sessionId: "s",
            workspaceLabel: "w",
            at: 0,
          },
        }),
      ),
      doc(task("refund-flow")),
    ];
    expect(ids(searchTasks(docs, "refund port"))).toEqual(["refund-flow", "payments-rollout"]);
    expect(ids(searchTasks(docs, "refund endpoint"))).toEqual(["payments-rollout", "refund-flow"]);
  });

  it("ignores a folder name most tasks share", () => {
    const root = "/repo";
    const docs = [
      ...["a", "b", "c"].map((id) =>
        doc(task(`task-${id}`, { files: [`${root}/board/${id}.ts`] })),
      ),
      doc(task("certs-work", { files: [`${root}/kit/certs/client.pem`] })),
    ];
    expect(searchTasks(docs, "board", undefined, false, [root])).toEqual([]);
    expect(ids(searchTasks(docs, "certs", undefined, false, [root]))).toEqual(["certs-work"]);
  });

  it("keeps keywords out of a duplicate check", () => {
    const docs = [doc(task("catalog", { keywords: ["mtls"] }))];
    expect(ids(searchTasks(docs, "mtls"))).toEqual(["catalog"]);
    expect(searchTasks(docs, "mtls", undefined, true)).toEqual([]);
  });

  it("weighs a word few tasks match above one most do", () => {
    const docs = [
      doc(task("cp6-run", { files: ["C:/w/kit/Run-Cp6Postman.ps1"] })),
      ...["a", "b", "c", "d"].map((x) => doc(task(`${x}-script`))),
    ];
    expect(ids(searchTasks(docs, "Run-Cp6Postman.ps1 script"))[0]).toBe("cp6-run");
    expect(ids(searchTasks(docs, "Run-Cp6Postman script"))[0]).toBe("cp6-run");
  });

  it("finds a Knowledge entry by its note and ref words, never in a duplicate check", () => {
    const entry = {
      id: "doc-1",
      kind: "Knowledge",
      title: "Signing certificates",
      ref: "D:/kit/round-2/certs/client.pem",
      note: "Rotated by the vault job every Monday",
      at: 0,
    };
    const docs = [
      doc(task("uat-round", { docs: [entry, { ...entry, id: "doc-2", kind: "HLD" }] })),
      doc(task("payments")),
    ];
    for (const query of ["vault rotation", "where is client.pem", "round-2 certs"]) {
      const [hit] = searchTasks(docs, query);
      expect(hit?.task.id).toBe("uat-round");
      expect(hit?.entries.map((known) => known.id)).toEqual(["doc-1"]);
    }
    expect(searchTasks(docs, "vault job", undefined, true)).toEqual([]);
  });
});
