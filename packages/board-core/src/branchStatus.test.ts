// oxlint-disable effecttsgo/node-builtin-import -- The test builds its board fixtures on the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";

import { type LiveCheckout, readBranchStatus } from "./branchStatus.ts";
import { createTask, editBoard } from "./edit.ts";
import { type BoardGit, type BranchInfo, noGit } from "./io.ts";
import { nodeIO, repoName } from "./nodeIO.ts";
import { BoardStore } from "./store.ts";
import { norm } from "./text.ts";
import type { Task } from "./types.ts";

let tmp: string;
let repoDir: string;
let store: BoardStore;
const actor = { by: "t3-app" };

beforeEach(async () => {
  tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "board-branch-"));
  repoDir = norm(NodePath.join(tmp, "api"));
  await NodeFSP.mkdir(repoDir, { recursive: true });
  let t = 1_700_000_000_000;
  store = new BoardStore(norm(NodePath.join(tmp, "board")), nodeIO, {
    now: () => (t += 1000),
    random: () => 0,
  });
  await store.saveRegistry({
    version: 1,
    boards: [{ id: "nefx", name: "NEFX", createdAt: 0, roots: [{ path: tmp, label: "main" }] }],
  });
  await createTask(store, "nefx", { title: "Retry" }, actor);
  await createTask(store, "nefx", { title: "Backoff", parentId: "retry" }, actor);
  const backoff = (await store.loadTask("nefx", "backoff")) as Task;
  backoff.repoState = [
    {
      repo: repoDir,
      name: "api",
      branch: "feat/retry",
      head: "aaa",
      upstream: "origin/feat/retry",
      ahead: 0,
      behind: 0,
      dirty: 0,
      lastCommitAt: 1,
      at: 1,
    },
  ];
  await store.saveTask("nefx", backoff);
});

afterEach(async () => {
  await NodeFSP.rm(tmp, { recursive: true, force: true });
});

const info: BranchInfo = {
  head: "ccc",
  subject: "Retry: cap backoff",
  author: "Dev",
  at: 1_700_000_500_000,
  upstream: "origin/feat/retry",
  pushed: "aaa",
  ahead: 2,
};

const read = (git: BoardGit, live: LiveCheckout) =>
  readBranchStatus(store, "nefx", "retry", git, live);

describe("readBranchStatus", () => {
  it("shows uncommitted edits, commits to push and an open PR together, with no model call", async () => {
    const git: BoardGit = { ...noGit, branchInfo: async () => info };
    const live: LiveCheckout = async () => ({
      branch: "feat/retry",
      dirty: 3,
      pr: {
        number: 41,
        title: "Retry policy",
        url: "https://example.test/pr/41",
        state: "open",
        target: "main",
      },
    });
    const status = await read(git, live);
    expect(status?.rows).toEqual([
      expect.objectContaining({
        name: "api",
        branch: "feat/retry",
        status: "live",
        gone: false,
        tasks: [{ id: "backoff", title: "Backoff", done: false }],
        record: expect.objectContaining({
          head: "ccc",
          pushed: "aaa",
          ahead: 2,
          dirty: 3,
          pr: expect.objectContaining({ number: 41, state: "open", target: "main" }),
          workspace: "main",
          checkedAt: status?.checkedAt,
        }),
      }),
    ]);
  });

  it("keeps a deleted branch's PR and commit record, and says when the repo can't be read", async () => {
    const live: LiveCheckout = async () => ({
      branch: "feat/retry",
      dirty: 0,
      pr: { number: 41, title: "Retry", url: "u", state: "merged", target: "main" },
    });
    await read({ ...noGit, branchInfo: async () => info }, live);
    // Merged and deleted: the repo is here, the branch is not.
    const gone = await read({ ...noGit, branchInfo: async () => null }, async () => null);
    expect(gone?.rows[0]).toMatchObject({
      status: "kept",
      gone: true,
      record: { head: "ccc", pr: { number: 41, state: "merged" } },
    });
    // The kept record says so too, for readers that see only the record.
    expect((await store.loadTask("nefx", "retry"))?.branchRecords?.["api\nfeat/retry"]?.gone).toBe(
      true,
    );
    // The branch is back: an ordinary record again.
    await read({ ...noGit, branchInfo: async () => info }, live);
    expect(
      (await store.loadTask("nefx", "retry"))?.branchRecords?.["api\nfeat/retry"]?.gone,
    ).toBeUndefined();
    await read({ ...noGit, branchInfo: async () => null }, async () => null);
    // Another machine without the repo still sees the last known deletion.
    await NodeFSP.rm(repoDir, { recursive: true, force: true });
    const away = await read({ ...noGit, branchInfo: async () => info }, live);
    expect(away?.rows[0]).toMatchObject({ status: "kept", gone: true, record: { head: "ccc" } });
  });

  it("recovers a merged PR after the branch was deleted before the first read", async () => {
    const git: BoardGit = { ...noGit, branchInfo: async () => null };
    const merged = {
      number: 41,
      title: "Retry",
      url: "u",
      state: "merged",
      target: "main",
    } as const;
    const status = await readBranchStatus(
      store,
      "nefx",
      "retry",
      git,
      async () => null,
      async () => merged,
    );
    expect(status?.rows[0]).toMatchObject({
      gone: true,
      record: { head: "aaa", pr: merged, ahead: null, dirty: null },
    });
    expect(
      (await store.loadTask("nefx", "retry"))?.branchRecords?.["api\nfeat/retry"],
    ).toMatchObject({
      gone: true,
      pr: merged,
    });
  });

  it("skips the board's hidden branches, main and master until it names its own", async () => {
    const task = (await store.loadTask("nefx", "backoff")) as Task;
    const checkpoint = task.repoState?.[0];
    if (!checkpoint) throw new Error("Missing branch checkpoint");
    task.repoState = [checkpoint, { ...checkpoint, branch: "main" }];
    task.branches = ["demo", "nefx-demo", "fix/demo"].map((branch) => ({
      name: "api",
      branch,
      by: "person",
      firstAt: 1,
      lastAt: 1,
    }));
    await store.saveTask("nefx", task);
    const branches = async () =>
      (await read({ ...noGit, branchInfo: async () => info }, async () => null))?.rows.map(
        (row) => row.branch,
      );
    expect(await branches()).toEqual(["feat/retry", "demo", "nefx-demo", "fix/demo"]);

    await editBoard(store, "nefx", {
      op: "setHiddenBranches",
      branches: ["main", " demo", "nefx-demo"],
    });
    expect(await branches()).toEqual(["feat/retry", "fix/demo"]);

    await editBoard(store, "nefx", { op: "setHiddenBranches", branches: [] });
    expect(await branches()).toEqual(["feat/retry", "main", "demo", "nefx-demo", "fix/demo"]);
  });

  it("uses a merged PR after upstream deletion only when it covers the local head", async () => {
    const git: BoardGit = {
      ...noGit,
      branchInfo: async () => ({ ...info, upstream: null, pushed: null, ahead: null }),
    };
    const readWithHead = (headSha: string) =>
      readBranchStatus(
        store,
        "nefx",
        "retry",
        git,
        async () => null,
        async () => ({
          number: 41,
          title: "Retry",
          url: "u",
          state: "merged",
          target: "main",
          headSha,
        }),
      );
    expect((await readWithHead("aaabbbccc"))?.rows[0]?.record?.pr).toBeNull();
    expect((await readWithHead("cccaaabbb"))?.rows[0]?.record?.pr?.state).toBe("merged");
  });
});

describe("repoName", () => {
  it("names a worktree for its main checkout", () => {
    expect(repoName("C:/w/t3-fba0e7fd", "C:/src/board-ws/.git")).toBe("board-ws");
    expect(repoName("C:/src/api", "C:/src/api/.git")).toBe("api");
    expect(repoName("C:/src/api", "C:/srv/api.git")).toBe("api");
    expect(repoName("C:/src/api", null)).toBe("api");
  });
});
