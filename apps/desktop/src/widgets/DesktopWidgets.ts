// oxlint-disable effecttsgo/global-timers -- The move debounce runs in Electron window callbacks outside Effect fibers.
import {
  DESKTOP_WIDGET_KINDS,
  type DesktopWidgetEvent,
  type DesktopWidgetKind,
  type DesktopWidgetPlacement,
  type DesktopWidgetPosition,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as IpcChannels from "../ipc/channels.ts";
import { type Rect, anchoredBounds, initialBounds, placementOf } from "./widgetLayout.ts";

/**
 * Project Board fork: the always-on-top desktop widgets. Each is a small frameless window showing
 * only what the main window publishes for it; what is done there goes back to the main window,
 * which runs it. The widget never connects to a server itself.
 */
export class DesktopWidgets extends Context.Service<
  DesktopWidgets,
  { readonly hideAll: Effect.Effect<void> }
>()("@t3tools/desktop/widgets/DesktopWidgets") {}

interface Widget {
  readonly window: Electron.BrowserWindow;
  placement: DesktopWidgetPlacement;
  moveTimer: ReturnType<typeof setTimeout> | undefined;
  /** The bounds the widget last set itself, so its own resizing is not taken for a move. */
  own: Rect | null;
}

const START_SIZE = { width: 260, height: 48 };
const isKind = (value: unknown): value is DesktopWidgetKind =>
  DESKTOP_WIDGET_KINDS.includes(value as DesktopWidgetKind);
const isPosition = (value: unknown): value is DesktopWidgetPosition =>
  typeof value === "object" &&
  value !== null &&
  Number.isFinite((value as DesktopWidgetPosition).x) &&
  Number.isFinite((value as DesktopWidgetPosition).y);

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const widgets = new Map<DesktopWidgetKind, Widget>();
  const states = new Map<DesktopWidgetKind, unknown>();
  const watchedMains = new WeakSet<Electron.BrowserWindow>();
  const preloadPath = environment.path.join(environment.dirname, "widget-preload.cjs");
  const darwin = environment.platform === "darwin";
  const runSync = Effect.runSyncWith(yield* Effect.context<never>());

  const mainWindow = () =>
    runSync(electronWindow.main).pipe(Option.filter((window) => !window.isDestroyed()));
  const fromMain = (event: Electron.IpcMainEvent) =>
    mainWindow().pipe(
      Option.exists(
        (main) =>
          main.webContents.id === event.sender.id &&
          main.webContents.mainFrame === event.senderFrame,
      ),
    );
  const widgetOf = (event: Electron.IpcMainEvent) => {
    for (const [kind, widget] of widgets) {
      if (!widget.window.isDestroyed() && widget.window.webContents.id === event.sender.id) {
        return { kind, widget };
      }
    }
    return null;
  };
  const tellMain = (event: DesktopWidgetEvent) => {
    const main = mainWindow();
    if (Option.isSome(main)) main.value.webContents.send(IpcChannels.WIDGET_EVENT_CHANNEL, event);
  };
  const workAreaOf = (bounds: Rect) => Electron.screen.getDisplayMatching(bounds).workArea;

  // A global shortcut per widget kind (Tack's Summon), set by the main window.
  const shortcuts = new Map<DesktopWidgetKind, string>();
  const summon = (kind: DesktopWidgetKind) => {
    const widget = widgets.get(kind);
    if (widget === undefined || widget.window.isDestroyed()) return;
    // Summoned to type in: unlike its quiet appearance, it takes focus.
    widget.window.show();
    widget.window.focus();
    widget.window.webContents.send(IpcChannels.WIDGET_SUMMON_CHANNEL);
  };
  const setShortcut = (kind: DesktopWidgetKind, accelerator: string | null) => {
    const previous = shortcuts.get(kind);
    if (previous === accelerator) {
      // A reloaded main window asks again: it still holds, so say so.
      if (accelerator !== null) tellMain({ kind, type: "shortcut", accelerator, registered: true });
      return;
    }
    if (previous !== undefined) {
      Electron.globalShortcut.unregister(previous);
      shortcuts.delete(kind);
    }
    if (accelerator === null) return;
    let registered = false;
    try {
      // A quick unregister and register again can leave this app's own hold in place: clear it first.
      if (Electron.globalShortcut.isRegistered(accelerator)) {
        Electron.globalShortcut.unregister(accelerator);
      }
      registered =
        Electron.globalShortcut.register(accelerator, () => summon(kind)) ||
        Electron.globalShortcut.isRegistered(accelerator);
    } catch {
      registered = false;
    }
    if (registered) shortcuts.set(kind, accelerator);
    tellMain({ kind, type: "shortcut", accelerator, registered });
  };

  const hide = (kind: DesktopWidgetKind) => {
    const widget = widgets.get(kind);
    widgets.delete(kind);
    if (widget !== undefined && !widget.window.isDestroyed()) widget.window.destroy();
  };

  const show = (kind: DesktopWidgetKind, saved: DesktopWidgetPosition | null) => {
    const existing = widgets.get(kind);
    if (existing !== undefined && !existing.window.isDestroyed()) {
      existing.window.showInactive();
      return;
    }
    const primary = Electron.screen.getPrimaryDisplay().workArea;
    const bounds = initialBounds(
      kind,
      saved,
      START_SIZE,
      Electron.screen.getAllDisplays().map((display) => display.workArea),
      primary,
    );
    const window = new Electron.BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      ...(darwin ? { type: "panel" as const } : {}),
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const widget: Widget = {
      window,
      placement: placementOf(bounds, workAreaOf(bounds)),
      moveTimer: undefined,
      own: bounds,
    };
    widgets.set(kind, widget);
    window.setAlwaysOnTop(true, darwin ? "floating" : "normal");
    if (darwin) {
      window.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    }
    // Widgets show the main window's state: with it gone they would show a stale one.
    const main = mainWindow();
    if (Option.isSome(main) && !watchedMains.has(main.value)) {
      watchedMains.add(main.value);
      main.value.once("closed", () => {
        for (const open of Array.from(widgets.keys())) hide(open);
      });
    }
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.once("ready-to-show", () => window.showInactive());
    // Placement follows the person's moves, not the widget's own growing and shrinking.
    window.on("move", () => {
      clearTimeout(widget.moveTimer);
      widget.moveTimer = setTimeout(() => {
        if (window.isDestroyed()) return;
        const current = window.getBounds();
        if (widget.own !== null && widget.own.x === current.x && widget.own.y === current.y) return;
        widget.own = null;
        widget.placement = placementOf(current, workAreaOf(current));
        window.webContents.send(IpcChannels.WIDGET_PLACEMENT_CHANNEL, widget.placement);
        tellMain({ kind, type: "moved", position: { x: current.x, y: current.y } });
      }, 250);
    });
    window.once("closed", () => {
      clearTimeout(widget.moveTimer);
      if (widgets.get(kind) === widget) {
        widgets.delete(kind);
        tellMain({ kind, type: "closed" });
      }
    });
    void window.loadURL(`${getDesktopUrl(environment.isDevelopment)}widget.html#${kind}`);
  };

  const listeners: Array<
    readonly [string, (event: Electron.IpcMainEvent, ...args: unknown[]) => void]
  > = [
    [
      IpcChannels.WIDGET_SHOW_CHANNEL,
      (event, kind, position) => {
        if (fromMain(event) && isKind(kind)) show(kind, isPosition(position) ? position : null);
      },
    ],
    [
      IpcChannels.WIDGET_HIDE_CHANNEL,
      (event, kind) => {
        if (fromMain(event) && isKind(kind)) hide(kind);
      },
    ],
    [
      IpcChannels.WIDGET_PUBLISH_CHANNEL,
      (event, kind, state) => {
        if (!fromMain(event) || !isKind(kind)) return;
        states.set(kind, state);
        const widget = widgets.get(kind);
        if (widget !== undefined && !widget.window.isDestroyed()) {
          widget.window.webContents.send(IpcChannels.WIDGET_STATE_CHANNEL, state);
        }
      },
    ],
    [
      IpcChannels.WIDGET_READY_CHANNEL,
      (event) => {
        const found = widgetOf(event);
        if (found === null) return;
        found.widget.window.webContents.send(
          IpcChannels.WIDGET_PLACEMENT_CHANNEL,
          found.widget.placement,
        );
        if (states.has(found.kind)) {
          found.widget.window.webContents.send(
            IpcChannels.WIDGET_STATE_CHANNEL,
            states.get(found.kind),
          );
        }
      },
    ],
    [
      IpcChannels.WIDGET_SEND_CHANNEL,
      (event, payload) => {
        const found = widgetOf(event);
        if (found === null || typeof payload !== "object" || payload === null) return;
        const { action, focusMain } = payload as { action: unknown; focusMain?: unknown };
        if (focusMain === true) {
          const main = mainWindow();
          if (Option.isSome(main)) {
            if (main.value.isMinimized()) main.value.restore();
            main.value.show();
            main.value.focus();
          }
        }
        tellMain({ kind: found.kind, type: "action", action });
      },
    ],
    [
      IpcChannels.WIDGET_RESIZE_CHANNEL,
      (event, size) => {
        const found = widgetOf(event);
        if (found === null || typeof size !== "object" || size === null) return;
        const { width, height } = size as { width: unknown; height: unknown };
        if (typeof width !== "number" || typeof height !== "number") return;
        if (!Number.isFinite(width) || !Number.isFinite(height)) return;
        const { window, placement } = found.widget;
        const current = window.getBounds();
        const next = anchoredBounds(current, { width, height }, placement, workAreaOf(current));
        if (
          next.x === current.x &&
          next.y === current.y &&
          next.width === current.width &&
          next.height === current.height
        ) {
          return;
        }
        found.widget.own = next;
        window.setBounds(next);
      },
    ],
    [
      IpcChannels.WIDGET_CLOSE_CHANNEL,
      (event) => {
        const found = widgetOf(event);
        if (found !== null) found.widget.window.close();
      },
    ],
    [
      IpcChannels.WIDGET_SHORTCUT_CHANNEL,
      (event, kind, accelerator) => {
        if (!fromMain(event) || !isKind(kind)) return;
        setShortcut(
          kind,
          typeof accelerator === "string" && accelerator !== "" ? accelerator : null,
        );
      },
    ],
  ];

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      for (const [channel, listener] of listeners) Electron.ipcMain.on(channel, listener);
    }),
    () =>
      Effect.sync(() => {
        for (const [channel, listener] of listeners)
          Electron.ipcMain.removeListener(channel, listener);
        for (const accelerator of shortcuts.values())
          Electron.globalShortcut.unregister(accelerator);
        shortcuts.clear();
        for (const kind of Array.from(widgets.keys())) hide(kind);
      }),
  );

  return DesktopWidgets.of({
    hideAll: Effect.sync(() => {
      for (const kind of Array.from(widgets.keys())) hide(kind);
    }),
  });
});

export const layer = Layer.effect(DesktopWidgets, make);
