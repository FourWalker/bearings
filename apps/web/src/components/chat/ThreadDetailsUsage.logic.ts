import {
  EnvironmentId,
  type OrchestrationV2ProviderTurn,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  collectProviderUsageLimits,
  displayLimitWindows,
  hubRoutes,
  instanceHubs,
  sortUsageWindows,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

export type ThreadDetailsLimits =
  | { readonly kind: "instance"; readonly limits: ServerProviderUsageLimits }
  | { readonly kind: "pool"; readonly windows: readonly LimitPoolWindow[] };

// collectLimitAccounts keys its input by environment; the card reads one, so any id serves.
const CARD_ENVIRONMENT = EnvironmentId.make("thread-details");

export function resolveThreadDetailsLimits(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (!provider) return null;
  const report = collectProviderUsageLimits(provider.instanceId, providers, sources, now, model);
  // Only this instance's data: the report keeps one instance per login, and any other entry may be
  // a different login or workspace, so fall back to the instance's own snapshot.
  const fallbackOwn = provider.usageLimits;
  const fallbackWindows = fallbackOwn
    ? sortUsageWindows(provider.driver, fallbackOwn.windows)
    : undefined;
  const own =
    report?.accounts.find((entry) => entry.instanceId === provider.instanceId)?.limits ??
    (fallbackOwn && fallbackWindows !== fallbackOwn.windows
      ? { ...fallbackOwn, windows: fallbackWindows! }
      : fallbackOwn);
  if (!own) return null;
  const hubs = instanceHubs(provider, sources);
  if (limitsNotice(own) === null || hubs.length === 0) return { kind: "instance", limits: own };
  // An instance sent to a hub reads no limits of its own; its hub pools the accounts it spends.
  return hubPool(provider.driver, model, providers, hubs, now) ?? { kind: "instance", limits: own };
}

export function resolveThreadHttpQuotas(
  providerInstanceId: ProviderInstanceId | null,
  sources: UsageLimitSourceSnapshots,
) {
  if (providerInstanceId === null) return [];
  return sources.flatMap((source) =>
    source.kind === "http"
      ? (source.quotaAccounts ?? []).flatMap((account) =>
          account.providerInstanceId === providerInstanceId
            ? account.windows.map((window) => ({
                key: JSON.stringify([source.id, account.id, window.id]),
                accountLabel: account.label,
                window,
              }))
            : [],
        )
      : [],
  );
}

export function nextPoolReset(window: LimitPoolWindow, now: number) {
  const pooled = window.members.length > 1;
  return (
    window.resets.find((reset) => reset.at > now && (!pooled || reset.restoresPercent > 0)) ?? null
  );
}

function hubPool(
  driver: ServerProvider["driver"],
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const routes = hubRoutes(sources, driver, model);
  const routed = sources.map((source) => ({
    ...source,
    accounts: source.accounts.filter(routes),
  }));
  const readable = routed
    .flatMap((source) => source.accounts)
    .filter((account) => limitsNotice(account.usageLimits) === null);
  if (readable.length === 0) return null;
  // A signed-in login joins the pool only as a fresher reading of an account the hub routes to.
  const signedIn = providers.filter((provider) =>
    readable.some(
      (account) =>
        account.driver === provider.driver &&
        account.workspaceId === provider.auth.workspaceId &&
        account.email !== undefined &&
        account.email.toLowerCase() === provider.auth.email?.toLowerCase(),
    ),
  );
  const presentations = new Map([
    [
      CARD_ENVIRONMENT,
      {
        entry: { target: { label: "" } },
        serverConfig: { providers: signedIn, usageLimitSources: routed },
      },
    ],
  ]);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  return pools.length > 0 ? { kind: "pool", windows: pools.flatMap(displayLimitWindows) } : null;
}

export function poolSources(window: Pick<LimitPoolWindow, "members">) {
  const hubs = window.members.flatMap(({ account }) =>
    account.environments.length === 0 && account.sourceLabel ? [account.sourceLabel] : [],
  );
  const signedIn = window.members.some(({ account }) => account.environments.length > 0);
  return { hubs: [...new Set(hubs)], signedIn };
}

export interface TokenTotals {
  readonly input: number;
  readonly output: number;
  readonly cachedInput: number;
}

export interface ThreadTokenSummary {
  readonly chat: TokenTotals;
  readonly lastPrompt: TokenTotals | null;
  /** Turns whose provider reported no or partial counts, so the totals are a floor. */
  readonly incompleteTurns: number;
}

/** Adds each provider turn's own ledger, subagents and compaction included. */
export function summarizeThreadTokens(
  turns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "turnTokenUsage">>,
): ThreadTokenSummary | null {
  let chat: TokenTotals = { input: 0, output: 0, cachedInput: 0 };
  let lastPrompt: TokenTotals | null = null;
  let incompleteTurns = 0;
  for (const { turnTokenUsage: usage } of turns) {
    if (usage === undefined || usage.localCommand) continue;
    if (usage.usageStatus !== "complete") incompleteTurns += 1;
    const turn = {
      input: (usage.inputTokens ?? 0) + (usage.otherUsage?.inputTokens ?? 0),
      output: (usage.outputTokens ?? 0) + (usage.otherUsage?.outputTokens ?? 0),
      cachedInput: usage.cachedInputTokens ?? 0,
    };
    if (turn.input === 0 && turn.output === 0) continue;
    chat = {
      input: chat.input + turn.input,
      output: chat.output + turn.output,
      cachedInput: chat.cachedInput + turn.cachedInput,
    };
    lastPrompt = turn;
  }
  return lastPrompt === null ? null : { chat, lastPrompt, incompleteTurns };
}

const DAY_MS = 24 * 60 * 60_000;
const WEEK_DAYS = 7;

/** How many Pro plans one Claude subscription holds, or null when it is not a Max plan. */
export function claudeProMultiple(provider: Pick<ServerProvider, "driver" | "auth"> | undefined) {
  if (provider?.driver !== "claudeAgent") return null;
  const type = provider.auth.type?.toLowerCase().replace(/[\s_-]+/g, "") ?? "";
  if (!type.includes("max")) return null;
  return type.includes("20") ? 20 : 5;
}

export interface ProBaselineWindow {
  /** Percent of a Pro plan's window left, 0 to 100. */
  readonly left: number;
  readonly resetsAt: number | null;
}

export interface ProBaselineToday {
  /** Percent of one day's Pro share left; above 100 carries unused share from earlier days. */
  readonly left: number;
  /** Day of the weekly window, 1 to 7. */
  readonly day: number;
  readonly endsAt: number;
}

export interface ProBaseline {
  readonly multiple: number;
  readonly session: ProBaselineWindow | null;
  readonly weekly: ProBaselineWindow | null;
  readonly today: ProBaselineToday | null;
}

/**
 * Reads a Max plan's limits as if it were Pro: a Pro window is 1/multiple of the Max one, and the
 * weekly Pro allowance is split into seven daily shares counted from the weekly window's start.
 */
export function resolveProBaseline(
  windows: ReadonlyArray<Pick<ServerProviderUsageWindow, "id" | "usedPercent" | "resetsAt">>,
  multiple: number,
  now: number,
): ProBaseline | null {
  const asPro = (id: string): (ProBaselineWindow & { readonly used: number }) | null => {
    const window = windows.find((entry) => entry.id === id);
    if (!window) return null;
    const used = window.usedPercent * multiple;
    const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
    return {
      used,
      left: Math.round(Math.max(0, Math.min(100, 100 - used))),
      resetsAt: Number.isFinite(resetsAt) ? resetsAt : null,
    };
  };
  const session = asPro("five_hour");
  const weekly = asPro("seven_day");
  if (session === null && weekly === null) return null;
  let today: ProBaselineToday | null = null;
  if (weekly?.resetsAt != null && weekly.resetsAt > now) {
    const start = weekly.resetsAt - WEEK_DAYS * DAY_MS;
    const day = Math.max(1, Math.min(WEEK_DAYS, Math.floor((now - start) / DAY_MS) + 1));
    const share = 100 / WEEK_DAYS;
    today = {
      left: Math.round(Math.max(0, ((day * share - weekly.used) / share) * 100)),
      day,
      endsAt: start + day * DAY_MS,
    };
  }
  const strip = (entry: typeof session) =>
    entry === null ? null : { left: entry.left, resetsAt: entry.resetsAt };
  return { multiple, session: strip(session), weekly: strip(weekly), today };
}
