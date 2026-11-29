import type { HoustonBot } from "@houston-app/contracts/houston/bots";

import { Button } from "../../ui/button";
import { Switch } from "../../ui/switch";
import { SettingsSection } from "../settingsLayout";
import { formatTime } from "./shared";

export function BotsList({
  botList,
  error,
  accountLabel,
  onEdit,
  onToggle,
  onNew,
}: {
  readonly botList: ReadonlyArray<HoustonBot>;
  readonly error: string | null;
  readonly accountLabel: (bot: HoustonBot) => string;
  readonly onEdit: (bot: HoustonBot) => void;
  readonly onToggle: (bot: HoustonBot, enabled: boolean) => void;
  readonly onNew: () => void;
}) {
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
          <Button type="button" size="sm" onClick={onNew}>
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
                  onClick={() => onEdit(bot)}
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
                  onCheckedChange={(enabled) => onToggle(bot, enabled)}
                />
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>
    </div>
  );
}
