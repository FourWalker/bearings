# Handoff: search keywords and module knowledge

State (2026-11-30). One living file: rewrite in place, never append. Plan:
[search-knowledge-plan.md](search-knowledge-plan.md). Design: [NEXT-FEATURES.md §2.6](NEXT-FEATURES.md).
Board task: `search-keywords-and-module-knowledge` under Board core.

**Objective.** Make the board answer "where is it and what do we already know" so a thread stops
spending its first calls hunting, without making the board protocol dearer.

**Built (on `main` and `beta`, A1–C5, D0–D2 checked, D3 skipped).**

- Finding cost in `.t3/token-benchmark/usage.py` (gitignored); baseline in TOKEN-BENCHMARK.md:
  kit hunts 2–4 % of a run, code search 10–15 %. Knowledge pays off as avoided rework, so D1 is
  the real proof.
- Search (`search.ts`): touched file and folder names under the board root, done notes and service
  names, all as whole words, for questions only (the duplicate check, keywords included, is
  unchanged); folder names most tasks share are ignored. `Task.keywords`: title weight, never in
  `namedTask`.
- Person's yes in code (`confirmedByPerson`): alias, keyword, Knowledge and the Assistant's new
  tasks. It needs the same call refused earlier plus the person's own later message opening with a
  yes (`turnStart(text, fromPerson)` records it; wakes, notices and agents don't).
- Knowledge (`board_doc` kind "Knowledge"): rules in `edit.ts` `knowledgeRefusal`; listed in
  `board_read` and, since C5, in a linked thread's start context (`resumeSummary`; before C5 only
  `board_read` had it, though this file said otherwise); hints in the step handoff and done replies; done also
  names touched files outside the board's folders.
- C5: `TaskDoc.shownAt` stamped by `stampShown` at context build (daily, `saveTask(..., false)`);
  `readTaskDetail` gives `unusedDays` after 90 days; the task page shows it on own entries.
- Web: Search words card (keywords, other names), Knowledge in the Docs form, checked date shown.
  Mobile has no board task view. 10 catalogs: new strings translated, HEAD key order kept.
- `agentContextBudget.json` tool list 79365 → 79894 bytes (`board_find` keyword, `board_doc`).

**Verified.** board-core 53 tests, server board tests, typecheck of board-core, contracts, server
and web, budget test, i18n check, web board tests 53. `check:changed` otherwise fails only on the
environment (Windows symlink EPERM in a desktop test, no pnpm, untracked `.local-run` logs).
Phase D (2026-11-30, Opus thread):

- D0 web pass on the Dev Board: Search words add, refuse ("math" is in the name) and remove; other
  name removed; Knowledge form placeholders, note required, ref optional with a title, a `ghp_`
  note refused; checked date; the 100-day notice on the own entry only. Fixed in `DocRow`: a
  ref-less fact no longer shows an empty ref line and a Copy button.
- D1, 17 find-it cases on a copy of the real boards: misses 8 → 2 with the search work, 0 with one
  keyword on three tasks. D2, two Haiku pairs: with a Knowledge entry the answer was right with 0–1
  finding calls; without it, 3–6 greps and a wrong "no such script". Both in TOKEN-BENCHMARK.md.

**Not verified.** No evals (no API keys). D1 calls are counted from search ranks, not a model. Seen
live in D2: `board_link` stamped `shownAt` on both Math helpers entries.

**Open.** R2 on the board: weigh rare query words above common ones (`Run-Cp6Postman script` ranks
its task 12th of 13). Knowledge added from the web has no workspace label ("Checked <date>" with no
"on <workspace>"); defaulting to the task's owning workspace is a small board-core change.
`.local-run/d1/board-home*` are copies of the owner's real boards: delete them when D1 is settled.

**Decisions.** Keywords are not other names (first-prompt linking). No stored check commands. No
pending-suggestion state: `confirmedByPerson` already is the person's yes. Hints live in tool
replies, not protocol rules.

**Review findings.** Pushed back on 6: `.local-run` files are dropped from `t.files` on purpose and sit
inside a board root anyway, so C4 targets files outside the workspace; only the search test's seed
path was unrealistic (fixed). Deferred: an agent tool to remove a keyword (web has it; a new tool
costs budget bytes and an eval). The 63 catalog strings after the task's 8 keys are generator
output for earlier Tack/Goal work, English in every locale: commit them apart or translate them.

**Next step.** Settle R2 (rare query words weigh more). D3 (evals) is skipped: the owner will not use API keys soon.

**Resume.** "Read docs/board/SEARCH-KNOWLEDGE-HANDOFF.md and continue from Next step."
