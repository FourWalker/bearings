// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A plain script over board-core, which has no Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { claimsOf, type PushedRepo } from "../../packages/board-core/src/codeMatch.ts";
import { NO_READS, readUnclear } from "../../packages/board-core/src/codeRead.ts";
import type { Task } from "../../packages/board-core/src/types.ts";
import { cases } from "./cases.ts";
import { grade } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    samples: { type: "string", default: "3" },
  },
});
const { out, model } = values;
const samples = Number(values.samples);
if (!out || !model || !Number.isSafeInteger(samples) || samples < 1)
  throw new Error("Use --out <directory> --model <Claude model> [--samples <count>].");

const cwd = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-code-check-eval-"));
let cost = 0;
const ask = (prompt: string) =>
  new Promise<string>((resolve, reject) => {
    const args = ["-p", "--model", model, "--tools", "", "--output-format", "json"];
    const child = NodeChildProcess.execFile(
      "claude",
      [...args, "--no-session-persistence"],
      { cwd, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (error) return reject(error);
        const reply = JSON.parse(stdout) as { result: string; total_cost_usd: number };
        cost += reply.total_cost_usd;
        resolve(reply.result);
      },
    );
    child.stdin?.end(prompt);
  });

const start = Date.UTC(2026, 11, 1);
const entries = cases.map((fixture) => ({
  task: {
    id: fixture.id,
    title: fixture.task,
    description: fixture.description ?? "",
    status: "active",
    createdAt: start,
    updatedAt: start,
    lastAction: null,
    items: [],
    sessions: [],
    level: 3,
  } satisfies Task,
  plan: "",
}));
const changes = cases.flatMap((fixture) => fixture.changes);
const repo: PushedRepo = {
  name: "shop",
  dir: "/home/user/shop",
  url: null,
  target: "main",
  branches: [],
  commits: changes.map(({ subject, body, file }, i) => ({
    sha: String(i + 1)
      .padStart(2, "0")
      .repeat(20),
    author: "Dana",
    at: start + (i + 1) * 3_600_000,
    subject,
    body: body ?? "",
    files: [{ path: file, change: "changed" }],
    via: null,
  })),
};
const patches = new Map(repo.commits.map(({ sha }, i) => [sha, changes[i]!.patch]));

const runs = await Promise.all(
  Array.from({ length: samples }, async (_, i) => {
    const claims = claimsOf(entries, [repo], start + 86_400_000);
    const read = await readUnclear(entries, [repo], claims, NO_READS, {
      ask,
      patch: async (_repo, sha) => patches.get(sha) ?? "",
    });
    if (read.failed) throw new Error(read.failed);
    return cases.map((fixture) => {
      const claim = read.claims.find((candidate) => candidate.taskId === fixture.id);
      return {
        id: fixture.id,
        sample: i + 1,
        verdict: claim?.verdict ?? null,
        sure: claim?.sure ?? null,
        why: claim?.why ?? null,
        problem: grade(fixture, claim),
      };
    });
  }),
);
const results = runs.flat();
// A case fails when half or more of its samples fail (evals/README.md).
const summary = cases.map(({ id }) => {
  const failures = results.filter((row) => row.id === id && row.problem !== null).length;
  return { id, failures, samples, pass: failures * 2 < samples };
});
await NodeFSP.mkdir(out, { recursive: true });
await NodeFSP.writeFile(NodePath.join(out, "results.json"), JSON.stringify(results, null, 2));
await NodeFSP.writeFile(
  NodePath.join(out, "summary.json"),
  JSON.stringify({ model, cost, cases: summary }, null, 2),
);
await NodeFSP.rm(cwd, { recursive: true, force: true });
for (const row of summary)
  console.log(`${row.pass ? "pass" : "FAIL"} ${row.id}: ${row.failures}/${row.samples} failed`);
console.log(`$${cost.toFixed(3)}`);
