import { onLocaleChange, setLocale } from "gt-react";

import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { DEFAULT_LOCALE, resolveWebLocaleSelection } from "./locales";

const listeners = new Set<() => void>();
let formattingLocale: string | undefined;
let requested: ReturnType<typeof resolveWebLocaleSelection> | undefined;
let pending = Promise.resolve();
let started = false;

async function activate(selection: ReturnType<typeof resolveWebLocaleSelection>): Promise<void> {
  let next = selection.formattingLocale;
  try {
    await setLocale(selection.catalogLocale);
  } catch (error) {
    if (requested !== selection) return;
    console.warn("Could not load language", selection.catalogLocale, error);
    // A failed switch keeps the working catalog. On startup a stale cookie isn't a loaded catalog.
    if (started) return;
    await setLocale(DEFAULT_LOCALE);
    next = undefined;
  }
  if (requested !== selection) return;
  started = true;
  applyFormatting(next);
}

function applyFormatting(next: string | undefined) {
  if (formattingLocale === next) return;
  formattingLocale = next;
  for (const listener of listeners) listener();
}

function requestLocale(selection: ReturnType<typeof resolveWebLocaleSelection>): void {
  if (
    requested?.catalogLocale === selection.catalogLocale &&
    requested.formattingLocale === selection.formattingLocale
  )
    return;
  requested = selection;
  pending = activate(selection);
}

function applyLanguageSetting(): void {
  // Not desktopBridge.getSystemLocale(): that is the regional/time locale, not the UI language.
  requestLocale(
    resolveWebLocaleSelection(
      getClientSettings().language,
      navigator.languages,
      window.desktopBridge?.getPreferredSystemLanguages(),
    ),
  );
}

function listenForLocaleChanges(): void {
  // GT notifies the provider before setLocale resolves; the same catalog can also change region without notifying.
  onLocaleChange((locale) => {
    if (requested?.catalogLocale === locale) applyFormatting(requested.formattingLocale);
  });
}

/**
 * Project Board fork: a desktop widget window has no settings of its own (reading them would open
 * a server connection). It follows the language the main window sends.
 */
export function startWidgetI18n(language: string): void {
  listenForLocaleChanges();
  followWidgetLanguage(language);
}

export function followWidgetLanguage(language: string): void {
  requestLocale(resolveWebLocaleSelection(language, navigator.languages));
}

export function startI18n(): void {
  listenForLocaleChanges();
  subscribeClientSettings(applyLanguageSetting);
  window.addEventListener("languagechange", applyLanguageSetting);
  applyLanguageSetting();
}

export async function whenLocaleReady(): Promise<void> {
  // Settings hydration can supersede the initial selection while its catalog loads.
  let current;
  do {
    current = pending;
    await current;
  } while (current !== pending);
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getFormattingLocale(): string | undefined {
  return formattingLocale;
}
