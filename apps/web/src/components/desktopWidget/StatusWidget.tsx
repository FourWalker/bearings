import type { DesktopWidgetHostBridge, DesktopWidgetPlacement } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  GripVerticalIcon,
  MinusIcon,
  PinIcon,
  SquareIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";

import { followWidgetLanguage } from "../../i18n/runtime";
import type { PinWhy } from "../board/boardPin.logic";
import {
  type StatusWidgetAction,
  type StatusWidgetState,
  type WidgetChat,
  type WidgetChatStatus,
  type WidgetGroup,
  type WidgetPin,
  type WidgetRequest,
  applyWidgetTheme,
  groupOf,
  needsYouKey,
  pinIsNeedy,
} from "./statusWidget.logic";

const TONE: Record<PinWhy, string> = {
  approval: "needs",
  question: "needs",
  decision: "needs",
  blocked: "blocked",
  stopped: "stopped",
  working: "working",
  waiting: "waiting",
  finished: "finished",
  idle: "idle",
  none: "idle",
};
/** The sidebar status pill's colours, so a chat looks the same here and there. */
const STATUS_CLASS: Record<WidgetChatStatus, string> = {
  approval: "text-amber-600 dark:text-amber-300/90 [--dot:var(--color-amber-500)]",
  input: "text-indigo-600 dark:text-indigo-300/90 [--dot:var(--color-indigo-500)]",
  request: "text-guest-foreground [--dot:var(--guest)]",
  plan: "text-violet-600 dark:text-violet-300/90 [--dot:var(--color-violet-500)]",
  working: "text-sky-600 dark:text-sky-300/80 [--dot:var(--color-sky-500)]",
  connecting: "text-sky-600 dark:text-sky-300/80 [--dot:var(--color-sky-500)]",
  waiting: "text-muted-foreground [--dot:transparent]",
  failed: "text-red-600 dark:text-red-300/90 [--dot:var(--color-red-500)]",
  limited: "text-red-600 dark:text-red-300/90 [--dot:var(--color-red-500)]",
};
const FLASH_MS = 900;

interface Draft {
  readonly question: number;
  readonly selected: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly text: Readonly<Record<string, string>>;
}
const NO_DRAFT: Draft = { question: 0, selected: {}, text: {} };

/**
 * Project Board fork: the status widget, in its own always-on-top window. A pill with counts that
 * flashes until clicked when something new needs you, a card that pops out for a chat that asks,
 * and the list of chats and pinned items. Everything it shows comes from the main window.
 */
export function StatusWidget(props: { readonly host: DesktopWidgetHostBridge }) {
  const gt = useGT();
  const { host } = props;
  const [state, setState] = useState<StatusWidgetState | null>(null);
  const [placement, setPlacement] = useState<DesktopWidgetPlacement>({ up: false, right: true });
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [popHidden, setPopHidden] = useState(false);
  const [popKey, setPopKey] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [tint, setTint] = useState(false);
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const [now, setNow] = useState(() => Date.now());
  const rootRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const flashTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const seenNeeds = useRef<ReadonlySet<string>>(new Set());

  const send = (action: StatusWidgetAction, focusMain = false) => host.send(action, { focusMain });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the widget's state and placement arrive over IPC from the desktop main process.
  useEffect(() => {
    const offState = host.onState((next) => setState(next as StatusWidgetState));
    const offPlacement = host.onPlacement(setPlacement);
    return () => {
      offState();
      offPlacement();
    };
  }, [host]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the native window the size its content needs.
  useEffect(() => {
    const element = rootRef.current;
    if (element === null) return;
    return observeResize(element, () => {
      const box = element.getBoundingClientRect();
      host.resize({ width: Math.ceil(box.width) + 2, height: Math.ceil(box.height) + 2 });
    });
  }, [host]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a wall clock for the "3m" ages, and closing the list when another app takes focus.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    const blur = () => {
      setOpen(false);
      setMenu(false);
    };
    window.addEventListener("blur", blur);
    return () => {
      clearInterval(timer);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const themeKey = state === null ? null : JSON.stringify(state.theme);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- copies the main window's theme, which arrives over IPC, onto this window's root element.
  useEffect(() => {
    if (themeKey !== null) applyWidgetTheme(document.documentElement, JSON.parse(themeKey));
  }, [themeKey]);

  const language = state?.language ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the main window's language, which arrives over IPC.
  useEffect(() => {
    if (language !== null) followWidgetLanguage(language);
  }, [language]);

  const needsKey = state === null ? "" : needsYouKey(state);
  const catchMode = state?.catchMode ?? "theme";
  const pinnedChatKeys = (state?.chats ?? [])
    .flatMap((chat) => (chat.pinKey === null ? [] : [chat.key]))
    .join("|");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new request starts a timer that flashes the pill until it is clicked; the timer lives outside React.
  useEffect(() => {
    const now = new Set(needsKey === "" ? [] : needsKey.split("|"));
    const fresh = [...now].filter((entry) => !seenNeeds.current.has(entry));
    seenNeeds.current = now;
    if (fresh.length === 0) return;
    setTint(true);
    setPopHidden(false);
    // A pinned item's chat is shown first, as in the card's own order.
    const freshChats = fresh.map((entry) => entry.split(":").slice(0, 2).join(":"));
    const pinnedChat = pinnedChatKeys.split("|").find((key) => freshChats.includes(key));
    setPopKey(pinnedChat ?? freshChats[0] ?? null);
    const still =
      catchMode === "off" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still || flashTimer.current !== null) return;
    let on = false;
    flashTimer.current = setInterval(() => {
      on = !on;
      pillRef.current?.toggleAttribute("data-flash", on);
    }, FLASH_MS);
  }, [needsKey, catchMode, pinnedChatKeys]);

  const seen = () => {
    if (flashTimer.current !== null) clearInterval(flashTimer.current);
    flashTimer.current = null;
    pillRef.current?.removeAttribute("data-flash");
    setTint(false);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the flash timer when the widget closes.
  useEffect(
    () => () => {
      if (flashTimer.current !== null) clearInterval(flashTimer.current);
    },
    [],
  );

  if (state === null) return <div ref={rootRef} data-widget-root />;

  const chats = state.chats;
  const needy = chats.filter((chat) => groupOf(chat.status) === "needs");
  const pops = needy.toSorted(
    (a, b) =>
      Number(b.pinKey !== null) - Number(a.pinKey !== null) ||
      (b.since ?? "").localeCompare(a.since ?? ""),
  );
  const popIndex = Math.max(
    0,
    pops.findIndex((chat) => chat.key === popKey),
  );
  const pop = pops[popIndex];
  const counts: Record<WidgetGroup, number> = { needs: 0, work: 0, blocked: 0 };
  for (const chat of chats) counts[groupOf(chat.status)]++;
  const quiet = chats.length === 0 && !state.pins.some(pinIsNeedy);
  if (state.hideWhenQuiet && quiet && !open) return <div ref={rootRef} data-widget-root />;

  const label: Record<WidgetChatStatus, string> = {
    approval: gt("Pending Approval"),
    input: gt("Awaiting Input"),
    request: gt("Guest Request"),
    plan: gt("Plan Ready"),
    working: gt("Working"),
    connecting: gt("Connecting"),
    waiting: gt("Waiting"),
    failed: gt("Failed"),
    limited: gt("Usage limit reached"),
  };
  const groupName: Record<WidgetGroup, string> = {
    needs: gt("Needs you"),
    work: gt("Working"),
    blocked: gt("Blocked"),
  };
  const age = (since: string | null) => {
    if (since === null) return "";
    const minutes = Math.floor((now - Date.parse(since)) / 60_000);
    if (!Number.isFinite(minutes) || minutes < 1) return gt("now");
    return minutes < 60
      ? gt("{count}m", { count: minutes })
      : gt("{count}h", { count: Math.floor(minutes / 60) });
  };
  const stop = (key: string) => {
    setStopping((previous) => new Set(previous).add(key));
    send({ type: "stop", key });
  };
  const openPop = (key: string) => {
    setPopKey(key);
    setPopHidden(false);
    setOpen(false);
    setMore(false);
  };

  const stopButton = (key: string) => {
    const busy = stopping.has(key);
    return (
      <button
        type="button"
        data-widget-stop
        disabled={busy}
        aria-label={busy ? gt("Stopping") : gt("Stop generation")}
        onClick={() => stop(key)}
      >
        <SquareIcon aria-hidden />
      </button>
    );
  };

  const pill = (
    <div ref={pillRef} data-widget-pill data-tint={tint ? "" : undefined}>
      <span data-widget-grip aria-label={gt("Drag to move")}>
        <GripVerticalIcon aria-hidden />
      </span>
      <button
        type="button"
        data-widget-sum
        aria-expanded={open}
        aria-label={gt("Chats and pins")}
        onClick={() => {
          setOpen(!open);
          setMenu(false);
          setMore(false);
        }}
      >
        {(["needs", "work", "blocked"] as const).map((group) =>
          counts[group] > 0 ? (
            <span key={group} data-widget-count={group}>
              <i aria-hidden />
              {counts[group]}
            </span>
          ) : null,
        )}
        {counts.needs + counts.work + counts.blocked === 0 && !state.pins.some(pinIsNeedy) ? (
          <span data-widget-count="quiet">{gt("All quiet")}</span>
        ) : null}
        {state.pins.length > 0 ? (
          <>
            <span data-widget-sep aria-hidden />
            <span data-widget-pins>
              <PinIcon aria-hidden />
              {state.pins.map((pin) => (
                <span key={pin.key} data-widget-pin-dot={TONE[pin.why]} />
              ))}
            </span>
          </>
        ) : null}
        <ChevronDownIcon data-widget-chevron aria-hidden />
      </button>
    </div>
  );

  return (
    <div
      ref={rootRef}
      data-widget-root
      data-up={placement.up ? "" : undefined}
      data-right={placement.right ? "" : undefined}
      onPointerDownCapture={seen}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (more) setMore(false);
        else if (open) setOpen(false);
        else setPopHidden(true);
      }}
    >
      {pill}
      {!open && !popHidden && pop !== undefined ? (
        <RequestCard
          chat={pop}
          pin={state.pins.find((pin) => pin.key === pop.pinKey) ?? null}
          request={state.requests[pop.key] ?? null}
          index={popIndex}
          total={pops.length}
          label={label[pop.status]}
          age={age(pop.since)}
          draft={drafts[pop.key] ?? NO_DRAFT}
          more={more}
          onDraft={(draft) => setDrafts((previous) => ({ ...previous, [pop.key]: draft }))}
          onMore={setMore}
          onNav={(step) => {
            const next = pops[(popIndex + step + pops.length) % pops.length];
            if (next !== undefined) setPopKey(next.key);
            setMore(false);
          }}
          onHide={() => setPopHidden(true)}
          send={send}
        />
      ) : null}
      {open ? (
        <div data-widget-panel role="dialog" aria-label={gt("Chats and pins")}>
          <div data-widget-scroll>
            {state.pins.length > 0 ? (
              <section data-widget-section>
                <h2 data-widget-kicker>
                  {gt("Pinned")} <b>{state.pins.length}</b>
                </h2>
                {state.pins.map((pin) => (
                  <PinCard
                    key={pin.key}
                    pin={pin}
                    asking={pin.chatKey !== null && needy.some((chat) => chat.key === pin.chatKey)}
                    working={
                      pin.chatKey !== null &&
                      (pin.why === "working" || pin.why === "waiting") &&
                      chats.some((chat) => chat.key === pin.chatKey)
                    }
                    stopButton={stopButton}
                    onOpen={() => send({ type: "open-pin", key: pin.key }, true)}
                    onAsk={() => pin.chatKey !== null && openPop(pin.chatKey)}
                  />
                ))}
              </section>
            ) : null}
            {(["needs", "work", "blocked"] as const).map((group) => {
              const rows = chats.filter(
                (chat) => chat.pinKey === null && groupOf(chat.status) === group,
              );
              if (rows.length === 0) return null;
              return (
                <section key={group} data-widget-section>
                  <h2 data-widget-kicker>
                    {groupName[group]} <b>{rows.length}</b>
                  </h2>
                  {rows.map((chat) => (
                    <div key={chat.key} data-widget-chat className={STATUS_CLASS[chat.status]}>
                      <button
                        type="button"
                        data-widget-chat-main
                        onClick={() =>
                          group === "needs"
                            ? openPop(chat.key)
                            : send({ type: "open-chat", key: chat.key }, true)
                        }
                      >
                        <span data-widget-dot={chat.status === "waiting" ? "hollow" : ""} />
                        <span data-widget-title>{chat.title}</span>
                        <span data-widget-age>{age(chat.since)}</span>
                        <span data-widget-open>{group === "needs" ? gt("Reply") : gt("Open")}</span>
                        <span data-widget-sub>
                          <span data-widget-status>{label[chat.status]}</span>
                          <span data-widget-line>
                            {[chat.project, chat.detail].filter(Boolean).join(" · ")}
                          </span>
                          {chat.environment !== null ? (
                            <span data-widget-env>{chat.environment}</span>
                          ) : null}
                        </span>
                      </button>
                      {group === "work" ? stopButton(chat.key) : null}
                    </div>
                  ))}
                </section>
              );
            })}
            {chats.length === 0 ? (
              <p data-widget-empty>{gt("No chats are working, waiting on you or blocked.")}</p>
            ) : null}
          </div>
          <footer data-widget-foot>
            <button
              type="button"
              data-widget-icon
              aria-expanded={menu}
              aria-label={gt("Widget settings")}
              onClick={() => setMenu(!menu)}
            >
              <EllipsisIcon aria-hidden />
            </button>
            <span className="flex-1" />
            <button type="button" data-widget-btn onClick={() => send({ type: "open-app" }, true)}>
              {gt("Open the app")}
            </button>
          </footer>
          {menu ? (
            <div data-widget-menu>
              <label data-widget-menu-row>
                <span>{gt("Hide when all is quiet")}</span>
                <input
                  type="checkbox"
                  checked={state.hideWhenQuiet}
                  onChange={(event) =>
                    send({ type: "set-hide-when-quiet", value: event.target.checked })
                  }
                />
              </label>
              <div data-widget-menu-row>
                <span>{gt("Catch my eye when it needs me")}</span>
                <span data-widget-toggle>
                  {(["off", "theme"] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={
                        catchMode === value || (value === "theme" && catchMode === "tack")
                      }
                      onClick={() => send({ type: "set-catch", value })}
                    >
                      {value === "off" ? gt("Off") : gt("By theme")}
                    </button>
                  ))}
                </span>
              </div>
              <div data-widget-menu-row>
                <button type="button" data-widget-btn onClick={() => send({ type: "close" })}>
                  {gt("Close widget")}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function PinCard(props: {
  readonly pin: WidgetPin;
  readonly asking: boolean;
  readonly working: boolean;
  readonly stopButton: (key: string) => React.ReactNode;
  readonly onOpen: () => void;
  readonly onAsk: () => void;
}) {
  const gt = useGT();
  const { pin } = props;
  const chip: Record<PinWhy, string> = {
    approval: gt("Needs approval"),
    question: gt("Asks you"),
    decision: gt("Blocked"),
    blocked: gt("Blocked"),
    stopped: gt("Stopped"),
    working: gt("Working"),
    waiting: gt("Waiting on background work"),
    finished: gt("Finished, not seen"),
    idle: gt("Idle"),
    none: gt("No chat on it"),
  };
  const act =
    pin.why === "approval"
      ? gt("Review")
      : pin.why === "question"
        ? gt("Answer")
        : pin.why === "decision"
          ? gt("Decide")
          : pin.why === "blocked"
            ? gt("Open blocker")
            : gt("Open");
  const { progress, step } = pin;
  const pips = progress.total <= 14 ? progress.total : 0;
  return (
    <div data-widget-pin={TONE[pin.why]}>
      <div data-widget-pin-top>
        <PinIcon aria-hidden />
        <span>{[pin.board, pin.path].filter(Boolean).join(" · ")}</span>
        {pin.environment !== null ? <span data-widget-env>{pin.environment}</span> : null}
      </div>
      <button type="button" data-widget-pin-title onClick={props.onOpen}>
        {pin.title}
      </button>
      <div data-widget-pin-plan>
        {pips > 0 ? (
          <span data-widget-pips aria-hidden>
            {Array.from({ length: pips }, (_, i) => (
              <span
                key={i}
                data-board-pin-pip={
                  i < progress.done ? "done" : i === progress.done ? "next" : "open"
                }
              />
            ))}
          </span>
        ) : null}
        <span data-widget-progress>
          {progress.unit === "tasks"
            ? gt("{done}/{total} tasks", { done: progress.done, total: progress.total })
            : `${progress.done}/${progress.total}`}
        </span>
        <span data-widget-step>
          {step.kind === "step" ? (
            <>
              <b>{step.id}</b> {step.text}
            </>
          ) : step.kind === "task" ? (
            gt("Task in hand: {title}", { title: step.title })
          ) : step.kind === "done" ? (
            progress.unit === "tasks" ? (
              gt("Every task is done")
            ) : (
              gt("Every step is ticked")
            )
          ) : (
            gt("No plan yet")
          )}
        </span>
      </div>
      <div data-widget-pin-now>
        <span data-board-pin-chip={TONE[pin.why]}>
          {chip[pin.why]}
          {pin.others > 0 ? ` +${pin.others}` : ""}
        </span>
        <span data-widget-line>
          {pin.why === "blocked" && pin.line !== ""
            ? gt("by {title}", { title: pin.line })
            : pin.line}
        </span>
        {props.working && pin.chatKey !== null ? props.stopButton(pin.chatKey) : null}
        <button
          type="button"
          data-widget-btn={pinIsNeedy(pin) ? "primary" : ""}
          onClick={props.asking ? props.onAsk : props.onOpen}
        >
          {act}
        </button>
      </div>
    </div>
  );
}

function RequestCard(props: {
  readonly chat: WidgetChat;
  readonly pin: WidgetPin | null;
  readonly request: WidgetRequest | null;
  readonly index: number;
  readonly total: number;
  readonly label: string;
  readonly age: string;
  readonly draft: Draft;
  readonly more: boolean;
  readonly onDraft: (draft: Draft) => void;
  readonly onMore: (more: boolean) => void;
  readonly onNav: (step: number) => void;
  readonly onHide: () => void;
  readonly send: (action: StatusWidgetAction, focusMain?: boolean) => void;
}) {
  const gt = useGT();
  const { chat, request, draft, send } = props;
  const openInApp = () => send({ type: "open-chat", key: chat.key }, true);
  let body: React.ReactNode = <p data-widget-muted>{gt("Open the chat to see what it asks.")}</p>;
  let acts: React.ReactNode = (
    <button type="button" data-widget-btn="primary" onClick={openInApp}>
      {gt("Open")}
    </button>
  );

  if (request?.kind === "approval") {
    const answer = (decision: "accept" | "acceptForSession" | "decline" | "cancel") => {
      props.onMore(false);
      send({ type: "approve", key: chat.key, requestId: request.requestId, decision });
    };
    body = (
      <>
        <pre data-widget-cmd>{request.detail}</pre>
      </>
    );
    acts = request.canAnswer ? (
      <>
        <button
          type="button"
          data-widget-btn
          aria-expanded={props.more}
          aria-label={gt("More approval options")}
          onClick={() => props.onMore(!props.more)}
        >
          {gt("More", { $context: "button that opens more approval options" })}
        </button>
        <button type="button" data-widget-btn onClick={() => answer("decline")}>
          {gt("Decline", { $context: "verb, response to an approval request" })}
        </button>
        <button type="button" data-widget-btn="primary" onClick={() => answer("accept")}>
          {gt("Approve", { $context: "verb, response to an approval request" })}
        </button>
        {props.more ? (
          <div data-widget-more>
            <button type="button" onClick={() => answer("acceptForSession")}>
              {gt("Always allow this session")}
            </button>
            <button type="button" onClick={() => answer("cancel")}>
              {gt("Cancel", { $context: "verb, response to an approval request" })}
            </button>
          </div>
        ) : null}
      </>
    ) : (
      acts
    );
  } else if (request?.kind === "input" && request.canAnswer) {
    const question = request.questions[draft.question] ?? request.questions[0];
    if (question !== undefined) {
      const selected = draft.selected[question.id] ?? [];
      const text = draft.text[question.id] ?? "";
      const last = draft.question >= request.questions.length - 1;
      const ready = selected.length > 0 || text.trim() !== "";
      const choose = (value: string) =>
        props.onDraft({
          ...draft,
          selected: {
            ...draft.selected,
            [question.id]: question.multiSelect
              ? selected.includes(value)
                ? selected.filter((entry) => entry !== value)
                : [...selected, value]
              : [value],
          },
        });
      const submit = () => {
        if (!last) {
          props.onDraft({ ...draft, question: draft.question + 1 });
          return;
        }
        send({
          type: "answer",
          key: chat.key,
          requestId: request.requestId,
          answers: Object.fromEntries(
            request.questions.map((entry) => [
              entry.id,
              { selected: draft.selected[entry.id] ?? [], text: draft.text[entry.id] ?? "" },
            ]),
          ),
        });
      };
      body = (
        <>
          <div data-widget-q-kick>
            <span>{question.header}</span>
            {request.questions.length > 1 ? (
              <span>
                {gt("{index} of {total}", {
                  index: draft.question + 1,
                  total: request.questions.length,
                })}
              </span>
            ) : null}
          </div>
          <p data-widget-q>{question.question}</p>
          <div
            data-widget-opts
            role={question.multiSelect ? "group" : "radiogroup"}
            aria-label={question.question}
            onKeyDown={(event) => {
              const option = question.options[Number(event.key) - 1];
              if (option !== undefined && /^[1-9]$/.test(event.key)) choose(option.value);
            }}
          >
            {question.options.map((option, i) => (
              <button
                key={option.value}
                type="button"
                data-widget-opt={question.multiSelect ? "multi" : "single"}
                role={question.multiSelect ? "checkbox" : "radio"}
                aria-checked={selected.includes(option.value)}
                onClick={() => choose(option.value)}
              >
                <span data-widget-mark aria-hidden />
                <span data-widget-opt-label>{option.label}</span>
                <span data-widget-key>{i + 1}</span>
                {option.description !== null ? (
                  <span data-widget-opt-desc>{option.description}</span>
                ) : null}
              </button>
            ))}
          </div>
          {question.allowCustomAnswer ? (
            <input
              data-widget-reply
              value={text}
              aria-label={gt("Your own answer")}
              placeholder={gt(
                "Type your own answer, or leave this blank to use the selected option",
              )}
              onChange={(event) =>
                props.onDraft({
                  ...draft,
                  text: { ...draft.text, [question.id]: event.target.value },
                })
              }
              onKeyDown={(event) => {
                if (event.key === "Enter" && ready) submit();
              }}
            />
          ) : null}
        </>
      );
      acts = (
        <>
          {request.dismissible ? (
            <button
              type="button"
              data-widget-btn
              aria-label={gt("Dismiss question without answering")}
              onClick={() => send({ type: "dismiss", key: chat.key, requestId: request.requestId })}
            >
              {gt("Dismiss")}
            </button>
          ) : null}
          <button type="button" data-widget-btn="primary" disabled={!ready} onClick={submit}>
            {last ? gt("Submit") : gt("Next")}
          </button>
        </>
      );
    }
  } else if (request?.kind === "plan") {
    const text = draft.text.plan ?? "";
    const reply = () => {
      if (text.trim() === "") return;
      send({ type: "reply", key: chat.key, text });
      props.onDraft({ ...draft, text: { ...draft.text, plan: "" } });
    };
    body = (
      <>
        {request.title !== null || request.lines.length > 0 ? (
          <div data-widget-plan>
            {request.title !== null ? <b>{request.title}</b> : null}
            {request.lines.map((line) => (
              <span key={line}>{line}</span>
            ))}
          </div>
        ) : (
          <p data-widget-muted>
            {gt("The plan is ready. Reply to change it, or open it to read it.")}
          </p>
        )}
        <input
          data-widget-reply
          value={text}
          aria-label={gt("Reply to change the plan")}
          placeholder={gt("Reply to change the plan")}
          onChange={(event) =>
            props.onDraft({ ...draft, text: { ...draft.text, plan: event.target.value } })
          }
          onKeyDown={(event) => {
            if (event.key === "Enter") reply();
          }}
        />
      </>
    );
    acts = (
      <>
        <button type="button" data-widget-btn onClick={openInApp}>
          {gt("Open plan")}
        </button>
        <button
          type="button"
          data-widget-btn="primary"
          disabled={text.trim() === ""}
          onClick={reply}
        >
          {gt("Send")}
        </button>
      </>
    );
  } else if (request?.kind === "guest") {
    body = (
      <p>
        {gt(
          "{count, plural, one {{count} guest message is waiting for you to send or dismiss.} other {{count} guest messages are waiting for you to send or dismiss.}}",
          { count: request.count },
        )}
      </p>
    );
    acts = (
      <button type="button" data-widget-btn="primary" onClick={openInApp}>
        {gt("Review")}
      </button>
    );
  }

  return (
    <section data-widget-card aria-label={`${props.label}: ${chat.title}`}>
      {props.pin !== null ? (
        <div data-widget-card-pin>
          <PinIcon aria-hidden />
          <span>
            {props.pin.board} · {props.pin.title}
          </span>
        </div>
      ) : null}
      <div data-widget-card-head className={STATUS_CLASS[chat.status]}>
        <span data-widget-dot="" />
        <span data-widget-status>{props.label}</span>
        <span data-widget-meta>· {[chat.project, props.age].filter(Boolean).join(" · ")}</span>
        <span className="flex-1" />
        {props.total > 1 ? (
          <span data-widget-nav>
            <button
              type="button"
              data-widget-icon
              aria-label={gt("Previous")}
              onClick={() => props.onNav(-1)}
            >
              <ChevronLeftIcon aria-hidden />
            </button>
            {gt("{index} of {total}", { index: props.index + 1, total: props.total })}
            <button
              type="button"
              data-widget-icon
              aria-label={gt("Next")}
              onClick={() => props.onNav(1)}
            >
              <ChevronRightIcon aria-hidden />
            </button>
          </span>
        ) : null}
        <button type="button" data-widget-icon aria-label={gt("Hide")} onClick={props.onHide}>
          <MinusIcon aria-hidden />
        </button>
      </div>
      <h3 data-widget-card-title>{chat.title}</h3>
      <div data-widget-card-body>{body}</div>
      <footer data-widget-card-foot>
        <button type="button" data-widget-link onClick={openInApp}>
          {gt("Open the chat")}
        </button>
        <span className="flex-1" />
        {acts}
      </footer>
    </section>
  );
}
