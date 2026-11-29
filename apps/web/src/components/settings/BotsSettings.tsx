import type { EnvironmentId } from "@houston-app/contracts";
import type { HoustonBot } from "@houston-app/contracts/houston/bots";
import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useProjects } from "../../state/entities";
import { botEnvironment, useBots, useBotRevisions } from "../../state/bots";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsPageContainer } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { BotEditor } from "./bots/BotEditor";
import { BotsList } from "./bots/BotsList";
import { messageOf } from "./bots/shared";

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
        revisionsHasMore={revisions.data?.hasMore ?? false}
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
    <BotsList
      botList={botList}
      error={error}
      accountLabel={accountLabel}
      onEdit={(bot) => setEditorTarget({ kind: "edit", botId: bot.id })}
      onToggle={(bot, enabled) => void toggle(bot, enabled)}
      onNew={() => setEditorTarget({ kind: "new" })}
    />
  );
}
