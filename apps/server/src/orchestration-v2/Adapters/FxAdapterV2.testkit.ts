import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { FxSettings } from "@houston-app/provider-fx/settings";
import {
  FX_ACP_CANCEL_BEHAVIOR,
  FX_DRIVER_KIND,
  makeFxAdapterV2,
} from "@houston-app/provider-fx/testing";
import { ProviderInstanceId } from "@houston-app/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { resolveSelfInvocation } from "@houston-app/shared/nodeRuntime";

import * as IdAllocator from "@houston-app/provider-core/server/IdAllocator";
import * as TestProviderHost from "@houston-app/provider-testing/TestProviderHost";
import type { ProviderReplayGate } from "@houston-app/provider-testing/replayGate";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import type { OrchestratorV2ProviderReplayHarness } from "../testkit/ProviderReplayHarness.ts";
import {
  addAcpReplayCompletenessFinalizer,
  type AcpReplayTranscript,
  AcpReplayTranscriptDecodeError,
  decodeAcpReplayTranscript,
  makeAcpReplayRuntime,
} from "./AcpAdapterV2.testkit.ts";

const DEFAULT_FX_SETTINGS = Schema.decodeSync(FxSettings)({});
const FX_INSTANCE_ID = ProviderInstanceId.make("fx");

function layerFxProviderAdapterRegistryReplay(
  transcript: AcpReplayTranscript,
  options: { readonly replayGate?: ProviderReplayGate } = {},
) {
  const layerHost = TestProviderHost.layer().pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  return ProviderAdapterRegistry.layerFromAdaptersEffect(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const replayGate = options.replayGate;
      const replayDir = yield* fileSystem
        .makeTempDirectoryScoped({
          prefix: `houston-orchestration-v2-fx-replay-${transcript.scenario}-`,
        })
        .pipe(Effect.orDie);
      const statusPath = path.join(replayDir, "status.json");
      const scriptPath = yield* path
        .fromFileUrl(new URL("../../../scripts/acp-replay-agent.ts", import.meta.url))
        .pipe(Effect.orDie);
      let replayRuntimeStarted = false;
      const adapter = yield* makeFxAdapterV2({
        instanceId: FX_INSTANCE_ID,
        settings: DEFAULT_FX_SETTINGS,
        environment: {},
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (runtimeInput) => {
          replayRuntimeStarted = true;
          return makeAcpReplayRuntime({
            transcript,
            statusPath,
            scriptPath,
            childProcessSpawner,
            fileSystem,
            cancelBehavior: FX_ACP_CANCEL_BEHAVIOR,
            ...(replayGate === undefined ? {} : { replayGate }),
          })(runtimeInput);
        },
        ...(replayGate === undefined
          ? {}
          : {
              testHooks: {
                onDeferredFinalizeScheduled: (debounce) =>
                  Effect.sync(() => replayGate.recordFinishArmed(debounce)),
              },
            }),
      });
      yield* addAcpReplayCompletenessFinalizer(
        fileSystem,
        statusPath,
        transcript,
        () => replayRuntimeStarted,
      );
      return [adapter];
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(layerHost, NodeServices.layer, NodeCrypto.layer, IdAllocator.layer),
    ),
    Layer.merge(
      Layer.effectDiscard(
        Effect.addFinalizer(() => Effect.sync(() => options.replayGate?.releaseAll())),
      ),
    ),
  );
}

export const FxOrchestratorReplayHarness: OrchestratorV2ProviderReplayHarness<
  AcpReplayTranscript,
  AcpReplayTranscriptDecodeError
> = {
  driver: FX_DRIVER_KIND,
  decodeTranscript: (transcript) => decodeAcpReplayTranscript(transcript, FX_DRIVER_KIND),
  makeProviderAdapterRegistryLayer: layerFxProviderAdapterRegistryReplay,
};
