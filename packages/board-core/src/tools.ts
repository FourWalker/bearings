/* oxlint-disable t3code/no-em-dash-copy -- "## Phase A — name" is the plan.md format. */
/**
 * The board tools as JSON-schema definitions: names, descriptions and inputs, which T3 Code's MCP
 * toolkit turns into its tools.
 *
 * @module board-core/tools
 */

export const SCHEMA = {
  setup: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["create", "attach"],
        description: "create a new board, or attach this workspace to an existing one.",
      },
      name: {
        type: "string",
        description: "create: the board name the person chose. attach: the board name.",
      },
      boardId: { type: "string", description: "attach: the board id." },
      root: {
        type: "string",
        description:
          "The workspace root folder; defaults to the suggested root. Must contain this chat's folder.",
      },
      label: {
        type: "string",
        description: "Short label for this workspace copy (defaults to the root folder name).",
      },
    },
    required: ["action"],
  },
  create: {
    type: "object",
    properties: {
      title: { type: "string" },
      parentId: {
        type: "string",
        description:
          "Parent task id: a master task's child is a Level 2 module, a module's child a Level 3 task. Omit only with topLevel.",
      },
      topLevel: {
        type: "boolean",
        description: "Create a new Level 1 master task or feature, which has no parent.",
      },
      description: { type: "string", description: "One-line purpose." },
      plan: {
        type: "string",
        description: 'Optional plan stub ("## Phase A — name" / "- [ ] A1 name").',
      },
      fromStep: {
        type: "string",
        description: "Parent plan step id this subtask takes over (marks it in the parent plan).",
      },
      phase: {
        type: "string",
        description:
          "Parent in Phases flow: its phase (number or name). Omitted: your task's phase, else the current one.",
      },
      createAnyway: {
        type: "boolean",
        description: "Create it although the board listed similar existing work.",
      },
      kind: {
        type: "string",
        enum: ["feature", "backlog"],
        description:
          "Level 1 only: a feature, or a service backlog for one service's own bugs and gaps.",
      },
      bug: { type: "boolean", description: "This task fixes a bug found after the work was done." },
      fixes: {
        type: "string",
        description: 'With bug: the id of the finished task the bug is in (adds a "fixes" link).',
      },
      services: {
        type: "array",
        items: { type: "string" },
        description: "Service ids it touches (from the board's service list).",
      },
      mainService: {
        type: "string",
        description: "Level 1 only: the main service (for a backlog, the service it belongs to).",
      },
    },
    required: ["title"],
  },
  decision: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["add", "decide", "update", "drop", "skip", "reopen", "implemented"],
      },
      id: {
        type: "string",
        description: "Decision id (D-…) or R# for every action but add.",
      },
      type: {
        type: "string",
        enum: ["blocker", "mandatory", "optional", "feature"],
        description:
          "blocker: work stops until the person decides. mandatory (default): settle or skip before done. optional: holds nothing. feature: product direction, Level 1.",
      },
      title: { type: "string", description: "add: the question to decide." },
      description: {
        type: "string",
        description: "Context: what is being decided and why it matters.",
      },
      level: {
        type: "number",
        enum: [1, 2, 3],
        description:
          "add: the level it belongs to (1 master task, 2 module, 3 task) — the narrowest task it affects. Filed on that ancestor of the linked task and mapped back to it.",
      },
      options: {
        type: "string",
        description: "Options considered and any recommendation (marked as a recommendation).",
      },
      refs: {
        type: "array",
        items: { type: "string" },
        description: "Handoff/doc paths or URLs that hold the detail.",
      },
      verdict: {
        type: "string",
        description: "decide/drop: what the person/team decided (or why dropped).",
      },
      recommendation: {
        type: "boolean",
        description: "add: this is a recommendation for the register (gets an R#).",
      },
      area: { type: "string", description: "Recommendation: the area it concerns." },
      lldCheck: { type: "string", description: "Recommendation: what the LLD/spec says about it." },
      register: {
        type: "string",
        description: "Recommendation: the topic of an existing register it is also written to.",
      },
      r: {
        type: "string",
        description: "Recommendation: the R# used in that existing register, so both match.",
      },
      problem: { type: "string" },
      approach: { type: "string" },
      api: { type: "string", description: "New API: method, path, purpose, responses." },
      code: { type: "string", description: "Repo, branch, commit, classes." },
      tests: { type: "string" },
      taskId: { type: "string", description: "Defaults to the linked task." },
    },
    required: ["action"],
  },
  masterPlan: {
    type: "object",
    properties: {
      taskId: {
        type: "string",
        description: "Any task in the tree; the master plan belongs to its Level 1 master task.",
      },
      markdown: {
        type: "string",
        description:
          "The WHOLE master implementation plan (replaces the previous one): goal, scope, architecture, modules and their tasks, sequencing, risks.",
      },
    },
    required: ["markdown"],
  },
  doc: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["add", "remove", "move"],
        description: "move: a Knowledge entry up to its item's parent, after the person agrees.",
      },
      kind: {
        type: "string",
        enum: [
          "Tech spec",
          "HLD",
          "LLD",
          "API spec",
          "Design",
          "Runbook",
          "Reference",
          "Knowledge",
          "Other",
        ],
        description:
          "Knowledge: a reusable fact (where a kit, account or cert lives, what is already live), saved after the person agrees; threads under the item start with it.",
      },
      title: { type: "string" },
      ref: {
        type: "string",
        description:
          "Absolute file path or URL. Knowledge: where it lives; leave it out for a fact with no file.",
      },
      note: {
        type: "string",
        description: "One line: what it covers / when to read it. Knowledge: the fact, no secrets.",
      },
      level: {
        type: "number",
        enum: [1, 2, 3],
        description: "The level it covers (defaults to the linked task's level).",
      },
      id: {
        type: "string",
        description:
          "remove, move: the doc id. Knowledge add: the entry to rewrite in place; what you leave out is kept.",
      },
      replace: {
        type: "string",
        description:
          "move into a full parent: the parent's entry it takes the place of; pass note with both facts to merge them.",
      },
      taskId: { type: "string", description: "Defaults to the linked task." },
    },
    required: ["action"],
  },
  linkTask: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["add", "remove"] },
      to: { type: "string", description: "The other task's id." },
      type: {
        type: "string",
        enum: [
          "blocked_by",
          "blocks",
          "found_during",
          "led_to",
          "related",
          "fixes",
          "superseded_by",
        ],
        description:
          "From this task's side: it is blocked_by / blocks / was found_during / led_to / is related to / was superseded_by (replaced by) the other.",
      },
      note: { type: "string" },
      taskId: { type: "string", description: "Defaults to the linked task." },
    },
    required: ["to", "type"],
  },
  move: {
    type: "object",
    properties: {
      taskId: { type: "string" },
      parentId: {
        type: "string",
        description: "New parent id; omit or empty to make it a master task.",
      },
    },
  },
  goal: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [
          "start",
          "resume",
          "status",
          "task",
          "done",
          "step",
          "decide",
          "include",
          "delegate",
          "finish",
          "pause",
          "work",
          "report",
        ],
        description:
          "start: begin a Goal over `scope` with this thread as its executor. resume: take over a paused Goal (`goalId`) and see what changed meanwhile. status: read a Goal. task: start working on one of its tasks (`taskId`). done: finish the task in hand (`note`; `open` lists plan steps to leave unticked). step: tick one plan `step` of the task in hand, or of `taskId` when it is another Goal task or a parent of one (`done: false` unticks). decide: record a decision or an open question. include: add tasks. delegate: hand a `group` to a child thread. finish: close a Goal whose tasks are all done. pause: stop with a `reason`. work / report: for a child thread given a group.",
      },
      goalId: { type: "string" },
      group: {
        type: "string",
        description:
          "delegate: the group to hand to a child thread; it answers with the brief for delegate_task. work: the group a child thread was given.",
      },
      title: { type: "string", description: "start: the Goal's name. decide: the question." },
      scope: {
        type: "array",
        items: { type: "string" },
        description: "start: task, module or feature ids; their open tasks become the Goal's work.",
      },
      mode: {
        type: "string",
        enum: ["auto", "ask"],
        description:
          "start: auto settles decisions with your recommendation and records them; ask (default) queues them for the person.",
      },
      taskId: { type: "string" },
      taskIds: { type: "array", items: { type: "string" } },
      type: {
        type: "string",
        enum: ["blocker", "optional"],
        description: "decide: blocker when `taskIds` can't go on without the person.",
      },
      note: {
        type: "string",
        description:
          "done: one line on what was done. report: a child thread's one report to the executor.",
      },
      settled: {
        type: "string",
        description: "decide: how it was settled. Omit to leave it as an open question.",
      },
      step: { type: "string", description: "step: the plan step id, e.g. A2." },
      done: { type: "boolean", description: "step: false unticks the step." },
      open: {
        type: "array",
        items: { type: "string" },
        description: "done: plan step ids that are not finished and stay unticked.",
      },
      reason: { type: "string" },
    },
    required: ["action"],
  },
  coordinate: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["start", "status", "ship", "stop"],
        description:
          "start: make this thread the item's one coordinator. status: where each task stands now. ship: check that everything is in and holds, then, after the person's yes, how to ship it. stop: give the role up.",
      },
      taskId: {
        type: "string",
        description:
          "start: the feature or module (a task's id means its parent). Defaults to the linked task.",
      },
      leaveOut: {
        type: "array",
        items: { type: "string" },
        description: "ship: ids of unfinished tasks the person agreed to ship without.",
      },
    },
    required: ["action"],
  },
  find: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "What you are looking for, in plain words or as a file path. Matches titles, plan step names, decisions, docs, purposes and the files tasks touched.",
      },
      level: {
        type: "number",
        enum: [1, 2, 3],
        description:
          "Only this level (1 feature, 2 module, 3 task). Without it, several matches under one parent come back as the parent.",
      },
      alias: {
        type: "string",
        description:
          "With taskId: save this word as another name for that item, after the person confirmed it.",
      },
      keyword: {
        type: "string",
        description:
          'With taskId: save a word for what that item holds that its name lacks (e.g. "mtls"), after the person confirmed it.',
      },
      taskId: { type: "string", description: "The item an alias or keyword is for." },
      service: { type: "string", description: "Only tasks tagged with this service id." },
      includeDone: { type: "boolean" },
    },
  },
  slot: {
    type: "object",
    properties: {
      slot: { type: "string", description: 'The slot\'s name, e.g. "frozen" or "next".' },
      version: { type: "string", description: 'The build\'s version; "" empties the slot.' },
      ref: {
        type: "string",
        description: "The commit the build was made from. Defaults to HEAD of this checkout.",
      },
      note: { type: "string" },
    },
    required: ["slot", "version"],
  },
  release: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["soft", "reclaim", "free"],
        description:
          "soft: ready for another workspace to pick up (must be pushed, clean, checkpointed); reclaim: undo a soft release; free: drop ownership.",
      },
      taskId: {
        type: "string",
        description: "Defaults to the linked task (its module or master task is released).",
      },
    },
    required: ["action"],
  },
  promote: {
    type: "object",
    properties: { taskId: { type: "string", description: "Defaults to the linked task." } },
  },
  checkpoint: {
    type: "object",
    properties: {
      taskId: { type: "string", description: "Defaults to the linked task." },
      markdown: {
        type: "string",
        description:
          "The WHOLE living handoff (it replaces the previous one). Objective, Workspace, Repository, Branch / HEAD, Working changes, Verified results, Not verified, Decisions and constraints, Next step, Relevant references, Resume. No secrets.",
      },
      lastAction: { type: "string", description: "Optional one-line summary for the board note." },
    },
    required: ["markdown"],
  },
  link: {
    type: "object",
    properties: {
      taskId: {
        type: "string",
        description: "Id (or exact title) of an existing task to link to.",
      },
      newTaskTitle: {
        type: "string",
        description: "Create a new task with this title and link to it.",
      },
      description: { type: "string", description: "What the task is for (new tasks)." },
      decline: { type: "boolean", description: "The person said not to link this chat." },
      override: {
        type: "string",
        enum: ["once", "takeover"],
        description:
          "Only after the person agreed, when the module is owned by another workspace: work here once, or move ownership here.",
      },
      personSaid: {
        type: "string",
        description: "With override: the person's own words approving it (required).",
      },
    },
  },
  update: {
    type: "object",
    properties: {
      taskId: { type: "string", description: "Defaults to the linked task." },
      lastAction: { type: "string", description: "One plain line: what was just done." },
      description: { type: "string" },
      title: { type: "string" },
      status: { type: "string", enum: ["active", "paused", "done"] },
      add: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["decision", "todo", "mandatory"] },
            text: { type: "string" },
          },
          required: ["kind", "text"],
        },
      },
      resolve: {
        type: "array",
        items: { type: "string" },
        description: "Item ids now settled/done.",
      },
      services: {
        type: "array",
        items: { type: "string" },
        description: "Replace the task's service tags.",
      },
      mainService: { type: "string" },
      kind: { type: "string", enum: ["feature", "backlog"] },
      foundIn: {
        type: "string",
        description: 'A bug task: the build version the bug was found in; "" clears it.',
      },
      mergeRequest: {
        type: "string",
        description: 'Link of the merge request opened for this module\'s work; "" clears it.',
      },
      branch: {
        type: "object",
        description:
          "Link a repository branch to the task by hand (remove: true unlinks); checkpoints record the branches a thread works on.",
        properties: {
          repo: { type: "string" },
          branch: { type: "string" },
          remove: { type: "boolean" },
        },
        required: ["repo", "branch"],
      },
      proposePhase: {
        type: "object",
        description:
          "Suggest a new phase to the feature or module in Phases flow above the task; the person adds or dismisses it.",
        properties: { name: { type: "string" }, why: { type: "string" } },
        required: ["name", "why"],
      },
      review: {
        type: "object",
        description:
          "Alone, on a done task: whether its work holds, after reading its handoff and the diff of its files.",
        properties: { ok: { type: "boolean" }, note: { type: "string" } },
        required: ["ok", "note"],
      },
    },
  },
  phases: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [
          "list",
          "flow",
          "add",
          "update",
          "move",
          "remove",
          "close",
          "reopen",
          "accept",
          "dismiss",
          "assign",
        ],
        description:
          "list; flow (set flow); add/update/move/remove/close/reopen a phase; accept/dismiss a proposed phase; assign: put item taskId in its parent's phase.",
      },
      taskId: {
        type: "string",
        description:
          "The feature or module (a task's id means its parent); for assign, the item moved. Defaults to the linked task.",
      },
      flow: { type: "string", enum: ["standard", "phases"] },
      phase: {
        type: "string",
        description: 'Phase id, number or name. assign: "" takes the item out of every phase.',
      },
      name: { type: "string" },
      goal: { type: "string" },
      doneWhen: { type: "string" },
      to: { type: "number", description: "move: the new position, from 1." },
      proposalId: { type: "string" },
    },
    required: ["action"],
  },
  plan: {
    type: "object",
    properties: {
      taskId: { type: "string" },
      markdown: {
        type: "string",
        description:
          'The WHOLE plan. "## Phase A — name" headings, "- [ ] A1 name" steps, "- [x]" when done.',
      },
    },
    required: ["markdown"],
  },
  handoff: {
    type: "object",
    properties: {
      taskId: { type: "string" },
      step: { type: "string", description: "Plan step id, e.g. A1." },
      markdown: {
        type: "string",
        description: "What was done, files touched, decisions, what is left, how to test.",
      },
      lastAction: { type: "string", description: "Optional one-line summary for the board note." },
      markStepDone: { type: "boolean", description: "Tick the step in plan.md (default true)." },
      handoff: {
        type: "string",
        description:
          "The WHOLE rewritten living handoff, saved in the same call (same shape as board_checkpoint). Pass it whenever a step finishes, so the handoff and the checklist never disagree.",
      },
    },
    required: ["step", "markdown"],
  },
  read: {
    type: "object",
    properties: {
      taskId: { type: "string" },
      step: { type: "string", description: "Also return this step's handoff." },
    },
  },
};

export interface BoardToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export const BOARD_TOOLS: ReadonlyArray<BoardToolDefinition> = [
  {
    name: "board_setup",
    description:
      "Create a board for this chat's workspace, or add this workspace to an existing board. Only after the person answered which.",
    inputSchema: SCHEMA.setup,
  },
  {
    name: "board_link",
    description:
      "Take a board task when the person asks this chat to work on it. Links this chat and activates its board workflow. For planning or creating items without taking them, use board_create_task. Returns the task's plan and latest handoff.",
    inputSchema: SCHEMA.link,
  },
  {
    name: "board_update",
    description:
      "Update the linked board task: last action line, description, title, status, and add/resolve decisions, todos and must-dos.",
    inputSchema: SCHEMA.update,
  },
  {
    name: "board_plan",
    description: "Save the whole plan (markdown) for the board task.",
    inputSchema: SCHEMA.plan,
  },
  {
    name: "board_handoff",
    description:
      "Finish a plan step in one call: write its step note, tick it in the plan, and (with handoff) rewrite the living handoff.",
    inputSchema: SCHEMA.handoff,
  },
  {
    name: "board_create_task",
    description:
      "Create a board item without linking this chat or activating Board Mode: a Level 1 feature/master task, a Level 2 module under it, or a Level 3 task under a module. Set bug for a bug task. Use parentId to assign items to their feature or module.",
    inputSchema: SCHEMA.create,
  },
  {
    name: "board_decision",
    description:
      "Record or settle a decision on the board, filed at the level it affects (1 master task, 2 module, 3 task) and mapped to the task where it came up.",
    inputSchema: SCHEMA.decision,
  },
  {
    name: "board_master_plan",
    description:
      "Write or replace the master implementation plan of the linked task's master task (what its modules and tasks are broken down from).",
    inputSchema: SCHEMA.masterPlan,
  },
  {
    name: "board_doc",
    description:
      "Map a document (tech spec, HLD, LLD, API spec, design, runbook, reference) to a board task by path or URL, remove one, or move a Knowledge entry up to its parent.",
    inputSchema: SCHEMA.doc,
  },
  {
    name: "board_release",
    description:
      "Soft-release, reclaim or drop this workspace's ownership of the linked task's module or master task.",
    inputSchema: SCHEMA.release,
  },
  {
    name: "board_slot",
    description:
      "Record which build is in a slot (a named place a build lives, e.g. the person's install). Call it right after you built or installed that build at the person's ask, never to plan one. Finished tasks whose commits the build holds are marked as landed in it.",
    inputSchema: SCHEMA.slot,
  },
  {
    name: "board_link_task",
    description:
      "Link this task to another (blocked_by, blocks, found_during, led_to, related), e.g. when out-of-scope work is split off.",
    inputSchema: SCHEMA.linkTask,
  },
  {
    name: "board_move",
    description:
      "Move a task (with its subtasks) under another parent, e.g. from a feature into a service backlog.",
    inputSchema: SCHEMA.move,
  },
  {
    name: "board_phases",
    description:
      "Phases of a feature or module: list them, switch it to Phases or Standard flow, add, edit, reorder or remove phases, act on proposed phases, or put a task in a phase. Closing or removing a phase, and accepting or dismissing a proposed one, needs the person's yes.",
    inputSchema: SCHEMA.phases,
  },
  {
    name: "board_find",
    description:
      "Find existing work on the board by words and/or service: tasks, and plan steps not yet split into tasks. Best matches first; finished tasks come back as reference.",
    inputSchema: SCHEMA.find,
  },
  {
    name: "board_goal",
    description:
      "Run a Goal: finish several tasks, a module or a feature in this one thread without the per-task ceremony. Start it only when the person asks for a Goal or for several tasks to be done in a row.",
    inputSchema: SCHEMA.goal,
  },
  {
    name: "board_coordinate",
    description:
      "Coordinate a feature or module for the person, like its project manager: see where every task and decision stands, have each open task done in a thread of its own, bring the finished work onto one branch, and ship it all at once. Start it only when the person asks this thread to coordinate, manage, integrate or reconcile one.",
    inputSchema: SCHEMA.coordinate,
  },
  {
    name: "board_promote",
    description:
      "Promote a task one level up (task → module → master task) when it is bigger than expected; its subtree moves with it.",
    inputSchema: SCHEMA.promote,
  },
  {
    name: "board_checkpoint",
    description: "Rewrite the task's living handoff in place (the file new chats resume from).",
    inputSchema: SCHEMA.checkpoint,
  },
  {
    name: "board_read",
    description:
      "Read a board task: purpose, open items, plan, latest handoff, or a given step's handoff.",
    inputSchema: SCHEMA.read,
  },
];

export const BOARD_TOOL_NAMES: ReadonlyArray<string> = BOARD_TOOLS.map((t) => t.name);
