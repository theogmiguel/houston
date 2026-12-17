import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { isUnknownUnionMember } from "../baseSchemas.ts";
import { OrchestrationV2AppThreadJson, OrchestrationV2Command } from "../orchestrationV2.ts";
import { ProviderInstanceId } from "../providerInstance.ts";
import { ServerSettings } from "../settings.ts";
import { ThreadFailover } from "./failover.ts";

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const decodeThread = Schema.decodeUnknownSync(OrchestrationV2AppThreadJson);
const encodeThread = Schema.encodeSync(OrchestrationV2AppThreadJson);
const decodeCommand = Schema.decodeUnknownSync(OrchestrationV2Command);
const decodeFailover = Schema.decodeUnknownSync(ThreadFailover);

const at = "2026-10-30T12:00:00.000Z";

// A thread payload as a server from the previous release stored it: no failover field.
const storedThread = {
  createdBy: "user",
  creationSource: "web",
  id: "thread:source",
  projectId: "project:1",
  title: "Source",
  providerInstanceId: "codex",
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { rootThreadId: "thread:source", parentThreadId: null, relationshipToParent: null },
  forkedFrom: null,
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
};

const fallback = { instanceId: "claudeAgent-b", model: "opus" };

describe("failover settings decoding", () => {
  it("decodes a settings payload without the block as no block at all", () => {
    const settings = decodeSettings({});
    expect("failover" in settings).toBe(false);
  });

  it("defaults inside the block: enabled is off, and an empty block is valid", () => {
    const settings = decodeSettings({ failover: {} });
    expect(settings.failover).toEqual({ enabled: false, providers: {} });
  });

  it("defaults one provider entry to no fallback, 90% and return after the reset", () => {
    const settings = decodeSettings({ failover: { providers: { codex: {} } } });
    expect(settings.failover?.providers["codex" as ProviderInstanceId]).toEqual({
      fallback: null,
      handoverAtPercent: 90,
      returnAfterReset: true,
      setAt: "",
    });
  });

  it("keeps a saved entry and reads a stored percent outside 1-99 as 90", () => {
    const settings = decodeSettings({
      failover: {
        enabled: true,
        providers: {
          codex: {
            fallback,
            handoverAtPercent: 85,
            returnAfterReset: false,
            setAt: at,
          },
          claudeAgent: { handoverAtPercent: 150 },
        },
      },
    });
    expect(settings.failover?.enabled).toBe(true);
    expect(settings.failover?.providers["codex" as ProviderInstanceId]).toEqual({
      fallback,
      handoverAtPercent: 85,
      returnAfterReset: false,
      setAt: at,
    });
    expect(
      settings.failover?.providers["claudeAgent" as ProviderInstanceId]?.handoverAtPercent,
    ).toBe(90);
  });
});

describe("thread failover payload", () => {
  it("decodes a thread from the previous release unchanged", () => {
    const thread = decodeThread(storedThread);
    expect(thread.failover).toBeUndefined();
    expect(encodeThread(thread)).not.toHaveProperty("failover");
  });

  it("decodes a record with only the override and fills the switch state", () => {
    const thread = decodeThread({
      ...storedThread,
      failover: {
        override: { kind: "target", target: fallback },
        overrideSetAt: at,
      },
    });
    expect(thread.failover).toEqual({
      override: { kind: "target", target: fallback },
      overrideSetAt: at,
      active: null,
      pending: null,
      declined: null,
      returnRequested: false,
    });
  });

  it("reads an unknown override kind without failing the thread", () => {
    const failover = decodeFailover({ override: { kind: "later-kind" } });
    expect(isUnknownUnionMember(failover.override)).toBe(true);
    expect(failover.override).toMatchObject({ tag: "kind", value: "later-kind" });
  });

  it("drops an unreadable failover record instead of the whole thread", () => {
    const thread = decodeThread({ ...storedThread, failover: { active: { reason: 42 } } });
    expect(thread.failover).toBeUndefined();
  });

  it("carries no note text", () => {
    expect(Object.keys(ThreadFailover.fields)).not.toContain("note");
  });
});

describe("thread.failover.set command", () => {
  it("decodes a target override and a plain inherit", () => {
    const target = decodeCommand({
      type: "thread.failover.set",
      commandId: "command:1",
      threadId: "thread:source",
      override: "target",
      target: fallback,
    });
    expect(target).toMatchObject({
      type: "thread.failover.set",
      override: "target",
      target: fallback,
    });
    const inherit = decodeCommand({
      type: "thread.failover.set",
      commandId: "command:2",
      threadId: "thread:source",
      override: "inherit",
    });
    expect(inherit).not.toHaveProperty("target");
  });
});
