import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProviderInstanceEnvironmentVariableName,
  type ProviderInstanceEnvironment,
  type ServerProviderAuth,
} from "@houston-app/contracts";
import * as HostProcess from "@houston-app/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { readGrokAccountIdentity } from "./GrokAccountIdentity.ts";

const credentialFile = (fields: { readonly auth_mode?: string; readonly email?: string }) =>
  JSON.stringify({
    "https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828": {
      key: "secret-key",
      ...fields,
    },
  });

const environmentWith = (home: string): ProviderInstanceEnvironment => [
  { name: ProviderInstanceEnvironmentVariableName.make("HOME"), value: home, sensitive: false },
];

const signedInAuth: ServerProviderAuth = {
  status: "authenticated",
  type: "cached_token",
  label: "Grok account",
};

const writeCredentials = Effect.fn("GrokAccountIdentity.test.writeCredentials")(function* (
  home: string,
  contents: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.makeDirectory(path.join(home, ".grok"), { recursive: true });
  yield* fileSystem.writeFileString(path.join(home, ".grok", "auth.json"), contents);
});

const readFrom = Effect.fn("GrokAccountIdentity.test.readFrom")(function* (
  home: string,
  contents: string,
  options: {
    readonly auth?: ServerProviderAuth;
    readonly hostEnvironment?: NodeJS.ProcessEnv;
  } = {},
) {
  yield* writeCredentials(home, contents);
  return yield* readGrokAccountIdentity({
    auth: options.auth ?? signedInAuth,
    environment: environmentWith(home),
  }).pipe(Effect.provideService(HostProcess.Environment, options.hostEnvironment ?? {}));
});

describe("readGrokAccountIdentity", () => {
  it.effect("keys a non-API-key credential on its lowercased email without a network request", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const first = yield* fileSystem.makeTempDirectoryScoped({ prefix: "grok-first-" });
      const second = yield* fileSystem.makeTempDirectoryScoped({ prefix: "grok-second-" });
      const other = yield* fileSystem.makeTempDirectoryScoped({ prefix: "grok-other-" });
      // The read needs only the file system and a path: no HTTP client is in scope.
      const a = yield* readFrom(
        first,
        credentialFile({ auth_mode: "oauth", email: "Dev@Example.com" }),
      );
      const b = yield* readFrom(
        second,
        credentialFile({ auth_mode: "oauth", email: "dev@example.com" }),
      );
      const c = yield* readFrom(
        other,
        credentialFile({ auth_mode: "oauth", email: "other@example.com" }),
      );
      expect(a!.email).toBe("Dev@Example.com");
      expect(a!.id).toBe(b!.id);
      expect(a!.id).not.toBe(c!.id);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("shows no account in API-key mode or without an email", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "grok-key-" });
      expect(
        yield* readFrom(home, credentialFile({ auth_mode: "api_key", email: "dev@example.com" })),
      ).toBeUndefined();
      expect(yield* readFrom(home, credentialFile({ auth_mode: "oauth" }))).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("shows no account unless the probe reports a signed-in account", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "grok-signed-out-" });
      for (const auth of [
        { status: "unauthenticated" as const },
        { status: "unknown" as const },
      ] satisfies ReadonlyArray<ServerProviderAuth>) {
        expect(
          yield* readFrom(home, credentialFile({ auth_mode: "oauth", email: "dev@example.com" }), {
            auth,
          }),
        ).toBeUndefined();
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("shows no account when the host selects API-key mode", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "grok-host-key-" });
      expect(
        yield* readFrom(home, credentialFile({ auth_mode: "oauth", email: "dev@example.com" }), {
          hostEnvironment: { XAI_API_KEY: "xai-secret" },
        }),
      ).toBeUndefined();
      // The same file names the account when the host does not set the key.
      expect(
        yield* readFrom(home, credentialFile({ auth_mode: "oauth", email: "dev@example.com" })),
      ).toBeDefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
