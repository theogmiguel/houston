import type { EnvironmentId, ProviderInstanceId } from "@houston-app/contracts";
import { resolveEnvironmentMachineKind } from "@houston-app/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useT } from "../../i18n/useT";
import { useEnvironments } from "../../state/environments";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";

/** A value inside the title that opens its menu. */
function TitleMenu({
  label,
  name,
  icon,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly name: string;
  readonly icon?: ReactNode;
  readonly value: string;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onChange: (next: string) => void;
}) {
  return (
    <Menu>
      {/* No button variant takes its title's type size, so the menu renders a bare button. */}
      <MenuTrigger
        aria-label={`${label}: ${name}`}
        render={
          <button
            type="button"
            className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-(--r-ctl) bg-(--field) px-2 py-0.5 text-foreground outline-none hover:bg-(--sel) focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-(--sel)"
          />
        }
      >
        {icon}
        <span className="truncate">{name}</span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="start" width="content">
        <MenuRadioGroup value={value} onValueChange={(next) => onChange(String(next))}>
          {options.map((option) => (
            <MenuRadioItem key={option.value} value={option.value} closeOnClick>
              {option.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

/** "[agent] on [machine]", each part switching the screen to another. */
export function AgentScreenTitle({
  environmentId,
  environmentLabel,
  instanceId,
  instances,
  mark,
  onSelectInstance,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly instances: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly name: string;
  }>;
  /** The selected agent's own icon. */
  readonly mark: ReactNode;
  readonly onSelectInstance: (instanceId: ProviderInstanceId) => void;
}) {
  const t = useT();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const name = instances.find((entry) => entry.instanceId === instanceId)?.name ?? instanceId;

  return (
    <h2 className="flex min-w-0 flex-wrap items-center gap-2 text-title font-semibold">
      <TitleMenu
        label={t("Agent")}
        name={name}
        icon={mark}
        value={instanceId}
        options={instances.map((entry) => ({ value: entry.instanceId, label: entry.name }))}
        onChange={(next) => onSelectInstance(next as ProviderInstanceId)}
      />
      {t("on")}
      <TitleMenu
        label={t("Machine")}
        name={environmentLabel}
        icon={
          <EnvironmentMachineIcon
            kind={resolveEnvironmentMachineKind(environment?.serverConfig ?? null)}
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
        }
        value={environmentId}
        options={environments.map((entry) => ({
          value: entry.environmentId,
          label: entry.label,
        }))}
        onChange={(machine) => {
          void navigate({
            to: "/settings/providers",
            search: { machine, instanceId } as never,
          });
        }}
      />
    </h2>
  );
}
