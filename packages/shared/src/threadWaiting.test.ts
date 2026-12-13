import {
  OrchestrationV2RuntimeRequest,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as SchemaAST from "effect/SchemaAST";
import { describe, expect, it } from "vite-plus/test";

import { deriveThreadWait, isApprovalRequestKind, type ThreadWaitInput } from "./threadWaiting.ts";

const instance = ProviderInstanceId.make("claude");
const latestRunId = RunId.make("run-2");
const at = (iso: string) => DateTime.makeUnsafe(iso);
const question = (iso = "2026-07-28T10:00:00.000Z") => ({
  kind: "user_input" as const,
  createdAt: at(iso),
});
const subagent = (child: string) => ({
  kind: "subagent" as const,
  childThreadId: ThreadId.make(child),
});

describe("deriveThreadWait priority", () => {
  it("shows a question over subagents, then the subagents once it is answered", () => {
    const base: ThreadWaitInput = {
      providerInstanceId: instance,
      pendingRuntimeRequest: question(),
      pendingBackgroundTasks: [subagent("child-1"), subagent("child-2")],
    };
    expect(deriveThreadWait(base)).toEqual({
      kind: "question",
      since: "2026-07-28T10:00:00.000Z",
    });
    expect(deriveThreadWait({ ...base, pendingRuntimeRequest: null })).toEqual({
      kind: "subagents",
      count: 2,
      childThreadIds: ["child-1", "child-2"],
    });
  });

  it("shows approvals over a running stop", () => {
    expect(
      deriveThreadWait({
        pendingRuntimeRequest: { kind: "command", createdAt: at("2026-07-28T10:00:00.000Z") },
        latestRunStopRequested: true,
      }),
    ).toEqual({ kind: "approval", since: "2026-07-28T10:00:00.000Z" });
  });

  it("shows a requested stop over a limit hold while the run is live", () => {
    expect(
      deriveThreadWait({
        latestRunStatus: "running",
        latestRunStopRequested: true,
        pendingStartHold: {
          kind: "usage_limit",
          message: "limit",
          releaseAt: "2026-07-28T16:10:00.000Z",
        },
      }),
    ).toEqual({ kind: "stopping" });
  });

  it("does not keep showing a stop once its run has ended", () => {
    for (const latestRunStatus of ["interrupted", "completed", "failed"] as const) {
      expect(deriveThreadWait({ latestRunStatus, latestRunStopRequested: true })).toBeNull();
    }
    // A failed run with an armed limit falls through to the limit instead of a stale stop.
    expect(
      deriveThreadWait({
        latestRunStatus: "failed",
        lastErrorClass: "usage_limit",
        latestRunId,
        usageLimitResetAt: "2026-07-28T16:10:00.000Z",
        latestRunStopRequested: true,
      }),
    ).toEqual({
      kind: "usage_limited",
      resetAt: "2026-07-28T16:10:00.000Z",
    });
  });

  it("shows an armed limit hold over a memory hold", () => {
    expect(
      deriveThreadWait({
        providerInstanceId: instance,
        latestRunStatus: "failed",
        lastErrorClass: "usage_limit",
        latestRunId,
        usageLimitResetAt: "2026-07-28T16:10:00.000Z",
        limitRecovery: {
          runId: latestRunId,
          resetAt: "2026-07-28T16:10:00.000Z",
          autoResume: true,
        },
        pendingStartHold: { kind: "load", message: "memory" },
      }),
    ).toEqual({
      kind: "usage_limit",
      resetAt: "2026-07-28T16:10:00.000Z",
      providerInstanceId: instance,
    });
  });

  it("ranks subagents before a load hold, and a load hold before background work", () => {
    const hold = { kind: "load" as const, message: "memory" };
    expect(
      deriveThreadWait({ pendingBackgroundTasks: [subagent("child")], pendingStartHold: hold }),
    ).toEqual({ kind: "subagents", count: 1, childThreadIds: ["child"] });
    expect(
      deriveThreadWait({
        pendingStartHold: hold,
        pendingBackgroundTasks: [{ kind: "command", awaited: true }],
      }),
    ).toEqual({ kind: "queued", holdKind: "load" });
  });

  it("ranks a load hold before a compaction hold", () => {
    const load = deriveThreadWait({ pendingStartHold: { kind: "load", message: "memory" } });
    const compaction = deriveThreadWait({
      pendingStartHold: { kind: "context_compaction", message: "compacting" },
    });
    expect(load).toEqual({ kind: "queued", holdKind: "load" });
    expect(compaction).toEqual({ kind: "queued", holdKind: "context_compaction" });
  });

  it("ranks another thread with subagents, and shows it only when no subagent task counts", () => {
    expect(
      deriveThreadWait({ blockedOnThreadWait: true, pendingBackgroundTasks: [subagent("child")] }),
    ).toEqual({ kind: "subagents", count: 1, childThreadIds: ["child"] });
    expect(deriveThreadWait({ blockedOnThreadWait: true })).toEqual({ kind: "other_thread" });
  });
});

describe("deriveThreadWait background work", () => {
  it("counts a command or monitor only when the agent waits on it", () => {
    // A dev server or a watcher is background work the agent does not wait for.
    expect(deriveThreadWait({ pendingBackgroundTasks: [{ kind: "command" }] })).toBeNull();
    expect(deriveThreadWait({ pendingBackgroundTasks: [{ kind: "monitor" }] })).toBeNull();
    expect(
      deriveThreadWait({ pendingBackgroundTasks: [{ kind: "command", awaited: true }] }),
    ).toEqual({ kind: "background", count: 1 });
    expect(
      deriveThreadWait({ pendingBackgroundTasks: [{ kind: "monitor", awaited: true }] }),
    ).toEqual({ kind: "background", count: 1 });
  });

  it("keeps a background task and a subagent as waits without an awaited flag", () => {
    expect(deriveThreadWait({ pendingBackgroundTasks: [{ kind: "background_task" }] })).toEqual({
      kind: "background",
      count: 1,
    });
    expect(deriveThreadWait({ pendingBackgroundTasks: [subagent("child")] })).toEqual({
      kind: "subagents",
      count: 1,
      childThreadIds: ["child"],
    });
  });

  it("counts only the tasks that hold when several are pending", () => {
    expect(
      deriveThreadWait({
        pendingBackgroundTasks: [
          { kind: "command" },
          { kind: "monitor", awaited: true },
          { kind: "background_task" },
        ],
      }),
    ).toEqual({ kind: "background", count: 2 });
  });
});

describe("deriveThreadWait limit wording inputs", () => {
  const failed = {
    providerInstanceId: instance,
    latestRunStatus: "failed" as const,
    lastErrorClass: "usage_limit" as const,
    latestRunId,
  };

  it("marks the limit armed only for the latest run with automatic resume", () => {
    expect(
      deriveThreadWait({
        ...failed,
        usageLimitResetAt: "2026-07-28T16:10:00.000Z",
        limitRecovery: {
          runId: latestRunId,
          resetAt: "2026-07-28T16:10:00.000Z",
          autoResume: true,
        },
      }),
    ).toEqual({
      kind: "usage_limit",
      resetAt: "2026-07-28T16:10:00.000Z",
      providerInstanceId: instance,
    });
    expect(
      deriveThreadWait({
        ...failed,
        usageLimitResetAt: "2026-07-28T16:10:00.000Z",
        limitRecovery: {
          runId: RunId.make("run-1"),
          resetAt: "2026-07-28T16:10:00.000Z",
          autoResume: true,
        },
      }),
    ).toEqual({
      kind: "usage_limited",
      resetAt: "2026-07-28T16:10:00.000Z",
      providerInstanceId: instance,
    });
    expect(
      deriveThreadWait({
        ...failed,
        usageLimitResetAt: "2026-07-28T16:10:00.000Z",
        limitRecovery: {
          runId: latestRunId,
          resetAt: "2026-07-28T16:10:00.000Z",
          autoResume: false,
        },
      }),
    ).toEqual({
      kind: "usage_limited",
      resetAt: "2026-07-28T16:10:00.000Z",
      providerInstanceId: instance,
    });
  });

  it("reports no reset when the failure carried none", () => {
    expect(deriveThreadWait(failed)).toEqual({
      kind: "usage_limited",
      resetAt: null,
      providerInstanceId: instance,
    });
  });

  it("presents a usage-limit start hold with its release time", () => {
    expect(
      deriveThreadWait({
        pendingStartHold: {
          kind: "usage_limit",
          message: "limit",
          releaseAt: "2026-07-28T16:10:00.000Z",
        },
      }),
    ).toEqual({
      kind: "queued",
      holdKind: "usage_limit",
      resetAt: "2026-07-28T16:10:00.000Z",
    });
  });
});

describe("deriveThreadWait hold kinds", () => {
  it.each([
    "load",
    "context_compaction",
    "workspace_preparation",
    "disabled_instance",
    "stopped_thread",
    "runtime_mode_ceiling",
  ] as const)("keeps %s as its hold kind", (kind) => {
    expect(deriveThreadWait({ pendingStartHold: { kind, message: "held" } })).toEqual({
      kind: "queued",
      holdKind: kind,
    });
  });
});

describe("deriveThreadWait resilience", () => {
  it("is empty for an empty shell", () => {
    expect(deriveThreadWait({})).toBeNull();
  });

  it("falls to the next reason when a request kind is unknown", () => {
    expect(
      deriveThreadWait({
        pendingRuntimeRequest: {
          kind: "from_a_newer_server" as never,
          createdAt: at("2026-07-28T10:00:00.000Z"),
        },
        pendingBackgroundTasks: [subagent("child")],
      }),
    ).toEqual({ kind: "subagents", count: 1, childThreadIds: ["child"] });
  });

  it("keeps a question with an unreadable age instead of throwing", () => {
    expect(
      deriveThreadWait({
        pendingRuntimeRequest: {
          kind: "user_input",
          createdAt: "not a date" as never,
        },
      }),
    ).toEqual({ kind: "question" });
  });

  it("keeps a limit unarmed when its recovery is unreadable", () => {
    expect(
      deriveThreadWait({
        latestRunStatus: "failed",
        lastErrorClass: "usage_limit",
        latestRunId,
        usageLimitResetAt: "not a date",
        limitRecovery: {
          runId: latestRunId,
          resetAt: "not a date",
          autoResume: true,
        },
      }),
    ).toEqual({ kind: "usage_limited", resetAt: null });
  });

  it("keeps an unknown start hold as a generic queue reason", () => {
    expect(
      deriveThreadWait({
        pendingStartHold: { kind: "from_a_newer_server" as never, message: "held" },
      }),
    ).toEqual({ kind: "queued", holdKind: "from_a_newer_server" });
  });
});

describe("isApprovalRequestKind", () => {
  const stringLiterals = (ast: SchemaAST.AST): ReadonlyArray<string> => {
    switch (ast._tag) {
      case "Literal":
        return typeof ast.literal === "string" ? [ast.literal] : [];
      case "Union":
        return ast.types.flatMap(stringLiterals);
      default:
        return [];
    }
  };

  it("classifies every runtime request kind as the status pill does", () => {
    const kinds = stringLiterals(OrchestrationV2RuntimeRequest.fields.kind.ast);
    expect(kinds.length).toBeGreaterThan(0);
    for (const kind of kinds) {
      const approval = kind !== "user_input" && kind !== "auth_refresh";
      expect(isApprovalRequestKind(kind)).toBe(approval);
      expect(
        deriveThreadWait({
          pendingRuntimeRequest: {
            kind: kind as never,
            createdAt: at("2026-07-28T10:00:00.000Z"),
          },
        })?.kind === "approval",
      ).toBe(approval);
    }
    // A kind a newer server sends is not guessed to be an approval.
    expect(isApprovalRequestKind("from_a_newer_server")).toBe(false);
  });
});
