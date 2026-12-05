import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type WidgetChat,
  type WidgetStatusInput,
  groupOf,
  needsYouKey,
  planPreviewOf,
  widgetStatusOf,
} from "./statusWidget.logic";

const runtime = (status: NonNullable<WidgetStatusInput["runtime"]>["status"]) => ({
  status,
  providerName: "Claude Code",
  providerInstanceId: ProviderInstanceId.make("claude"),
  activeRunId: null,
  lastError: null,
  updatedAt: "2026-12-06T10:00:00.000Z",
});
const idle: WidgetStatusInput = {
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
  interactionMode: "default",
  latestRun: null,
  runtime: null,
};

describe("widgetStatusOf", () => {
  it("leaves settled chats out", () => {
    expect(widgetStatusOf(idle)).toBeNull();
    expect(widgetStatusOf({ ...idle, runtime: runtime("idle") })).toBeNull();
  });

  it("puts what the person must answer first, even while the chat runs", () => {
    const running = { ...idle, runtime: runtime("running") };
    expect(widgetStatusOf({ ...running, hasPendingApprovals: true })).toBe("approval");
    expect(widgetStatusOf({ ...running, hasPendingUserInput: true })).toBe("input");
    expect(widgetStatusOf({ ...running, pendingGuestMessageCount: 2 })).toBe("request");
    expect(widgetStatusOf({ ...running, pendingSubagentRequest: "user_input" })).toBe("input");
  });

  it("tells working, connecting and waiting on another chat apart", () => {
    expect(widgetStatusOf({ ...idle, runtime: runtime("running") })).toBe("working");
    expect(widgetStatusOf({ ...idle, runtime: runtime("starting") })).toBe("connecting");
    expect(
      widgetStatusOf({ ...idle, runtime: runtime("running"), blockedOnThreadWait: true }),
    ).toBe("waiting");
  });

  it("blocks on a usage limit, and on a failure only until it is seen", () => {
    expect(
      widgetStatusOf({
        ...idle,
        runtime: { ...runtime("failed"), lastErrorClass: "usage_limit" },
      }),
    ).toBe("limited");
    const failedRun = {
      status: "failed",
      completedAt: "2026-12-06T10:00:00.000Z",
    } as unknown as WidgetStatusInput["latestRun"];
    expect(widgetStatusOf({ ...idle, latestRun: failedRun })).toBe("failed");
    expect(
      widgetStatusOf({ ...idle, latestRun: failedRun, lastVisitedAt: "2026-12-06T10:05:00.000Z" }),
    ).toBeNull();
  });
});

describe("groupOf", () => {
  it("sorts each status into needs you, working or blocked", () => {
    expect(["approval", "input", "request", "plan"].map((s) => groupOf(s as never))).toEqual([
      "needs",
      "needs",
      "needs",
      "needs",
    ]);
    expect(groupOf("waiting")).toBe("work");
    expect(groupOf("limited")).toBe("blocked");
  });
});

describe("needsYouKey", () => {
  const chat = (key: string, status: WidgetChat["status"]) =>
    ({ key, status }) as unknown as WidgetChat;

  it("changes when a new chat needs you, not when one starts working", () => {
    const one = needsYouKey({ chats: [chat("a", "input")], pins: [] });
    expect(needsYouKey({ chats: [chat("a", "input"), chat("b", "working")], pins: [] })).toBe(one);
    expect(needsYouKey({ chats: [chat("a", "input"), chat("b", "approval")], pins: [] })).not.toBe(
      one,
    );
  });
});

describe("planPreviewOf", () => {
  it("takes the title and the first steps as plain text", () => {
    expect(
      planPreviewOf(
        "# Desktop widget\n\nSome intro **bold**.\n\n1. Window in the desktop app\n- [ ] Main window sends `state`\n\n```ts\ncode()\n```\n- Pop-out card",
      ),
    ).toEqual({
      title: "Desktop widget",
      lines: ["Some intro bold.", "Window in the desktop app", "Main window sends state"],
    });
  });
});
