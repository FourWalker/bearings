import type { BoardAssistantBubble } from "../board/board.logic";
import type { TackMood } from "../board/tackAvatar.logic";
import type { WidgetRequest, WidgetTheme } from "./statusWidget.logic";

/**
 * Project Board fork: what the Tack widget shows. The main window runs Tack's chat for the context
 * the widget is in and publishes it whole; the widget renders it and sends actions back.
 */
export interface TackWidgetContext {
  /** `none` for No board, else `environmentId:boardId`. */
  readonly key: string;
  readonly name: string;
  /** Shown only when more than one environment is connected. */
  readonly environment: string | null;
}

export interface TackWidgetState {
  readonly language: string;
  readonly theme: WidgetTheme;
  readonly contexts: ReadonlyArray<TackWidgetContext>;
  /** No board and the boards used last, for the chips. */
  readonly chips: ReadonlyArray<string>;
  readonly current: string;
  /** The context can take a message. */
  readonly canAsk: boolean;
  /** Why it cannot: no No project folder, a board without a T3 project, or no permission. */
  readonly unavailable: "no-folder" | "no-project" | "no-permission" | null;
  readonly bubbles: ReadonlyArray<BoardAssistantBubble>;
  readonly busy: boolean;
  readonly waiting: boolean;
  readonly mood: TackMood;
  readonly approval: Extract<WidgetRequest, { readonly kind: "approval" }> | null;
  readonly hasThread: boolean;
}

export type TackWidgetAction =
  | { readonly type: "send"; readonly text: string }
  | { readonly type: "switch"; readonly key: string }
  | { readonly type: "reset" }
  | { readonly type: "open-thread" }
  | {
      readonly type: "approve";
      readonly requestId: string;
      readonly decision: "accept" | "decline";
    }
  | { readonly type: "close" };

export const NO_BOARD = "none";
export const boardContextKey = (environmentId: string, boardId: string) =>
  `${environmentId}:${boardId}`;

/** The chips: No board first, then the boards used last that still exist. */
export function chipKeys(
  recent: ReadonlyArray<string>,
  contexts: ReadonlyArray<TackWidgetContext>,
  max = 3,
): ReadonlyArray<string> {
  const known = new Set(contexts.map((context) => context.key));
  return [NO_BOARD, ...recent.filter((key) => key !== NO_BOARD && known.has(key)).slice(0, max)];
}

/** A context moved to the front of the recent list when it is picked. */
export function withRecent(recent: ReadonlyArray<string>, key: string, max = 6) {
  if (key === NO_BOARD) return recent;
  return [key, ...recent.filter((entry) => entry !== key)].slice(0, max);
}

/** `id` is the block's place in the reply, stable while the reply streams in. */
export type MarkdownBlock = { readonly id: string } & (
  | { readonly kind: "p"; readonly text: string }
  | {
      readonly kind: "ul" | "ol";
      readonly items: ReadonlyArray<{ readonly id: string; readonly text: string }>;
    }
  | { readonly kind: "code"; readonly text: string }
);

/**
 * Tack's replies in the widget, read as a few markdown blocks: paragraphs, lists and fenced code.
 * The widget has no connection, so the chat's full markdown renderer cannot run there.
 */
export function markdownBlocks(text: string): ReadonlyArray<MarkdownBlock> {
  const blocks: MarkdownBlock[] = [];
  const id = () => `b${blocks.length}`;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ id: id(), kind: "p", text: paragraph.join(" ") });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim().startsWith("```")) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trim().startsWith("```"); i++) code.push(lines[i]!);
      blocks.push({ id: id(), kind: "code", text: code.join("\n") });
      continue;
    }
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const item = bullet ?? numbered;
    if (item !== null) {
      flush();
      const kind = bullet !== null ? "ul" : "ol";
      const last = blocks.at(-1);
      if (last !== undefined && last.kind === kind) {
        const entry = { id: `${last.id}.${last.items.length}`, text: item[1]! };
        blocks[blocks.length - 1] = { id: last.id, kind, items: [...last.items, entry] };
      } else {
        const blockId = id();
        blocks.push({ id: blockId, kind, items: [{ id: `${blockId}.0`, text: item[1]! }] });
      }
      continue;
    }
    if (line.trim() === "") flush();
    else paragraph.push(line.trim().replace(/^#+\s*/, ""));
  }
  flush();
  return blocks;
}

export type InlinePart = {
  /** Where the part starts in the line. */
  readonly at: number;
  readonly kind: "text" | "bold" | "code";
  readonly text: string;
};

/** `**bold**` and `` `code` `` inside a line; everything else stays text. */
export function inlineParts(text: string): ReadonlyArray<InlinePart> {
  const parts: InlinePart[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) parts.push({ at: last, kind: "text", text: text.slice(last, at) });
    const token = match[0];
    parts.push(
      token.startsWith("**")
        ? { at, kind: "bold", text: token.slice(2, -2) }
        : { at, kind: "code", text: token.slice(1, -1) },
    );
    last = at + token.length;
  }
  if (last < text.length) parts.push({ at: last, kind: "text", text: text.slice(last) });
  return parts;
}
