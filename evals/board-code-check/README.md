# Board check against pushed code

Checks the two questions the board's check of pushed code asks a model (`packages/board-core/src/codeRead.ts`): which pushed changes a task may be about, and what those changes did to it. One synthetic board holds every case, so near misses compete with the real matches as they do on a real board. A task must not be called done, dropped or partly done as "likely" when it is open; "unsure" is allowed, because the person looks before accepting. Run from `evals/` with a signed-in `claude` command:

```sh
pnpm board-code-check --model <model> --out runs/code-check
```

Three samples take about four short calls each, a few cents on a small model. `summary.json` lists each case's failed samples and the cost, and `results.json` what was said. Add a case to `cases.ts` when a real finding misleads someone.
