import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as Scheduler from "../../scheduling/Scheduler.ts";
import { McpOAuthClient, type McpOAuthRefreshAhead } from "./client.ts";
import { McpUpstreamServers, type McpUpstreamServerKey } from "./servers.ts";

/**
 * Refresh five minutes before expiry: several polls fit inside the window, so one slow pass or
 * a short outage does not let a typical one-hour token lapse, and the token is not renewed
 * long before it is needed.
 */
export const REFRESH_LEAD_MS = 5 * 60_000;

/**
 * Look at the sign-ins once a minute. The scheduler ticks every five seconds, which would read
 * the secret store (a system keyring on some machines) that often for a deadline measured in
 * minutes; a minute still leaves four of the five lead minutes as slack.
 */
export const POLL_INTERVAL_MS = 60_000;

/** The first retry after a failed refresh waits a poll interval, then doubles. */
export const BACKOFF_BASE_MS = POLL_INTERVAL_MS;

/**
 * A prolonged outage is retried every half hour at most: often enough to recover well before
 * a day passes, rarely enough not to hammer an authorization server that is refusing us.
 */
export const BACKOFF_MAX_MS = 30 * 60_000;

/** Refreshes of different servers talk to different hosts; four at once bounds a burst. */
const SWEEP_CONCURRENCY = 4;

interface SignInState {
  /** Consecutive failed refreshes; zero after a success. */
  readonly failures: number;
  /** No attempt before this time, so a failing sign-in backs off instead of looping. */
  readonly retryAtMs: number;
  /** The lifetime of the last token this worker saw issued, to keep short tokens from thrashing. */
  readonly lifetimeMs: number | undefined;
}

const keyOf = ({ owner, server }: McpUpstreamServerKey) => `${owner}\u0000${server}`;

/** Delay after the `failures`-th consecutive failure: base, 2x base, 4x base, up to the cap. */
export const backoffDelayMs = (failures: number): number =>
  Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1));

/**
 * A token that lives less than twice the lead would be renewed on every poll, so the lead never
 * exceeds half of the lifetime the server last granted.
 */
export const leadFor = (lifetimeMs: number | undefined): number =>
  lifetimeMs === undefined
    ? REFRESH_LEAD_MS
    : Math.min(REFRESH_LEAD_MS, Math.floor(lifetimeMs / 2));

const unexpected = (server: string): McpOAuthRefreshAhead => ({
  state: "failed",
  reason: `Refreshing ${server}'s sign-in failed unexpectedly.`,
});

export const makeWorker = Effect.gen(function* () {
  const client = yield* McpOAuthClient;
  const servers = yield* McpUpstreamServers;
  const states = yield* Ref.make<ReadonlyMap<string, SignInState>>(new Map());
  const lastSweepMs = yield* Ref.make<number | null>(null);

  const setState = (key: string, state: SignInState | undefined) =>
    Ref.update(states, (current) => {
      const next = new Map(current);
      if (state === undefined) next.delete(key);
      else next.set(key, state);
      return next;
    });

  const refreshOne = Effect.fn("McpOAuthRefreshWorker.refreshOne")(function* (
    target: McpUpstreamServerKey,
    nowMs: number,
  ) {
    const key = keyOf(target);
    const state = (yield* Ref.get(states)).get(key);
    if (state !== undefined && nowMs < state.retryAtMs) return;
    const outcome: McpOAuthRefreshAhead = yield* client
      .refreshAhead({ ...target, leadMs: leadFor(state?.lifetimeMs) })
      .pipe(
        Effect.catch((error) =>
          Effect.succeed<McpOAuthRefreshAhead>({ state: "failed", reason: error.message }),
        ),
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          () => Effect.succeed(unexpected(target.server)),
        ),
      );
    switch (outcome.state) {
      case "not-signed-in":
        yield* setState(key, undefined);
        return;
      case "fresh":
        // A request refreshed the token meanwhile, so an earlier failure no longer holds.
        if (state !== undefined && state.failures > 0) {
          yield* setState(key, { ...state, failures: 0, retryAtMs: 0 });
        }
        return;
      case "refreshed":
        yield* setState(key, {
          failures: 0,
          retryAtMs: 0,
          lifetimeMs: outcome.expiresAtMs === null ? undefined : outcome.expiresAtMs - nowMs,
        });
        yield* Effect.logDebug("MCP OAuth sign-in refreshed in the background", {
          owner: target.owner,
          server: target.server,
        });
        return;
      case "failed": {
        const failures = (state?.failures ?? 0) + 1;
        const delayMs = backoffDelayMs(failures);
        yield* setState(key, {
          failures,
          retryAtMs: nowMs + delayMs,
          lifetimeMs: state?.lifetimeMs,
        });
        yield* Effect.logWarning("MCP OAuth background refresh failed", {
          owner: target.owner,
          server: target.server,
          reason: outcome.reason,
          failures,
          retryInMs: delayMs,
        });
        return;
      }
    }
  });

  return Effect.fn("McpOAuthRefreshWorker.sweep")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    const last = yield* Ref.get(lastSweepMs);
    if (last !== null && nowMs - last < POLL_INTERVAL_MS) return;
    yield* Ref.set(lastSweepMs, nowMs);
    const targets = yield* servers.list;
    const live = new Set(targets.map(keyOf));
    // A removed server leaves no sign-in to refresh, so its backoff must not outlive it.
    yield* Ref.update(states, (current) => new Map([...current].filter(([key]) => live.has(key))));
    yield* Effect.forEach(targets, (target) => refreshOne(target, nowMs), {
      concurrency: SWEEP_CONCURRENCY,
      discard: true,
    });
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeWorker;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("mcp-oauth-refresh", sweep());
  }),
);
