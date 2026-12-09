import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  HOUSTON_LAYOUT_WORKSPACE_LIMITS as LIMITS,
  HoustonLayoutWorkspacePutInput,
  HoustonLayoutWorkspaceRecord,
  HoustonLayoutWorkspaceStreamEvent,
  layoutTabContentKey,
} from "./layoutWorkspaces.ts";

const accepts = (schema: Schema.Top, value: unknown) =>
  Schema.decodeUnknownExit(schema as Schema.Codec<unknown, unknown>)(value)._tag === "Success";

const tab = (n: number, content?: unknown) => ({
  id: `tab-${n}`,
  content: content ?? {
    kind: "chat",
    target: { kind: "server", threadRef: { environmentId: "env", threadId: `t${n}` } },
  },
});
const pane = (n: number, tabs = [tab(n)]) => ({
  id: `pane-${n}`,
  size: 1,
  activeTabId: tabs[0]!.id,
  tabs,
});
const column = (n: number) => ({ id: `col-${n}`, width: 1, panes: [pane(n)] });
// Thread ids as the server mints them: a delegated task's (129 characters) and that of a provider
// subagent started inside it (335), which embeds its parent's id percent-encoded once more.
const DELEGATED_THREAD_ID =
  "thread:delegated-task:command%3Amcp%3A198d45c5-4e2b-4b0a-a912-e367d4c6e59f%3Adelegate-task%3A04431ca0-bcc3-4bb6-bd7a-2da15d953d42";
const NESTED_SUBAGENT_THREAD_ID =
  "thread:provider:claudeAgent:native-thread:provider-thread%3Aprovider%3AclaudeAgent%3Anative-thread%3Apending%253Arun%253Athread%253Athread%25253Adelegated-task%25253Acommand%2525253Amcp%2525253A198d45c5-4e2b-4b0a-a912-e367d4c6e59f%2525253Adelegate-task%2525253A04431ca0-bcc3-4bb6-bd7a-2da15d953d42%253Aordinal%253A1%3Aa2b10cdefbc075870";

const record = (overrides: Record<string, unknown> = {}) => ({
  id: "w1",
  name: "Main",
  position: 0,
  columns: [column(1)],
  pinnedAt: null,
  hidden: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  revision: 1,
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

describe("HoustonLayoutWorkspaceRecord", () => {
  it("accepts every durable tab content kind", () => {
    const contents = [
      { kind: "chat", target: { kind: "draft", draftId: "d1" } },
      { kind: "surface", threadRef: { environmentId: "env", threadId: "t1" }, surfaceId: "diff" },
      { kind: "launcher", id: "l1", context: null },
      { kind: "page", page: "tasks", href: "/tasks" },
    ];
    const tabs = contents.map((content, n) => tab(n, content));
    expect(
      accepts(
        HoustonLayoutWorkspaceRecord,
        record({ columns: [{ ...column(1), panes: [pane(1, tabs)] }] }),
      ),
    ).toBe(true);
  });

  it("reads a record stored before icons as having none, and keeps each icon kind", () => {
    expect(accepts(HoustonLayoutWorkspaceRecord, record())).toBe(true);
    expect(
      accepts(
        HoustonLayoutWorkspaceRecord,
        record({ icon: { kind: "lucide", name: "git-branch", color: "teal" } }),
      ),
    ).toBe(true);
    expect(
      accepts(HoustonLayoutWorkspaceRecord, record({ icon: { kind: "emoji", emoji: "🚀" } })),
    ).toBe(true);
    expect(
      accepts(
        HoustonLayoutWorkspaceRecord,
        record({ icon: { kind: "monogram", text: "CD", color: "amber" } }),
      ),
    ).toBe(true);
  });

  it("refuses a malformed icon of each kind and an unknown kind", () => {
    for (const icon of [
      { kind: "lucide", name: "GitBranch", color: "teal" },
      { kind: "lucide", name: "git branch", color: "teal" },
      { kind: "lucide", name: "", color: "teal" },
      { kind: "lucide", name: "x".repeat(65), color: "teal" },
      { kind: "lucide", name: "rocket", color: "black" },
      { kind: "emoji", emoji: "" },
      { kind: "monogram", text: "A B", color: "amber" },
      { kind: "image", url: "https://example.com/a.png" },
    ]) {
      expect(accepts(HoustonLayoutWorkspaceRecord, record({ icon }))).toBe(false);
    }
  });

  it("refuses an unknown content kind or page", () => {
    expect(
      accepts(
        HoustonLayoutWorkspaceRecord,
        record({ columns: [{ ...column(1), panes: [pane(1, [tab(1, { kind: "ghost" })])] }] }),
      ),
    ).toBe(false);
    expect(
      accepts(
        HoustonLayoutWorkspaceRecord,
        record({
          columns: [{ ...column(1), panes: [pane(1, [tab(1, { kind: "page", page: "nope" })])] }],
        }),
      ),
    ).toBe(false);
  });

  it("holds each size bound at its limit and refuses one past it", () => {
    const columns = (n: number) => Array.from({ length: n }, (_, i) => column(i));
    expect(
      accepts(HoustonLayoutWorkspaceRecord, record({ columns: columns(LIMITS.columns) })),
    ).toBe(true);
    expect(
      accepts(HoustonLayoutWorkspaceRecord, record({ columns: columns(LIMITS.columns + 1) })),
    ).toBe(false);
    expect(
      accepts(HoustonLayoutWorkspaceRecord, record({ name: "x".repeat(LIMITS.nameChars) })),
    ).toBe(true);
    expect(
      accepts(HoustonLayoutWorkspaceRecord, record({ name: "x".repeat(LIMITS.nameChars + 1) })),
    ).toBe(false);
    const tabs = (n: number) => Array.from({ length: n }, (_, i) => tab(i));
    const withTabs = (n: number) =>
      record({ columns: [{ ...column(1), panes: [pane(1, tabs(n))] }] });
    expect(accepts(HoustonLayoutWorkspaceRecord, withTabs(LIMITS.tabsPerPane))).toBe(true);
    expect(accepts(HoustonLayoutWorkspaceRecord, withTabs(LIMITS.tabsPerPane + 1))).toBe(false);
  });

  it("refuses an empty pane, an empty column and an active tab outside its pane", () => {
    expect(
      accepts(HoustonLayoutWorkspaceRecord, record({ columns: [{ ...column(1), panes: [] }] })),
    ).toBe(false);
    expect(
      accepts(
        HoustonLayoutWorkspaceRecord,
        record({ columns: [{ ...column(1), panes: [{ ...pane(1), tabs: [] }] }] }),
      ),
    ).toBe(false);
    expect(
      accepts(
        HoustonLayoutWorkspaceRecord,
        record({ columns: [{ ...column(1), panes: [{ ...pane(1), activeTabId: "other" }] }] }),
      ),
    ).toBe(false);
  });

  it("refuses two tabs showing the same content and a repeated id", () => {
    const same = { ...column(1), panes: [pane(1, [tab(1), { ...tab(1), id: "tab-2" }])] };
    expect(accepts(HoustonLayoutWorkspaceRecord, record({ columns: [same] }))).toBe(false);
    expect(
      accepts(
        HoustonLayoutWorkspaceRecord,
        record({ columns: [column(1), { ...column(2), id: "col-1" }] }),
      ),
    ).toBe(false);
  });

  it("refuses a share outside (0, 1]", () => {
    expect(
      accepts(HoustonLayoutWorkspaceRecord, record({ columns: [{ ...column(1), width: 0 }] })),
    ).toBe(false);
    expect(
      accepts(HoustonLayoutWorkspaceRecord, record({ columns: [{ ...column(1), width: 1.5 }] })),
    ).toBe(false);
  });
});

describe("layoutTabContentKey", () => {
  it("separates chat, surface, page and launcher content", () => {
    const keys = [
      layoutTabContentKey({
        kind: "chat",
        target: { kind: "server", threadRef: { environmentId: "e", threadId: "t" } },
      }),
      layoutTabContentKey({ kind: "chat", target: { kind: "draft", draftId: "t" } }),
      layoutTabContentKey({
        kind: "surface",
        threadRef: { environmentId: "e", threadId: "t" },
        surfaceId: "diff",
      }),
      layoutTabContentKey({ kind: "page", page: "tasks" }),
      layoutTabContentKey({ kind: "launcher", id: "t", context: null }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("payloads", () => {
  it("a put carries the workspace and the revision it was read at", () => {
    expect(
      accepts(HoustonLayoutWorkspacePutInput, { workspace: record(), expectedRevision: 1 }),
    ).toBe(true);
    expect(accepts(HoustonLayoutWorkspacePutInput, { workspace: record() })).toBe(false);
  });

  it("the stream carries a snapshot, an upsert or a delete", () => {
    expect(
      accepts(HoustonLayoutWorkspaceStreamEvent, {
        snapshot: { workspaces: [record()], memberships: [] },
      }),
    ).toBe(true);
    expect(
      accepts(HoustonLayoutWorkspaceStreamEvent, { snapshot: { workspaces: [record()] } }),
    ).toBe(false);
    expect(accepts(HoustonLayoutWorkspaceStreamEvent, { upserted: record() })).toBe(true);
    expect(accepts(HoustonLayoutWorkspaceStreamEvent, { deleted: { workspaceId: "w1" } })).toBe(
      true,
    );
    expect(accepts(HoustonLayoutWorkspaceStreamEvent, { deleted: {} })).toBe(false);
  });

  it("the stream carries a thread's workspace and its removal", () => {
    const membership = {
      environmentId: "env",
      threadId: "t1",
      workspaceId: "w1",
      parentThreadId: null,
      railPosition: null,
    };
    expect(accepts(HoustonLayoutWorkspaceStreamEvent, { membership })).toBe(true);
    expect(
      accepts(HoustonLayoutWorkspaceStreamEvent, {
        membership: { ...membership, railPosition: 2 },
      }),
    ).toBe(true);
    expect(
      accepts(HoustonLayoutWorkspaceStreamEvent, {
        membershipRemoved: { environmentId: "env", threadId: "t1" },
      }),
    ).toBe(true);
    expect(accepts(HoustonLayoutWorkspaceStreamEvent, { membership: { threadId: "t1" } })).toBe(
      false,
    );
  });

  it("a thread id is not held to the bound of the ids a layout mints", () => {
    expect(DELEGATED_THREAD_ID.length).toBeGreaterThan(LIMITS.idChars);
    const membership = {
      environmentId: "env",
      threadId: NESTED_SUBAGENT_THREAD_ID,
      workspaceId: "w1",
      parentThreadId: DELEGATED_THREAD_ID,
      railPosition: null,
    };
    expect(
      accepts(HoustonLayoutWorkspaceStreamEvent, {
        snapshot: { workspaces: [record()], memberships: [membership] },
      }),
    ).toBe(true);
    expect(accepts(HoustonLayoutWorkspaceStreamEvent, { membership })).toBe(true);
    expect(
      accepts(HoustonLayoutWorkspaceStreamEvent, {
        membershipRemoved: { environmentId: "env", threadId: NESTED_SUBAGENT_THREAD_ID },
      }),
    ).toBe(true);
    const threadRef = { environmentId: "env", threadId: NESTED_SUBAGENT_THREAD_ID };
    const tabs = [
      tab(1, { kind: "chat", target: { kind: "server", threadRef } }),
      tab(2, { kind: "surface", threadRef, surfaceId: "diff" }),
    ];
    expect(
      accepts(
        HoustonLayoutWorkspaceRecord,
        record({ columns: [{ id: "col-1", width: 1, panes: [pane(1, tabs)] }] }),
      ),
    ).toBe(true);
    expect(
      accepts(HoustonLayoutWorkspaceStreamEvent, { membership: { ...membership, threadId: "" } }),
    ).toBe(false);
  });

  it("a file surface's id is held to a path's length, not to the bound of the ids a layout mints", () => {
    // A file an agent wrote in its scratchpad: `file:` plus a host path of 164 characters.
    const scratchFile = `file:/tmp/claude-1000/-home-user--houston-v2-scratch-2026-11-27-a-long-thread-title-slug-3b865cf0/${"d".repeat(36)}/scratchpad/credentials.txt`;
    expect(scratchFile.length).toBeGreaterThan(LIMITS.idChars);
    const threadRef = { environmentId: "env", threadId: "t1" };
    const workspaceWith = (surfaceId: string) => ({
      workspace: record({
        columns: [
          {
            id: "col-1",
            width: 1,
            panes: [
              pane(1, [
                tab(1, { kind: "chat", target: { kind: "server", threadRef } }),
                tab(2, { kind: "surface", threadRef, surfaceId }),
              ]),
            ],
          },
        ],
      }),
      expectedRevision: 1,
    });
    expect(accepts(HoustonLayoutWorkspacePutInput, workspaceWith(scratchFile))).toBe(true);
    const longest = `file:/${"p".repeat(LIMITS.surfaceIdChars - "file:/".length)}`;
    expect(accepts(HoustonLayoutWorkspacePutInput, workspaceWith(longest))).toBe(true);
    expect(accepts(HoustonLayoutWorkspacePutInput, workspaceWith(`${longest}p`))).toBe(false);
    expect(accepts(HoustonLayoutWorkspacePutInput, workspaceWith(""))).toBe(false);
  });
});
