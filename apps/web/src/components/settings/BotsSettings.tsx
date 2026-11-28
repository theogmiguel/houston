import { squashAtomCommandFailure } from "@houston-app/client-runtime/state/runtime";
import type { EnvironmentId, ModelSelection, ProjectId, RuntimeMode } from "@houston-app/contracts";
import { REASONING_EFFORT_OPTION_IDS } from "@houston-app/client-runtime/state/thread-execution";
import type {
  HoustonBot,
  HoustonBotRunSummary,
  HoustonBotRevision,
} from "@houston-app/contracts/houston/bots";
import { useAtomCommand } from "../../state/use-atom-command";
import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useProjects } from "../../state/entities";
import { botEnvironment, useBots, useBotRevisions, useBotRuns } from "../../state/bots";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  botDraftFrom,
  botSaveInput,
  diffInstructionLines,
  EMPTY_BOT_DRAFT,
  initialComparison,
  RUNTIME_MODE_LABELS,
  validateBotDraft,
  type BotDraft,
} from "./botsSettings.logic";
import type { ReactNode } from "react";
import type { UnifiedSettings } from "@houston-app/contracts/settings";

const RUN_STATE_LABELS: Readonly<Record<string, string>> = {
  running: "Running",
  waiting: "Waiting for you",
  finished: "Finished",
  quiet: "Quiet",
  failed: "Failed",
  stopped: "Stopped",
  skipped: "Skipped",
  missed: "Missed",
  other: "Other",
};

const ETIQUETTE = "text-2xs font-medium uppercase tracking-wide text-muted-foreground";

function messageOf(result: { readonly _tag: string }): string | null {
  if (result._tag !== "Failure") return null;
  const cause = squashAtomCommandFailure(result as never);
  return cause instanceof Error ? cause.message : String(cause);
}

export function BotsSettings() {
  const { target, connectedEnvironments } = useSettingsScope();
  const environmentId = target?.environmentId ?? connectedEnvironments[0]?.environmentId ?? null;
  if (environmentId === null) {
    return (
      <SettingsPageContainer>
        <p className="px-1 text-sm text-muted-foreground">Connect a machine to make bots.</p>
      </SettingsPageContainer>
    );
  }
  return (
    <SettingsPageContainer>
      <BotsSettingsForEnvironment environmentId={environmentId} />
    </SettingsPageContainer>
  );
}

type EditorTarget = { readonly kind: "new" } | { readonly kind: "edit"; readonly botId: string };

function BotsSettingsForEnvironment({ environmentId }: { environmentId: EnvironmentId }) {
  const bots = useBots(environmentId);
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const [editorTarget, setEditorTarget] = useState<EditorTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const setEnabled = useAtomCommand(botEnvironment.setEnabled, { reportFailure: false });
  const revisions = useBotRevisions(
    environmentId,
    editorTarget?.kind === "edit" ? editorTarget.botId : null,
  );

  if (bots.data === null && bots.isPending) {
    return <p className="px-1 text-sm text-muted-foreground">Loading bots…</p>;
  }
  if (bots.error !== null) {
    return (
      <p role="alert" className="px-1 text-sm text-destructive">
        {bots.error}
      </p>
    );
  }
  if (bots.data?.state === "off" || bots.data === null) {
    return (
      <div className="space-y-3 px-1 text-sm text-muted-foreground">
        <p>Bots are off. Turn on Labs ▸ Bots.</p>
        <Link to="/settings/labs" className="underline underline-offset-2">
          Open Labs
        </Link>
      </div>
    );
  }

  const botList = bots.data.bots;
  const editingBot =
    editorTarget?.kind === "edit"
      ? (botList.find((bot) => bot.id === editorTarget.botId) ?? null)
      : null;
  const accountLabel = (bot: HoustonBot) => {
    const entry = providerInstanceEntriesFor(providers, settings, bot.defaultProjectId).find(
      (candidate) => candidate.instanceId === bot.modelSelection.instanceId,
    );
    return `${entry?.displayName ?? bot.modelSelection.instanceId} · ${bot.modelSelection.model}`;
  };
  const toggle = async (bot: HoustonBot, enabled: boolean) => {
    setError(null);
    const result = await setEnabled({ environmentId, input: { botId: bot.id, enabled } });
    setError(messageOf(result));
  };

  if (editorTarget !== null) {
    if (editorTarget.kind === "edit" && editingBot === null) {
      return <p className="px-1 text-sm text-muted-foreground">Loading bot…</p>;
    }
    if (editorTarget.kind === "edit" && revisions.isPending) {
      return <p className="px-1 text-sm text-muted-foreground">Loading instructions…</p>;
    }
    const instructions =
      editorTarget.kind === "edit"
        ? (revisions.data?.revisions.find((revision) => revision.n === editingBot?.instructions.n)
            ?.text ??
          revisions.data?.revisions[0]?.text ??
          "")
        : "";
    return (
      <BotEditor
        key={editingBot?.id ?? "new"}
        environmentId={environmentId}
        bot={editingBot}
        instructions={instructions}
        revisions={revisions.data?.revisions ?? []}
        onRevisionsRefresh={revisions.refresh}
        projects={projects}
        settings={settings}
        providers={providers}
        onSaved={(botId) => setEditorTarget({ kind: "edit", botId })}
        onClose={() => setEditorTarget(null)}
      />
    );
  }

  return (
    <div className="space-y-5">
      {error !== null ? (
        <p role="alert" className="px-1 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <SettingsSection
        title="Bots"
        headerAction={
          <Button type="button" size="sm" onClick={() => setEditorTarget({ kind: "new" })}>
            New bot
          </Button>
        }
      >
        {botList.length === 0 ? (
          <p className="px-1 py-3 text-sm text-muted-foreground">
            No bots yet. Make one, then pick it in the quick composer.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {botList.map((bot) => (
              <li key={bot.id} className="flex items-center gap-3 py-2">
                <span aria-hidden className="w-6 text-center text-lg">
                  {bot.mark}
                </span>
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  onClick={() => setEditorTarget({ kind: "edit", botId: bot.id })}
                >
                  <span className="block truncate text-sm font-medium">{bot.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {bot.job || "No job line"} · {accountLabel(bot)}
                  </span>
                  {bot.limitedUntil !== undefined && bot.limitedUntil !== null ? (
                    <span className="block text-xs text-status-approval">
                      limited until {formatTime(bot.limitedUntil)}
                    </span>
                  ) : null}
                </button>
                <Switch
                  checked={bot.enabled}
                  aria-label={`${bot.name} on`}
                  onCheckedChange={(enabled) => void toggle(bot, enabled)}
                />
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>
    </div>
  );
}

function formatTime(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return iso;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(at));
}

function Field({
  label,
  children,
  hint,
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly hint?: string;
}) {
  return (
    <label className="block space-y-1">
      <span className={ETIQUETTE}>{label}</span>
      {children}
      {hint === undefined ? null : (
        <span className="block text-xs text-muted-foreground">{hint}</span>
      )}
    </label>
  );
}

function BotEditor({
  environmentId,
  bot,
  instructions,
  revisions,
  onRevisionsRefresh,
  projects,
  settings,
  providers,
  onSaved,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: HoustonBot | null;
  readonly instructions: string;
  readonly revisions: ReadonlyArray<HoustonBotRevision>;
  readonly onRevisionsRefresh: () => void;
  readonly projects: ReadonlyArray<{ readonly id: ProjectId; readonly title: string }>;
  readonly settings: UnifiedSettings;
  readonly providers: typeof EMPTY_SERVER_PROVIDERS;
  readonly onSaved: (botId: string) => void;
  readonly onClose: () => void;
}) {
  const projectIds = projects.map((project) => project.id as string);
  const [draft, setDraft] = useState<BotDraft>(() =>
    bot === null
      ? {
          ...EMPTY_BOT_DRAFT,
          defaultProjectId: projectIds[0] ?? "",
          modelSelection: {
            instanceId: (providerInstanceEntriesFor(providers, settings, null)[0]?.instanceId ??
              "") as ModelSelection["instanceId"],
            model: providerInstanceEntriesFor(providers, settings, null)[0]?.models[0]?.slug ?? "",
          },
        }
      : botDraftFrom(bot, instructions, projectIds),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const save = useAtomCommand(botEnvironment.save, { reportFailure: false });
  const restore = useAtomCommand(botEnvironment.restoreRevision, { reportFailure: false });
  const remove = useAtomCommand(botEnvironment.delete, { reportFailure: false });
  const runs = useBotRuns(environmentId, bot?.id ?? null);
  const entries = providerInstanceEntriesFor(
    providers,
    settings,
    draft.defaultProjectId ? (draft.defaultProjectId as ProjectId) : null,
  );
  const selection = draft.modelSelection;
  const modelOptions =
    getCustomModelOptionsByInstance(settings, providers, selection.instanceId, selection.model).get(
      selection.instanceId,
    ) ?? [];
  const effort = effortDescriptor(providers, selection);
  const comparison = initialComparison(revisions);
  const [fromN, setFromN] = useState<number | null>(comparison.from);
  const [toN, setToN] = useState<number | null>(comparison.to);
  const fromRevision = revisions.find((revision) => revision.n === fromN) ?? null;
  const toRevision = revisions.find((revision) => revision.n === toN) ?? null;
  const diff =
    fromRevision === null || toRevision === null
      ? []
      : diffInstructionLines(fromRevision.text, toRevision.text);

  const chooseAccount = (instanceId: string) => {
    const entry = entries.find((candidate) => candidate.instanceId === instanceId);
    setDraft({
      ...draft,
      modelSelection: {
        instanceId: instanceId as ModelSelection["instanceId"],
        model: entry?.models[0]?.slug ?? "",
      },
    });
  };

  const submit = async () => {
    setError(null);
    const errors = validateBotDraft(draft);
    if (errors.length > 0) {
      setError(errors[0]!);
      return;
    }
    setSaving(true);
    const result = await save({
      environmentId,
      input: botSaveInput(
        draft,
        bot === null ? null : { botId: bot.id, expectedRevision: bot.rowRevision },
      ),
    });
    setSaving(false);
    const failure = messageOf(result);
    if (failure !== null) {
      setError(failure);
      return;
    }
    if (result._tag === "Success") onSaved(result.value.id);
  };

  const restoreRevision = async (n: number) => {
    if (bot === null) return;
    setError(null);
    const result = await restore({
      environmentId,
      input: { botId: bot.id, n, expectedRevision: bot.rowRevision },
    });
    const failure = messageOf(result);
    if (failure !== null) {
      setError(failure);
      return;
    }
    const old = revisions.find((revision) => revision.n === n);
    if (old !== undefined) setDraft({ ...draft, instructions: old.text });
    onRevisionsRefresh();
  };

  const deleteBot = async () => {
    if (bot === null) return;
    const result = await remove({ environmentId, input: { botId: bot.id } });
    const failure = messageOf(result);
    if (failure !== null) {
      setError(failure);
      return;
    }
    onClose();
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-prose font-semibold text-foreground/80">
            {bot === null ? "New bot" : bot.name}
          </h2>
          <p className="text-xs text-muted-foreground">
            {bot === null ? "It starts switched off." : `Short name: ${bot.slug}`}
          </p>
        </div>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            Back
          </Button>
          <Button type="button" size="sm" disabled={saving} onClick={() => void submit()}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>

      {error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <SettingsSection title="The bot">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name">
            <input
              className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm"
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
            />
          </Field>
          <Field label="Mark">
            <input
              className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm"
              value={draft.mark}
              onChange={(event) => setDraft({ ...draft, mark: event.currentTarget.value })}
            />
          </Field>
        </div>
        <Field label="Job line" hint="One line: what this bot is for.">
          <input
            className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm"
            value={draft.job}
            onChange={(event) => setDraft({ ...draft, job: event.currentTarget.value })}
          />
        </Field>
        <Field label="Instructions">
          <textarea
            className="min-h-40 w-full rounded-md border border-input bg-transparent p-2 font-mono text-xs"
            value={draft.instructions}
            onChange={(event) => setDraft({ ...draft, instructions: event.currentTarget.value })}
          />
        </Field>
      </SettingsSection>

      <SettingsSection title="Projects">
        <Field label="Default project">
          <Select
            value={draft.defaultProjectId}
            onValueChange={(value) => {
              if (typeof value !== "string") return;
              setDraft({
                ...draft,
                defaultProjectId: value,
                otherProjectIds: draft.otherProjectIds.filter((id) => id !== value),
              });
            }}
          >
            <SelectTrigger size="sm" aria-label="Default project">
              <SelectValue placeholder="Choose a project" />
            </SelectTrigger>
            <SelectPopup>
              {projects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
        <div className="space-y-1">
          <span className={ETIQUETTE}>Other projects</span>
          {projects
            .filter((project) => project.id !== draft.defaultProjectId)
            .map((project) => {
              const checked = draft.otherProjectIds.includes(project.id);
              return (
                <label key={project.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setDraft({
                        ...draft,
                        otherProjectIds: checked
                          ? draft.otherProjectIds.filter((id) => id !== project.id)
                          : [...draft.otherProjectIds, project.id],
                      })
                    }
                  />
                  {project.title}
                </label>
              );
            })}
        </div>
      </SettingsSection>

      <SettingsSection title="Account">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Account">
            <Select
              value={draft.modelSelection.instanceId}
              onValueChange={(value) => {
                if (typeof value === "string") chooseAccount(value);
              }}
            >
              <SelectTrigger size="sm" aria-label="Account">
                <SelectValue placeholder="Choose an account" />
              </SelectTrigger>
              <SelectPopup>
                {entries.map((entry) => (
                  <SelectItem key={entry.instanceId} value={entry.instanceId}>
                    {entry.displayName ?? entry.instanceId}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </Field>
          <Field label="Model">
            <Select
              value={draft.modelSelection.model}
              onValueChange={(value) => {
                if (typeof value !== "string") return;
                setDraft({
                  ...draft,
                  modelSelection: {
                    instanceId: draft.modelSelection.instanceId,
                    model: value,
                  },
                });
              }}
            >
              <SelectTrigger size="sm" aria-label="Model">
                <SelectValue placeholder="Choose a model" />
              </SelectTrigger>
              <SelectPopup>
                {modelOptions.map((model) => (
                  <SelectItem key={model.slug} value={model.slug}>
                    {model.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </Field>
          {effort === null ? null : (
            <Field label="Effort">
              <Select
                value={
                  optionValue(draft.modelSelection.options, effort.id) ??
                  effort.currentValue ??
                  effort.options.find((option) => option.isDefault)?.id ??
                  effort.options[0]?.id ??
                  ""
                }
                onValueChange={(value) => {
                  if (typeof value !== "string") return;
                  setDraft({
                    ...draft,
                    modelSelection: withOption(draft.modelSelection, effort.id, value),
                  });
                }}
              >
                <SelectTrigger size="sm" aria-label="Effort">
                  <SelectValue placeholder="Choose effort" />
                </SelectTrigger>
                <SelectPopup>
                  {effort.options.map((option) => (
                    <SelectItem key={option.id} value={option.id}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </Field>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          A bot's account must be a Claude account. Other providers are refused by name.
        </p>
        <Field label="Mode of runs you start">
          <Select
            value={draft.askedMode}
            onValueChange={(value) => {
              if (typeof value !== "string") return;
              setDraft({ ...draft, askedMode: value as RuntimeMode });
            }}
          >
            <SelectTrigger size="sm" aria-label="Mode of runs you start">
              <SelectValue placeholder="Choose a mode" />
            </SelectTrigger>
            <SelectPopup>
              {(Object.keys(RUNTIME_MODE_LABELS) as ReadonlyArray<RuntimeMode>).map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {RUNTIME_MODE_LABELS[mode]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
      </SettingsSection>

      <SettingsSection title="Limits">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Runs at once">
            <input
              type="number"
              min={1}
              max={3}
              className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm"
              value={draft.maxAtOnce}
              onChange={(event) =>
                setDraft({ ...draft, maxAtOnce: Number(event.currentTarget.value) })
              }
            />
          </Field>
          <Field label="Self-started a day">
            <input
              type="number"
              min={1}
              max={48}
              className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm"
              value={draft.maxStartsPerDay}
              onChange={(event) =>
                setDraft({ ...draft, maxStartsPerDay: Number(event.currentTarget.value) })
              }
            />
          </Field>
          <Field label="Minutes per run">
            <input
              type="number"
              min={1}
              max={240}
              className="h-8 w-full rounded-md border border-input bg-transparent px-2 text-sm"
              value={draft.maxMinutes}
              onChange={(event) =>
                setDraft({ ...draft, maxMinutes: Number(event.currentTarget.value) })
              }
            />
          </Field>
        </div>
      </SettingsSection>

      {bot === null ? null : (
        <>
          <SettingsSection title="Instructions history">
            {revisions.length === 0 ? (
              <p className="text-sm text-muted-foreground">No revisions yet.</p>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-end gap-2">
                  <Field label="Compare">
                    <Select
                      value={String(fromN ?? "")}
                      onValueChange={(value) => {
                        if (typeof value === "string") setFromN(Number(value));
                      }}
                    >
                      <SelectTrigger size="sm" aria-label="Compare from revision">
                        <SelectValue placeholder="Choose a revision" />
                      </SelectTrigger>
                      <SelectPopup>
                        {revisions.map((revision) => (
                          <SelectItem key={revision.n} value={String(revision.n)}>
                            Revision {revision.n}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </Field>
                  <Field label="With">
                    <Select
                      value={String(toN ?? "")}
                      onValueChange={(value) => {
                        if (typeof value === "string") setToN(Number(value));
                      }}
                    >
                      <SelectTrigger size="sm" aria-label="Compare with revision">
                        <SelectValue placeholder="Choose a revision" />
                      </SelectTrigger>
                      <SelectPopup>
                        {revisions.map((revision) => (
                          <SelectItem key={revision.n} value={String(revision.n)}>
                            Revision {revision.n}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </Field>
                </div>
                <ul className="space-y-1">
                  {revisions.map((revision) => (
                    <li
                      key={revision.n}
                      className="flex items-center justify-between gap-2 text-xs"
                    >
                      <span>
                        Revision {revision.n} · {formatTime(revision.acceptedAt)} ·{" "}
                        {revision.acceptedByLabel}
                        {revision.restoredFrom === null
                          ? ""
                          : ` · restored from ${revision.restoredFrom}`}
                      </span>
                      {revision.n === bot.instructions.n ? (
                        <span className="text-muted-foreground">Current</span>
                      ) : (
                        <Button
                          type="button"
                          size="micro"
                          variant="ghost"
                          onClick={() => void restoreRevision(revision.n)}
                        >
                          Restore
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                <div
                  aria-label="Instructions difference"
                  className="max-h-64 overflow-auto rounded-md border border-border p-2 font-mono text-xs"
                >
                  {diff.map((line) => (
                    <div
                      key={`${line.kind}:${line.text}`}
                      className={
                        line.kind === "added"
                          ? "bg-status-ready/10 text-success-foreground"
                          : line.kind === "removed"
                            ? "bg-status-failed/10 text-status-failed-ink"
                            : "text-muted-foreground"
                      }
                    >
                      {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
                      {line.text || " "}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </SettingsSection>

          <SettingsSection title="Last runs">
            <BotRuns
              environmentId={environmentId}
              runs={runs.data?.runs ?? []}
              loading={runs.isPending}
            />
          </SettingsSection>

          <SettingsSection title="Delete">
            {confirmDelete ? (
              <div className="flex items-center gap-2">
                <span className="text-sm">Delete {bot.name}? Its threads and runs stay.</span>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={() => void deleteBot()}
                >
                  Delete
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setConfirmDelete(true)}
              >
                Delete bot
              </Button>
            )}
          </SettingsSection>
        </>
      )}
      {bot === null ? null : (
        <p className="px-1 text-xs text-muted-foreground">
          Houston gives a bot no way to change itself and shows changes made through Houston; an
          agent with a shell on your account could still change this data directly.
        </p>
      )}
    </div>
  );
}

function BotRuns({
  environmentId,
  runs,
  loading,
}: {
  readonly environmentId: EnvironmentId;
  readonly runs: ReadonlyArray<HoustonBotRunSummary>;
  readonly loading: boolean;
}) {
  if (loading) return <p className="text-sm text-muted-foreground">Loading runs…</p>;
  if (runs.length === 0) return <p className="text-sm text-muted-foreground">No runs yet.</p>;
  return (
    <ul className="divide-y divide-border">
      {runs.slice(0, 10).map((run) => (
        <li key={run.id} className="flex items-start justify-between gap-3 py-2 text-sm">
          <div className="min-w-0">
            <span className="font-medium">{RUN_STATE_LABELS[run.state] ?? run.state}</span>
            {run.reason === null ? null : (
              <span className="text-muted-foreground"> · {run.reason}</span>
            )}
            <span className="block text-xs text-muted-foreground">
              Started {formatTime(run.startedAt)} · revision {run.revisionN}
              {run.endedAt === null ? "" : ` · ended ${formatTime(run.endedAt)}`}
            </span>
          </div>
          {run.threadId === null ? null : (
            <Link
              to="/$environmentId/$threadId"
              params={{ environmentId, threadId: run.threadId }}
              className="shrink-0 text-xs underline underline-offset-2"
            >
              Open thread
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

type EffortDescriptor = {
  readonly id: string;
  readonly currentValue?: string | undefined;
  readonly options: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly description?: string | undefined;
    readonly isDefault?: boolean | undefined;
  }>;
};

function effortDescriptor(
  providers: typeof EMPTY_SERVER_PROVIDERS,
  selection: ModelSelection,
): EffortDescriptor | null {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  const descriptor = model?.capabilities?.optionDescriptors?.find(
    (candidate) =>
      candidate.type === "select" && REASONING_EFFORT_OPTION_IDS.includes(candidate.id),
  );
  if (descriptor === undefined || descriptor.type !== "select") return null;
  return descriptor;
}

function optionValue(options: ModelSelection["options"], id: string): string | null {
  if (!Array.isArray(options)) return null;
  const found = options.find((option) => option.id === id);
  return typeof found?.value === "string" ? found.value : null;
}

function withOption(selection: ModelSelection, id: string, value: string): ModelSelection {
  const kept = Array.isArray(selection.options)
    ? selection.options.filter((option) => option.id !== id)
    : [];
  return { ...selection, options: [...kept, { id, value }] };
}
