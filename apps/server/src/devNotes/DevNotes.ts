/**
 * Dev Notes: the owner's private notebook, one per server across boards. It lives in the board
 * home's `notebook/` folder, beside and never inside a board's folder, and nothing on the board
 * side (its store, tools, search, handoffs or the briefing) reads it. @module devNotes/DevNotes
 */
import {
  type DevNote,
  type DevNoteCreateInput,
  type DevNoteInput,
  type DevNoteLink,
  type DevNotePin,
  type DevNotePinInput,
  type DevNoteSaveInput,
  type DevNoteSummary,
  DevNotesError,
  type DevNotesList,
} from "@t3tools/contracts";
import type { BoardIO } from "@t3tools/board-core";
import { defaultBoardHome, nodeIO } from "@t3tools/board-core/node";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Semaphore from "effect/Semaphore";

export class DevNotes extends Context.Service<
  DevNotes,
  {
    readonly list: () => Effect.Effect<DevNotesList, DevNotesError>;
    readonly read: (input: DevNoteInput) => Effect.Effect<DevNote, DevNotesError>;
    readonly create: (input: DevNoteCreateInput) => Effect.Effect<DevNote, DevNotesError>;
    readonly save: (input: DevNoteSaveInput) => Effect.Effect<DevNoteSummary, DevNotesError>;
    /** Removes the note and every pin that showed it. */
    readonly remove: (input: DevNoteInput) => Effect.Effect<void, DevNotesError>;
    readonly pin: (input: DevNotePinInput) => Effect.Effect<void, DevNotesError>;
  }
>()("t3/devNotes/DevNotes") {}

const failed = (cause: unknown) =>
  new DevNotesError({ reason: "failed", detail: `Dev Notes could not be saved: ${String(cause)}` });
const notFound = () => new DevNotesError({ reason: "not-found", detail: "No such note." });

const ID = /^note-[a-z0-9]+$/;

const linkOf = (value: unknown): DevNoteLink | null =>
  typeof value === "object" &&
  value !== null &&
  "boardId" in value &&
  "taskId" in value &&
  typeof value.boardId === "string" &&
  typeof value.taskId === "string"
    ? { boardId: value.boardId, taskId: value.taskId }
    : null;

/** A stored note, or null for a file that isn't one; a damaged note never hides the rest. */
const noteOf = (raw: string): DevNote | null => {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const { id, title, body, createdAt, updatedAt } = value as Record<string, unknown>;
    if (typeof id !== "string" || !ID.test(id)) return null;
    return {
      id,
      title: typeof title === "string" ? title : "",
      body: typeof body === "string" ? body : "",
      link: linkOf((value as Record<string, unknown>).link),
      createdAt: typeof createdAt === "number" ? createdAt : 0,
      updatedAt: typeof updatedAt === "number" ? updatedAt : 0,
    };
  } catch {
    return null;
  }
};

const pinsOf = (raw: string): DevNotePin[] => {
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.flatMap((pin: unknown) => {
      if (typeof pin !== "object" || pin === null) return [];
      const { boardId, featureId, noteId } = pin as Record<string, unknown>;
      return typeof boardId === "string" &&
        typeof noteId === "string" &&
        (featureId === null || typeof featureId === "string")
        ? [{ boardId, featureId, noteId }]
        : [];
    });
  } catch {
    return [];
  }
};

const summaryOf = ({ body: _body, ...summary }: DevNote): DevNoteSummary => summary;

// Saves and pins read, change and write whole files; one at a time keeps every change. Shared by
// every service in the process, as each connected window has its own.
const writing = Semaphore.makeUnsafe(1);

export const make = (home: string, io: BoardIO) =>
  Effect.sync(() => {
    const root = `${home}/notebook`;
    const notesDir = `${root}/notes`;
    const pinsPath = `${root}/pins.json`;
    const notePath = (id: string) => `${notesDir}/${id}.json`;

    const tryIO = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: failed });

    const readNote = (id: string) =>
      ID.test(id)
        ? tryIO(async () =>
            (await io.exists(notePath(id))) ? noteOf(await io.read(notePath(id))) : null,
          )
        : Effect.succeed(null);

    const readPins = tryIO(async () =>
      (await io.exists(pinsPath)) ? pinsOf(await io.read(pinsPath)) : [],
    );
    const writePins = (pins: ReadonlyArray<DevNotePin>) =>
      tryIO(() => io.write(pinsPath, `${JSON.stringify(pins, null, 2)}\n`));
    const writeNote = (note: DevNote) =>
      tryIO(() => io.write(notePath(note.id), `${JSON.stringify(note, null, 2)}\n`));

    const list = Effect.fn("DevNotes.list")(function* () {
      const notes = yield* tryIO(async () => {
        if (!(await io.exists(notesDir))) return [];
        const entries = await io.list(notesDir);
        const read = await Promise.all(
          entries
            .filter((entry) => entry.kind === "file" && entry.name.endsWith(".json"))
            .map(async (entry) => noteOf(await io.read(`${notesDir}/${entry.name}`))),
        );
        return read.filter((note) => note !== null);
      });
      const ids = new Set(notes.map((note) => note.id));
      const pins = (yield* readPins).filter((pin) => ids.has(pin.noteId));
      return {
        notes: notes.toSorted((a, b) => b.updatedAt - a.updatedAt).map(summaryOf),
        pins,
      } satisfies DevNotesList;
    });

    const read = Effect.fn("DevNotes.read")(function* (input: DevNoteInput) {
      const note = yield* readNote(input.id);
      if (note === null) return yield* notFound();
      return note;
    });

    const create = Effect.fn("DevNotes.create")(function* (input: DevNoteCreateInput) {
      const now = yield* Clock.currentTimeMillis;
      const salt = (yield* Random.nextIntBetween(0, 36 ** 4)).toString(36);
      const note: DevNote = {
        id: `note-${now.toString(36)}${salt}`,
        title: "",
        body: "",
        link: input.link,
        createdAt: now,
        updatedAt: now,
      };
      yield* writing.withPermits(1)(writeNote(note));
      return note;
    });

    const save = Effect.fn("DevNotes.save")(function* (input: DevNoteSaveInput) {
      return yield* writing.withPermits(1)(
        Effect.gen(function* () {
          const previous = yield* readNote(input.id);
          if (previous === null) return yield* notFound();
          const note: DevNote = {
            ...previous,
            title: input.title.trim(),
            body: input.body,
            link: input.link,
            updatedAt: yield* Clock.currentTimeMillis,
          };
          yield* writeNote(note);
          return summaryOf(note);
        }),
      );
    });

    const remove = Effect.fn("DevNotes.remove")(function* (input: DevNoteInput) {
      yield* writing.withPermits(1)(
        Effect.gen(function* () {
          if ((yield* readNote(input.id)) === null) return yield* notFound();
          const pins = yield* readPins;
          const kept = pins.filter((pin) => pin.noteId !== input.id);
          if (kept.length !== pins.length) yield* writePins(kept);
          yield* tryIO(async () => {
            await io.remove?.(notePath(input.id));
          });
        }),
      );
    });

    const pin = Effect.fn("DevNotes.pin")(function* (input: DevNotePinInput) {
      yield* writing.withPermits(1)(
        Effect.gen(function* () {
          if (input.noteId !== null && (yield* readNote(input.noteId)) === null)
            return yield* notFound();
          const pins = (yield* readPins).filter(
            (pin) => pin.boardId !== input.boardId || pin.featureId !== input.featureId,
          );
          yield* writePins(
            input.noteId === null
              ? pins
              : [
                  ...pins,
                  { boardId: input.boardId, featureId: input.featureId, noteId: input.noteId },
                ],
          );
        }),
      );
    });

    return DevNotes.of({ list, read, create, save, remove, pin });
  });

export const layer = Layer.effect(
  DevNotes,
  Effect.suspend(() => make(defaultBoardHome(), nodeIO)),
);
