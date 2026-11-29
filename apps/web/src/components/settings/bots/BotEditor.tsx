import type { EnvironmentId, ProjectId } from "@houston-app/contracts";
import type { HoustonBot, HoustonBotRevision } from "@houston-app/contracts/houston/bots";
import type { UnifiedSettings } from "@houston-app/contracts/settings";
import { useEffect, useState } from "react";

import { useAtomCommand } from "../../../state/use-atom-command";
import { useBotRevisions, useBotRuns, botEnvironment } from "../../../state/bots";
import { providerInstanceEntriesFor } from "../../../providerInstances";
import type { EMPTY_SERVER_PROVIDERS } from "../../../state/server";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { SettingsSection } from "../settingsLayout";
import {
  botAccountOptions,
  botDraftFrom,
  botProjectLabel,
  botSaveInput,
  initialComparison,
  newBotDraft,
  validateBotDraft,
  type BotDraft,
} from "../botsSettings.logic";
import { BotAccountFields } from "./BotAccountFields";
import { BotInstructions } from "./BotInstructions";
import { BotRuns } from "./BotRuns";
import { Field, messageOf } from "./shared";

export function BotEditor({
  environmentId,
  bot,
  instructions,
  revisions,
  revisionsHasMore,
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
  readonly revisionsHasMore: boolean;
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
      ? newBotDraft(projectIds, providerInstanceEntriesFor(providers, settings, null))
      : botDraftFrom(bot, instructions, projectIds),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const save = useAtomCommand(botEnvironment.save, { reportFailure: false });
  const restore = useAtomCommand(botEnvironment.restoreRevision, { reportFailure: false });
  const remove = useAtomCommand(botEnvironment.delete, { reportFailure: false });
  const runs = useBotRuns(environmentId, bot?.id ?? null);
  const entries = botAccountOptions(
    providerInstanceEntriesFor(
      providers,
      settings,
      draft.defaultProjectId ? (draft.defaultProjectId as ProjectId) : null,
    ),
    draft.modelSelection.instanceId,
  );
  const comparison = initialComparison(revisions);
  const [fromN, setFromN] = useState<number | null>(comparison.from);
  const [toN, setToN] = useState<number | null>(comparison.to);
  const [olderPages, setOlderPages] = useState<
    ReadonlyArray<{
      readonly revisions: ReadonlyArray<HoustonBotRevision>;
      readonly hasMore: boolean;
    }>
  >([]);
  const [olderBefore, setOlderBefore] = useState<number | null>(null);
  const olderPage = useBotRevisions(
    environmentId,
    olderBefore === null ? null : (bot?.id ?? null),
    olderBefore,
  );
  // oxlint-disable-next-line houston/no-unreasoned-state-sync -- a fetched page of older revisions is appended to the list already shown
  useEffect(() => {
    if (olderBefore === null || olderPage.data === null) return;
    const page = olderPage.data;
    // oxlint-disable-next-line react/set-state-in-effect -- a fetched page is appended to the list the owner is reading
    setOlderPages((pages) => [...pages, page]);
    setOlderBefore(null);
  }, [olderBefore, olderPage.data]);
  const allRevisions = [...revisions, ...olderPages.flatMap((page) => page.revisions)]
    .filter((revision, index, all) => all.findIndex((other) => other.n === revision.n) === index)
    .toSorted((left, right) => right.n - left.n);
  const olderHasMore = olderPages.at(-1)?.hasMore ?? revisionsHasMore;
  const canLoadOlder = olderBefore === null && olderHasMore;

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
    if (result._tag === "Success") {
      setOlderPages([]);
      setOlderBefore(null);
      onRevisionsRefresh();
      onSaved(result.value.id);
    }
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
    setOlderPages([]);
    setOlderBefore(null);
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
              <SelectValue placeholder="Choose a project">
                {botProjectLabel(projects, draft.defaultProjectId)}
              </SelectValue>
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
          <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            Other projects
          </span>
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
        <BotAccountFields
          draft={draft}
          onChange={setDraft}
          entries={entries}
          settings={settings}
          providers={providers}
        />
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
          <BotInstructions
            revisions={allRevisions}
            currentN={bot.instructions.n}
            fromN={fromN}
            toN={toN}
            hasMore={canLoadOlder}
            loadingOlder={olderBefore !== null}
            onFromN={setFromN}
            onToN={setToN}
            onRestore={(n) => void restoreRevision(n)}
            onLoadOlder={() => setOlderBefore(allRevisions.at(-1)?.n ?? null)}
          />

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
