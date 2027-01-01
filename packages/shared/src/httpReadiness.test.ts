import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import { type ErrorLogFiles, errorLogger, makeErrorLog } from "./errorLog.ts";
import { waitForHttpReady } from "./httpReadiness.ts";
import { makeLocalFileTracer, type TraceRecord } from "./observability.ts";

const READINESS_SPAN = "shared.httpReadiness.waitForHttpReady";
const LOG_DIR = "/logs";

class ReadinessTimeoutError extends Data.TaggedError("ReadinessTimeoutError")<{
  readonly kind: string;
  readonly attempts: number;
}> {}

const makeError = ({ cause, attempt }: { readonly cause: unknown; readonly attempt: number }) =>
  new ReadinessTimeoutError({
    kind:
      typeof cause === "object" && cause !== null && "kind" in cause
        ? String((cause as { readonly kind: unknown }).kind)
        : "probe-failure",
    attempts: attempt,
  });

/** In-memory error-log files, read back as parsed entries. */
const makeFiles = () => {
  const contents = new Map<string, string>();
  const files: ErrorLogFiles = {
    prepare: () => {},
    append: (filePath, text) => {
      contents.set(filePath, (contents.get(filePath) ?? "") + text);
    },
    list: () =>
      [...contents.keys()].map((filePath) => filePath.slice(filePath.lastIndexOf("/") + 1)),
    measure: (filePath) => {
      const text = contents.get(filePath) ?? "";
      return {
        bytes: new TextEncoder().encode(text).byteLength,
        torn: text !== "" && !text.endsWith("\n"),
      };
    },
    remove: (filePath) => {
      contents.delete(filePath);
    },
  };
  return {
    files,
    entries: () =>
      [...contents.values()]
        .flatMap((text) => text.split("\n"))
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
};

type ProbeOutcome = "transport-error" | "unavailable" | "ready";

/**
 * Runs `waitForHttpReady` under the desktop tracer and error log, with a client that counts
 * attempts and answers each with a transport error, a 503 or a 200.
 */
const probe = (options: {
  readonly timeoutMs: number;
  readonly intervalMs: number;
  readonly answer: (attempt: number) => ProbeOutcome;
}) =>
  Effect.gen(function* () {
    const memory = makeFiles();
    const records: Array<TraceRecord> = [];
    const errorLog = makeErrorLog({
      directory: LOG_DIR,
      process: "desktop",
      clock: yield* Clock.Clock,
      attributes: () => ({ kept: {} }),
      files: memory.files,
    });
    const tracer = yield* makeLocalFileTracer({
      filePath: "unused",
      maxBytes: 1024,
      maxFiles: 1,
      batchWindowMs: 10_000,
      sink: {
        filePath: "unused",
        push: (record) => records.push(record),
        flush: Effect.void,
        close: () => Effect.void,
      },
      onFailure: errorLog.recordSpan,
    });
    const attempts = yield* Ref.make(0);
    const client = HttpClient.make((request) =>
      Effect.gen(function* () {
        const attempt = yield* Ref.updateAndGet(attempts, (count) => count + 1);
        const outcome = options.answer(attempt);
        if (outcome === "transport-error") {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause: new TypeError("fetch failed"),
            }),
          });
        }
        if (outcome === "unavailable") {
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 503 }));
        }
        return HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }));
      }),
    );

    const exit = yield* Effect.exit(
      waitForHttpReady({
        baseUrl: "http://127.0.0.1:1",
        path: "/.well-known/houston/environment",
        timeoutMs: options.timeoutMs,
        intervalMs: options.intervalMs,
        makeError,
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(Tracer.Tracer, tracer),
          Layer.succeed(HttpClient.HttpClient, client),
          Logger.layer([errorLogger(errorLog)], { mergeWithExisting: false }),
          Layer.succeed(References.MinimumLogLevel, "Info"),
        ),
      ),
    );

    return {
      exit,
      records,
      entries: memory.entries(),
      attempts: yield* Ref.get(attempts),
    };
  }).pipe(Effect.provide(NodeServices.layer));

const runProbe = (options: Parameters<typeof probe>[0]) =>
  Effect.gen(function* () {
    const fiber = yield* probe(options).pipe(Effect.forkChild);
    yield* TestClock.adjust(Duration.millis(100));
    return yield* Fiber.join(fiber);
  });

describe("waitForHttpReady", () => {
  it.effect("records no per-attempt error or client span for transport failures and 503s", () =>
    Effect.gen(function* () {
      const outcomes: ReadonlyArray<ProbeOutcome> = [
        "transport-error",
        "unavailable",
        "transport-error",
        "unavailable",
      ];
      const { exit, records, entries, attempts } = yield* runProbe({
        timeoutMs: 10_000,
        intervalMs: 1,
        answer: (attempt) => outcomes[attempt - 1] ?? "ready",
      });

      assert.isTrue(Exit.isSuccess(exit));
      assert.strictEqual(attempts, outcomes.length + 1);
      assert.deepStrictEqual(entries, []);
      assert.deepStrictEqual(
        records.map((record) => record.name),
        [READINESS_SPAN],
      );
    }),
  );

  it.effect("surfaces an overall timeout once without per-attempt client spans", () =>
    Effect.gen(function* () {
      const { exit, records, entries, attempts } = yield* runProbe({
        timeoutMs: 50,
        intervalMs: 5,
        answer: () => "unavailable",
      });

      assert.isTrue(Exit.isFailure(exit));
      const error = Option.getOrUndefined(Exit.findErrorOption(exit));
      assert.instanceOf(error, ReadinessTimeoutError);
      assert.strictEqual(error.kind, "overall-timeout");
      assert.isAbove(attempts, 1);
      assert.deepStrictEqual(
        records.map((record) => record.name),
        [READINESS_SPAN],
      );
      assert.lengthOf(entries, 1);
      assert.strictEqual(entries[0]?.kind, "span");
      assert.strictEqual(entries[0]?.name, READINESS_SPAN);
      assert.strictEqual(entries[0]?.error, "ReadinessTimeoutError");
    }),
  );
});
