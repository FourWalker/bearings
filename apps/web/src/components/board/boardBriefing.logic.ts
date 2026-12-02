export interface BriefingSegment {
  /** Where the run starts in the text: a stable key. */
  readonly at: number;
  readonly text: string;
  readonly bold: boolean;
}

/** The briefing's text in runs: the model marks feature titles with **…**, and nothing else shows. */
export function briefingSegments(text: string): ReadonlyArray<BriefingSegment> {
  const segments: BriefingSegment[] = [];
  let at = 0;
  text.split(/\*\*(.+?)\*\*/g).forEach((part, i) => {
    const bold = i % 2 === 1;
    if (part !== "") segments.push({ at: bold ? at + 2 : at, text: part, bold });
    at += part.length + (bold ? 4 : 0);
  });
  return segments;
}
