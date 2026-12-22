import type { EnvironmentId } from "@houston-app/contracts";
import { InfoIcon } from "lucide-react";
import { useState } from "react";

import { useT } from "~/i18n/useT";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertAction, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";

function EnableButton({
  environmentId,
  label,
  text,
  onEnabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly text: string;
  readonly onEnabled: () => void;
}) {
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "enable Cursor account usage",
  });
  const t = useT();
  const [pending, setPending] = useState(false);
  const enable = async () => {
    setPending(true);
    const result = await updateSettings({
      environmentId,
      input: { patch: { cursorKeychainUsageEnabled: true } },
    });
    if (result._tag === "Success") onEnabled();
    setPending(false);
  };
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      aria-busy={pending}
      aria-label={t("Enable Cursor usage from {machine}", { machine: label })}
      onClick={() => void enable()}
    >
      {text}
    </Button>
  );
}

export function UsageCursorPrompt({
  environments,
  onEnabled,
}: {
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly onEnabled: () => void;
}) {
  const t = useT();
  if (environments.length === 0) return null;
  return (
    <Alert>
      <InfoIcon />
      <AlertTitle>
        {t("Cursor usage requires access to your Cursor login in macOS Keychain.")}
      </AlertTitle>
      <AlertAction>
        {environments.map((environment) => (
          <EnableButton
            key={environment.environmentId}
            environmentId={environment.environmentId}
            label={environment.label}
            text={
              environments.length > 1
                ? t("Enable on {machine}", { machine: environment.label })
                : t("Enable")
            }
            onEnabled={onEnabled}
          />
        ))}
      </AlertAction>
    </Alert>
  );
}
