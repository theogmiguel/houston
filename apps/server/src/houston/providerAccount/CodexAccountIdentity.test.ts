import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CodexSettings,
  ProviderInstanceEnvironmentVariableName,
  type ProviderInstanceEnvironment,
  type ServerProviderAuth,
} from "@houston-app/contracts";
import * as HostProcess from "@houston-app/shared/HostProcess";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { assert, expect, it } from "@effect/vitest";

import {
  codexAccountIdentityFromIdToken,
  readCodexAccountIdentity,
} from "./CodexAccountIdentity.ts";

const decodeCodexSettings = Schema.decodeSync(CodexSettings);

const chatGptAuth: ServerProviderAuth = {
  status: "authenticated",
  type: "chatgpt",
  label: "ChatGPT",
};

const idToken = (claims: Record<string, unknown>): string =>
  `e30.${Base64Url.encode(JSON.stringify(claims))}.signature`;

const claimsFor = (accountId: string, plan = "plus") => ({
  email: "dev@example.com",
  "https://api.openai.com/auth": { chatgpt_account_id: accountId, chatgpt_plan_type: plan },
});

const configFor = (homePath: string) => decodeCodexSettings({ enabled: true, homePath });

const read = (
  homePath: string,
  auth: ServerProviderAuth = chatGptAuth,
  environment: ProviderInstanceEnvironment = [],
) =>
  readCodexAccountIdentity({ auth, config: configFor(homePath), environment }).pipe(
    // The host environment is the CLI's base; keep it empty so the test is deterministic.
    Effect.provideService(HostProcess.Environment, {}),
  );

const makeTempDir = Effect.fn("CodexAccountIdentity.test.makeTempDir")(function* (prefix: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({ prefix });
});

const writeAuth = Effect.fn("CodexAccountIdentity.test.writeAuth")(function* (
  home: string,
  auth: unknown,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(home, { recursive: true });
  yield* fileSystem.writeFileString(
    path.join(home, "auth.json"),
    typeof auth === "string" ? auth : JSON.stringify(auth),
  );
});

it.layer(NodeServices.layer)("CodexAccountIdentity", (it) => {
  it.effect("keys one account from tokens.account_id with the id token's email and plan", () =>
    Effect.gen(function* () {
      const home = yield* makeTempDir("codex-");
      yield* writeAuth(home, {
        tokens: { account_id: "account-1", id_token: idToken(claimsFor("account-1")) },
      });
      const identity = yield* read(home);
      expect(identity).toMatchObject({
        email: "dev@example.com",
        plan: "ChatGPT Plus Subscription",
      });
      expect(identity!.id).toBe(
        codexAccountIdentityFromIdToken(idToken(claimsFor("account-1")))!.id,
      );
      expect(JSON.stringify(identity)).not.toContain("account-1");
    }),
  );

  it.effect("matches a managed profile to a shadow home, and splits personal from Team", () =>
    Effect.gen(function* () {
      const home = yield* makeTempDir("codex-managed-");
      yield* writeAuth(home, { tokens: { account_id: "account-1" } });
      const shadowHome = yield* read(home);
      const managed = codexAccountIdentityFromIdToken(idToken(claimsFor("account-1")));
      const team = codexAccountIdentityFromIdToken(idToken(claimsFor("account-team")));
      expect(shadowHome!.id).toBe(managed!.id);
      expect(managed!.id).not.toBe(team!.id);
    }),
  );

  it.effect("shows no account for an API key or a keyring-only login", () =>
    Effect.gen(function* () {
      const apiKeyHome = yield* makeTempDir("codex-key-");
      yield* writeAuth(apiKeyHome, { OPENAI_API_KEY: "sk-test", tokens: null });
      assert.isUndefined(yield* read(apiKeyHome));

      const keyringOnly = yield* makeTempDir("codex-ring-");
      assert.isUndefined(yield* read(keyringOnly));

      const apiKeyAuth: ServerProviderAuth = {
        status: "authenticated",
        type: "apiKey",
        label: "OpenAI API Key",
      };
      const withTokens = yield* makeTempDir("codex-mix-");
      yield* writeAuth(withTokens, {
        OPENAI_API_KEY: "sk-test",
        tokens: { account_id: "account-1" },
      });
      assert.isUndefined(yield* read(withTokens, apiKeyAuth));
    }),
  );

  it.effect("maps a malformed auth file to no account and keeps its token out of the result", () =>
    Effect.gen(function* () {
      const home = yield* makeTempDir("codex-bad-");
      const token = "sk-secret-token";
      yield* writeAuth(home, `{"tokens": {"access_token": "${token}"`);
      const identity = yield* read(home);
      expect(identity).toBeUndefined();
      expect(JSON.stringify(identity ?? null)).not.toContain(token);
    }),
  );

  it.effect("never puts a raw organization id on the identity", () =>
    Effect.gen(function* () {
      const home = yield* makeTempDir("codex-org-");
      const organizationId = "org-1234567890abcdef";
      yield* writeAuth(home, {
        tokens: {
          account_id: "account-1",
          id_token: idToken({
            ...claimsFor("account-1"),
            "https://api.openai.com/auth": {
              chatgpt_account_id: "account-1",
              chatgpt_plan_type: "plus",
              organization_id: organizationId,
              organizations: [{ id: organizationId, title: "Acme", is_default: true }],
            },
          }),
        },
      });
      const identity = yield* read(home);
      expect(identity).toBeDefined();
      // A raw provider id is never a display value, whatever claim carries it.
      expect(JSON.stringify(identity)).not.toContain(organizationId);
    }),
  );

  it.effect("honours an instance CODEX_HOME when no home is configured", () =>
    Effect.gen(function* () {
      const home = yield* makeTempDir("codex-env-home-");
      yield* writeAuth(home, {
        tokens: { account_id: "account-env", id_token: idToken(claimsFor("account-env")) },
      });
      const environment: ProviderInstanceEnvironment = [
        {
          name: ProviderInstanceEnvironmentVariableName.make("CODEX_HOME"),
          value: home,
          sensitive: false,
        },
      ];
      const identity = yield* read("", chatGptAuth, environment);
      expect(identity!.id).toBe(
        codexAccountIdentityFromIdToken(idToken(claimsFor("account-env")))!.id,
      );
    }),
  );
});
