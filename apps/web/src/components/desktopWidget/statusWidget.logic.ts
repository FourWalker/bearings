import { hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";
import type {
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import type { BoardTask, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { proposedPlanTitle } from "@t3tools/shared/proposedPlanText";

import type { BoardIndex } from "../board/board.logic";
import { ancestorsOf } from "../board/board.logic";
import { type PinView, type PinWhy, pinNeedsYou } from "../board/boardPin.logic";
import { isLatestRunSettled } from "../../session-logic";
import type { SidebarThreadSummary } from "../../types";

/**
 * Project Board fork: what the status widget shows. The main window builds it from what it already
 * holds and publishes it whole; the widget renders it and sends actions back.
 */
export type WidgetChatStatus =
  | "approval"
  | "input"
  | "request"
  | "plan"
  | "working"
  | "connecting"
  | "waiting"
  | "failed"
  | "limited";
export type WidgetGroup = "needs" | "work" | "blocked";

export const groupOf = (status: WidgetChatStatus): WidgetGroup =>
  status === "approval" || status === "input" || status === "request" || status === "plan"
    ? "needs"
    : status === "failed" || status === "limited"
      ? "blocked"
      : "work";

export type WidgetStatusInput = Pick<
  SidebarThreadSummary,
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "hasActionableProposedPlan"
  | "interactionMode"
  | "latestRun"
  | "runtime"
> &
  Partial<
    Pick<
      SidebarThreadSummary,
      | "pendingSubagentRequest"
      | "pendingGuestMessageCount"
      | "blockedOnThreadWait"
      | "pendingBackgroundTasks"
      | "lastVisitedAt"
    >
  >;

/** What the sidebar's status pill says about a chat, cut to the widget's groups; null: not shown. */
export function widgetStatusOf(thread: WidgetStatusInput): WidgetChatStatus | null {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") return "approval";
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") return "input";
  if ((thread.pendingGuestMessageCount ?? 0) > 0) return "request";
  const runtime = thread.runtime?.status;
  if (runtime === "running" && thread.blockedOnThreadWait === true) return "waiting";
  if (runtime === "running" || runtime === "waiting") return "working";
  if (runtime === "preparing" || runtime === "starting" || runtime === "queued") {
    return "connecting";
  }
  if (runtime === "failed" && thread.runtime?.lastErrorClass === "usage_limit") return "limited";
  if (hasUnseenRunFailure(thread)) return "failed";
  if (backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? [])) return "waiting";
  if (
    thread.interactionMode === "plan" &&
    thread.hasActionableProposedPlan &&
    isLatestRunSettled(thread.latestRun, thread.runtime)
  ) {
    return "plan";
  }
  return null;
}

export interface WidgetChat {
  /** `environmentId:threadId`, unique across environments. */
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly project: string;
  /** Shown only when more than one environment is connected. */
  readonly environment: string | null;
  readonly status: WidgetChatStatus;
  /** One line from the summary itself: provider, error, retry time, guest count or wait reason. */
  readonly detail: string;
  /** When the current state began, ISO; the widget shows how long ago. */
  readonly since: string | null;
  /** The pinned item this chat works on: it shows in that card, not in the lists. */
  readonly pinKey: string | null;
}

export interface WidgetQuestion {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly multiSelect: boolean;
  readonly allowCustomAnswer: boolean;
  readonly options: ReadonlyArray<{
    readonly value: string;
    readonly label: string;
    readonly description: string | null;
  }>;
}

export type WidgetRequest =
  | {
      readonly kind: "approval";
      readonly requestId: string;
      readonly requestKind: string;
      readonly detail: string;
      readonly canAnswer: boolean;
    }
  | {
      readonly kind: "input";
      readonly requestId: string;
      readonly questions: ReadonlyArray<WidgetQuestion>;
      readonly dismissible: boolean;
      readonly canAnswer: boolean;
    }
  | {
      readonly kind: "plan";
      readonly title: string | null;
      /** The plan's first steps or sentences, as plain text. */
      readonly lines: ReadonlyArray<string>;
    }
  | { readonly kind: "guest"; readonly count: number };

export interface WidgetPin {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly boardId: string;
  readonly board: string;
  readonly environment: string | null;
  readonly taskId: string;
  readonly path: string;
  readonly title: string;
  readonly why: PinWhy;
  readonly step:
    | { readonly kind: "step"; readonly id: string; readonly text: string }
    | { readonly kind: "task"; readonly title: string }
    | { readonly kind: "done" }
    | { readonly kind: "empty" };
  readonly progress: PinView["progress"];
  readonly line: string;
  readonly others: number;
  /** The chat the card is about, as a WidgetChat key. */
  readonly chatKey: string | null;
  readonly blockerTaskId: string | null;
}

export type StatusWidgetCatch = "off" | "theme" | "tack";

export interface StatusWidgetState {
  readonly chats: ReadonlyArray<WidgetChat>;
  readonly pins: ReadonlyArray<WidgetPin>;
  readonly requests: Readonly<Record<string, WidgetRequest>>;
  readonly catchMode: StatusWidgetCatch;
  readonly hideWhenQuiet: boolean;
  /** The main window's language: the widget has no settings of its own. */
  readonly language: string;
  readonly theme: WidgetTheme;
}

/** The main window's root classes, data attributes and theme variables, copied onto the widget. */
export interface WidgetTheme {
  readonly className: string;
  readonly style: string;
  readonly data: Readonly<Record<string, string>>;
}

export function readWidgetTheme(root: HTMLElement): WidgetTheme {
  return {
    className: root.className,
    style: root.style.cssText,
    data: { ...root.dataset } as Record<string, string>,
  };
}

export function applyWidgetTheme(root: HTMLElement, theme: WidgetTheme) {
  root.className = theme.className;
  root.style.cssText = theme.style;
  for (const key of Object.keys(root.dataset)) {
    if (!(key in theme.data)) delete root.dataset[key];
  }
  Object.assign(root.dataset, theme.data);
}

/** Re-reads the theme whenever the main window's root element changes. */
export function subscribeRootTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true });
  return () => observer.disconnect();
}

export const readRootThemeKey = () => JSON.stringify(readWidgetTheme(document.documentElement));

/** What the widget sends back; the main window checks and runs it. */
export type StatusWidgetAction =
  | { readonly type: "open-chat"; readonly key: string }
  | { readonly type: "open-pin"; readonly key: string; readonly tab?: "decisions" | "threads" }
  | { readonly type: "open-app" }
  | { readonly type: "stop"; readonly key: string }
  | {
      readonly type: "approve";
      readonly key: string;
      readonly requestId: string;
      readonly decision: "accept" | "acceptForSession" | "decline" | "cancel";
    }
  | {
      readonly type: "answer";
      readonly key: string;
      readonly requestId: string;
      readonly answers: Readonly<
        Record<string, { readonly selected: ReadonlyArray<string>; readonly text: string }>
      >;
    }
  | { readonly type: "dismiss"; readonly key: string; readonly requestId: string }
  | { readonly type: "reply"; readonly key: string; readonly text: string }
  | { readonly type: "set-hide-when-quiet"; readonly value: boolean }
  | { readonly type: "set-catch"; readonly value: StatusWidgetCatch }
  | { readonly type: "close" };

export const chatKeyOf = (environmentId: string, threadId: string) =>
  `${environmentId}:${threadId}`;
export const pinKeyOf = (environmentId: string, boardId: string) => `${environmentId}:${boardId}`;

export function widgetRequestOf(
  status: WidgetChatStatus,
  thread: SidebarThreadSummary,
  pending: {
    readonly approvals: ReadonlyArray<ThreadPendingApproval>;
    readonly userInputs: ReadonlyArray<ThreadPendingUserInput>;
    /** The latest proposed plan's markdown, read with the requests. */
    readonly planMarkdown?: string | null;
  } | null,
): WidgetRequest | null {
  if (status === "plan") {
    return { kind: "plan", ...planPreviewOf(pending?.planMarkdown ?? "") };
  }
  if (status === "request") return { kind: "guest", count: thread.pendingGuestMessageCount ?? 1 };
  if (pending === null) return null;
  if (status === "approval") {
    const approval = pending.approvals[0];
    if (approval === undefined) return null;
    return {
      kind: "approval",
      requestId: approval.requestId,
      requestKind: approval.requestKind,
      detail: approval.detail ?? approval.reason ?? "",
      canAnswer: approval.responseCapability === "live",
    };
  }
  if (status === "input") {
    const input = pending.userInputs[0];
    if (input === undefined) return null;
    return {
      kind: "input",
      requestId: input.requestId,
      dismissible: input.dismissible,
      canAnswer: input.responseCapability === "live",
      questions: input.questions.map((question) => ({
        id: question.id,
        header: question.header ?? "",
        question: question.question,
        multiSelect: question.multiSelect,
        allowCustomAnswer: question.allowCustomAnswer !== false,
        options: question.options.map((option) => ({
          value: option.value ?? option.label,
          label: option.label,
          description: option.description ?? null,
        })),
      })),
    };
  }
  return null;
}

/** A pinned item as the widget's card shows it, from the same view the Pin bar uses. */
export function widgetPinOf(input: {
  readonly environmentId: EnvironmentId;
  readonly boardId: string;
  readonly board: string;
  readonly environment: string | null;
  readonly index: BoardIndex;
  readonly task: BoardTask;
  readonly view: PinView;
}): WidgetPin {
  const { view, task } = input;
  const slot = view.slot;
  const line =
    view.why === "blocked" && view.blocker !== null
      ? view.blocker.title
      : (task.lastAction?.text ?? view.chat?.title ?? "");
  return {
    key: pinKeyOf(input.environmentId, input.boardId),
    environmentId: input.environmentId,
    boardId: input.boardId,
    board: input.board,
    environment: input.environment,
    taskId: task.id,
    path: ancestorsOf(input.index, task)
      .map((parent) => parent.title)
      .join(" › "),
    title: task.title,
    why: view.why,
    step:
      slot.kind === "step"
        ? { kind: "step", id: slot.id, text: slot.text }
        : slot.kind === "task"
          ? { kind: "task", title: slot.task.title }
          : slot,
    progress: view.progress,
    line,
    others: view.others,
    chatKey:
      view.chat?.threadId == null ? null : chatKeyOf(input.environmentId, view.chat.threadId),
    blockerTaskId: view.blocker?.id ?? null,
  };
}

export const pinIsNeedy = (pin: WidgetPin) => pinNeedsYou(pin.why);

/** A plan's title and its first few steps or sentences, for the Plan Ready card. */
export function planPreviewOf(
  markdown: string,
  max = 3,
): { readonly title: string | null; readonly lines: ReadonlyArray<string> } {
  const title = proposedPlanTitle(markdown);
  const lines: string[] = [];
  let fenced = false;
  for (const raw of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || /^\s*#/.test(raw) || raw.trim() === "") continue;
    const text = raw
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
      .replace(/\*\*|__|`/g, "")
      .trim();
    if (text === "") continue;
    lines.push(text.length > 120 ? `${text.slice(0, 119)}…` : text);
    if (lines.length >= max) break;
  }
  return { title, lines };
}

/** Changes when something new needs the person: the widget flashes again for a new key. */
export function needsYouKey(state: Pick<StatusWidgetState, "chats" | "pins">): string {
  return [
    ...state.chats
      .filter((chat) => groupOf(chat.status) === "needs")
      .map((chat) => `${chat.key}:${chat.status}`),
    ...state.pins.filter(pinIsNeedy).map((pin) => `${pin.key}:${pin.taskId}:${pin.why}`),
  ]
    .toSorted()
    .join("|");
}
