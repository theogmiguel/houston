// @effect-diagnostics globalFetchInEffect:off -- approving a sign-in is one local HTTP request.
import { describe, expect, it } from "@effect/vitest";
import { HoustonMcpOAuthError } from "@houston-app/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { FetchHttpClient } from "effect/http";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as McpOAuthClient from "./client.ts";
import * as Worker from "./McpOAuthRefreshWorker.ts";
import { McpUpstreamServers } from "./servers.ts";
import {
  type FakeOAuthServer,
  makeMemorySecretStore,
  startFakeMcpServer,
  startFakeOAuthServer,
} from "./testkit.ts";

const OWNER = "environment";
const SERVER = "linear";
const INPUT = { owner: OWNER, server: SERVER };
const MINUTE = 60_000;

const stubServers = (keys: ReadonlyArray<{ owner: string; server: string }>) =>
  McpUpstreamServers.of({
    // @effect-diagnostics-next-line effectSucceedWithVoid:off -- the resolver's miss is `undefined`.
    resolve: () => Effect.succeed(undefined),
    list: Effect.succeed(keys),
  });

describe("background refresh pacing", () => {
  it("doubles the wait after each failure up to the cap", () => {
    expect(
      [1, 2, 3, 4, 5, 6, 20].map((failures) => Worker.backoffDelayMs(failures) / MINUTE),
    ).toEqual([1, 2, 4, 8, 16, 30, 30]);
  });

  it("never leads by more than half the lifetime the server grants", () => {
    expect(Worker.leadFor(undefined)).toBe(Worker.REFRESH_LEAD_MS);
    expect(Worker.leadFor(60 * MINUTE)).toBe(Worker.REFRESH_LEAD_MS);
    expect(Worker.leadFor(4 * MINUTE)).toBe(2 * MINUTE);
  });
});

/** A client that answers `refreshAhead` from a script and counts the calls. */
const fakeClient = (
  respond: (call: number) => ReturnType<McpOAuthClient.McpOAuthClient["Service"]["refreshAhead"]>,
) =>
  Effect.gen(function* () {
    const calls = yield* Ref.make<ReadonlyArray<{ readonly leadMs: number }>>([]);
    const never = () => Effect.die("not used by the worker");
    const service = McpOAuthClient.McpOAuthClient.of({
      status: never,
      signIn: never,
      completeSignIn: never,
      signOut: never,
      accessToken: never,
      refreshAfterRejection: never,
      refreshAhead: (input) =>
        Ref.modify(calls, (current) => [current.length, [...current, input]] as const).pipe(
          Effect.flatMap(respond),
        ),
    });
    return { service, calls };
  });

const runWorker = <A, E>(
  client: McpOAuthClient.McpOAuthClient["Service"],
  effect: (sweep: Effect.Effect<void>) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const sweep = yield* Worker.makeWorker;
    return yield* effect(sweep());
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(McpOAuthClient.McpOAuthClient, client),
        Layer.succeed(McpUpstreamServers, stubServers([INPUT])),
      ),
    ),
  );

describe("background refresh backoff", () => {
  it.effect("backs off a failing sign-in instead of retrying every poll", () =>
    Effect.gen(function* () {
      const { service, calls } = yield* fakeClient(() =>
        Effect.succeed({ state: "failed", reason: "Sign in again." } as const),
      );
      yield* runWorker(service, (sweep) =>
        Effect.gen(function* () {
          const count = () => Ref.get(calls).pipe(Effect.map((all) => all.length));
          yield* sweep;
          expect(yield* count()).toBe(1);
          // A poll later the sign-in is still waiting out its one-minute backoff.
          yield* TestClock.adjust(Worker.POLL_INTERVAL_MS);
          yield* sweep;
          expect(yield* count()).toBe(2);
          // The second failure waits two minutes: the next poll must not retry.
          yield* TestClock.adjust(Worker.POLL_INTERVAL_MS);
          yield* sweep;
          expect(yield* count()).toBe(2);
          yield* TestClock.adjust(Worker.POLL_INTERVAL_MS);
          yield* sweep;
          expect(yield* count()).toBe(3);
          // Many sweeps inside one poll interval are one pass.
          yield* sweep;
          yield* sweep;
          expect(yield* count()).toBe(3);
        }),
      );
    }),
  );

  it.effect("treats a storage error and a defect as one more failure and carries on", () =>
    Effect.gen(function* () {
      const { service, calls } = yield* fakeClient((call) =>
        call === 0
          ? Effect.fail(
              new HoustonMcpOAuthError({
                kind: "storage-failed",
                owner: OWNER,
                server: SERVER,
                message: "Couldn't read the stored refresh token for linear.",
              }),
            )
          : call === 1
            ? Effect.die("boom")
            : Effect.succeed({ state: "refreshed", expiresAtMs: null } as const),
      );
      yield* runWorker(service, (sweep) =>
        Effect.gen(function* () {
          yield* sweep;
          yield* TestClock.adjust(Worker.backoffDelayMs(1));
          yield* sweep;
          yield* TestClock.adjust(Worker.backoffDelayMs(2));
          yield* sweep;
          expect((yield* Ref.get(calls)).length).toBe(3);
        }),
      );
    }),
  );

  it.effect("forgets the backoff once the sign-in is gone", () =>
    Effect.gen(function* () {
      const { service, calls } = yield* fakeClient((call) =>
        Effect.succeed(
          call === 0
            ? ({ state: "failed", reason: "Sign in again." } as const)
            : ({ state: "not-signed-in" } as const),
        ),
      );
      yield* runWorker(service, (sweep) =>
        Effect.gen(function* () {
          yield* sweep;
          yield* TestClock.adjust(Worker.backoffDelayMs(1));
          yield* sweep;
          yield* TestClock.adjust(Worker.POLL_INTERVAL_MS);
          yield* sweep;
          expect((yield* Ref.get(calls)).length).toBe(3);
        }),
      );
    }),
  );

  it.effect("caps the lead at half the lifetime of the last refreshed token", () =>
    Effect.gen(function* () {
      const { service, calls } = yield* fakeClient((call) =>
        Effect.succeed({
          state: "refreshed",
          // A four-minute token, as seen at the first sweep (clock 0).
          expiresAtMs: call === 0 ? 4 * MINUTE : null,
        } as const),
      );
      yield* runWorker(service, (sweep) =>
        Effect.gen(function* () {
          yield* sweep;
          yield* TestClock.adjust(Worker.POLL_INTERVAL_MS);
          yield* sweep;
          expect((yield* Ref.get(calls)).map((call) => call.leadMs)).toEqual([
            Worker.REFRESH_LEAD_MS,
            2 * MINUTE,
          ]);
        }),
      );
    }),
  );
});

/** The real client against a fake authorization server and an in-memory secret store. */
const runAgainstFakes = <A, E>(
  effect: (input: {
    readonly client: McpOAuthClient.McpOAuthClient["Service"];
    readonly sweep: Effect.Effect<void>;
    readonly auth: FakeOAuthServer;
    readonly mcpRequestCount: () => number;
    readonly store: ReturnType<typeof makeMemorySecretStore>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const auth = yield* Effect.acquireRelease(startFakeOAuthServer(), (server) =>
        Effect.sync(() => server.close()),
      );
      const mcp = yield* Effect.acquireRelease(startFakeMcpServer(), (server) =>
        Effect.sync(() => server.close()),
      );
      mcp.state.authorizationServerOrigin = auth.origin;
      const store = makeMemorySecretStore();
      const servers = McpUpstreamServers.of({
        resolve: (owner, server) =>
          Effect.succeed(owner === OWNER && server === SERVER ? { url: mcp.url } : undefined),
        list: Effect.succeed([INPUT]),
      });
      const layer = Layer.mergeAll(
        McpOAuthClient.layer.pipe(
          Layer.provide(Layer.succeed(ServerSecretStore.ServerSecretStore, store.service)),
          Layer.provide(Layer.succeed(McpUpstreamServers, servers)),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(NodeCrypto.layer),
        ),
        Layer.succeed(McpUpstreamServers, servers),
      );
      return yield* Effect.gen(function* () {
        const client = yield* McpOAuthClient.McpOAuthClient;
        const sweep = yield* Worker.makeWorker;
        const started = yield* client.signIn({ ...INPUT, callbackMode: "paste" });
        const callbackUrl = yield* Effect.promise(async () => {
          const response = await fetch(started.authorizationUrl, { redirect: "manual" });
          return response.headers.get("location") ?? "";
        });
        yield* client.completeSignIn({ ...INPUT, callbackUrl });
        return yield* effect({
          client,
          sweep: sweep(),
          auth,
          mcpRequestCount: () => mcp.requests.length,
          store,
        });
      }).pipe(Effect.provide(layer));
    }),
  );

const refreshCalls = (auth: FakeOAuthServer) =>
  auth.requests.token.filter((request) => request.grantType === "refresh_token");

describe("background refresh against a fake token endpoint", () => {
  it.effect("refreshes a token before it expires with no MCP request in flight", () =>
    runAgainstFakes(({ client, sweep, auth, mcpRequestCount }) =>
      Effect.gen(function* () {
        auth.state.accessExpiresIn = 3600;
        // The sign-in above ran at clock 0 with a one-hour token.
        const requestsBefore = mcpRequestCount();
        yield* sweep;
        expect(refreshCalls(auth)).toHaveLength(0);

        yield* TestClock.adjust(60 * MINUTE - Worker.REFRESH_LEAD_MS);
        yield* sweep;

        expect(refreshCalls(auth)).toHaveLength(1);
        expect(refreshCalls(auth)[0]?.refreshToken).toMatch(/^SECRET_REFRESH_/);
        expect(mcpRequestCount()).toBe(requestsBefore);
        const status = yield* client.status(INPUT);
        expect(status.state).toBe("signed-in");
        const expiresAt = status.state === "signed-in" ? status.expiresAt : null;
        expect(Date.parse(expiresAt ?? "")).toBe(
          60 * MINUTE - Worker.REFRESH_LEAD_MS + 3600 * 1000,
        );
        // The token a request now receives is the refreshed one, not a second refresh.
        yield* client.accessToken(INPUT);
        expect(refreshCalls(auth)).toHaveLength(1);
      }),
    ),
  );

  it.effect("shares one in-flight refresh with a request-triggered caller", () =>
    runAgainstFakes(({ client, sweep, auth }) =>
      Effect.gen(function* () {
        auth.state.refreshDelayMs = 150;
        // Inside the request path's 30-second leeway, so both callers are due.
        yield* TestClock.adjust(3600 * 1000 - 10_000);
        const [request] = yield* Effect.all([client.accessToken(INPUT), sweep], {
          concurrency: "unbounded",
        });
        expect(request._tag).toBe("Some");
        expect(refreshCalls(auth)).toHaveLength(1);
      }),
    ),
  );

  it.effect("surfaces the sign-in-required state when the refresh is refused, then stops", () =>
    runAgainstFakes(({ client, sweep, auth, store }) =>
      Effect.gen(function* () {
        auth.state.failRefresh = true;
        yield* TestClock.adjust(60 * MINUTE - Worker.REFRESH_LEAD_MS);
        yield* sweep;

        expect(refreshCalls(auth)).toHaveLength(1);
        const status = yield* client.status(INPUT);
        expect(status.state).toBe("needs-sign-in");
        expect(status.state === "needs-sign-in" ? status.reason : "").toContain("Sign in again");
        expect(JSON.stringify(status)).not.toContain("SECRET_");
        expect([...store.stored.keys()].some((name) => name.endsWith("-refresh"))).toBe(false);

        // The refused token is gone, so later passes have nothing to retry.
        yield* TestClock.adjust(Worker.POLL_INTERVAL_MS);
        yield* sweep;
        yield* TestClock.adjust(Worker.POLL_INTERVAL_MS);
        yield* sweep;
        expect(refreshCalls(auth)).toHaveLength(1);
      }),
    ),
  );

  it.effect("survives a transient token endpoint outage and refreshes after the backoff", () =>
    runAgainstFakes(({ client, sweep, auth, store }) =>
      Effect.gen(function* () {
        auth.state.refreshReply = { status: 503, body: "upstream unavailable" };
        yield* TestClock.adjust(60 * MINUTE - Worker.REFRESH_LEAD_MS);
        yield* sweep;

        expect(refreshCalls(auth)).toHaveLength(1);
        expect([...store.stored.keys()].some((name) => name.endsWith("-refresh"))).toBe(true);
        expect((yield* client.status(INPUT)).state).toBe("signed-in");

        // The endpoint recovers; the failed sign-in waits out its backoff, then refreshes.
        auth.state.refreshReply = null;
        yield* TestClock.adjust(Worker.POLL_INTERVAL_MS);
        yield* sweep;
        expect(refreshCalls(auth)).toHaveLength(2);
        const status = yield* client.status(INPUT);
        expect(status.state).toBe("signed-in");
        expect(JSON.stringify(status)).not.toContain("SECRET_");
        expect(refreshCalls(auth).at(-1)?.refreshToken).toMatch(/^SECRET_REFRESH_/);
      }),
    ),
  );

  it.effect("leaves a token that is not near expiry alone", () =>
    runAgainstFakes(({ sweep, auth }) =>
      Effect.gen(function* () {
        yield* TestClock.adjust(10 * MINUTE);
        yield* sweep;
        expect(refreshCalls(auth)).toHaveLength(0);
      }),
    ),
  );
});
