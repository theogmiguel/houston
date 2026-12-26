// @effect-diagnostics globalFetchInEffect:off -- the requests drive a real loopback server.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthDiagnosticsReadScope,
  EnvironmentAuthenticatedAuth,
  EnvironmentHttpApi,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
} from "@houston-app/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as OrchestrationHttp from "../orchestration-v2/http.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProjectHttp from "../project/http.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PullRequestHttp from "../pullRequest/http.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "../speech/CloudSpeech.ts";
import { speechHttpApiLayer } from "../speech/http.ts";
import * as SpeechService from "../speech/SpeechService.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as AuthHttp from "./http.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

/** Routes that answer without a session. Each checks its own credential or serves public data. */
const OPEN_ROUTES = [
  "metadata.descriptor",
  "auth.session",
  "auth.browserSession",
  "auth.token",
  "mcpOAuth.protectedResource",
  "mcpOAuth.mcpProtectedResource",
  "mcpOAuth.authorizationServer",
  "mcpOAuth.register",
  "mcpOAuth.authorize",
  "mcpOAuth.approval",
  "mcpOAuth.decision",
  "mcpOAuth.token",
  "webhooks.webhookPost",
  "webhooks.webhookPut",
  "webhooks.webhookPatch",
  "webhooks.webhookGet",
];

type SessionRoute = readonly [name: string, path: string, body?: unknown];

/** Any paired session may mint a socket ticket; the socket then carries that session's scopes. */
const ANY_SESSION_ROUTES: ReadonlyArray<SessionRoute> = [
  ["auth.webSocketTicket", "/api/auth/websocket-ticket", null],
  ["auth.webSocketTicketFor", "/api/auth/websocket-ticket/rpc", null],
];

const audio = new Uint8Array([0]);

/** A route with a body is a POST. */
const SCOPED_ROUTES: ReadonlyArray<SessionRoute> = [
  ["auth.pairingCredential", "/api/auth/pairing-token", {}],
  ["auth.revokePairingLink", "/api/auth/pairing-links/revoke", { id: "link" }],
  ["auth.revokeClient", "/api/auth/clients/revoke", { sessionId: "session" }],
  ["auth.revokeOtherClients", "/api/auth/clients/revoke-others", null],
  ["orchestration.shellSnapshot", "/api/orchestration/shell"],
  ["orchestration.threadSnapshot", "/api/orchestration/threads/thread"],
  ["orchestration.threadTranscript", "/api/orchestration/threads/thread/transcript"],
  ["orchestration.threadBoundedSnapshot", "/api/orchestration/threads/thread/bounded"],
  ["orchestration.threadHistoryPage", "/api/orchestration/threads/thread/history?cursor=c"],
  ["projects.snapshot", "/api/projects"],
  [
    "projects.mutate",
    "/api/projects/mutate",
    { type: "project.delete", commandId: "command", projectId: "project" },
  ],
  [
    "pullRequests.diff",
    "/api/pull-requests/diff",
    { projectId: "project", repository: "made-up/repo", number: 1 },
  ],
  ["voice.cloudKeys", "/api/voice/cloud/keys"],
  ["voice.setCloudKey", "/api/voice/cloud/openai/key", { key: "made-up" }],
  ["voice.cloudModels", "/api/voice/cloud/openrouter/models"],
  ["voice.transcribeCloud", "/api/voice/cloud/openai/transcribe", audio],
  ["voice.status", "/api/voice/status"],
  ["voice.prepareModel", "/api/voice/models/prepare", null],
  ["voice.models", "/api/voice/models"],
  ["voice.downloadModel", "/api/voice/models/download", { modelId: "model" }],
  ["voice.selectModel", "/api/voice/models/select", { modelId: "model" }],
  ["voice.cancelModelDownload", "/api/voice/models/cancel", { modelId: "model" }],
  ["voice.removeModel", "/api/voice/models/remove", { modelId: "model" }],
  ["voice.updateAcceleration", "/api/voice/acceleration", { acceleration: "auto" }],
  ["voice.updateModelUnloadTimeout", "/api/voice/model-unload-timeout", { timeout: "never" }],
  ["voice.transcribe", "/api/voice/transcribe", audio],
  [
    "voice.postProcess",
    "/api/voice/post-process",
    {
      options: {
        speechCustomWords: [],
        speechPostProcessingPrompt: { mode: "default", customInstructions: "" },
      },
      transcript: "words",
      draft: { text: "", selection: { start: 0, end: 0 } },
    },
  ],
];

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "houston-route-access-test-" });
const layerPlatform = HttpPlatform.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(Etag.layerWeak),
);

// Every service behind the handlers is empty: a request that reaches one fails the test.
const layerServices = Layer.mergeAll(
  Layer.mock(SqlClient.SqlClient)({} as never),
  Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({}),
  Layer.mock(ProjectStore.ProjectStoreV2)({}),
  Layer.mock(ProjectEnrichmentService.ProjectEnrichmentService)({}),
  Layer.mock(ThreadManagementService.ThreadManagementService)({}),
  Layer.mock(ServerEnvironment.ServerEnvironmentIdentity)({}),
  Layer.mock(ProjectService.ProjectService)({}),
  Layer.mock(ServerRuntimeStartup.ServerRuntimeStartup)({}),
  Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
  Layer.mock(PullRequestService.PullRequestService)({}),
  Layer.mock(SpeechService.SpeechService)({}),
  Layer.mock(CloudSpeech.CloudSpeech)({}),
  Layer.mock(ProviderRegistry.ProviderRegistry)({}),
  ServerSettings.layerTest(),
  Layer.mock(TextGeneration.TextGeneration)({}),
);

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
);

class SessionApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.auth)
  .add(EnvironmentHttpApi.groups.orchestration)
  .add(EnvironmentHttpApi.groups.projects)
  .add(EnvironmentHttpApi.groups.pullRequests)
  .add(EnvironmentHttpApi.groups.voice) {}

const layerRoutes = HttpApiBuilder.layer(SessionApi).pipe(
  Layer.provide([
    AuthHttp.layer,
    OrchestrationHttp.layer,
    ProjectHttp.layer,
    PullRequestHttp.layer,
    speechHttpApiLayer,
  ]),
  Layer.provide(AuthHttp.layerAuthenticatedAuth),
  Layer.provideMerge(layerEnvironmentAuth),
  Layer.provide(layerServices),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(layerConfig),
  Layer.provideMerge(layerPlatform),
);

const answers = (origin: string, routes: ReadonlyArray<SessionRoute>, token: string | undefined) =>
  Effect.forEach(routes, ([name, path, body]) =>
    Effect.promise(async () => {
      const response = await fetch(`${origin}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
          ...(body
            ? {
                "content-type":
                  body instanceof Uint8Array ? "application/octet-stream" : "application/json",
              }
            : {}),
        },
        ...(body ? { body: body instanceof Uint8Array ? body : JSON.stringify(body) } : {}),
      });
      return `${name} ${response.status}`;
    }),
  );

const serveRoutes = Effect.gen(function* () {
  const services = yield* Layer.build(
    HttpRouter.serve(layerRoutes, { disableLogger: true, disableListenLog: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
      // What the handlers ask for while answering a request.
      Layer.provide(layerServices),
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provide(ServerSecretStore.layer),
      Layer.provide(layerConfig),
      Layer.provide(layerPlatform),
    ),
  );
  const server = Context.get(services, HttpServer.HttpServer);
  return {
    origin: HttpServer.formatAddress(server.address),
    auth: Context.get(services, EnvironmentAuth.EnvironmentAuth),
  };
});

it("requires a session on every HTTP route that is not listed as open", () => {
  const open: Array<string> = [];
  const protectedRoutes: Array<string> = [];
  HttpApi.reflect(EnvironmentHttpApi, {
    onGroup: () => {},
    onEndpoint: ({ group, endpoint, middleware }) => {
      (middleware.has(EnvironmentAuthenticatedAuth as never) ? protectedRoutes : open).push(
        `${group.identifier}.${endpoint.identifier}`,
      );
    },
  });
  expect(open.toSorted()).toEqual(OPEN_ROUTES.toSorted());
  // A new protected route needs a row above, so the refusals below are checked on it too.
  expect(protectedRoutes.toSorted()).toEqual(
    [...ANY_SESSION_ROUTES, ...SCOPED_ROUTES].map(([name]) => name).toSorted(),
  );
});

it.live("refuses every session route without a current session", () =>
  Effect.gen(function* () {
    const { origin, auth } = yield* serveRoutes;
    const revoked = yield* auth.issueSession();
    yield* auth.revokeSession(revoked.sessionId);
    const expired = yield* auth.issueSession({ ttl: Duration.zero });
    const pairing = yield* auth.issuePairingCredential();
    const routes = [...ANY_SESSION_ROUTES, ...SCOPED_ROUTES];
    for (const [credential, token] of [
      ["none", undefined],
      ["revoked session", revoked.token],
      ["expired session", expired.token],
      ["pairing code", pairing.credential],
    ] as const) {
      expect([credential, yield* answers(origin, routes, token)]).toEqual([
        credential,
        routes.map(([name]) => `${name} 401`),
      ]);
    }
  }).pipe(Effect.scoped, Effect.timeout("30 seconds")),
);

it.live("refuses a session that lacks the permission a route needs", () =>
  Effect.gen(function* () {
    const { origin, auth } = yield* serveRoutes;
    const other = yield* auth.issueSession({ scopes: [AuthDiagnosticsReadScope] });
    expect(yield* answers(origin, SCOPED_ROUTES, other.token)).toEqual(
      SCOPED_ROUTES.map(([name]) => `${name} 403`),
    );
  }).pipe(Effect.scoped, Effect.timeout("30 seconds")),
);
