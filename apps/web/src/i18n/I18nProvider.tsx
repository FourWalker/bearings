import { GTProvider } from "gt-react";
import { useSyncExternalStore, type ReactNode } from "react";

import { getFormattingLocale, getI18nSnapshot, persistGTLocale, subscribeI18n } from "./runtime";

const reloadToSetting = (state: { readonly locale: string }) => persistGTLocale(state.locale);

export function useFormattingLocale(): string | undefined {
  return useSyncExternalStore(subscribeI18n, getFormattingLocale);
}

const keepLocale = () => undefined;

/** `saves={false}`: a desktop widget window, which follows the main window's language. */
export function I18nProvider({
  children,
  saves = true,
}: {
  readonly children: ReactNode;
  readonly saves?: boolean;
}) {
  const { locale, translations } = useSyncExternalStore(subscribeI18n, getI18nSnapshot);
  return (
    <GTProvider
      locale={locale}
      translations={translations}
      _reload={saves ? reloadToSetting : keepLocale}
    >
      {children}
    </GTProvider>
  );
}
