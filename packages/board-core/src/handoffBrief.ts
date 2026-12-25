/**
 * A living handoff cut to a budget by what the next thread needs, not from the end: threads write
 * the next step and the references last, so a plain cut loses exactly what they resume from.
 *
 * @module board-core/handoffBrief
 */
import { clip } from "./text.ts";

interface Section {
  readonly title: string;
  readonly text: string;
}

/** What a section is worth to a thread that resumes, first the most. Unknown titles go last but one. */
const WORTH: ReadonlyArray<RegExp> = [
  /\bnext\b|\bremaining\b|\bwhat'?s left\b|\bto ?do\b/i,
  /\bnot (yet )?(verified|tested|run|checked)\b|\bunverified\b|\bopen\b|\bblock(ed|ers?)\b|\bwaiting\b/i,
  /\bworking changes\b|\buncommitted\b|\bbranch(es)?\b|\bhead\b/i,
  /\bdecisions?\b|\bconstraints?\b|\btraps?\b/i,
  /\bobjectives?\b|\bgoal\b/i,
  /\breferences?\b|\bcommands?\b/i,
  /\brepositor(y|ies)\b|\brepos?\b|\bworkspace\b/i,
  /\bverified\b|\bresults?\b/i,
];
const RESUME = /^resume\b/i;

/** The document's own title, or the line that says how to resume: the thread has both already. */
const isFrame = (section: Section): boolean =>
  RESUME.test(section.title) ||
  (section.title !== "" && !section.text.includes("\n") && HASH.test(section.text));

const worth = (section: Section): number => {
  if (isFrame(section)) return WORTH.length + 1;
  const at = WORTH.findIndex((words) => words.test(section.title));
  return at < 0 ? WORTH.length : at;
};

const HASH = /^#{1,6}\s+(.+?)\s*#*$/;
const BOLD = /^\*\*([^*]{2,60}?)[.:]?\*\*/;
const LABEL =
  /^((?:objective|workspace|repositor(?:y|ies)|branch|working changes|verified|not verified|decisions|next step|relevant references|resume)\b[^:\n]{0,40}):/i;

/** The handoff's sections by its own headings: `## Title` when it has any, else `**Title.**` or `Title:`. */
function sectionsOf(markdown: string): Section[] {
  const lines = markdown.split("\n");
  let fenced = false;
  const outside = lines.map((line) => {
    const fence = /^\s*(```|~~~)/.test(line);
    if (fence) fenced = !fenced;
    return !fence && !fenced;
  });
  const hashes = lines.filter((line, i) => outside[i] && HASH.test(line)).length > 1;
  const sections: { title: string; lines: string[] }[] = [];
  for (const [i, line] of lines.entries()) {
    const title = !outside[i]
      ? undefined
      : hashes
        ? (HASH.exec(line)?.[1] ?? (RESUME.test(line.replace(/\*/g, "")) ? "Resume" : undefined))
        : (BOLD.exec(line)?.[1] ?? LABEL.exec(line)?.[1] ?? HASH.exec(line)?.[1]);
    const last = sections.at(-1);
    if (title !== undefined || last === undefined)
      sections.push({ title: title ?? "", lines: [line] });
    else last.lines.push(line);
  }
  return sections
    .map((section) => ({ title: section.title.trim(), text: section.lines.join("\n").trim() }))
    .filter((section) => section.text.length > 0);
}

/** As many whole lines of `text` as fit, then an ellipsis. */
function cutLines(text: string, budget: number): string {
  const lines = text.split("\n");
  let end = 0;
  let size = 2;
  while (end < lines.length && size + (lines[end]?.length ?? 0) + 1 <= budget)
    size += (lines[end++]?.length ?? 0) + 1;
  const kept = lines.slice(0, end).join("\n").trimEnd();
  // A heading alone, or one long paragraph: cut inside the line instead.
  return kept.includes("\n") ? `${kept}\n…` : clip(text, budget);
}

const NOTE_CHARS = 200;
const MIN_CUT = 160;

/** The handoff whole when it fits `budget`, else its sections by worth, in their own order. */
export function handoffBrief(markdown: string, budget: number): string {
  const text = markdown.trim();
  if (text.length <= budget) return text;
  const sections = sectionsOf(text);
  if (sections.length < 2) return clip(text, budget);
  const room = budget - NOTE_CHARS;
  const kept = new Map<Section, string>();
  let left = room;
  for (const section of sections.toSorted((a, b) => worth(a) - worth(b))) {
    // One long section never takes the room of all the others.
    const share = Math.min(left, Math.floor(room / 2));
    if (section.text.length <= share) kept.set(section, section.text);
    else if (share >= MIN_CUT) kept.set(section, cutLines(section.text, share));
    else continue;
    left -= (kept.get(section)?.length ?? 0) + 2;
  }
  const named = (list: ReadonlyArray<Section>) =>
    list.filter((section) => section.title && !isFrame(section)).map((section) => section.title);
  const out = named(sections.filter((section) => !kept.has(section)));
  const cut = named(sections.filter((s) => kept.has(s) && kept.get(s) !== s.text));
  const note = [
    out.length > 0 && `left out: ${out.join(", ")}`,
    cut.length > 0 && `cut short: ${cut.join(", ")}`,
  ]
    .filter(Boolean)
    .join("; ");
  return [
    ...sections.flatMap((section) => kept.get(section) ?? []),
    note && clip(`(Shortened; ${note}. The file has it whole.)`, NOTE_CHARS),
  ]
    .filter(Boolean)
    .join("\n\n");
}
