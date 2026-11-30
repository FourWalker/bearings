# Handoff: search keywords and feature/module knowledge

State (2026-11-30). One living file: rewrite in place, never append. Written in a cloud session
that had the repo but not the board; nothing is built yet. Plan for the board task:
[search-knowledge-plan.md](search-knowledge-plan.md).

**Objective.** Make the board answer "where is it and what do we already know" so a thread stops
spending its first calls hunting. Keep the board protocol as cheap as it is today.

**Why (the owner's numbers).** A session run outside Bearings, using the board's files, cost 6.1 M
input-equivalent tokens over 187 calls; the round-2 walkthrough run cost 20.7 M and the FI run 16.9 M
(different tasks, so not a like-for-like comparison). The session's own estimate: about 11 % went
on finding things. What saved the most was not on the board at all: earlier runs' leftovers
(headless-browser and mTLS scripts, saved secrets, partners already certified and live). The only
pointer to the round-2 secrets was the task's auto-recorded touched-files list and a line in the FI
run's report, in a temp folder that could have been wiped. That session saved a Claude Code memory
pointing at the kit, on the machine that then shut down. Handoffs mainly saved repeated checks.
The 11 % is the model's estimate; `.t3/token-benchmark/usage.py` (untracked, owner's machine) gives
real numbers.

**What exists today** (checked in code 2026-11-30).

- `board_find` ranks words (`packages/board-core/src/search.ts`, `searchTasks`): title, id and
  other names weight 3, plan step text 2, decision titles, doc titles and description 1. At least
  half the words must match; several hits under one parent roll up to it.
- File paths match only when the query holds a path, by exact path or suffix. Folder and file
  names are not searched as words, so "mtls certs" cannot find a touched cert folder.
- Done notes and handoff bodies are not searched.
- Service tags (`Task.services`) only filter (`search.ts:253`); they are not matched as words,
  although NEXT-FEATURES §2.3 says they are.
- Other names (`Task.aliases`) are saved by `board_find` with `alias` + `taskId`
  (`chat.ts:2446`). The reply asks the agent to get the person's yes first; the code does not
  enforce it. They can be removed in the task's side column; the web board cannot list or add them.
- Recorded decision (HANDOFF.md, "No authored tags"): other names only, learned from a missed search.
- A linked thread already rebuilds context "from the task, its living handoff and the parent
  context above" (protocol rule 1, `protocol.ts`).
- Every item has `docs` (`TaskDoc`: kind, title, ref, note, at, by); kind is a free string and
  doc titles are already searched.

**Decided with the owner today.**

- Knowledge lives in the feature or module. The owner keeps asking questions and creating tasks
  inside one module, then opens new threads mapped there; answers die in those threads. The module
  is what they share, and threads under it already read it.
- Items need keywords beyond their name. This reverses "No authored tags": the person can type
  keywords; learning from missed searches stays. Update that line in HANDOFF.md when built.

**Proposal** (not yet in NEXT-FEATURES.md; add it there as [Proposed] when work starts).

1. Measure first. Tag search failures in `usage.py`: `board_find` with no result or results not
   read next, filesystem hunts (`find`, `Get-ChildItem -Recurse`, wide greps), checks re-run that a
   handoff already records. Report the finding cost (calls × context) per run, not only the total.
2. Search gaps, small and separate: words from touched paths and the full done note in the
   weight-1 text; service names matched as words; the person's yes for other names enforced in
   code (held as a suggestion until accepted); keywords typed by a person on a feature, module or
   task; other names listed, added and removed in the web board.
3. Knowledge entries on a feature or module: a doc of kind "Knowledge", title = what, ref = where
   (a pointer, never a secret value), note = the fact and a check command, plus a new "last
   checked" stamp. Put a fact on the lowest item everyone who needs it shares: the module for one
   module's tasks, the feature for environments, accounts and certs used across modules.
4. Loading: threads linked under the item get its entries at start, within a fixed budget (about
   10 short entries). When full, a new entry replaces or merges one, rewritten in place like the
   living handoff. Detail stays behind `board_read`. Search finds entries through doc titles and
   rolls up to the item.
5. Capture: a thread that answers a question with something reusable offers "Save to this
   module's knowledge?" and saves on the person's yes (enforced in code). The person can add one
   from the task view. When a task is done, the agent offers to move reusable facts up.
6. Leftovers: files a thread writes outside any repo (scripts, cert folders) are listed like
   Outputs (`addOutputs` in `chat.ts`); a temp path gets "move it into the kit?".

**Guards against bloat and wrong information.**

- Matching is server-side and nothing is put in a prompt except the budgeted entries at thread
  start; the reply cap (5 lines, then "N more") stays.
- Keywords: about 8 per item, none that repeat the title, a warning when a word already names
  several other items.
- Model-written keywords and entries are suggestions until the person accepts them or the entry's
  check passes. A failed check marks the entry stale and it loads labelled so; the agent re-checks.
- A person's entry beats a model's (as decisions). Each entry records who wrote it, from which
  thread and when, so a bad one can be traced and removed.
- Facts with a check, never instructions; short fields, not free prose copied from tool output.
- Stamp an entry or keyword when a search or thread uses it; offer removal when unused for months.

**Open questions for the owner.**

- Budget for entries loaded at thread start (count or characters).
- "Knowledge" or "Kit" as the doc kind's name.
- May an agent propose keywords when it creates an item (shown on the confirm card), or only after
  a missed search?
- Does the Claude Code memory saved in the outside session move onto the board as the first entry?

**How to prove it.** Find-it cases on a board copy ("where are the round-2 certs?", "is partner X
live?"): count model calls until the right answer, before and after. Compare finding cost of threads
under a module with entries against one without. If they still hunt the filesystem, the entries
hold the wrong things. `evals/` has no board cases yet, and evals need API keys.

**Next step.** On the owner's machine: add the board task (below), then start with plan step A1.

```
node apps/server/src/bin.ts board find --board t3-board "search"
node apps/server/src/bin.ts board add --board t3-board --parent <module id from the find> \
  --description "Keywords on items and knowledge kept in features and modules, measured by finding cost" \
  --plan docs/board/search-knowledge-plan.md "Search keywords and module knowledge"
```

If the find shows no fitting module, put it under the Board core feature as a module. Then link
this file to the task with `board_doc` (or the task's Docs card).

**Resume.** "Read docs/board/SEARCH-KNOWLEDGE-HANDOFF.md and continue from Next step."
