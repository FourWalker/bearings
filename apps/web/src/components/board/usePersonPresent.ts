import { useSyncExternalStore } from "react";

/** A visible page nobody has touched for this long is a screen left on, not a person reading. */
const AWAY_AFTER_MS = 5 * 60_000;
const INPUTS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;

let lastInput = Date.now();
let present = true;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const settle = () => {
  clearTimeout(timer);
  const left = lastInput + AWAY_AFTER_MS - Date.now();
  const next = document.visibilityState === "visible" && left > 0;
  if (next) timer = setTimeout(settle, left);
  if (next === present) return;
  present = next;
  for (const notify of listeners) notify();
};
const touch = () => {
  lastInput = Date.now();
  if (!present) settle();
};
/** Coming back to the page is an act of its own, before any key or pointer. */
const shown = () => (document.visibilityState === "visible" ? touch() : settle());

const subscribe = (notify: () => void) => {
  if (listeners.size === 0) {
    lastInput = Date.now();
    for (const type of INPUTS) window.addEventListener(type, touch, { passive: true });
    document.addEventListener("visibilitychange", shown);
    settle();
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (listeners.size > 0) return;
    clearTimeout(timer);
    for (const type of INPUTS) window.removeEventListener(type, touch);
    document.removeEventListener("visibilitychange", shown);
  };
};

/**
 * Whether the person is at this page. Only then does a read count as a visit: a board left open
 * overnight would otherwise keep moving "since you were last here" forward with nobody there.
 */
export const usePersonPresent = () =>
  useSyncExternalStore(
    subscribe,
    () => present,
    () => true,
  );
