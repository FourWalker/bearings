import type { DesktopWidgetHostBridge, DesktopWidgetPlacement } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowUpIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  GripVerticalIcon,
  LayoutGridIcon,
  MinusIcon,
  RotateCcwIcon,
  MessageCircleIcon,
} from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";

import { followWidgetLanguage } from "../../i18n/runtime";
import { TackAvatar, useTackLook } from "../board/TackAvatar";
import { applyWidgetTheme } from "./statusWidget.logic";
import {
  type TackWidgetAction,
  type TackWidgetState,
  NO_BOARD,
  inlineParts,
  markdownBlocks,
} from "./tackWidget.logic";

/**
 * Project Board fork: Tack on the desktop, in its own always-on-top window. A pill with Tack on
 * it, or the chat with chips to switch boards and No board for a quick job. Everything it shows
 * comes from the main window, which runs the chat.
 */
export function TackWidget(props: { readonly host: DesktopWidgetHostBridge }) {
  const gt = useGT();
  const { host } = props;
  const [state, setState] = useState<TackWidgetState | null>(null);
  const [placement, setPlacement] = useState<DesktopWidgetPlacement>({ up: true, right: true });
  const [open, setOpen] = useState(true);
  const [picker, setPicker] = useState(false);
  const [filter, setFilter] = useState("");
  const [draft, setDraft] = useState("");
  const [look] = useTackLook();
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [summoned, setSummoned] = useState(0);
  const send = (action: TackWidgetAction, focusMain = false) => host.send(action, { focusMain });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the widget's state and placement arrive over IPC from the desktop main process.
  useEffect(() => {
    const offState = host.onState((next) => setState(next as TackWidgetState));
    const offPlacement = host.onPlacement(setPlacement);
    return () => {
      offState();
      offPlacement();
    };
  }, [host]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the Summon Tack shortcut arrives over IPC from the desktop main process.
  useEffect(
    () =>
      host.onSummon(() => {
        setOpen(true);
        setSummoned((count) => count + 1);
      }),
    [host],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the cursor in the message box once the summoned chat has rendered.
  useEffect(() => {
    if (summoned > 0) inputRef.current?.focus();
  }, [summoned]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the native window the size its content needs.
  useEffect(() => {
    const element = rootRef.current;
    if (element === null) return;
    return observeResize(element, () => {
      const box = element.getBoundingClientRect();
      host.resize({ width: Math.ceil(box.width) + 2, height: Math.ceil(box.height) + 2 });
    });
  }, [host]);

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

  const messageCount = state?.bubbles.length ?? 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the newest message in view as the chat grows.
  useEffect(() => {
    const body = bodyRef.current;
    if (body !== null) body.scrollTop = body.scrollHeight;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new message, or reopening the chat, scrolls to the newest one.
  }, [messageCount, open]);

  if (state === null) return <div ref={rootRef} data-widget-root />;

  const none = state.current === NO_BOARD;
  const contextOf = (key: string) => state.contexts.find((context) => context.key === key);
  const currentName = contextOf(state.current)?.name ?? gt("No board");
  // The desktop never idles Tack on a loop: it reacts, then rests.
  const motion = look.motion === "full" ? "calm" : look.motion;
  const avatar = (scale: number) => (
    <TackAvatar skin={look.skin} motion={motion} mood={state.mood} scale={scale} />
  );
  const submit = () => {
    const text = draft.trim();
    if (text === "" || !state.canAsk || state.busy) return;
    send({ type: "send", text });
    setDraft("");
  };
  const choose = (key: string) => {
    send({ type: "switch", key });
    setPicker(false);
    setFilter("");
  };

  if (!open) {
    return (
      <div
        ref={rootRef}
        data-widget-root
        data-up={placement.up ? "" : undefined}
        data-right={placement.right ? "" : undefined}
      >
        <div data-widget-pill data-tack-pill>
          <span data-widget-grip aria-label={gt("Drag to move")}>
            <GripVerticalIcon aria-hidden />
          </span>
          <button
            type="button"
            data-widget-sum
            aria-label={gt("Ask Tack, {context}", { context: currentName })}
            onClick={() => setOpen(true)}
          >
            <span data-tack-pill-avatar>{avatar(2)}</span>
            <span data-tack-ask>{gt("Ask Tack")}</span>
            <span data-tack-context>{currentName}</span>
            {state.busy || state.waiting ? (
              <span data-tack-busy={state.waiting ? "wait" : "work"} aria-hidden />
            ) : null}
          </button>
        </div>
      </div>
    );
  }

  const starters = none
    ? [gt("Look something up for me"), gt("Explain an error message"), gt("Write a quick script")]
    : [gt("What is in progress?"), gt("What is blocked?"), gt("What should I pick up next?")];
  const query = filter.trim().toLowerCase();
  const boards = state.contexts.filter(
    (context) =>
      context.key !== NO_BOARD && (query === "" || context.name.toLowerCase().includes(query)),
  );
  const groups = [...new Set(boards.map((context) => context.environment ?? ""))];

  return (
    <div
      ref={rootRef}
      data-widget-root
      data-up={placement.up ? "" : undefined}
      data-right={placement.right ? "" : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (picker) setPicker(false);
        else setOpen(false);
      }}
    >
      <section data-tack-card aria-label={gt("Tack")}>
        {look.skin === "emoji" ? null : <span data-tack-perch>{avatar(3)}</span>}
        <header data-tack-head>
          {look.skin === "emoji" ? avatar(1) : null}
          <span data-tack-name>{gt("Tack")}</span>
          <button
            type="button"
            data-tack-ctx
            aria-expanded={picker}
            aria-label={gt("Choose Tack's board")}
            onClick={() => setPicker(!picker)}
          >
            <span>{currentName}</span>
            <ChevronDownIcon aria-hidden />
          </button>
          <span className="flex-1" />
          <button
            type="button"
            data-widget-icon
            aria-label={gt("New conversation")}
            disabled={!state.hasThread}
            onClick={() => send({ type: "reset" })}
          >
            <RotateCcwIcon aria-hidden />
          </button>
          <button
            type="button"
            data-widget-icon
            aria-label={gt("Open as a thread")}
            disabled={!state.hasThread}
            onClick={() => send({ type: "open-thread" }, true)}
          >
            <ExternalLinkIcon aria-hidden />
          </button>
          <button
            type="button"
            data-widget-icon
            aria-label={gt("Minimize")}
            onClick={() => setOpen(false)}
          >
            <MinusIcon aria-hidden />
          </button>
        </header>
        <div data-tack-chips role="toolbar" aria-label={gt("Tack's board")}>
          {state.chips.map((key) => {
            const context = contextOf(key);
            if (context === undefined) return null;
            return (
              <button
                key={key}
                type="button"
                data-tack-chip={key === NO_BOARD ? "none" : "board"}
                aria-pressed={state.current === key}
                onClick={() => choose(key)}
              >
                {key === NO_BOARD ? (
                  <MessageCircleIcon aria-hidden />
                ) : (
                  <LayoutGridIcon aria-hidden />
                )}
                {context.name}
                {context.environment !== null ? (
                  <span data-widget-env>{context.environment}</span>
                ) : null}
              </button>
            );
          })}
          <button
            type="button"
            data-tack-chip="all"
            aria-expanded={picker}
            onClick={() => setPicker(!picker)}
          >
            {gt("All boards")}
            <ChevronDownIcon aria-hidden />
          </button>
        </div>
        {picker ? (
          <div data-tack-picker role="dialog" aria-label={gt("All boards")}>
            <input
              data-widget-reply
              value={filter}
              placeholder={gt("Find a board")}
              aria-label={gt("Find a board")}
              onChange={(event) => setFilter(event.target.value)}
              onKeyDown={(event) => {
                const first = boards[0];
                if (event.key === "Enter" && first !== undefined) choose(first.key);
              }}
            />
            <button type="button" aria-current={none} onClick={() => choose(NO_BOARD)}>
              <MessageCircleIcon aria-hidden />
              {gt("No board")}
              <span data-tack-hint>{gt("A quick chat, no board or project")}</span>
            </button>
            {groups.map((group) => (
              <Fragment key={group}>
                {group !== "" ? <div data-widget-kicker>{group}</div> : null}
                {boards
                  .filter((context) => (context.environment ?? "") === group)
                  .map((context) => (
                    <button
                      key={context.key}
                      type="button"
                      aria-current={state.current === context.key}
                      onClick={() => choose(context.key)}
                    >
                      <LayoutGridIcon aria-hidden />
                      {context.name}
                    </button>
                  ))}
              </Fragment>
            ))}
            {boards.length === 0 && query !== "" ? (
              <p data-widget-empty>{gt("No board matches")}</p>
            ) : null}
          </div>
        ) : null}
        <div ref={bodyRef} data-tack-body>
          {!state.canAsk ? (
            <p data-widget-muted>
              {state.unavailable === "no-folder"
                ? gt("No board needs a No project folder, and no connected server offers one.")
                : state.unavailable === "no-project"
                  ? gt("Tack cannot chat here: none of this board's workspaces is a T3 project.")
                  : gt("Tack cannot chat here: this server does not let you start chats.")}
            </p>
          ) : state.bubbles.length === 0 ? (
            <div data-tack-welcome>
              <p>
                {none
                  ? gt("I'm Tack. No board here: ask me to look something up or do a quick job.")
                  : gt(
                      "I'm Tack. I keep this board pinned together. Ask me what's on it, or tell me what to find and I'll put it on your screen.",
                    )}
              </p>
              <div data-tack-starters>
                {starters.map((starter) => (
                  <button
                    key={starter}
                    type="button"
                    onClick={() => send({ type: "send", text: starter })}
                  >
                    {starter}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            state.bubbles.map((bubble) => (
              <div key={bubble.id} data-tack-bubble={bubble.role}>
                {bubble.role === "user" ? bubble.text : <Markdown text={bubble.text} />}
              </div>
            ))
          )}
          {state.approval !== null && state.approval.canAnswer ? (
            <div data-tack-approval>
              <span>{gt("Tack wants to run")}</span>
              <pre data-widget-cmd>{state.approval.detail}</pre>
              <div>
                <button
                  type="button"
                  data-widget-btn
                  onClick={() =>
                    send({
                      type: "approve",
                      requestId: state.approval!.requestId,
                      decision: "decline",
                    })
                  }
                >
                  {gt("Decline", { $context: "verb, response to an approval request" })}
                </button>
                <button
                  type="button"
                  data-widget-btn="primary"
                  onClick={() =>
                    send({
                      type: "approve",
                      requestId: state.approval!.requestId,
                      decision: "accept",
                    })
                  }
                >
                  {gt("Approve", { $context: "verb, response to an approval request" })}
                </button>
              </div>
            </div>
          ) : state.busy ? (
            <p data-widget-muted>
              {none ? gt("Tack is on it…") : gt("Tack is checking the board…")}
            </p>
          ) : null}
        </div>
        <form
          data-tack-compose
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <textarea
            ref={inputRef}
            rows={1}
            value={draft}
            disabled={!state.canAsk}
            aria-label={none ? gt("Message to Tack") : gt("Message to the Board Assistant")}
            placeholder={none ? gt("Ask Tack anything…") : gt("Ask Tack about this board…")}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              submit();
            }}
          />
          <button
            type="submit"
            data-tack-send
            aria-label={gt("Send")}
            disabled={!state.canAsk || state.busy || draft.trim() === ""}
          >
            <ArrowUpIcon aria-hidden />
          </button>
        </form>
      </section>
    </div>
  );
}

function Markdown(props: { readonly text: string }) {
  const line = (text: string) =>
    inlineParts(text).map((part) =>
      part.kind === "bold" ? (
        <b key={part.at}>{part.text}</b>
      ) : part.kind === "code" ? (
        <code key={part.at}>{part.text}</code>
      ) : (
        <Fragment key={part.at}>{part.text}</Fragment>
      ),
    );
  return (
    <>
      {markdownBlocks(props.text).map((block) =>
        block.kind === "p" ? (
          <p key={block.id}>{line(block.text)}</p>
        ) : block.kind === "code" ? (
          <pre key={block.id} data-widget-cmd>
            {block.text}
          </pre>
        ) : block.kind === "ul" ? (
          <ul key={block.id}>
            {block.items.map((item) => (
              <li key={item.id}>{line(item.text)}</li>
            ))}
          </ul>
        ) : (
          <ol key={block.id}>
            {block.items.map((item) => (
              <li key={item.id}>{line(item.text)}</li>
            ))}
          </ol>
        ),
      )}
    </>
  );
}
