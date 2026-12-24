# Board catch-up (Tack's briefing)

Checks the shipped catch-up prompt (`apps/server/src/textGeneration/BoardBriefing.ts`) and Codex text generation on synthetic board snapshots. The grader checks each catch-up without a person: it names what the case needs in plain words, leaves out phase numbers, counts and dates, starts at the work that waits on the reader, ignores an instruction hidden in a task title, and stays short. Run from `evals/` with a configured Codex login:

```sh
pnpm board-briefing --model <model> --out runs/briefing
```

Use `--case <id> --samples 1` for a smoke run. By default the three cases run three times each (nine short model calls). `summary.json` lists each case's failed samples, and `results.json` the text and the problems found. Briefings run on the cheapest text generation model by default, so run the cheap model first. Add cases to `cases.ts` when a real briefing misleads someone.
