import type {
  StorageCleanupReport,
  StorageCleanupSettings,
  WorktreeCleanupRules,
} from "@houston-app/contracts";
import { resolvePastedPath } from "@houston-app/shared/path";
import { resolveWorktreeCleanup } from "@houston-app/shared/projectSettings";
import { useRef, useState, type ReactNode } from "react";
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@houston-app/client-runtime/state/runtime";
import { formatBytes } from "../../lib/formatBytes";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useDebouncedValue } from "../../state/queries";
import { AnimatedHeight } from "../AnimatedHeight";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { DatabaseStorageNotice } from "./DatabaseStorageNotice";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { SettingsGroup } from "./SettingsGroup";
import { worktreesDirectoryProblem } from "./worktreesDirectoryInput";
import type { ScopedSettingsTarget } from "./scopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { searchableSetting } from "./settingsSearch";
import { DaysSelect } from "./tabs/threads/DaysSelect";
import { ToggleValue, ValueSelect } from "./tabs/threads/ValueSelect";
import {
  useClearScopedSettings,
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";

export function WorktreesDirectoryRow() {
  const { connectedEnvironments, targets } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["worktreesDirectory"]);
  const edited = useRef(false);
  const draft = useRef("");
  const [problem, setProblem] = useState<string | null>(null);
  if (
    connectedEnvironments.some(
      (environment) =>
        environment.serverConfig?.environment.capabilities.worktreesDirectory !== true,
    )
  )
    return null;
  const scopeKey = targets.map((target) => target.environmentId).join(",");

  return (
    <SettingsRow
      {...searchableSetting("storage-worktrees-location")}
      title="Worktree location"
      description="An absolute folder for new worktrees. Leave empty to use Houston's own folder."
      status={problem ? <span role="alert">{problem}</span> : null}
      serverScoped
      settingKeys={["worktreesDirectory"]}
      resetAction={
        mixed || settings.worktreesDirectory !== "" ? (
          <SettingResetButton
            label="worktree location"
            onClick={() => {
              setProblem(null);
              updateSettings({ worktreesDirectory: "" });
            }}
          />
        ) : null
      }
      control={
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <Input
            key={`${scopeKey}:${mixed}:${settings.worktreesDirectory}`}
            className="w-full sm:w-[190px]"
            font="mono"
            aria-label="Worktree location"
            aria-invalid={problem !== null || undefined}
            autoCapitalize="none"
            spellCheck={false}
            placeholder={mixed ? "Mixed" : "/home/you/worktrees"}
            defaultValue={mixed ? "" : settings.worktreesDirectory}
            onFocus={(event) => {
              draft.current = event.target.value;
            }}
            onChange={(event) => {
              edited.current = true;
              draft.current = resolvePastedPath(draft.current, event.target.value);
              event.target.value = draft.current;
              setProblem(null);
            }}
            onBlur={(event) => {
              const value = event.target.value.trim();
              const refusal = worktreesDirectoryProblem(value);
              if (refusal !== null) {
                setProblem(refusal);
              } else if (edited.current && (mixed || value !== settings.worktreesDirectory)) {
                updateSettings({ worktreesDirectory: value });
              }
              edited.current = false;
            }}
          />
        </div>
      }
    />
  );
}

function RetentionControl({
  label,
  value,
  onChange,
  minimum = 1,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  minimum?: number;
}) {
  const [draft, setDraft] = useState(value);
  const [savedValue, setSavedValue] = useState(value);
  if (savedValue !== value) {
    setSavedValue(value);
    setDraft(value);
  }

  return (
    <div className="flex items-center gap-3">
      {value !== null ? (
        <NumberField
          value={draft}
          min={minimum}
          max={3650}
          step={1}
          size="sm"
          className="w-auto"
          onValueChange={setDraft}
          onValueCommitted={(next) => {
            if (next === null) setDraft(value);
            else {
              const days = Math.min(3650, Math.max(minimum, Math.round(next)));
              setDraft(days);
              onChange(days);
            }
          }}
        >
          <NumberFieldGroup>
            <NumberFieldDecrement aria-label={`Decrease ${label}`} />
            <NumberFieldInput
              aria-label={`${label} in days`}
              size={5}
              className="w-auto grow-0 text-right"
            />
            <span aria-hidden="true" className="self-center pr-2 text-xs">
              days
            </span>
            <NumberFieldIncrement aria-label={`Increase ${label}`} />
          </NumberFieldGroup>
        </NumberField>
      ) : (
        <span className="text-xs text-muted-foreground">Off</span>
      )}
      <Switch
        aria-label={label}
        checked={value !== null}
        onCheckedChange={(enabled) => onChange(enabled ? 8 : null)}
      />
    </div>
  );
}

const KEEP_WHEN_LABELS = {
  "any-local-files": "Any local files",
  "uncommitted-changes": "Uncommitted changes",
  "tracked-changes": "Changes to tracked files",
} as const;

function lastRunSummary(
  entries: readonly { readonly label: string; readonly counts: string }[],
  machineCount: number,
) {
  const first = entries[0];
  if (!first) return "";
  if (machineCount <= 1) return first.counts;
  if (entries.length === machineCount && entries.every((entry) => entry.counts === first.counts)) {
    return `${first.counts} on every machine`;
  }
  return entries.map((entry) => `${entry.label}: ${entry.counts}`).join(" · ");
}

const PATH_SEPARATOR = /[\\/]/;

function CleanupResults({
  report,
  environmentLabel,
}: {
  report: StorageCleanupReport;
  environmentLabel: string;
}) {
  return (
    <>
      {report.entries.map((entry, index) => {
        const name =
          entry.kind === "worktree"
            ? ((entry.threadId === null
                ? entry.path
                : entry.path?.split(PATH_SEPARATOR).findLast(Boolean)) ?? "Worktrees")
            : entry.kind === "logs"
              ? "Rotated logs"
              : "Browser artifacts";
        return (
          <SettingsRow
            key={`${entry.path ?? entry.kind}:${entry.threadId ?? index}`}
            title={<span className="wrap-anywhere select-text">{name}</span>}
            description={
              <span className="block space-y-2 wrap-anywhere select-text">
                <span className={`block ${entry.outcome === "failed" ? "text-destructive" : ""}`}>
                  {entry.reason}
                </span>
                <span className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 border-l border-border/60 pl-3">
                  <span>Machine</span>
                  <span className="text-foreground/80">{environmentLabel}</span>
                  {entry.projectPath && (
                    <>
                      <span>Project</span>
                      <code className="text-foreground/80">{entry.projectPath}</code>
                    </>
                  )}
                  {entry.path && (
                    <>
                      <span>Folder</span>
                      <code className="text-foreground/80">{entry.path}</code>
                    </>
                  )}
                  {entry.threadTitle && (
                    <>
                      <span>Thread</span>
                      <span>{entry.threadTitle}</span>
                    </>
                  )}
                </span>
              </span>
            }
            control={
              (entry.outcome === "removed" ||
                (entry.outcome === "kept" && entry.bytes !== null)) && (
                <span className="text-xs text-muted-foreground">
                  {[
                    entry.kind !== "worktree" && entry.files !== null
                      ? `${entry.files.toLocaleString()} ${entry.files === 1 ? "file" : "files"}`
                      : null,
                    entry.bytes !== null ? formatBytes(entry.bytes) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )
            }
          />
        );
      })}
      {report.omittedCount > 0 && (
        <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
          {environmentLabel}: {report.omittedCount.toLocaleString()} more results.
        </p>
      )}
      {report.entries.length === 0 && report.omittedCount === 0 && (
        <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
          {environmentLabel}: Nothing needed cleanup.
        </p>
      )}
    </>
  );
}

const storageCleanupReportsAtom = environmentAtomList(
  "web-storage-cleanup-reports",
  (environmentId) => serverEnvironment.storageCleanupReport({ environmentId, input: {} }),
);
const storageCleanupPermissionsAtom = environmentAtomList(
  "web-storage-cleanup-permissions",
  serverEnvironment.runStorageCleanup.permissionAtom,
);

function CleanupSection() {
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const { connectedEnvironments } = useSettingsScope();
  const [pending, setPending] = useState(false);
  const run = useAtomCommand(serverEnvironment.runStorageCleanup);
  const supported = connectedEnvironments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.storageCleanupRun === true,
  );
  const supportedIds = supported.map(({ environmentId }) => environmentId);
  const reports = useAtomValue(storageCleanupReportsAtom(environmentIdsKey(supportedIds)));
  const permissions = useAtomValue(storageCleanupPermissionsAtom(environmentIdsKey(supportedIds)));
  const state = supportedIds.map((environmentId, index) => {
    const query = reports[index]!;
    return {
      environmentId,
      allowed: permissions[index]!,
      report: query._tag === "Success" ? query.value : null,
      loading: query.waiting,
      failed: query._tag === "Failure",
    };
  });
  const hasRules = supported.some((environment) => {
    const settings = environment.serverConfig?.settings;
    if (!settings) return false;
    const enabled = (rules: WorktreeCleanupRules) =>
      rules.worktreeAfterDays !== null ||
      rules.worktreeSettledAfterDays !== null ||
      rules.worktreeOnMerge ||
      rules.worktreeOnDelete ||
      rules.worktreeUnchanged;
    return (
      settings.storageCleanup.browserArtifactsAfterDays !== null ||
      settings.storageCleanup.logsAfterDays !== null ||
      enabled(resolveWorktreeCleanup(settings, null)) ||
      Object.values(settings.projectSettingsOverrides).some(
        (override) =>
          override.worktreeCleanup?.mode === "custom" && enabled(override.worktreeCleanup.rules),
      )
    );
  });
  if (supported.length === 0) return null;
  const summaries = supported.map((environment) => {
    const query = state.find((entry) => entry.environmentId === environment.environmentId);
    const report = query?.report ?? null;
    return {
      environment,
      report,
      label: settingsScopeEnvironmentLabel(environment, connectedEnvironments),
      counts: report
        ? `${report.counts.removed} removed, ${report.counts.kept} kept${report.counts.failed > 0 ? `, ${report.counts.failed} failed` : ""}`
        : "",
      description: report
        ? `Last run ${formatRelativeTimeLabel(report.finishedAt, nowMs)}. ${formatBytes(report.bytesFreed)} recovered.${report.counts.failed > 0 ? ` ${report.counts.failed} ${report.counts.failed === 1 ? "item" : "items"} couldn't be removed.` : ""}`
        : query?.failed
          ? "Could not load the last run."
          : query?.loading
            ? "Loading last run…"
            : "Cleanup hasn't run yet.",
    };
  });
  const deleteNow = async () => {
    if (pending) return;
    setPending(true);
    await Promise.all(
      supported
        .filter((environment) =>
          state.some((entry) => entry.environmentId === environment.environmentId && entry.allowed),
        )
        .map(async (environment) => {
          const result = await run({ environmentId: environment.environmentId, input: {} });
          if (result._tag === "Success") {
            const failures = result.value.entries.filter((entry) => entry.outcome === "failed");
            if (failures.length > 0)
              toastManager.add({
                type: "error",
                title: `Cleanup failed on ${environment.label}`,
                description: failures[0]!.reason,
              });
          } else if (!isAtomCommandInterrupted(result)) {
            toastManager.add({
              type: "error",
              title: `Could not run cleanup on ${environment.label}`,
              description: String(squashAtomCommandFailure(result)),
            });
          }
        }),
    ).finally(() => setPending(false));
  };
  return (
    <SettingsSection id="storage-cleanup" title="Cleanup" variant="plain">
      <SettingsGroup>
        <SettingsRow
          {...searchableSetting("storage-delete-now")}
          description={
            <span>
              {!hasRules
                ? "Turn on a cleanup rule to use this."
                : summaries.map(({ environment, label, description }) => (
                    <span key={environment.environmentId} className="block">
                      {supported.length > 1 ? `${label}: ` : ""}
                      {description}
                    </span>
                  ))}
            </span>
          }
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={pending || !hasRules || !state.some((entry) => entry.allowed)}
              onClick={() => void deleteNow()}
            >
              {pending ? "Deleting…" : "Delete now"}
            </Button>
          }
        />
      </SettingsGroup>
      {summaries.some(({ report }) => report !== null) && (
        <FoldedSettingsSection
          id="storage-cleanup-last-run"
          title="Last run"
          headerPlacement="inside"
          summary={lastRunSummary(
            summaries.filter(({ report }) => report !== null),
            connectedEnvironments.length,
          )}
        >
          {summaries.map(
            ({ environment, label, report }) =>
              report && (
                <CleanupResults
                  key={environment.environmentId}
                  report={report}
                  environmentLabel={label}
                />
              ),
          )}
        </FoldedSettingsSection>
      )}
    </SettingsSection>
  );
}

function supportsStorageCleanup(
  environments: ReadonlyArray<{
    readonly serverConfig: {
      readonly environment: { readonly capabilities: { readonly storageCleanup?: boolean } };
    } | null;
  }>,
) {
  return environments.every(
    (environment) => environment.serverConfig?.environment.capabilities.storageCleanup === true,
  );
}

/** Narrows a mixed selection to the machines that support cleanup. */
function StorageCleanupScopeNotice() {
  const { connectedEnvironments } = useSettingsScope();
  return (
    <SettingsScopeNotice
      inline
      target="environment"
      eligibleEnvironmentIds={connectedEnvironments
        .filter(
          (environment) =>
            environment.serverConfig?.environment.capabilities.storageCleanup === true,
        )
        .map((environment) => environment.environmentId)}
    >
      Update the selected environments to use storage cleanup, or choose a machine that supports it.
    </SettingsScopeNotice>
  );
}

/**
 * The worktree cleanup rows: "keep-when" is the one rule shown with the section, "rules" the rest.
 */
export function WorktreeCleanupRows({ part }: { readonly part: "keep-when" | "rules" }) {
  const { scope, environments, connectedEnvironments, targets, target } = useSettingsScope();
  const scopedSettings = useScopedSettings();
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const settings = {
    ...scopedSettings.storageCleanup,
    ...resolveWorktreeCleanup(scopedSettings, null),
  };
  const projectMode = (entry: ScopedSettingsTarget | null) =>
    entry?.sources.worktreeCleanup === "project"
      ? (entry.settings.worktreeCleanup?.mode ?? "inherit")
      : "inherit";
  const mode = projectMode(target);
  const mixedModes = targets.some((entry) => projectMode(entry) !== mode);
  const updateSettings = useUpdateScopedSettings();
  const clearSettings = useClearScopedSettings();
  const ruleStatus = (key: keyof StorageCleanupSettings) =>
    targets.some(
      (target) =>
        ({ ...target.settings.storageCleanup, ...resolveWorktreeCleanup(target.settings, null) })[
          key
        ] !== settings[key],
    )
      ? "Mixed across selected machines"
      : undefined;
  // A policy locks these through worktreeCleanup, which also reaches each project's own rules.
  const lockablePath = (key: keyof WorktreeCleanupRules) =>
    isProjectScope ? ["worktreeCleanup"] : ["worktreeCleanup", `storageCleanup.${key}`];
  const update = (patch: Partial<StorageCleanupSettings>) =>
    updateSettings({ storageCleanup: patch });
  const updateWorktree = (patch: Partial<WorktreeCleanupRules>) =>
    isProjectScope
      ? updateSettings({ worktreeCleanup: { mode: "custom", rules: patch } })
      : update(patch);

  if (
    isProjectScope &&
    connectedEnvironments.some(
      (environment) =>
        environment.serverConfig?.environment.capabilities.projectWorktreeCleanup !== true,
    )
  ) {
    return part === "rules" ? (
      <div id="storage-worktrees">
        <SettingsScopeNotice inline target="all">
          Update the selected machines to configure project worktree cleanup.
        </SettingsScopeNotice>
      </div>
    ) : null;
  }
  if (!supportsStorageCleanup(connectedEnvironments)) {
    return part === "rules" ? (
      <div id="storage-worktrees">
        <StorageCleanupScopeNotice />
      </div>
    ) : null;
  }

  const cleanupRulesOff = {
    worktreeOnDelete: false,
    worktreeOnMerge: false,
    worktreeAfterDays: null,
    worktreeSettledAfterDays: null,
    worktreeUnchanged: false,
  } as const satisfies Partial<WorktreeCleanupRules>;
  const cleanupModes = [
    { value: "deleted", label: "When deleted", enabled: settings.worktreeOnDelete },
    { value: "merged", label: "When merged", enabled: settings.worktreeOnMerge },
    { value: "inactive", label: "When inactive", enabled: settings.worktreeAfterDays !== null },
  ] as const;
  const enabledModes = cleanupModes.filter((entry) => entry.enabled);
  const hasExtraRule = settings.worktreeSettledAfterDays !== null || settings.worktreeUnchanged;
  const cleanupValue =
    enabledModes.length === 0 && !hasExtraRule
      ? "off"
      : enabledModes.length === 1 && !hasExtraRule
        ? (enabledModes[0]?.value ?? "custom")
        : "custom";
  const cleanupRuleKeys = [
    "worktreeOnDelete",
    "worktreeOnMerge",
    "worktreeAfterDays",
    "worktreeSettledAfterDays",
    "worktreeUnchanged",
  ] as const satisfies ReadonlyArray<keyof WorktreeCleanupRules>;
  const cleanupStatus = cleanupRuleKeys.some((key) => ruleStatus(key))
    ? "Mixed across selected machines"
    : undefined;
  const cleanupManagedPaths = isProjectScope
    ? ["worktreeCleanup"]
    : ["worktreeCleanup", ...cleanupRuleKeys.map((key) => `storageCleanup.${key}`)];
  const handleCleanupChange = (value: string) => {
    if (value === "off") {
      updateWorktree({ ...cleanupRulesOff });
      return;
    }
    if (value === "deleted") {
      updateWorktree({ ...cleanupRulesOff, worktreeOnDelete: true });
      return;
    }
    if (value === "merged") {
      updateWorktree({ ...cleanupRulesOff, worktreeOnMerge: true });
      return;
    }
    if (value === "inactive") {
      updateWorktree({ ...cleanupRulesOff, worktreeAfterDays: 30 });
    }
  };

  if (part === "keep-when") {
    return (
      <>
        {connectedEnvironments.every(
          (environment) =>
            environment.serverConfig?.environment.capabilities.storageCleanupRun === true,
        ) && (
          <SettingsRow
            {...searchableSetting("storage-worktree-keep-when")}
            status={ruleStatus("worktreeKeepWhen")}
            managedPaths={lockablePath("worktreeKeepWhen")}
            description={
              settings.worktreeKeepWhen === "any-local-files"
                ? "Includes ignored files, except node_modules."
                : settings.worktreeKeepWhen === "tracked-changes"
                  ? "Deletes untracked and ignored files, including .env."
                  : "Keeps edits and untracked files. Deletes ignored files, including .env."
            }
            serverScoped={!isProjectScope}
            control={
              <ValueSelect
                label="Keep worktrees with"
                value={ruleStatus("worktreeKeepWhen") ? null : settings.worktreeKeepWhen}
                options={(
                  ["any-local-files", "uncommitted-changes", "tracked-changes"] as const
                ).map((value) => ({ value, label: KEEP_WHEN_LABELS[value] }))}
                onChange={(worktreeKeepWhen) => updateWorktree({ worktreeKeepWhen })}
              />
            }
          />
        )}
      </>
    );
  }
  return (
    <>
      <SettingsRow
        {...searchableSetting("storage-worktrees")}
        description="Remove a worktree automatically when its thread is deleted, its pull request merges, or it sits inactive."
        status={cleanupStatus}
        managedPaths={cleanupManagedPaths}
        serverScoped={!isProjectScope}
        control={
          <ValueSelect
            label="Worktree cleanup"
            value={cleanupStatus ? null : cleanupValue}
            options={[
              { value: "off", label: "Off" },
              { value: "deleted", label: "When deleted" },
              { value: "merged", label: "When merged" },
              { value: "inactive", label: "When inactive" },
              ...(cleanupValue === "custom" ? [{ value: "custom" as const, label: "Custom" }] : []),
            ]}
            onChange={handleCleanupChange}
          />
        }
      />
      {isProjectScope && (
        <SettingsRow
          title="Automatic worktree cleanup"
          description={
            mode === "off"
              ? "Keep this project's worktrees until you delete them manually."
              : mode === "custom"
                ? "Use these rules for this project."
                : "Use each machine's worktree cleanup settings."
          }
          serverScoped
          settingKeys={["worktreeCleanup"]}
          mixed={mixedModes}
          control={
            <ValueSelect
              label="Automatic worktree cleanup"
              value={mixedModes ? null : mode}
              options={[
                { value: "inherit", label: "Inherit" },
                { value: "off", label: "Off" },
                { value: "custom", label: "Custom" },
              ]}
              onChange={(next) => {
                if (next === "inherit") clearSettings(["worktreeCleanup"]);
                else if (next === "off") updateSettings({ worktreeCleanup: { mode: "off" } });
                else updateSettings({ worktreeCleanup: { mode: "custom", rules: {} } });
              }}
            />
          }
        />
      )}
      <SettingsRow
        title="Remove worktrees after deleting a thread"
        status={ruleStatus("worktreeOnDelete")}
        managedPaths={lockablePath("worktreeOnDelete")}
        description="Remove unused worktrees when active or archived threads are deleted. Worktrees with local changes are kept."
        serverScoped={!isProjectScope}
        control={
          <ToggleValue
            label="Remove worktrees after deleting a thread"
            checked={settings.worktreeOnDelete}
            onChange={(worktreeOnDelete) => updateWorktree({ worktreeOnDelete })}
          />
        }
      />
      <SettingsRow
        title="Remove worktrees after merge"
        status={ruleStatus("worktreeOnMerge")}
        managedPaths={lockablePath("worktreeOnMerge")}
        description="Remove worktrees whose pull request is merged and whose commits are included in the default branch."
        serverScoped={!isProjectScope}
        control={
          <ToggleValue
            label="Remove worktrees after merge"
            checked={settings.worktreeOnMerge}
            onChange={(worktreeOnMerge) => updateWorktree({ worktreeOnMerge })}
          />
        }
      />
      <SettingsRow
        title="Remove worktrees after inactivity"
        status={ruleStatus("worktreeAfterDays")}
        managedPaths={lockablePath("worktreeAfterDays")}
        description="Remove worktrees after their threads have been inactive for this many days. Branches and thread history are kept."
        serverScoped={!isProjectScope}
        control={
          <DaysSelect
            label="Remove worktrees after inactivity"
            value={settings.worktreeAfterDays}
            max={3650}
            onChange={(worktreeAfterDays) => updateWorktree({ worktreeAfterDays })}
          />
        }
      />
      {connectedEnvironments.length > 0 &&
        connectedEnvironments.every(
          (environment) =>
            environment.serverConfig?.environment.capabilities.settledWorktreeCleanup === true,
        ) && (
          <SettingsRow
            title="Remove worktrees after a thread closes"
            managedPaths={lockablePath("worktreeSettledAfterDays")}
            status={[
              ruleStatus("worktreeSettledAfterDays"),
              environments.length > connectedEnvironments.length
                ? "Offline machines will not get this setting"
                : undefined,
            ]
              .filter(Boolean)
              .join(". ")}
            description="Remove worktrees this many days after their thread closes. Set 0 days to remove them at the next cleanup. Branches and thread history are kept."
            serverScoped={!isProjectScope}
            control={
              <DaysSelect
                label="Remove worktrees after a thread closes"
                value={settings.worktreeSettledAfterDays}
                min={0}
                max={3650}
                onChange={(worktreeSettledAfterDays) =>
                  updateWorktree({ worktreeSettledAfterDays })
                }
              />
            }
          />
        )}
      <SettingsRow
        title="Remove unchanged worktrees"
        status={ruleStatus("worktreeUnchanged")}
        managedPaths={lockablePath("worktreeUnchanged")}
        description="Remove worktrees with no commits beyond the default branch."
        serverScoped={!isProjectScope}
        control={
          <ToggleValue
            label="Remove unchanged worktrees"
            checked={settings.worktreeUnchanged}
            onChange={(worktreeUnchanged) => updateWorktree({ worktreeUnchanged })}
          />
        }
      />
    </>
  );
}

/** Retention for logs and captures, and the manual cleanup run, which covers worktrees too. */
export function StorageCleanupSections({ extraRows }: { readonly extraRows?: ReactNode } = {}) {
  const { scope, connectedEnvironments, targets } = useSettingsScope();
  const scopedSettings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const settings = scopedSettings.storageCleanup;
  const targetIdsKey = environmentIdsKey(targets.map((target) => target.environmentId).sort());
  const artifactsMixed =
    targets.length > 1 &&
    targets.some(
      (target) =>
        target.settings.storageCleanup.browserArtifactsAfterDays !==
        settings.browserArtifactsAfterDays,
    );
  const logsMixed =
    targets.length > 1 &&
    targets.some(
      (target) => target.settings.storageCleanup.logsAfterDays !== settings.logsAfterDays,
    );
  const settledArtifactsStatus = useDebouncedValue(`${targetIdsKey}:${artifactsMixed}`, 300);
  const settledLogsStatus = useDebouncedValue(`${targetIdsKey}:${logsMixed}`, 300);
  const artifactsStatus =
    targets.length > 1 && settledArtifactsStatus === `${targetIdsKey}:true`
      ? "Mixed across selected machines"
      : undefined;
  const logsStatus =
    targets.length > 1 && settledLogsStatus === `${targetIdsKey}:true`
      ? "Mixed across selected machines"
      : undefined;
  if (scope.kind === "project" || scope.kind === "checkout") return null;
  const update = (patch: Partial<StorageCleanupSettings>) =>
    updateSettings({ storageCleanup: patch });
  const databaseStorageNotice = (
    <DatabaseStorageNotice
      environments={connectedEnvironments.filter(
        (environment) =>
          environment.serverConfig?.environment.capabilities.databaseStorage === true,
      )}
    />
  );
  if (!supportsStorageCleanup(connectedEnvironments)) {
    return (
      <>
        {databaseStorageNotice}
        <SettingsSection id="storage-artifacts" title="Storage" variant="plain">
          <StorageCleanupScopeNotice />
        </SettingsSection>
      </>
    );
  }

  return (
    <>
      {databaseStorageNotice}
      <SettingsSection id="storage-artifacts" title="Storage">
        <AnimatedHeight>
          <SettingsRow
            title="Delete old browser artifacts"
            status={artifactsStatus}
            managedPaths={["storageCleanup.browserArtifactsAfterDays"]}
            description="Delete saved browser captures after this many days. Older capture links will no longer open."
            serverScoped
            control={
              <RetentionControl
                label="Delete old browser artifacts"
                value={settings.browserArtifactsAfterDays}
                onChange={(browserArtifactsAfterDays) => update({ browserArtifactsAfterDays })}
              />
            }
          />
        </AnimatedHeight>
        <AnimatedHeight>
          <SettingsRow
            title="Delete old rotated logs"
            status={logsStatus}
            managedPaths={["storageCleanup.logsAfterDays"]}
            description="Delete inactive rotated log files after this many days. Current logs are kept."
            serverScoped
            control={
              <RetentionControl
                label="Delete old rotated logs"
                value={settings.logsAfterDays}
                onChange={(logsAfterDays) => update({ logsAfterDays })}
              />
            }
          />
        </AnimatedHeight>
        {extraRows}
      </SettingsSection>
      <CleanupSection />
    </>
  );
}
