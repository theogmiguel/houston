import { DEFAULT_SERVER_SETTINGS, ProjectId, type ServerSettings } from "@houston-app/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { resolveAgentTools } from "../../mcp/resolveAgentTools.ts";
import { withOAuthUpstreamProxy } from "./session.ts";
import { makeFromSettings } from "./servers.ts";

const ENDPOINT = "http://127.0.0.1:4455/mcp";
const HOUSTON_AUTH = "Bearer houston-session-credential";
const REMOTE = "https://mcp.example.com/mcp";
const PROJECT = ProjectId.make("project-a");
const OTHER_PROJECT = ProjectId.make("project-b");

const settings: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    linear: { enabled: true, transport: { type: "http", url: REMOTE, headers: [], oauth: true } },
    plain: {
      enabled: true,
      transport: { type: "http", url: "https://plain.example.com/mcp", headers: [] },
    },
    keyed: {
      enabled: true,
      transport: {
        type: "http",
        url: "https://keyed.example.com/mcp",
        headers: [{ name: "authorization", value: "Bearer user-key", sensitive: true }],
        oauth: true,
      },
    },
  },
  projectSettingsOverrides: {
    [PROJECT]: {
      mcpServers: {
        tracker: {
          enabled: true,
          transport: {
            type: "http",
            url: "https://tracker.example.com/mcp",
            headers: [],
            oauth: true,
          },
        },
      },
    },
  },
};

const wire = (projectId: ProjectId | null) =>
  withOAuthUpstreamProxy({
    endpoint: ENDPOINT,
    authorizationHeader: HOUSTON_AUTH,
    settings,
    projectId,
    tools: resolveAgentTools(settings, projectId),
  });

describe("OAuth servers in a provider session", () => {
  it("reaches the provider as the proxy URL with only Houston's credential", () => {
    const tools = wire(null);
    const linear = tools.servers.find((server) => server.name === "linear");
    expect(linear?.transport).toEqual({
      type: "http",
      url: "http://127.0.0.1:4455/mcp/upstream/environment/linear",
      headers: [{ name: "Authorization", value: HOUSTON_AUTH, sensitive: false }],
    });
    expect(JSON.stringify(tools)).not.toContain("mcp.example.com");
    expect(tools.oauth).toEqual([{ server: "linear", owner: "environment" }]);
  });

  it("leaves a server with no OAuth flag or its own Authorization header alone", () => {
    const tools = wire(null);
    expect(tools.servers.find((server) => server.name === "plain")?.transport).toMatchObject({
      url: "https://plain.example.com/mcp",
    });
    expect(tools.servers.find((server) => server.name === "keyed")?.transport).toMatchObject({
      url: "https://keyed.example.com/mcp",
    });
    expect(tools.oauth?.map((entry) => entry.server)).toEqual(["linear"]);
  });

  it("gives a project-owned server the project owner", () => {
    const tools = wire(PROJECT);
    const tracker = tools.servers.find((server) => server.name === "tracker");
    expect(tracker?.transport).toMatchObject({
      url: `http://127.0.0.1:4455/mcp/upstream/${encodeURIComponent(`project:${PROJECT}`)}/tracker`,
    });
    expect(tools.oauth).toContainEqual({ server: "tracker", owner: `project:${PROJECT}` });
    expect(tools.oauth).toContainEqual({ server: "linear", owner: "environment" });
  });

  it("keeps the fingerprint across a token refresh and changes it with the credential", () => {
    // A refresh only changes what the proxy sends upstream; nothing here depends on a token.
    expect(wire(null).fingerprint).toBe(wire(null).fingerprint);
    expect(wire(null).fingerprint).not.toBe("");
    const rotated = withOAuthUpstreamProxy({
      endpoint: ENDPOINT,
      authorizationHeader: "Bearer another-session",
      settings,
      projectId: null,
      tools: resolveAgentTools(settings, null),
    });
    expect(rotated.fingerprint).not.toBe(wire(null).fingerprint);
  });
});

describe("the upstream resolver reads settings", () => {
  const resolver = makeFromSettings(Effect.succeed(settings));

  it.effect("resolves a machine server by environment owner", () =>
    Effect.gen(function* () {
      expect(yield* resolver.resolve("environment", "linear")).toEqual({
        url: REMOTE,
        proxyable: true,
      });
      expect(yield* resolver.resolve("environment", "missing")).toBeUndefined();
      // On but not Houston-managed, or carrying its own Authorization header: not proxyable.
      expect((yield* resolver.resolve("environment", "plain"))?.proxyable).toBe(false);
      expect((yield* resolver.resolve("environment", "keyed"))?.proxyable).toBe(false);
    }),
  );

  it.effect("is not proxyable for an environment server a project switched off", () =>
    Effect.gen(function* () {
      const off = makeFromSettings(
        Effect.succeed({
          ...settings,
          projectSettingsOverrides: {
            [PROJECT]: { mcpServers: { linear: { enabled: false } } },
          },
        } as ServerSettings),
      );
      expect((yield* off.resolve("environment", "linear", PROJECT))?.proxyable).toBe(false);
      expect((yield* off.resolve("environment", "linear", OTHER_PROJECT))?.proxyable).toBe(true);
      // A project that replaces the transport owns the server; the machine's token is not its.
      const replaced = makeFromSettings(
        Effect.succeed({
          ...settings,
          projectSettingsOverrides: {
            [PROJECT]: {
              mcpServers: {
                linear: {
                  enabled: true,
                  transport: {
                    type: "http",
                    url: "https://x.example.com/mcp",
                    headers: [],
                    oauth: true,
                  },
                },
              },
            },
          },
        } as ServerSettings),
      );
      expect((yield* replaced.resolve("environment", "linear", PROJECT))?.proxyable).toBe(false);
    }),
  );

  it.effect("resolves a project server only for its own project owner", () =>
    Effect.gen(function* () {
      expect(yield* resolver.resolve(`project:${PROJECT}`, "tracker")).toEqual({
        url: "https://tracker.example.com/mcp",
        proxyable: true,
      });
      expect(yield* resolver.resolve(`project:${OTHER_PROJECT}`, "tracker")).toBeUndefined();
      expect(yield* resolver.resolve("environment", "tracker")).toBeUndefined();
    }),
  );

  it.effect("lists only the http servers that are on, with their owners", () =>
    Effect.gen(function* () {
      const keys = yield* resolver.list;
      expect(keys).toContainEqual({ owner: "environment", server: "linear" });
      expect(keys).toContainEqual({ owner: `project:${PROJECT}`, server: "tracker" });
      const off = makeFromSettings(
        Effect.succeed({
          ...settings,
          mcpServers: {
            ...settings.mcpServers,
            linear: { ...settings.mcpServers.linear, enabled: false },
          },
          projectSettingsOverrides: {
            [PROJECT]: { mcpServers: { linear: { enabled: false }, tracker: { enabled: false } } },
          },
        } as ServerSettings),
      );
      const remaining = yield* off.list;
      expect(remaining).not.toContainEqual({ owner: "environment", server: "linear" });
      expect(remaining).not.toContainEqual({ owner: `project:${PROJECT}`, server: "tracker" });
      // A project entry with no transport only switches a machine server; it is not a server.
      expect(remaining.some(({ owner }) => owner.startsWith("project:"))).toBe(false);
    }),
  );

  it.effect("returns nothing when settings cannot be read", () =>
    Effect.gen(function* () {
      const failing = makeFromSettings(Effect.fail({ _tag: "ServerSettingsError" } as never));
      expect(yield* failing.resolve("environment", "linear")).toBeUndefined();
      expect(yield* failing.list).toEqual([]);
    }),
  );
});
