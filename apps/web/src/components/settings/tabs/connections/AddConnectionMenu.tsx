import { ChevronDownIcon, PlusIcon } from "lucide-react";

import { useT } from "../../../../i18n/useT";
import { Button } from "../../../ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../../../ui/menu";
import type { Machine } from "./useMachines";

export type AddKind =
  | "agent"
  | "mcp"
  | "inference"
  | "source-control"
  | "issue-tracker"
  | "machine"
  | "device"
  | "task-source"
  | "secret";

const ITEMS: ReadonlyArray<{ kind: AddKind; label: string }> = [
  { kind: "agent", label: "Agent" },
  { kind: "mcp", label: "MCP server" },
  { kind: "inference", label: "Inference server" },
  { kind: "source-control", label: "Source control account" },
  { kind: "issue-tracker", label: "Issue tracker" },
  { kind: "machine", label: "Machine" },
  { kind: "device", label: "Device source" },
  { kind: "task-source", label: "Task source" },
  { kind: "secret", label: "Secret provider" },
];

/** Everything that can be added; with several machines, each entry asks which one. */
export function AddConnectionMenu({
  machines,
  onAdd,
}: {
  readonly machines: ReadonlyArray<Machine>;
  readonly onAdd: (kind: AddKind, machine: Machine | undefined) => void;
}) {
  const t = useT();
  const reachable = machines.filter((machine) => machine.state === "ready");
  return (
    <Menu>
      <MenuTrigger render={<Button variant="outline" size="sm" />}>
        <PlusIcon />
        {t("Add connection")}
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="start">
        {ITEMS.map(({ kind, label }) =>
          // A machine is added from here, not on another one.
          kind !== "machine" && reachable.length > 1 ? (
            <MenuSub key={kind}>
              <MenuSubTrigger>{t(label)}</MenuSubTrigger>
              <MenuSubPopup>
                {reachable.map((machine) => (
                  <MenuItem key={machine.environmentId} onClick={() => onAdd(kind, machine)}>
                    {machine.label}
                  </MenuItem>
                ))}
              </MenuSubPopup>
            </MenuSub>
          ) : (
            <MenuItem
              key={kind}
              disabled={kind !== "machine" && reachable.length === 0}
              onClick={() => onAdd(kind, reachable[0])}
            >
              {t(label)}
            </MenuItem>
          ),
        )}
      </MenuPopup>
    </Menu>
  );
}
