// `until`: poll something with a probe the workflow writes, between durable sleeps. One step of the
// run lists it; each probe is a single compact journal record, so a long poll stays small and a
// restart carries on from the next probe.
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { DurableClock } from "effect/workflow";

import { checkOptions, durationOf } from "../../workflows/options.ts";
import { claim, type InRun, journaled, type RunContext } from "../../workflows/workflow.ts";
import type { InStep } from "../../workflows/stepServices.ts";

/**
 * The shortest time between probes. A probe is the workflow's own code and may call a tracker or
 * the machine; a poll faster than a second is a loop that should be an event wait instead.
 */
export const MIN_PROBE_EVERY = Duration.seconds(1);

/**
 * The most probes one poll may be asked for. Each probe is one journal record of a few hundred
 * bytes that the run keeps until it is pruned, and a replay reads them all: ten thousand keep a
 * poll's journal near two megabytes and its replay quick, and a poll that wants more (a probe every
 * second for three hours is already 10 800) is an event wait that has not been written yet.
 */
export const MAX_PROBES = 10_000;

export interface UntilOptions<A, I> {
  /** What a probe that found something gives, to keep with the step. */
  readonly returns: Schema.Codec<A, I>;
  /** The time between one probe's end and the next's start. */
  readonly every: Duration.Input;
  /** Give up with nothing after this long. Without it only `maxProbes` ends a poll that finds nothing. */
  readonly timeout?: Duration.Input;
  /** The most probes it makes, at most `MAX_PROBES`; asking for more than the timeout allows is refused at once. */
  readonly maxProbes: number;
}

const Probed = <A, I>(returns: Schema.Codec<A, I>) =>
  Schema.Struct({
    /** When the probe ran, epoch milliseconds, kept so a timeout is judged from what was recorded. */
    at: Schema.Number,
    found: Schema.Boolean,
    value: Schema.NullOr(returns),
  });

const bounds = (what: string, options: UntilOptions<unknown, unknown>) => {
  checkOptions(what, options, ["returns", "every", "timeout", "maxProbes"]);
  if (options.returns === undefined) {
    throw new Error(`${what} needs returns, the schema of what a probe gives, as step does.`);
  }
  const every = durationOf(`${what}'s every`, options.every);
  if (!Duration.isFinite(every) || Duration.toMillis(every) < Duration.toMillis(MIN_PROBE_EVERY)) {
    throw new Error(
      `${what}'s every is ${Duration.format(every)}; a poll waits at least ${Duration.format(MIN_PROBE_EVERY)} between probes. For anything quicker wait on the thing's own events.`,
    );
  }
  if (!Number.isInteger(options.maxProbes) || options.maxProbes < 1) {
    throw new Error(
      `${what} needs maxProbes, a whole number of at least 1 that bounds the poll; got ${String(options.maxProbes)}.`,
    );
  }
  if (options.maxProbes > MAX_PROBES) {
    throw new Error(
      `${what} asks for maxProbes ${options.maxProbes}, above the ${MAX_PROBES} probes a poll may make (each one is kept in the run's journal). Ask for at most ${MAX_PROBES}, lengthen every, or wait on the thing's own events instead.`,
    );
  }
  const timeout =
    options.timeout === undefined ? undefined : durationOf(`${what}'s timeout`, options.timeout);
  if (timeout !== undefined) {
    if (!Duration.isFinite(timeout)) throw new Error(`${what}'s timeout needs a finite duration.`);
    // The last sleep is cut to what is left, so a timeout that is not a whole number of intervals
    // still gets a probe when it arrives: one past the whole intervals it holds.
    const allowed = Math.ceil(Duration.toMillis(timeout) / Duration.toMillis(every)) + 1;
    if (allowed > options.maxProbes) {
      throw new Error(
        `${what} asks for a probe every ${Duration.format(every)} for ${Duration.format(timeout)}, which is up to ${allowed} probes, but maxProbes allows ${options.maxProbes}. Raise maxProbes, lengthen every, or shorten timeout.`,
      );
    }
  }
  return { every, timeout };
};

/**
 * Probe until `probe` gives `Some(value)`; `None` asks again after `every`, or what is left of
 * `timeout` if less. Gives `None` after `timeout`; reaching `maxProbes` fails naming the limit and
 * the count. A failing probe fails the step, and resuming it probes again. No model tokens, but an
 * event wait (`threads.wait`, `fs.wait`) is cheaper.
 */
// oxlint-disable-next-line houston/require-traced-definition -- an authoring call: it checks its arguments when called and returns a journaled step, which opens its own spans
export const until = <A, I, E>(
  name: string,
  probe: Effect.Effect<Option.Option<A>, E, InStep>,
  options: UntilOptions<A, I>,
): Effect.Effect<Option.Option<A>, never, InRun> => {
  const what = `until("${name}")`;
  const { every, timeout } = bounds(what, options as UntilOptions<unknown, unknown>);
  const probed = Probed(options.returns);
  const everyMs = Duration.toMillis(every);
  const run = Effect.fn(`until("${name}")`)(function* (context: RunContext["Service"]) {
    yield* context.store.stepStarted(context.runId, name, "step", "until");
    let firstAt: number | undefined;
    // What the sleeps so far add up to, recomputed on a replay from what the probes recorded.
    let sleptMs = 0;
    for (let index = 0; ; index++) {
      const result = yield* journaled(
        context,
        name,
        `until/${name}/probe/${index}`,
        probed,
        Effect.gen(function* () {
          yield* context.store.runResumed(context.runId);
          const found = yield* Effect.provideContext(probe, context.forStep(name)).pipe(
            Effect.mapError((error) => String(error)),
            Effect.orDie,
          );
          const at = DateTime.toEpochMillis(yield* DateTime.now);
          const value = Option.isSome(found) ? found.value : null;
          if (Option.isNone(found)) {
            yield* context.store.stepDetail(
              context.runId,
              name,
              `${index + 1} of at most ${options.maxProbes} probes, none found yet`,
            );
            yield* context.store.runStatus(context.runId, "waiting", `until ${name}`);
          }
          return { at, found: Option.isSome(found), value };
        }),
      );
      firstAt ??= result.at;
      if (result.found) {
        yield* context.store.stepEnded(context.runId, name, "completed", null);
        return Option.some(result.value as A);
      }
      const made = index + 1;
      // The longer of what the clock says and what the sleeps add up to: a clock set back
      // cannot stretch the timeout, and one set forward ends it no later than it would be.
      const elapsedMs = Math.max(result.at - firstAt, sleptMs);
      if (timeout !== undefined && elapsedMs >= Duration.toMillis(timeout)) {
        yield* context.store.stepEnded(context.runId, name, "completed", null);
        return Option.none<A>();
      }
      if (made >= options.maxProbes) {
        const reason = `${what} made ${made} probes without finding anything, which is the limit maxProbes gave it (${options.maxProbes}); it asked for one every ${Duration.format(every)}${timeout === undefined ? " with no timeout" : ` for up to ${Duration.format(timeout)}`}. Raise maxProbes or give it a timeout that ends sooner.`;
        // Journaled like a failed step: the run pauses here with the reason, for a person.
        return yield* journaled(
          context,
          name,
          `until/${name}/limit`,
          Schema.Void,
          Effect.die(new Error(reason)),
        );
      }
      // Never past the timeout: with an `every` longer than what is left, the last probe is made
      // when the timeout is reached and not an `every` after it.
      const sleepMs =
        timeout === undefined ? everyMs : Math.min(everyMs, Duration.toMillis(timeout) - elapsedMs);
      sleptMs += sleepMs;
      yield* DurableClock.sleep({
        name: `until/${name}/sleep/${index}`,
        duration: Duration.millis(sleepMs),
        inMemoryThreshold: Duration.zero,
      });
    }
  });
  return Effect.orDie(Effect.flatMap(claim(name), run)) as Effect.Effect<
    Option.Option<A>,
    never,
    InRun
  >;
};
