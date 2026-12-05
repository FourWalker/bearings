import type { DesktopWidgetHostBridge, DesktopWidgetKind } from "@t3tools/contracts";
import { contextBridge, ipcRenderer } from "electron";

import {
  WIDGET_CLOSE_CHANNEL,
  WIDGET_PLACEMENT_CHANNEL,
  WIDGET_READY_CHANNEL,
  WIDGET_RESIZE_CHANNEL,
  WIDGET_SEND_CHANNEL,
  WIDGET_STATE_CHANNEL,
  WIDGET_SUMMON_CHANNEL,
} from "./ipc/channels.ts";

// Project Board fork: the bridge of a desktop widget window. The window's URL hash names its kind.
const kind: DesktopWidgetKind = window.location.hash === "#tack" ? "tack" : "status";

function listen<T>(channel: string, listener: (value: T) => void) {
  const wrapped = (_event: Electron.IpcRendererEvent, value: unknown) => listener(value as T);
  ipcRenderer.on(channel, wrapped);
  // The main process sends the last state and placement once the page listens.
  ipcRenderer.send(WIDGET_READY_CHANNEL);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

contextBridge.exposeInMainWorld("desktopWidget", {
  kind,
  onState: (listener) => listen(WIDGET_STATE_CHANNEL, listener),
  onPlacement: (listener) => listen(WIDGET_PLACEMENT_CHANNEL, listener),
  send: (action, options) =>
    ipcRenderer.send(WIDGET_SEND_CHANNEL, { action, focusMain: options?.focusMain === true }),
  resize: (size) => ipcRenderer.send(WIDGET_RESIZE_CHANNEL, size),
  close: () => ipcRenderer.send(WIDGET_CLOSE_CHANNEL),
  onSummon: (listener) => {
    const wrapped = () => listener();
    ipcRenderer.on(WIDGET_SUMMON_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(WIDGET_SUMMON_CHANNEL, wrapped);
    };
  },
} satisfies DesktopWidgetHostBridge);
