import { scopedThreadKey, scopeThreadRef } from "@houston-app/client-runtime/environment";
import { ProviderDriverKind, ProviderInstanceId, type EnvironmentId } from "@houston-app/contracts";
import { ShuffleIcon } from "lucide-react";
import { useState } from "react";

import { useT } from "~/i18n/useT";
import { usePrimaryEnvironment, usePrimaryEnvironmentId } from "../../state/environments";
import type { SidebarRowLayout } from "../../threads/sidebarRowLayout";
import { cn } from "../../lib/utils";
import type { SidebarProviderEntry } from "../sidebar/SidebarProviderStack";
import {
  SidebarRowPreviewContext,
  type SidebarRowPreview,
} from "../sidebar/sidebarRowLayoutContext";
import { ThreadCard } from "../sidebar/ThreadCard";
import { Button } from "../ui/button";
import {
  ROW_EDITOR_CAPTION_CLS,
  ROW_EDITOR_PREVIEW_BOX_CLS,
} from "../ui/sidebar-row-editor-recipes";
import { previewThreads } from "./sidebarRowPreviewThreads";

const noop = () => {};
const pickNothing = async () => null;

/** Composed fixture: two providers the samples alternate between, whatever the machine has set up. */
const PREVIEW_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map(
  (
    [
      ["codex", "Codex"],
      ["claudeAgent", "Claude"],
    ] as const
  ).map(([id, displayName]) => [
    id,
    {
      instanceId: ProviderInstanceId.make(id),
      driverKind: ProviderDriverKind.make(id),
      enabled: true,
      displayName,
      accentColor: undefined,
      acpRegistryAgentId: undefined,
      acpRegistryIconUrl: undefined,
      models: [],
    },
  ]),
);

/** The sidebar's default width, so the sample cards wrap and truncate where the sidebar does. */
const PREVIEW_WIDTH_PX = 280;

// Mulberry32: one seed gives one mix, so a re-render keeps the threads it drew.
function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Sample threads drawn by the sidebar's own card, so the preview cannot drift from the sidebar. */
export function SidebarRowPreviewColumn({ layout }: { layout: SidebarRowLayout }) {
  const t = useT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primaryLabel = usePrimaryEnvironment()?.label ?? t("This machine");
  const [multiple, setMultiple] = useState(false);
  const [seed, setSeed] = useState<number | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const environmentId = primaryEnvironmentId ?? ("preview-environment" as EnvironmentId);
  const entries = PREVIEW_PROVIDER_ENTRIES;
  const samples = previewThreads({
    environmentId,
    providerInstanceIds: [...entries.keys()].map((id) => ProviderInstanceId.make(id)),
    resolve: t,
    now,
    random: seed === null ? null : seededRandom(seed),
  });
  const remoteIds = new Set(samples.filter((sample) => sample.remote).map((s) => s.thread.id));
  const preview: SidebarRowPreview = {
    layout,
    environmentInfo: (thread) => {
      const remote = multiple && remoteIds.has(thread.id);
      return {
        remote,
        multiple,
        label: remote ? t("Studio Mac") : primaryLabel,
        machine: remote ? "laptop" : "server",
      };
    },
  };
  const nowIso = new Date(now).toISOString();
  // A sample is not a thread: no click, key, drag, drop or menu may reach the code that acts on one.
  const swallow = (event: { preventDefault: () => void; stopPropagation: () => void }) => {
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <>
      <div
        className={cn("flex flex-wrap items-center justify-between gap-2", ROW_EDITOR_CAPTION_CLS)}
      >
        <span>{t("Preview")}</span>
        <span className="flex flex-wrap items-center gap-1">
          {[false, true].map((value) => (
            <Button
              key={String(value)}
              type="button"
              size="xs"
              variant={multiple === value ? "secondary" : "ghost-muted"}
              aria-pressed={multiple === value}
              onClick={() => setMultiple(value)}
            >
              {value ? t("Multiple environments") : t("One environment")}
            </Button>
          ))}
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            onClick={() => setSeed(Math.floor(Math.random() * 2 ** 32))}
          >
            <ShuffleIcon aria-hidden />
            {t("Randomize")}
          </Button>
        </span>
      </div>
      <div data-sidebar-row-preview="" className={ROW_EDITOR_PREVIEW_BOX_CLS}>
        <SidebarRowPreviewContext.Provider value={preview}>
          <div
            role="presentation"
            style={{ width: PREVIEW_WIDTH_PX }}
            className={cn(
              "flex h-fit max-w-full shrink-0 flex-col gap-0.5 rounded-(--r-ctl) bg-(--rail) p-1",
            )}
            onClickCapture={(event) => {
              swallow(event);
              const row = (event.target as Element).closest<HTMLElement>("[data-thread-key]");
              const key = row?.dataset.threadKey ?? null;
              setSelectedKey((current) => (current === key ? null : key));
            }}
            onPointerDownCapture={swallow}
            onMouseDownCapture={swallow}
            onDoubleClickCapture={swallow}
            onContextMenuCapture={swallow}
            onKeyDownCapture={swallow}
            onDragOverCapture={swallow}
            onDropCapture={swallow}
          >
            {samples.map((sample) => (
              <ThreadCard
                key={sample.thread.id}
                workspaceId={null}
                thread={sample.thread}
                query=""
                providerEntries={entries}
                nowIso={nowIso}
                focused={
                  selectedKey ===
                  scopedThreadKey(scopeThreadRef(sample.thread.environmentId, sample.thread.id))
                }
                selected={false}
                dragging={false}
                projectTitle={sample.projectTitle}
                timeLabel={sample.shelf === "snoozed" ? t("2h") : null}
                shelf={sample.shelf}
                runningSubagents={sample.subagents}
                onOpen={noop}
                onSelect={noop}
                onClose={noop}
                onHold={noop}
                onPickHoldTime={pickNothing}
                onRename={noop}
                onSetAutoClose={noop}
                onWake={noop}
                onReopen={noop}
                onDropOnThread={noop}
              />
            ))}
          </div>
        </SidebarRowPreviewContext.Provider>
      </div>
    </>
  );
}
