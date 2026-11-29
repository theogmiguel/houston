// The houston.bots.* requests: each is refused by name while Labs ▸ Bots is off, then its projects
// are checked, and its account when a bot is made or moves to another; the store does the rest.
import type { ProjectId } from "@houston-app/contracts";
import {
  ClaudeSettings,
  isRuntimeModeAbove,
  managedRuntimeModeCeilingMessage,
} from "@houston-app/contracts";
import type {
  HoustonBot,
  HoustonBotDeleteInput,
  HoustonBotDeleteResult,
  HoustonBotError,
  HoustonBotRestoreRevisionInput,
  HoustonBotRevisionsInput,
  HoustonBotRevisionsResult,
  HoustonBotSaveInput,
  HoustonBotSetEnabledInput,
  HoustonBotStreamEvent,
} from "@houston-app/contracts/houston/bots";
import { tokenizeCliArgs } from "@houston-app/shared/cliArgs";
import { exhaustedUsageWindow } from "@houston-app/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "@houston-app/provider-core/server/driver";
import * as ServerSettings from "../../serverSettings.ts";
import { type BotActor, checkAccount, refuse } from "./rules.ts";
import { stoppingPoll } from "./signals.ts";
import { HoustonBotStore } from "./Store.ts";

export class HoustonBotService extends Context.Service<
  HoustonBotService,
  {
    /** The bots, then each change; while Labs ▸ Bots is off, only that it is off. */
    readonly subscribe: Stream.Stream<HoustonBotStreamEvent>;
    readonly revisions: (
      input: HoustonBotRevisionsInput,
    ) => Effect.Effect<HoustonBotRevisionsResult, HoustonBotError>;
    readonly save: (
      input: HoustonBotSaveInput,
      actor: BotActor,
    ) => Effect.Effect<HoustonBot, HoustonBotError>;
    readonly restoreRevision: (
      input: HoustonBotRestoreRevisionInput,
      actor: BotActor,
    ) => Effect.Effect<HoustonBot, HoustonBotError>;
    readonly setEnabled: (
      input: HoustonBotSetEnabledInput,
    ) => Effect.Effect<HoustonBot, HoustonBotError>;
    readonly delete: (
      input: HoustonBotDeleteInput,
    ) => Effect.Effect<HoustonBotDeleteResult, HoustonBotError>;
  }
>()("@houston-app/cli/houston/bots/Service/HoustonBotService") {}

type Signal =
  | { readonly on: boolean }
  | { readonly event: HoustonBotStreamEvent }
  | { readonly stopping: number };

const LEADING_DASHES = /^-+/;
const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);

const make = Effect.gen(function* () {
  const store = yield* HoustonBotStore;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const accounts = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;

  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.orDie(effect);

  /** Launch arguments a bot's Claude account passes; an unreadable config has none. */
  const launchArgsOf = Effect.fn("HoustonBotService.launchArgsOf")(function* (instanceId: string) {
    const current = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (current === null) return "";
    const config = current.providerInstances[instanceId as never]?.config;
    if (config === undefined) return "";
    const decoded = decodeClaudeSettings(config);
    return Option.isSome(decoded) ? decoded.value.launchArgs : "";
  });

  const accountLabel = (instance: ProviderInstance | undefined, instanceId: string) =>
    instance?.displayName ?? instanceId;

  const LAUNCH_ARGUMENTS_ALLOWED = new Set([
    "add-dir",
    "model",
    "effort",
    "thinking-display",
    "verbose",
    "debug",
  ]);

  /** The first launch argument an unattended bot run would not allow, or null. */
  const unsafeLaunchArg = (launchArgs: string): string | null => {
    for (const token of tokenizeCliArgs(launchArgs)) {
      if (!token.startsWith("-")) continue;
      const name = token.replace(LEADING_DASHES, "").split("=")[0] ?? "";
      if (name.length > 0 && !LAUNCH_ARGUMENTS_ALLOWED.has(name)) return name;
    }
    return null;
  };

  const checkLaunchArgs = (
    operation: string,
    instance: ProviderInstance | undefined,
    instanceId: string,
    botName: string,
    launchArgs: string,
  ): HoustonBotError | null => {
    const flag = unsafeLaunchArg(launchArgs);
    if (flag === null) return null;
    return refuse(
      "unsupported",
      operation,
      `${accountLabel(instance, instanceId)} starts Claude with --${flag}, which changes what an unattended bot run may do. Remove it in Settings ▸ Providers, or choose another account for ${botName}.`,
      { field: "modelSelection" },
    );
  };

  /** What switching a bot on promises: a Claude account that can run Auto, with safe flags. */
  const checkSwitchOn = Effect.fn("HoustonBotService.checkSwitchOn")(function* (
    operation: string,
    bot: HoustonBot,
  ) {
    const { instanceId } = bot.modelSelection;
    const instance = yield* accounts.getInstance(instanceId);
    const accountRefusal = checkAccount(operation, instanceId, instance?.driverKind);
    if (accountRefusal !== null) return yield* accountRefusal;
    const flagRefusal = checkLaunchArgs(
      operation,
      instance,
      instanceId,
      bot.name,
      yield* launchArgsOf(instanceId),
    );
    if (flagRefusal !== null) return yield* flagRefusal;
    const snapshot = yield* instance!.snapshot.getSnapshot.pipe(Effect.orElseSucceed(() => null));
    const modes = snapshot?.supportedRuntimeModes;
    if (modes !== undefined && modes.length > 0 && !modes.includes("auto")) {
      return yield* refuse(
        "unsupported",
        operation,
        `${accountLabel(instance, instanceId)} does not offer Auto, which unattended bot runs use.`,
        { field: "modelSelection" },
      );
    }
    const ceiling = settings.managedPolicy?.limits?.maxRuntimeMode;
    if (
      settings.managedPolicy !== undefined &&
      ceiling !== undefined &&
      isRuntimeModeAbove("auto", ceiling)
    ) {
      return yield* refuse(
        "unsupported",
        operation,
        managedRuntimeModeCeilingMessage(settings.managedPolicy.organization, ceiling),
        { field: "modelSelection" },
      );
    }
  });

  /** A bot as the renderer reads it: its account's usage limit, when one is exhausted now. */
  const withLimitedUntil = Effect.fn("HoustonBotService.withLimitedUntil")(function* (
    bot: HoustonBot,
  ) {
    const instance = yield* accounts.getInstance(bot.modelSelection.instanceId);
    if (instance === undefined) return bot;
    const snapshot = yield* instance.snapshot.getSnapshot.pipe(Effect.orElseSucceed(() => null));
    if (snapshot === null) return bot;
    const window = exhaustedUsageWindow(
      snapshot,
      DateTime.toEpochMillis(yield* DateTime.now),
      bot.modelSelection.model,
    );
    if (window === undefined) return bot;
    const resetsAt =
      window.resetsAt !== undefined && Number.isFinite(Date.parse(window.resetsAt))
        ? window.resetsAt
        : null;
    return { ...bot, limitedUntil: resetsAt };
  });

  const decorate = (bots: ReadonlyArray<HoustonBot>) => Effect.forEach(bots, withLimitedUntil);

  const countStopping = run(sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM houston_bot_runs
    WHERE kind != 'asked' AND state IN ('running', 'waiting')
  `).pipe(Effect.map((rows) => Number(rows[0]?.count ?? 0)));

  const requireProject = (operation: string, field: string, projectId: ProjectId) =>
    projects.get(projectId).pipe(
      Effect.orDie,
      Effect.flatMap((project) =>
        Option.isSome(project) && project.value.deletedAt === null
          ? Effect.void
          : Effect.fail(refuse("not_found", operation, `no project ${projectId}`, { field })),
      ),
    );

  const save: HoustonBotService["Service"]["save"] = Effect.fn("HoustonBotService.save")(
    function* (input, actor) {
      const operation = "houston.bots.save";
      yield* store.requireOn(operation);
      yield* requireProject(operation, "defaultProjectId", input.defaultProjectId);
      for (const projectId of input.otherProjectIds) {
        yield* requireProject(operation, "otherProjectIds", projectId);
      }
      // An account checked before may be only unavailable now; a start checks it again.
      const { instanceId } = input.modelSelection;
      const before = input.target === null ? undefined : yield* store.find(input.target.botId);
      if (before === undefined || before.modelSelection.instanceId !== instanceId) {
        const account = yield* accounts.getInstance(instanceId);
        const accountRefusal = checkAccount(operation, instanceId, account?.driverKind);
        if (accountRefusal !== null) return yield* accountRefusal;
      }
      const account = yield* accounts.getInstance(instanceId);
      if (account !== undefined) {
        const flagRefusal = checkLaunchArgs(
          operation,
          account,
          instanceId,
          input.name,
          yield* launchArgsOf(instanceId),
        );
        if (flagRefusal !== null) return yield* flagRefusal;
      }
      return yield* withLimitedUntil(yield* store.save(input, actor));
    },
  );

  const revisions: HoustonBotService["Service"]["revisions"] = Effect.fn(
    "HoustonBotService.revisions",
  )(function* (input) {
    yield* store.requireOn("houston.bots.revisions");
    return yield* store.revisions(input);
  });

  const restoreRevision: HoustonBotService["Service"]["restoreRevision"] = Effect.fn(
    "HoustonBotService.restoreRevision",
  )(function* (input, actor) {
    yield* store.requireOn("houston.bots.restoreRevision");
    return yield* withLimitedUntil(yield* store.restoreRevision(input, actor));
  });

  const setEnabled: HoustonBotService["Service"]["setEnabled"] = Effect.fn(
    "HoustonBotService.setEnabled",
  )(function* (input) {
    yield* store.requireOn("houston.bots.setEnabled");
    if (input.enabled) {
      const bot = yield* store.find(input.botId);
      if (bot !== undefined) yield* checkSwitchOn("houston.bots.setEnabled", bot);
    }
    return yield* withLimitedUntil(yield* store.setEnabled(input));
  });

  const deleteBot: HoustonBotService["Service"]["delete"] = Effect.fn("HoustonBotService.delete")(
    function* (input) {
      yield* store.requireOn("houston.bots.delete");
      yield* store.remove(input);
      return { deleted: true as const };
    },
  );

  const snapshot = (on: boolean): Effect.Effect<HoustonBotStreamEvent> =>
    on
      ? store.list.pipe(
          Effect.flatMap(decorate),
          Effect.map((bots) => ({ snapshot: { bots } })),
        )
      : countStopping.pipe(Effect.map((stopping) => ({ off: true, stopping })));

  const decorateEvent = (event: HoustonBotStreamEvent): Effect.Effect<HoustonBotStreamEvent> =>
    "upserted" in event
      ? Effect.map(withLimitedUntil(event.upserted), (bot): HoustonBotStreamEvent => ({
          upserted: bot,
        }))
      : Effect.succeed(event);

  const subscribe: HoustonBotService["Service"]["subscribe"] = Stream.unwrap(
    Effect.gen(function* () {
      // Subscribing before the read keeps every change made during it.
      const switched = yield* settings.subscribeChanges;
      const switchedForPoll = yield* settings.subscribeChanges;
      const changes = yield* PubSub.subscribe(store.events);
      const initially = yield* store.isOn;
      const signals = Stream.merge(
        Stream.merge(
          Stream.map(switched, (current): Signal => ({ on: current.botsEnabled })),
          Stream.mapEffect(Stream.fromSubscription(changes), (event) =>
            Effect.map(decorateEvent(event), (decorated): Signal => ({ event: decorated })),
          ),
        ),
        stoppingPoll({
          switches: Stream.map(switchedForPoll, (current) => current.botsEnabled),
          initiallyOn: initially,
          ticks: Stream.tick("1 second"),
          count: countStopping,
        }).pipe(Stream.map((stopping): Signal => ({ stopping }))),
      );
      const initialStopping = initially ? 0 : yield* countStopping;
      type State = { readonly on: boolean; readonly stopping: number };
      return Stream.concat(
        Stream.fromEffect(snapshot(initially)),
        signals.pipe(
          Stream.mapAccumEffect(
            (): State => ({ on: initially, stopping: initialStopping }),
            (
              state: State,
              signal: Signal,
            ): Effect.Effect<readonly [State, ReadonlyArray<HoustonBotStreamEvent>]> =>
              Effect.gen(function* () {
                if ("event" in signal) {
                  return [state, state.on ? [signal.event] : []] as const;
                }
                if ("stopping" in signal) {
                  if (state.on || signal.stopping === state.stopping) {
                    return [state, []] as const;
                  }
                  return [
                    { ...state, stopping: signal.stopping },
                    [{ off: true, stopping: signal.stopping }],
                  ] as const;
                }
                if (signal.on === state.on) return [state, []] as const;
                const event = yield* snapshot(signal.on);
                return [
                  {
                    on: signal.on,
                    stopping: "off" in event ? event.stopping : 0,
                  },
                  [event],
                ] as const;
              }),
          ),
        ),
      );
    }),
  );

  return HoustonBotService.of({
    subscribe,
    revisions,
    save,
    restoreRevision,
    setEnabled,
    delete: deleteBot,
  });
});

export const layer = Layer.effect(HoustonBotService, make);
