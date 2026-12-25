import { describe, expect, it } from "vite-plus/test";

import {
  resolveThreadDetailsVisibility,
  setThreadDetailsItem,
  THREAD_DETAILS_ITEMS,
} from "./threadDetailsItems";

const usage = THREAD_DETAILS_ITEMS.find((item) => item.id === "usage")!;
const memory = THREAD_DETAILS_ITEMS.find((item) => item.id === "memory")!;
const servers = THREAD_DETAILS_ITEMS.find((item) => item.id === "servers")!;
const environment = THREAD_DETAILS_ITEMS.find((item) => item.id === "environment")!;
const workspace = THREAD_DETAILS_ITEMS.find((item) => item.id === "workspace")!;
const pick = (visibility: Record<string, boolean>) => [
  visibility.environment,
  visibility.workspace,
];

describe("thread details items", () => {
  it.each([
    { legacy: false, items: {}, usage: true },
    { legacy: true, items: {}, usage: true },
    { legacy: true, items: { usage: false }, usage: false },
    { legacy: false, items: { usage: true, retired: false }, usage: true },
  ])("resolves Usage from overrides and the retired Labs flag: %o", (row) => {
    const visibility = resolveThreadDetailsVisibility({
      threadDetailsItems: row.items,
      threadDetailsUsageEnabled: row.legacy,
    });
    expect(visibility.usage).toBe(row.usage);
    expect(visibility.memory).toBe(false);
    expect(visibility.servers).toBe(true);
  });

  it("resolves Usage, Context and Memory independently", () => {
    const base = { threadDetailsUsageEnabled: false };
    const visibility = resolveThreadDetailsVisibility({
      ...base,
      threadDetailsItems: { usage: true, memory: true },
    });
    expect([visibility.usage, visibility.context, visibility.memory]).toEqual([true, false, true]);
    expect(resolveThreadDetailsVisibility({ ...base, threadDetailsItems: {} }).context).toBe(false);
    const legacy = resolveThreadDetailsVisibility({
      threadDetailsItems: { context: false },
      threadDetailsUsageEnabled: true,
    });
    expect([legacy.usage, legacy.context, legacy.memory]).toEqual([true, false, false]);
  });

  it("lists Context and Memory after Usage, off by default while Usage is on", () => {
    const usageIndex = THREAD_DETAILS_ITEMS.findIndex((item) => item.id === "usage");
    const memoryIndex = THREAD_DETAILS_ITEMS.findIndex((item) => item.id === "memory");
    const contextIndex = THREAD_DETAILS_ITEMS.findIndex((item) => item.id === "context");
    expect([contextIndex, memoryIndex]).toEqual([usageIndex + 1, usageIndex + 2]);
    expect(memory.defaultVisible).toBe(false);
    expect(usage.defaultVisible).toBe(true);
  });

  it("stores only choices that differ from the default", () => {
    const legacyOn = { threadDetailsItems: {}, threadDetailsUsageEnabled: true };
    expect(setThreadDetailsItem(legacyOn, usage, false)).toEqual({ usage: false });
    expect(setThreadDetailsItem(legacyOn, usage, true)).toEqual({});
    expect(setThreadDetailsItem(legacyOn, memory, true)).toEqual({ memory: true });
    expect(setThreadDetailsItem(legacyOn, memory, false)).toEqual({});

    const hidden = { threadDetailsItems: { servers: false }, threadDetailsUsageEnabled: false };
    expect(setThreadDetailsItem(hidden, servers, true)).toEqual({});
  });

  it("keeps the stored Machine choice working and starts Workspace from it", () => {
    const base = { threadDetailsUsageEnabled: false };
    const resolve = (threadDetailsItems: Record<string, boolean>) =>
      resolveThreadDetailsVisibility({ ...base, threadDetailsItems });
    expect(pick(resolve({}))).toEqual([true, true]);
    expect(pick(resolve({ environment: false }))).toEqual([false, false]);
    expect(pick(resolve({ environment: true }))).toEqual([true, true]);
    expect(pick(resolve({ environment: false, workspace: true }))).toEqual([false, true]);
    expect(pick(resolve({ workspace: false }))).toEqual([true, false]);
  });

  it("pins Workspace when Machine changes, so the older choice does not move it", () => {
    const hiddenMachine = {
      threadDetailsItems: { environment: false },
      threadDetailsUsageEnabled: false,
    };
    expect(setThreadDetailsItem(hiddenMachine, environment, true)).toEqual({ workspace: false });
    expect(setThreadDetailsItem(hiddenMachine, workspace, true)).toEqual({
      environment: false,
      workspace: true,
    });

    const untouched = { threadDetailsItems: {}, threadDetailsUsageEnabled: false };
    expect(setThreadDetailsItem(untouched, environment, false)).toEqual({
      environment: false,
      workspace: true,
    });
  });
});
