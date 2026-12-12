import * as NodeServices from "@effect/platform-node/NodeServices";
import type {
  ProviderInstanceEnvironment,
  ServerProvider,
  ServerProviderAuth,
} from "@houston-app/contracts";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { withProviderAccount } from "@houston-app/provider-core/server/providerAccount";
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

const read = (directory: string, auth: ServerProviderAuth = subscriptionAuth) =>
  readClaudeAccountIdentity({
    auth,
    config: { homePath: directory },
    environment: NO_ENVIRONMENT,
  });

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
      }),
    );
  });
});
