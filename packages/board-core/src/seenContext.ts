/**
 * What a thread has been told of the board, block by block, so a later turn gets only the blocks
 * that changed and never a change another thread or the person made while it was busy.
 *
 * @module board-core/seenContext
 */
import { clip } from "./text.ts";

/** Blocks of a context text by key, in order. */
export type ContextBlocks = ReadonlyMap<string, string>;

const HANDOFF = /^### (Living handoff$|Latest step note \()/;
const AFTER_HANDOFF = "More with board_read:";
const LABEL = /^(#{0,3} ?[A-Z][^:"(\n]{1,60}?)(?::| \()/;

/** A block's name while its text changes: its label, else its first words. */
const keyOf = (line: string): string =>
  LABEL.exec(line)?.[1]?.trim() ?? line.split(/\s+/).slice(0, 4).join(" ");

/** A line that goes on with the block above it: a list row, an indented or a "…and more" line. */
const goesOn = (line: string): boolean => line === "" || /^([-*…]|\s)/.test(line);

/** Splits a context at its own labelled lines; a handoff is one block, whatever its headings. */
export function contextBlocks(text: string): ContextBlocks {
  const lines = text.trim().split("\n");
  const blocks = new Map<string, string>();
  const add = (from: number, to: number) => {
    const name = keyOf(lines[from] ?? "");
    let key = name;
    for (let n = 2; blocks.has(key); n++) key = `${name} (${n})`;
    blocks.set(key, lines.slice(from, to).join("\n").trimEnd());
  };
  let start = 0;
  for (let at = 1; at <= lines.length; at++) {
    if (HANDOFF.test(lines[start] ?? "")) {
      const end = lines.findLastIndex((line) => line.startsWith(AFTER_HANDOFF));
      if (end > start) at = end;
    } else if (at < lines.length && goesOn(lines[at] ?? "")) continue;
    add(start, at);
    start = at;
  }
  return blocks;
}

/** Orientation an unlinked thread needs once: other threads' work reorders it all the time. */
const ONCE = new Set(["Recently active tasks on the board"]);

/** The blocks of `now` that `seen` does not hold as they are, and the names of those gone. */
export function contextDelta(seen: ContextBlocks, now: ContextBlocks): string {
  const changed = [...now].filter(
    ([key, text]) => seen.get(key) !== text && !(ONCE.has(key) && seen.has(key)),
  );
  const gone = [...seen.keys()].filter((key) => !now.has(key) && !ONCE.has(key));
  if (changed.length === 0 && gone.length === 0) return "";
  return [
    "## Claude Project Board: changed since you last read it (the rest stands)",
    ...changed.map(([, text]) => text),
    gone.length > 0 &&
      `No longer there: ${gone.map((key) => clip(key.replace(/^#+ /, ""), 60)).join("; ")}.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * `seen` after the thread itself took the board from `before` to `after`: it knows those changes,
 * except in a block that also holds one it has not been told of.
 */
export function seenAfterOwnChange(
  seen: ContextBlocks,
  before: ContextBlocks,
  after: ContextBlocks,
): ContextBlocks {
  const next = new Map(seen);
  for (const [key, text] of after)
    if (before.get(key) !== text && before.get(key) === seen.get(key)) next.set(key, text);
  for (const key of before.keys())
    if (!after.has(key) && before.get(key) === seen.get(key)) next.delete(key);
  return next;
}
