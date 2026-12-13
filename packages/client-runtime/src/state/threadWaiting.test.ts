import { EnvironmentId, ThreadId, type OrchestrationV2ThreadShell } from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { threadWaitReason } from "./threadWaiting.ts";

const environmentId = EnvironmentId.make("environment-test");
const at = DateTime.makeUnsafe("2026-07-28T10:00:00.000Z");

function shell(patch: Partial<OrchestrationV2ThreadShell>) {
  return presentThreadShell(environmentId, { ...v2ThreadShell, ...patch });
}

describe("threadWaitReason", () => {
  it("clears or falls to the next reason on the next shell snapshot", () => {
    const question = shell({
      pendingRuntimeRequest: {
        id: "request-1" as never,
        kind: "user_input",
        createdAt: at,
        blocking: true,
      },
    });
    expect(threadWaitReason(question)).toEqual({
      kind: "question",
      since: "2026-07-28T10:00:00.000Z",
    });

    const answered = shell({
      pendingRuntimeRequest: null,
      pendingBackgroundTasks: [
        { taskId: "task-1", kind: "subagent", childThreadId: ThreadId.make("child-1") },
      ],
    });
    expect(threadWaitReason(answered)).toEqual({
      kind: "subagents",
      count: 1,
      childThreadIds: ["child-1"],
    });

    expect(threadWaitReason(shell({}))).toBeNull();
  });

  it("carries a queued start's hold from the shell to the reason", () => {
    expect(
      threadWaitReason(shell({ pendingStartHold: { kind: "load", message: "memory" } })),
    ).toEqual({ kind: "queued", holdKind: "load" });
  });

  it("shows a child's pending question or approval from the rolled-up request", () => {
    expect(
      threadWaitReason(presentThreadShell(environmentId, v2ThreadShell, "user_input")),
    ).toEqual({ kind: "question" });
    expect(threadWaitReason(presentThreadShell(environmentId, v2ThreadShell, "approval"))).toEqual({
      kind: "approval",
    });
  });

  it("falls to the next reason when a shell field is missing", () => {
    const partial = {
      ...shell({}),
      source: undefined,
      pendingBackgroundTasks: undefined,
    } as unknown as EnvironmentThreadShell;
    expect(threadWaitReason(partial)).toBeNull();
    expect(
      threadWaitReason({
        ...partial,
        pendingSubagentRequest: "user_input",
      } as EnvironmentThreadShell),
    ).toEqual({ kind: "question" });
  });

  it("carries a background task's awaited flag to the reason", () => {
    expect(
      threadWaitReason(
        shell({ pendingBackgroundTasks: [{ taskId: "task-1", kind: "command", awaited: true }] }),
      ),
    ).toEqual({ kind: "background", count: 1 });
    expect(
      threadWaitReason(shell({ pendingBackgroundTasks: [{ taskId: "task-2", kind: "monitor" }] })),
    ).toBeNull();
  });
});
