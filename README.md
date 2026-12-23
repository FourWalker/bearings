<h1 align="center">Bearings</h1>

<p align="center">A project board that your coding agents work from.</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#what-you-get">Features</a> ·
  <a href="./docs/board/HANDOFF.md">Current state</a> ·
  <a href="./docs/README.md">Docs</a>
</p>

> **Unofficial fork.** Bearings is built on the [T3 Code](https://github.com/pingdotgg/t3code) source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. See [Trademarks](#trademarks).

Bearings puts a project board inside a desktop app for coding agents. Features, modules and tasks live on the board. Each chat with an agent is linked to the task it works on, so the agent picks up the task's plan, handoff and decisions without being told, and writes its progress back when it stops.

You keep using your own agent subscriptions: Claude Code, Codex, OpenCode and the other agents T3 Code supports.

## What you get

- **The board.** A column per feature, with sticky notes for its modules and tasks. Level and service views, status filters, a Tree deck with order, filters and stars, and a right panel for what needs you.
- **Tasks that remember.** Every task has a plan with phases and steps, a living handoff, must-dos and to-dos, docs, decisions and linked chats. Open a task and continue it in a new chat with one button.
- **Agents that use the board.** Board tools reach every provider's threads over MCP. A linked chat gets the task's context ahead of each turn, ticks plan steps, records decisions and writes the handoff. A chat on no task is linked to the last item it creates.
- **Search before you create.** `board_find` ranks titles, plan steps, decisions, docs, keywords and module Knowledge, and a new task first lists similar work.
- **Decisions.** Blocker, mandatory but skippable, optional or feature. Recommendations, a "How implemented" record, and decisions inherited from parent items.
- **Goal Mode.** Start a Goal on a feature and let one executor work through its modules in order, or hand groups to child threads in their own worktrees. Pause, resume or end it.
- **Coordinator.** Give a module or feature one thread to talk to, like a project manager. It brings you the decisions, has each task you agree to done in a thread of its own, merges the results and ships the whole once, after your yes. Its chat holds only what you need to know and decide; its side panel links every task, thread, decision and handoff.
- **Tack.** A board assistant that lives on the board. Ask it what stands, let it point at a task, and get notices when a chat needs you or finishes.
- **Done evidence and builds.** Marking a task done records the commit, files and latest check. Release slots say which build is where and which finished tasks it holds.
- **Themes.** Plotter and Clay Post looks with a paper background, plus the standard themes.
- **Everything T3 Code does.** Threads, worktrees, diffs, remote access and the rest of the upstream app.

Boards are stored on disk in `~/.claude-board`, so one board can span several workspaces.

## Install

Bearings has no published installer yet. Builds are made from source.

1. Clone this repository and install dependencies with `vp i` (see [first checkout](./docs/operations/00_development.md#first-checkout)).
2. Run `vp run dev` to try it, or build the desktop app as described in the [release runbook](./docs/operations/03_release.md).
3. Sign in to at least one agent, for example `claude auth login` or `codex login`. [Provider setup](./docs/user/install.md#providers) covers each agent.

Versions follow the upstream release they are based on, for example `0.1.13-board.8`.

## Branches

- `main` holds the promoted build.
- `beta` is where finished board work lands first.
- `upstream` is [pingdotgg/t3code](https://github.com/pingdotgg/t3code). Upstream changes are merged in from time to time.

## Documentation

- [Board handoff](./docs/board/HANDOFF.md): what is built, how releases and installs work, and what comes next.
- [Next features](./docs/board/NEXT-FEATURES.md): the design brief for the board.
- [Integration](./docs/board/INTEGRATION.md) and [progress](./docs/board/PROGRESS.md): how the board was built into the app.
- [User docs](./docs/user/README.md) and [all docs](./docs/README.md) for the features inherited from T3 Code.

## License

The source code is licensed under the [MIT License](./LICENSE).

## Trademarks

Bearings is an unofficial fork based on the T3 Code source code. The MIT license covers source code only. It grants no rights to the T3 Code name, wordmark, logos or icons, which belong to T3 Tools, Inc. See [TRADEMARK.md](./TRADEMARK.md).
