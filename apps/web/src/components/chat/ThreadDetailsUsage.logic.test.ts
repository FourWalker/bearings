import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshot,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  claudeProMultiple,
  poolSources,
  resolveProBaseline,
  summarizeThreadTokens,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("claudeAgent");

function limitsAt(usedPercent: number): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T13:17:00.000Z",
      },
    ],
  };
}

const unsupported: ServerProviderUsageLimits = {
  checkedAt,
  windows: [],
  unavailable: { reason: "unsupported" },
};

function claudeInstance(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId,
    driver: claude,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      type: "customEndpoint",
      label: "Custom API endpoint",
      endpoint: "http://127.0.0.1:8317",
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

interface HubAccountInput {
  readonly id: string;
  readonly driver?: ProviderDriverKind;
  readonly models?: readonly string[];
  readonly limits: ServerProviderUsageLimits;
}

function hub(
  label: string,
  accounts: readonly HubAccountInput[],
  origin = "http://127.0.0.1:8317",
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(label),
    kind: "cliproxy",
    label,
    origin,
    checkedAt,
    accounts: accounts.map((account) => ({
      id: account.id,
      driver: account.driver ?? claude,
      ...(account.models ? { models: account.models } : {}),
      usageLimits: account.limits,
    })),
  };
}

function shown(
  own: ServerProviderUsageLimits,
  sources: readonly UsageLimitSourceSnapshot[],
  model: string | null,
) {
  const resolved = resolveThreadDetailsLimits(
    instanceId,
    model,
    [claudeInstance(own)],
    sources,
    now,
  );
  if (resolved?.kind !== "pool") return resolved;
  return {
    kind: resolved.kind,
    rows: resolved.windows.map((window) => ({
      label: window.label,
      left: window.remainingPercent,
      accounts: window.members.length,
      from: poolSources(window),
    })),
  };
}

describe("resolveThreadDetailsLimits", () => {
  it("keeps an instance's failed reading instead of a hub it is not sent to", () => {
    const failed: ServerProviderUsageLimits = {
      checkedAt,
      windows: [],
      unavailable: { reason: "probeFailed" },
    };
    const direct = { ...claudeInstance(failed), auth: { status: "authenticated" as const } };
    const elsewhere = claudeInstance(unsupported);
    const readableHub = hub("Hub", [{ id: "a.json", limits: limitsAt(20) }]);
    const otherHub = hub("Other", [{ id: "a.json", limits: limitsAt(20) }], "http://hub");
    expect(resolveThreadDetailsLimits(instanceId, null, [direct], [readableHub], now)).toEqual({
      kind: "instance",
      limits: failed,
    });
    expect(resolveThreadDetailsLimits(instanceId, null, [elsewhere], [otherHub], now)).toEqual({
      kind: "instance",
      limits: unsupported,
    });
  });

  it("pools only the accounts the hub routes the model to, even of another driver", () => {
    const sources = [
      hub("Hub", [
        { id: "a.json", models: ["claude-opus-5-5"], limits: limitsAt(10) },
        { id: "c.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) },
      ]),
    ];
    expect(shown(unsupported, sources, "gpt-5.6-sol[1m]")).toEqual({
      kind: "pool",
      rows: [{ label: "Session", left: 70, accounts: 1, from: { hubs: ["Hub"], signedIn: false } }],
    });
  });
});

describe("resolveThreadHttpQuotas", () => {
  it("shows only the quota accounts bound to the thread's provider instance", () => {
    const window = { id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 35 } as const;
    const source: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("quota"),
      kind: "http",
      label: "Quota server",
      checkedAt,
      accounts: [],
      quotaAccounts: [
        { id: "bound", label: "Work plan", providerInstanceId: instanceId, windows: [window] },
        { id: "unbound", label: "Unbound", windows: [window] },
        {
          id: "other",
          label: "Other plan",
          providerInstanceId: ProviderInstanceId.make("other"),
          windows: [window],
        },
      ],
    };
    expect(
      resolveThreadHttpQuotas(instanceId, [source]).map((quota) => quota.accountLabel),
    ).toEqual(["Work plan"]);
    expect(resolveThreadHttpQuotas(null, [source])).toEqual([]);
  });
});

describe("summarizeThreadTokens", () => {
  it("adds every turn's own ledger and keeps the last prompt's", () => {
    const summary = summarizeThreadTokens([
      {
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: true,
          inputTokens: 1000,
          outputTokens: 200,
          cachedInputTokens: 800,
          otherUsage: { inputTokens: 50, outputTokens: 10 },
        },
      },
      {},
      {
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "complete",
          hasSubagents: false,
          localCommand: true,
          inputTokens: 9,
          outputTokens: 9,
        },
      },
      {
        turnTokenUsage: {
          usageScope: "main_agent",
          usageStatus: "partial",
          hasSubagents: false,
          inputTokens: 300,
        },
      },
    ]);
    expect(summary).toEqual({
      chat: { input: 1350, output: 210, cachedInput: 800 },
      lastPrompt: { input: 300, output: 0, cachedInput: 0 },
      incompleteTurns: 1,
    });
  });

  it("has nothing to say before any turn reports", () => {
    expect(summarizeThreadTokens([{}])).toBeNull();
  });
});

describe("resolveProBaseline", () => {
  const day = 24 * 60 * 60_000;

  it("reads Max 5x and 20x plans, and nothing else", () => {
    const at = (type: string, driver = claude) =>
      claudeProMultiple({ driver, auth: { status: "authenticated", type } });
    expect(at("max")).toBe(5);
    expect(at("claude_max_20x_subscription")).toBe(20);
    expect(at("pro")).toBeNull();
    expect(at("max", codex)).toBeNull();
  });

  it("scales each window to a Pro plan and splits the Pro week into daily shares", () => {
    // Day 3 of the weekly window: three daily shares (3/7 of a Pro week) are available so far.
    const resetsAt = new Date(now + 4 * day + 60_000).toISOString();
    const baseline = resolveProBaseline(
      [
        { id: "five_hour", usedPercent: 12, resetsAt: checkedAt },
        { id: "seven_day", usedPercent: 6, resetsAt },
      ],
      5,
      now,
    );
    expect(baseline?.session?.left).toBe(40);
    expect(baseline?.weekly?.left).toBe(70);
    // 30% of a Pro week used against 3 shares of 100/7: (300/7 - 30) / (100/7) = 0.9 of a share.
    expect(baseline?.today).toEqual({ left: 90, day: 3, endsAt: Date.parse(resetsAt) - 4 * day });
  });

  it("floors an exhausted Pro window and an overspent day at zero", () => {
    const baseline = resolveProBaseline(
      [{ id: "seven_day", usedPercent: 30, resetsAt: new Date(now + 6 * day).toISOString() }],
      5,
      now,
    );
    expect(baseline?.session).toBeNull();
    expect(baseline?.weekly?.left).toBe(0);
    expect(baseline?.today?.left).toBe(0);
  });
});
