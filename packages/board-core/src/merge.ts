/**
 * Puts together two changes made to one stored record at the same time: a thread's tool can hold
 * a task for seconds while it reads git, and the person or another thread saves it meanwhile.
 *
 * @module board-core/merge
 */

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((entry, i) => same(entry, b[i]));
  if (!isFields(a) || !isFields(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => same(a[key], b[key]));
}

/** What tells one entry of a list from another, whatever else about it changed. */
function identity(entry: unknown): string {
  if (!isFields(entry)) return JSON.stringify(entry);
  if (typeof entry.id === "string") return `id ${entry.id}`;
  if (typeof entry.sessionId === "string") return `chat ${entry.sessionId}`;
  if (typeof entry.path === "string") return `path ${entry.path}`;
  if (typeof entry.to === "string" && typeof entry.type === "string")
    return `link ${entry.type} ${entry.to}`;
  if (typeof entry.branch === "string" && typeof entry.name === "string")
    return `branch ${JSON.stringify([entry.repo, entry.name, entry.branch])}`;
  return JSON.stringify(entry);
}

const keyed = (list: ReadonlyArray<unknown>) =>
  new Map(list.map((entry) => [identity(entry), entry]));

/** Entries either side added stay, entries either side removed go, and shared ones are merged. */
function mergeLists(
  base: ReadonlyArray<unknown>,
  ours: ReadonlyArray<unknown>,
  theirs: ReadonlyArray<unknown>,
): unknown[] {
  const before = keyed(base);
  const mine = keyed(ours);
  const other = keyed(theirs);
  const kept = [...mine].flatMap(([key, entry]) => {
    if (!other.has(key)) return before.has(key) ? [] : [entry];
    const there = other.get(key);
    const was = before.get(key);
    return [
      isFields(entry) && isFields(there)
        ? mergeRecords(isFields(was) ? was : {}, entry, there)
        : entry,
    ];
  });
  return [
    ...kept,
    ...[...other].flatMap(([key, entry]) => (mine.has(key) || before.has(key) ? [] : [entry])),
  ];
}

/** Objects used as maps: their entries are independent. Any other object is one value. */
const MAPS = new Set(["stepDoneAt", "branchRecords"]);

/**
 * `ours` and `theirs`, both changed from `base`, as one record. A field only one side changed takes
 * that side's value; where both changed the same one, lists are combined and otherwise `ours`,
 * the later save, wins.
 */
export function mergeRecords(base: Fields, ours: Fields, theirs: Fields): Fields {
  const out: Fields = {};
  // `ours` first, so a file keeps its field order.
  for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
    const [was, mine, other] = [base[key], ours[key], theirs[key]];
    const value = same(mine, was)
      ? other
      : same(other, was)
        ? mine
        : Array.isArray(mine) && Array.isArray(other)
          ? mergeLists(Array.isArray(was) ? was : [], mine, other)
          : MAPS.has(key) && isFields(mine) && isFields(other)
            ? mergeRecords(isFields(was) ? was : {}, mine, other)
            : mine;
    if (value !== undefined) out[key] = value;
  }
  return out;
}
