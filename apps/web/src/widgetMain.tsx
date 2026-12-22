import "./i18n/initializeI18n";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "./index.css";
import "./components/desktopWidget/desktopWidget.css";
import { StatusWidget } from "./components/desktopWidget/StatusWidget";
import { TackWidget } from "./components/desktopWidget/TackWidget";
import { I18nProvider } from "./i18n/I18nProvider";
import { startWidgetI18n } from "./i18n/runtime";

// Project Board fork: a desktop widget window. It starts no app services and connects to no
// server; it renders what the main window publishes through `window.desktopWidget`, theme and
// language included.
const root = document.getElementById("t3-widget");
const host = window.desktopWidget;
if (root && host) {
  // English until the main window sends its language with the first state.
  startWidgetI18n("en");
  createRoot(root).render(
    <I18nProvider>
      {host.kind === "status" ? <StatusWidget host={host} /> : <TackWidget host={host} />}
    </I18nProvider>,
  );
}
