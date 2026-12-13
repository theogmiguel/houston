import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProviderInstanceEnvironmentVariableName,
  type ProviderInstanceEnvironment,
  type ServerProvider,
  type ServerProviderAuth,
} from "@houston-app/contracts";
import * as HostProcess from "@houston-app/shared/HostProcess";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";

import { withProviderAccount } from "@houston-app/provider-core/server/providerAccount";
import { BUILT_IN_DRIVERS } from "../../provider/builtInDrivers.ts";
import { readClaudeAccountIdentity } from "./ProviderAccountIdentity.ts";

const NO_ENVIRONMENT: ProviderInstanceEnvironment = [];
const subscriptionAuth: ServerProviderAuth = {
  status: "authenticated",
  type: "claude_max_subscription",
  label: "Claude Max Subscription",
  email: "dev@example.com",
};
const accountDocument = {
  oauthAccount: {
    accountUuid: "account-uuid-1",
    emailAddress: "dev@example.com",
    organizationUuid: "organization-uuid-1",
    organizationName: "Acme",
  },
};

const makeTempDir = Effect.fn("ProviderAccountIdentity.test.makeTempDir")(function* (
  prefix: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({ prefix });
});

const writeConfig = Effect.fn("ProviderAccountIdentity.test.writeConfig")(function* (
  directory: string,
  document: unknown,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(directory, { recursive: true });
  yield* fileSystem.writeFileString(
    path.join(directory, ".claude.json"),
    typeof document === "string" ? document : JSON.stringify(document),
  );
});

const read = (
  directory: string,
  auth: ServerProviderAuth = subscriptionAuth,
  hostEnvironment: NodeJS.ProcessEnv = {},
) =>
  readClaudeAccountIdentity({
    auth,
    config: { homePath: directory },
    environment: NO_ENVIRONMENT,
  }).pipe(Effect.provideService(HostProcess.Environment, hostEnvironment));

const snapshot: ServerProvider = {
  instanceId: "claude" as ServerProvider["instanceId"],
  driver: "claudeAgent" as ServerProvider["driver"],
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: subscriptionAuth,
  checkedAt: "2026-12-12T12:00:00.000Z",
  models: [],
  skills: [],
  slashCommands: [],
};

it.layer(NodeServices.layer)("ProviderAccountIdentity", (it) => {
  describe("Claude", () => {
    it.effect("keys two config dirs on one account and organization alike", () =>
      Effect.gen(function* () {
        const first = yield* makeTempDir("houston-claude-a-");
        const second = yield* makeTempDir("houston-claude-b-");
        const otherOrganization = yield* makeTempDir("houston-claude-c-");
        yield* writeConfig(first, accountDocument);
        yield* writeConfig(second, accountDocument);
        yield* writeConfig(otherOrganization, {
          oauthAccount: { ...accountDocument.oauthAccount, organizationUuid: "organization-2" },
        });

        const a = yield* read(first);
        const b = yield* read(second);
        const c = yield* read(otherOrganization);
        expect(a).toMatchObject({
          email: "dev@example.com",
          plan: "Max",
          organization: "Acme",
        });
        expect(a!.id).toBe(b!.id);
        expect(a!.id).not.toBe(c!.id);
        // The raw ids the file holds never leave the reader.
        const serialized = JSON.stringify([a, b, c]);
        expect(serialized).not.toContain("account-uuid-1");
        expect(serialized).not.toContain("organization-uuid-1");
        expect(serialized).not.toContain("organization-2");
      }),
    );

    it.effect("never shows an organization name that embeds the login", () =>
      Effect.gen(function* () {
        const directory = yield* makeTempDir("houston-claude-login-org-");
        const names = ["dev@example.com's Organization", "Dev's Organization"];
        for (const organizationName of names) {
          yield* writeConfig(directory, {
            oauthAccount: { ...accountDocument.oauthAccount, organizationName },
          });
          const identity = yield* read(directory);
          expect(identity).toMatchObject({ email: "dev@example.com", plan: "Max" });
          expect(identity!.organization).toBeUndefined();
          // The serialized identity holds the email only in `email`.
          expect(JSON.stringify(identity).match(/dev@example\.com/g)).toHaveLength(1);
        }
        // An ordinary organization name is still shown.
        yield* writeConfig(directory, accountDocument);
        expect((yield* read(directory))!.organization).toBe("Acme");
      }),
    );

    it.effect("drops short, run-together and probe-named organizations", () =>
      Effect.gen(function* () {
        const cases = [
          { email: "jd@example.com", organizationName: "JD's Organization" },
          { email: "john.smith@example.com", organizationName: "johnsmith's Organization" },
        ];
        for (const { email, organizationName } of cases) {
          const directory = yield* makeTempDir("houston-claude-login-org-shape-");
          yield* writeConfig(directory, {
            oauthAccount: {
              ...accountDocument.oauthAccount,
              emailAddress: email,
              organizationName,
            },
          });
          const identity = yield* read(directory);
          expect(identity!.organization).toBeUndefined();
        }
        // No email in the file: the probe's login is the one to compare against.
        const directory = yield* makeTempDir("houston-claude-login-org-probe-");
        yield* writeConfig(directory, {
          oauthAccount: {
            ...accountDocument.oauthAccount,
            emailAddress: undefined,
            organizationName: "dev's Organization",
          },
        });
        expect((yield* read(directory))!.organization).toBeUndefined();
        // No login anywhere: a name with an address in it is not shown either.
        yield* writeConfig(directory, {
          oauthAccount: {
            ...accountDocument.oauthAccount,
            emailAddress: undefined,
            organizationName: "team@example.com",
          },
        });
        const withoutLogin = yield* read(directory, { ...subscriptionAuth, email: undefined });
        expect(withoutLogin!.organization).toBeUndefined();
      }),
    );

    it.effect("omits the account when the file is missing, unreadable or incomplete", () =>
      Effect.gen(function* () {
        const missing = yield* makeTempDir("houston-claude-missing-");
        const malformed = yield* makeTempDir("houston-claude-malformed-");
        const noAccount = yield* makeTempDir("houston-claude-no-account-");
        const noOrganization = yield* makeTempDir("houston-claude-no-org-");
        yield* writeConfig(malformed, "{ not json");
        yield* writeConfig(noAccount, {
          oauthAccount: { organizationUuid: "organization-uuid-1" },
        });
        yield* writeConfig(noOrganization, {
          oauthAccount: { accountUuid: "account-uuid-1", organizationUuid: "  " },
        });

        for (const directory of [missing, malformed, noAccount, noOrganization]) {
          expect(yield* read(directory)).toBeUndefined();
        }
        // An unread account leaves every other snapshot field untouched.
        expect(withProviderAccount(snapshot, undefined)).toBe(snapshot);
      }),
    );

    it.effect(
      "maps a malformed identity file to no account and logs neither its cause nor its token",
      () =>
        Effect.gen(function* () {
          const directory = yield* makeTempDir("houston-claude-secret-");
          const token = "sk-ant-secret-token";
          yield* writeConfig(directory, `{"primaryApiKey": "${token}",`);
          const logged: string[] = [];
          const logger = Logger.make(({ message }) => {
            logged.push(typeof message === "string" ? message : JSON.stringify(message));
          });
          const identity = yield* read(directory).pipe(
            Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          );
          expect(identity).toBeUndefined();
          expect(logged.join("\n")).not.toContain(token);
          expect(JSON.stringify(identity ?? null)).not.toContain(token);
        }),
    );

    it.effect("never names an account for a login that is not a subscription", () =>
      Effect.gen(function* () {
        const directory = yield* makeTempDir("houston-claude-auth-");
        yield* writeConfig(directory, accountDocument);
        const refused: ReadonlyArray<ServerProviderAuth> = [
          { status: "authenticated", type: "apiKey", label: "Claude API Key" },
          { status: "authenticated", type: "bedrock", label: "Amazon Bedrock" },
          { status: "authenticated", type: "vertex", label: "Google Vertex" },
          { status: "authenticated", type: "customEndpoint", label: "Custom API endpoint" },
          { status: "authenticated", label: "Claude" },
          { status: "unauthenticated" },
          { status: "unknown" },
        ];
        for (const auth of refused) {
          assert.isUndefined(yield* read(directory, auth));
        }
        // A CLAUDE_CODE_OAUTH_TOKEN login is an OAuth token, not a subscription, even when the
        // CLI still reports a subscription type next to a leftover oauthAccount.
        const oauthTokenEnvironment: ProviderInstanceEnvironment = [
          {
            name: ProviderInstanceEnvironmentVariableName.make("CLAUDE_CODE_OAUTH_TOKEN"),
            value: "oauth-token",
            sensitive: true,
          },
        ];
        assert.isUndefined(
          yield* readClaudeAccountIdentity({
            auth: subscriptionAuth,
            config: { homePath: directory },
            environment: oauthTokenEnvironment,
          }),
        );
      }),
    );

    it.effect("reads the host CLAUDE_CONFIG_DIR the CLI runs with", () =>
      Effect.gen(function* () {
        const home = yield* makeTempDir("houston-claude-host-home-");
        const configDir = yield* makeTempDir("houston-claude-host-config-");
        yield* writeConfig(home, {
          oauthAccount: { ...accountDocument.oauthAccount, accountUuid: "home-account" },
        });
        yield* writeConfig(configDir, accountDocument);
        const readHosted = (hostEnvironment: NodeJS.ProcessEnv) =>
          readClaudeAccountIdentity({
            auth: subscriptionAuth,
            config: { homePath: "" },
            environment: NO_ENVIRONMENT,
          }).pipe(
            Effect.provideService(HostProcess.Environment, hostEnvironment),
            Effect.provideService(HostProcess.HomeDirectory, home),
          );

        const fromHome = yield* readHosted({ HOME: home });
        const fromConfigDir = yield* readHosted({ HOME: home, CLAUDE_CONFIG_DIR: configDir });
        expect(fromHome).toMatchObject({ email: "dev@example.com", organization: "Acme" });
        expect(fromConfigDir).toMatchObject({ email: "dev@example.com", organization: "Acme" });
        // Different files, different accounts: the config dir is the one Claude actually reads.
        expect(fromConfigDir!.id).not.toBe(fromHome!.id);
      }),
    );

    it.effect("shows the new account after a sign-in changes, never the previous one", () =>
      Effect.gen(function* () {
        const directory = yield* makeTempDir("houston-claude-change-");
        yield* writeConfig(directory, accountDocument);
        const before = yield* read(directory);
        yield* writeConfig(directory, {
          oauthAccount: { ...accountDocument.oauthAccount, accountUuid: "account-uuid-2" },
        });
        const after = yield* read(directory);
        expect(after!.id).not.toBe(before!.id);
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fileSystem.remove(path.join(directory, ".claude.json"));
        expect(yield* read(directory)).toBeUndefined();
      }),
    );

    it.effect(
      "shows a changed plan or organization name while the id follows the compared key",
      () =>
        Effect.gen(function* () {
          const directory = yield* makeTempDir("houston-claude-display-");
          yield* writeConfig(directory, accountDocument);
          const before = yield* read(directory);
          yield* writeConfig(directory, {
            oauthAccount: { ...accountDocument.oauthAccount, organizationName: "Acme Two" },
          });
          const renamed = yield* read(directory);
          expect(renamed!.id).toBe(before!.id);
          expect(renamed!.organization).toBe("Acme Two");
          const upgraded = yield* read(directory, {
            ...subscriptionAuth,
            type: "claude_max_20x_subscription",
            label: "Claude Ultra Subscription",
          });
          expect(upgraded!.id).toBe(before!.id);
          expect(upgraded!.plan).toBe("Ultra");
        }),
    );

    it.effect("reads the same identity through a win32 path", () =>
      Effect.gen(function* () {
        const posix = yield* makeTempDir("houston-claude-posix-");
        yield* writeConfig(posix, accountDocument);
        const expected = yield* read(posix);

        const windowsPath = "C:\\Users\\dev\\.claude.json";
        const fileSystem = yield* FileSystem.FileSystem;
        const windowsFileSystem: FileSystem.FileSystem = {
          ...fileSystem,
          readFileString: (filePath) =>
            filePath === windowsPath
              ? Effect.succeed(JSON.stringify(accountDocument))
              : Effect.die(new Error(`unexpected read of '${filePath}'`)),
        };
        const win32Path = yield* Layer.build(NodePath.layerWin32).pipe(
          Effect.map(Context.get(Path.Path)),
          Effect.scoped,
        );
        const actual = yield* readClaudeAccountIdentity({
          auth: subscriptionAuth,
          config: { homePath: "" },
          environment: NO_ENVIRONMENT,
        }).pipe(
          Effect.provideService(Path.Path, win32Path),
          Effect.provideService(FileSystem.FileSystem, windowsFileSystem),
          Effect.provideService(HostProcess.HomeDirectory, "C:\\Users\\dev"),
          Effect.provideService(HostProcess.Environment, {}),
        );
        expect(expected).toBeDefined();
        expect(actual).toEqual(expected);
      }),
    );
  });

  describe("drivers without a local account", () => {
    it("declares a reader only for the drivers that store an account", () => {
      const withReader = BUILT_IN_DRIVERS.filter((driver) => driver.readAccount !== undefined).map(
        (driver) => driver.driverKind,
      );
      const withoutReader = BUILT_IN_DRIVERS.filter(
        (driver) => driver.readAccount === undefined,
      ).map((driver) => driver.driverKind);
      assert.deepEqual(withReader.toSorted(), ["claudeAgent", "codex", "cursor", "grok", "kiro"]);
      assert.deepEqual(withoutReader.toSorted(), [
        "acpRegistry",
        "antigravity",
        "fx",
        "muse",
        "opencode",
        "pi",
      ]);
    });
  });
});
