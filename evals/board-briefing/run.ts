import * as NodeUtil from "node:util";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CodexSettings, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../../apps/server/src/config.ts";
import {
  buildBoardBriefingPrompt,
  parseBoardBriefing,
} from "../../apps/server/src/textGeneration/BoardBriefing.ts";
import { makeCodexTextGeneration } from "../../apps/server/src/textGeneration/CodexTextGeneration.ts";
import { cases } from "./cases.ts";
import { grade } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    case: { type: "string" },
    samples: { type: "string", default: "3" },
  },
});
const { out, model } = values;
const samples = Number(values.samples);
const fixtures = cases.filter((fixture) => !values.case || fixture.id === values.case);
if (!out || !model || !fixtures.length || !Number.isSafeInteger(samples) || samples < 1) {
  throw new Error(
    "Use --out <directory> --model <configured model> [--case <id>] [--samples <count>].",
  );
}
const decodeSettings = Schema.decodeEffect(CodexSettings);
const encodeRows = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-briefing-eval-" });
    const service = yield* makeCodexTextGeneration(yield* decodeSettings({}));
    const results = [];
    const summary = [];
    for (const fixture of fixtures) {
      const prompt = buildBoardBriefingPrompt(fixture.snapshot);
      let failures = 0;
      for (let sample = 1; sample <= samples; sample++) {
        const { briefing } = yield* service.generateBoardBriefing({
          cwd,
          prompt,
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model },
        });
        const recap = parseBoardBriefing(briefing, fixture.refs);
        const problems = grade(fixture, recap);
        if (problems.length) failures++;
        results.push({ id: fixture.id, sample, recap, problems });
      }
      // A case fails when half or more of its samples fail (evals/README.md).
      summary.push({ id: fixture.id, failures, samples, pass: failures * 2 < samples });
    }
    yield* fs.makeDirectory(out, { recursive: true });
    for (const [name, rows] of [
      ["results", results],
      ["summary", summary],
    ] as const) {
      yield* fs.writeFileString(path.join(out, name + ".json"), yield* encodeRows(rows));
    }
    for (const row of summary)
      yield* Effect.log(
        `${row.pass ? "pass" : "FAIL"} ${row.id}: ${row.failures}/${row.samples} failed`,
      );
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-briefing-eval-state-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
    Effect.scoped,
  ),
);
