// oxlint-disable effecttsgo/node-builtin-import -- The tests read real repositories, as the check does.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";

import {
  type CodeCheck,
  loadCodeCheck,
  readCodeCheck,
  runCodeCheck,
  settleCodeFinding,
} from "./codeCheck.ts";
import { NO_READER } from "./codeRead.ts";
import { createTask, editBoard, editTask } from "./edit.ts";
import { nodeCodeGit, nodeGit, nodeIO } from "./nodeIO.ts";
import { BoardStore } from "./store.ts";
import { norm } from "./text.ts";
import { verifyDone } from "./verify.ts";

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 1, 12);
const ME = { by: "test" };

/** A board on one developer's checkout, and another developer who pushes and never opens the board. */
async function teamAt(files: Record<string, string> = {}) {
  let now = START;
  const tmp = norm(await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "code-check-")));
  const git = (dir: string, ...args: string[]) =>
    NodeChildProcess.execFileSync("git", ["-C", NodePath.join(tmp, dir), ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Dana",
        GIT_AUTHOR_EMAIL: "dana@example.com",
        GIT_COMMITTER_NAME: "Dana",
        GIT_COMMITTER_EMAIL: "dana@example.com",
        GIT_COMMITTER_DATE: `${Math.floor(now / 1000)} +0000`,
        GIT_AUTHOR_DATE: `${Math.floor(now / 1000)} +0000`,
      },
    }).trim();
  NodeChildProcess.execFileSync("git", ["init", "-q", "--bare", "-b", "main", `${tmp}/origin.git`]);
  NodeChildProcess.execFileSync("git", ["init", "-q", "-b", "main", `${tmp}/dana`]);
  git("dana", "remote", "add", "origin", `${tmp}/origin.git`);
  const write = async (changes: Record<string, string | null>) => {
    for (const [path, text] of Object.entries(changes)) {
      const file = NodePath.join(tmp, "dana", path);
      if (text === null) await NodeFSP.rm(file);
      else {
        await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
        await NodeFSP.writeFile(file, text);
      }
    }
  };
  const commit = async (message: string, changes: Record<string, string | null>) => {
    now += HOUR;
    await write(changes);
    git("dana", "add", "-A");
    git("dana", "commit", "-q", "-m", message);
    return git("dana", "rev-parse", "HEAD");
  };
  const push = async (message: string, changes: Record<string, string | null>) => {
    const sha = await commit(message, changes);
    git("dana", "push", "-q", "origin", "HEAD");
    return sha;
  };
  await push("Start", { "readme.md": "hello", ...files });
  NodeChildProcess.execFileSync("git", ["clone", "-q", `${tmp}/origin.git`, `${tmp}/shop`]);

  now += HOUR;
  const store = new BoardStore(`${tmp}/board`, nodeIO, { now: () => now, random: () => 0 });
  await store.saveRegistry({
    version: 1,
    boards: [
      { id: "shop", name: "Shop", createdAt: 0, roots: [{ path: `${tmp}/shop`, label: "main" }] },
    ],
  });
  const feature = await createTask(store, "shop", { title: "Checkout", kind: "feature" }, ME);
  const add = (title: string, plan?: string) =>
    createTask(store, "shop", { title, parentId: feature.id, plan }, ME);
  const check = async (ask = NO_READER.ask): Promise<CodeCheck> => {
    now += HOUR;
    const done = await runCodeCheck(store, "shop", {
      git: nodeGit,
      code: nodeCodeGit,
      reader: { ask },
    });
    if (!done) throw new Error("no board");
    return done;
  };
  const settle = (id: string, action: "accept" | "dismiss" | "undo") =>
    settleCodeFinding(store, "shop", id, action, ME);
  const task = async (id: string) => {
    const found = await store.loadTask("shop", id);
    if (!found) throw new Error(`no task ${id}`);
    return found;
  };
  return { tmp, git, commit, push, store, feature, add, check, settle, task };
}

const brief = (check: CodeCheck) =>
  check.findings.map((f) => [f.verdict, f.sure, f.taskId ?? f.title]);

it("finds what a developer pushed without the board, and leaves near misses open", async () => {
  const team = await teamAt();
  const coupon = await team.add("Apply coupon codes at checkout");
  const iban = await team.add("Validate IBAN numbers");
  const android = await team.add("Long press to reorder the cart on Android");
  const steps = await team.add(
    "Saved cards",
    "## Phase A\n- [ ] A1 Store a card token with the customer\n- [ ] A2 Show saved cards in the wallet page\n",
  );
  await team.push("feat: apply coupon codes at checkout", { "src/coupon.ts": "1" });
  await team.push(`fix: check digits\n\nCloses task: ${iban.id}`, { "src/iban.ts": "1" });
  await team.push("feat: long press to reorder the cart on iOS", { "src/cart.ts": "1" });
  await team.push("feat: store a card token with the customer", { "src/card.ts": "1" });
  await team.push("docs: how saved cards work", { "docs/cards.md": "1" });
  await team.add("Gift cards at checkout");
  await team.push("Gift cards at checkout: the plan", { "design/gift-cards.md": "1" });

  const check = await team.check();
  expect(brief(check)).toEqual([
    ["done", "sure", iban.id],
    ["done", "likely", coupon.id],
    ["partly", "likely", steps.id],
    ["done", "unsure", android.id],
  ]);
  // Nothing changed on the board: every finding waits for the person.
  expect((await team.task(iban.id)).status).toBe("active");
  expect(check.repos).toMatchObject([{ name: "shop", target: "main", fetchedAt: check.at }]);
});

it("accepting closes the task on its commits, and undo puts everything back", async () => {
  const team = await teamAt();
  const parent = team.feature.id;
  await editTask(
    team.store,
    "shop",
    parent,
    { op: "savePlan", markdown: "- [ ] A1 Coupons\n" },
    ME,
  );
  const coupon = await createTask(
    team.store,
    "shop",
    { title: "Apply coupon codes at checkout", parentId: parent, fromStep: "A1" },
    ME,
  );
  const sha = await team.push("feat: apply coupon codes at checkout", { "src/coupon.ts": "1" });
  const before = await team.task(coupon.id);
  const [finding] = (await team.check()).findings;
  await team.settle(finding!.id, "accept");

  const closed = await team.task(coupon.id);
  expect(closed.status).toBe("done");
  expect(closed.doneEvidence).toMatchObject({
    repos: [{ name: "shop", branch: "main", head: sha.slice(0, 9) }],
    files: [`${team.tmp}/shop/src/coupon.ts`],
  });
  expect((await verifyDone(nodeGit, closed, async (_, dir) => dir)).state).toBe("unverified");
  expect(await team.store.readText(team.store.planPath("shop", parent))).toContain("[x] A1");
  expect((await readCodeCheck(team.store, "shop")).findings).toMatchObject([
    { taskId: coupon.id, settled: { action: "accept" } },
  ]);
  expect((await team.check()).findings).toEqual([]);

  await team.settle(finding!.id, "undo");
  const { updatedAt: _, ...restored } = await team.task(coupon.id);
  const { updatedAt: __, ...original } = before;
  expect(restored).toEqual(original);
  expect(await team.store.readText(team.store.planPath("shop", parent))).toContain("[ ] A1");
  expect(brief(await team.check())).toEqual([["done", "likely", coupon.id]]);
});

it("undo refuses once the task has moved on", async () => {
  const team = await teamAt();
  const coupon = await team.add("Apply coupon codes at checkout");
  await team.push("feat: apply coupon codes at checkout", { "src/coupon.ts": "1" });
  const [finding] = (await team.check()).findings;
  await team.settle(finding!.id, "accept");
  await team.check();
  await editTask(team.store, "shop", coupon.id, { op: "update", status: "active" }, ME);
  await expect(team.settle(finding!.id, "undo")).rejects.toThrow("worked on since");
});

it("a dismissed finding stays away until something new is pushed", async () => {
  const team = await teamAt();
  const coupon = await team.add("Apply coupon codes at checkout");
  await team.push("feat: apply coupon codes at checkout", { "src/coupon.ts": "1" });
  const [finding] = (await team.check()).findings;
  await team.settle(finding!.id, "dismiss");
  expect((await team.check()).findings).toEqual([]);
  await team.push("fix: apply coupon codes at checkout twice", { "src/coupon.ts": "2" });
  expect(brief(await team.check())).toEqual([["done", "likely", coupon.id]]);
});

it("a finished task whose work was reverted comes back, and a dropped one is not called built", async () => {
  const team = await teamAt();
  const coupon = await team.add("Apply coupon codes at checkout");
  const gift = await team.add("Gift wrapping");
  await team.push("feat: apply coupon codes at checkout", { "src/coupon.ts": "1" });
  await team.settle((await team.check()).findings[0]!.id, "accept");
  team.git("dana", "revert", "--no-edit", "HEAD");
  await team.push(`chore: tidy\n\nDrops task: ${gift.id}`, { "src/tidy.ts": "1" });

  const check = await team.check();
  expect(brief(check)).toEqual([
    ["dropped", "sure", gift.id],
    ["reopened", "likely", coupon.id],
  ]);
  for (const finding of check.findings) await team.settle(finding.id, "accept");
  const dropped = await team.task(gift.id);
  expect(dropped).toMatchObject({ status: "done", dropped: { why: expect.any(String) } });
  expect((await verifyDone(nodeGit, dropped, async (_, dir) => dir)).text).toContain("not built");
  expect((await team.store.readActivity("shop")).filter((a) => a.taskId === gift.id)).toMatchObject(
    [{ kind: "created" }],
  );
  const reopened = await team.task(coupon.id);
  expect(reopened.status).toBe("active");
  expect(reopened.doneEvidence).toBeUndefined();
  await editTask(team.store, "shop", gift.id, { op: "update", status: "active" }, ME);
  expect((await team.task(gift.id)).dropped).toBeUndefined();
});

it("work pushed to a branch is partly done, and work no task covers can be added", async () => {
  const team = await teamAt();
  const coupon = await team.add("Apply coupon codes at checkout");
  await team.push("feat(tax): round VAT per line", { "src/tax.ts": "1" });
  team.git("dana", "checkout", "-q", "-b", "feat/coupons");
  await team.push("feat: apply coupon codes at checkout", { "src/coupon.ts": "1" });

  const check = await team.check();
  expect(check.findings).toMatchObject([
    { verdict: "partly", taskId: coupon.id, branch: "feat/coupons" },
    { verdict: "untracked", taskId: null, title: "Round VAT per line" },
  ]);
  for (const finding of check.findings) await team.settle(finding.id, "accept");
  expect((await team.task(coupon.id)).branches).toMatchObject([
    { name: "shop", branch: "feat/coupons" },
  ]);
  const added = (await team.store.listTasks("shop")).filter((t) => /VAT|Pushed/.test(t.title));
  expect(added.map((t) => [t.title, t.status])).toEqual(
    expect.arrayContaining([
      ["Pushed without a task", "active"],
      ["Round VAT per line", "done"],
    ]),
  );
  expect((await team.check()).findings).toEqual([]);
  await team.settle(check.findings[1]!.id, "undo");
  expect((await team.store.listTasks("shop")).map((t) => t.title).toSorted()).toEqual([
    "Apply coupon codes at checkout",
    "Checkout",
  ]);
});

it("reads the default branch beside the board's own, and forgets deleted branches", async () => {
  const team = await teamAt();
  team.git("dana", "push", "-q", "origin", "main:beta");
  await editBoard(team.store, "shop", {
    op: "setMerge",
    merge: { mode: "direct", target: "beta" },
  });
  const coupon = await team.add("Apply coupon codes at checkout");
  const wrap = await team.add("Offer gift wrapping");
  await team.push("feat: apply coupon codes at checkout", { "src/coupon.ts": "1" });
  team.git("dana", "checkout", "-q", "-b", "feat/wrap");
  await team.push("feat: offer gift wrapping", { "src/wrap.ts": "1" });
  expect(brief(await team.check())).toEqual([
    ["done", "likely", coupon.id],
    ["partly", "likely", wrap.id],
  ]);
  team.git("dana", "push", "-q", "origin", "--delete", "feat/wrap");
  expect(brief(await team.check())).toEqual([["done", "likely", coupon.id]]);
});

it("a model settles what words can't, and is asked once", async () => {
  const team = await teamAt();
  const slow = await team.add("Cart page opens slowly");
  const android = await team.add("Long press to reorder the cart on Android");
  await team.push("perf: cache the basket query", { "src/basket.ts": "1" });
  await team.push("feat: long press to reorder the cart on iOS", { "src/cart.ts": "1" });
  const prompts: string[] = [];
  const answers = new Map([
    [slow.title, "done"],
    [android.title, "unrelated"],
  ]);
  const ask = async (prompt: string) => {
    prompts.push(prompt);
    const number = (text: string, tag: string) =>
      new RegExp(`^${tag}(\\d+) ${text}`, "m").exec(prompt)?.[1];
    if (prompt.includes("<changes>"))
      return `T${number(slow.title, "T")}: C${number("perf: cache the basket", "C")}`;
    return [...prompt.matchAll(/<task id="(T\d+)">\n(.*)\n/g)]
      .map(([, id, title]) => `${id} | ${answers.get(title!)} | C1 | The cart is now cached.`)
      .join("\n");
  };
  expect(brief(await team.check(ask))).toEqual([["done", "likely", slow.id]]);
  const asked = prompts.length;
  expect(brief(await team.check(ask))).toEqual([["done", "likely", slow.id]]);
  expect(prompts).toHaveLength(asked);

  // A model that fails leaves the words' answer, marked unread, and is asked again next time.
  await team.push("feat: long press to reorder the cart on tablets", { "src/cart.ts": "2" });
  const failed = await team.check(async () => {
    throw new Error("Rate limited.");
  });
  expect(failed.unread).toBe("Rate limited.");
  expect((await loadCodeCheck(team.store, "shop")).findings).toHaveLength(failed.findings.length);
});
