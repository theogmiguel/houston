import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/** Counts on each tick only while the switch is off; a switch stream cancels the poll. */
// oxlint-disable-next-line houston/require-traced-definition -- a pure stream combinator; the count effect it wraps owns its span
export const stoppingPoll = (options: {
  readonly switches: Stream.Stream<boolean>;
  readonly initiallyOn: boolean;
  readonly ticks: Stream.Stream<void>;
  readonly count: Effect.Effect<number>;
}): Stream.Stream<number> =>
  Stream.concat(Stream.succeed(options.initiallyOn), options.switches).pipe(
    Stream.changes,
    Stream.switchMap((on) =>
      on ? Stream.empty : options.ticks.pipe(Stream.mapEffect(() => options.count)),
    ),
  );
