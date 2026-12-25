import type { ReactNode } from "react";

import { useT } from "../../../../i18n/useT";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../../ui/select";

/** A model picker drawn as a quiet value rather than a bordered button. */
export const QUIET_PICKER_TRIGGER_CLASSNAME =
  "min-w-0 max-w-none shrink-0 border-transparent bg-transparent text-xs font-normal text-foreground shadow-none sm:text-xs hover:bg-hover max-phone:text-headline";

export interface ValueOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
  /** A second line in the menu. */
  readonly detail?: ReactNode;
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
}

/** One quiet value that opens its menu. A null value is a selection that disagrees. */
export function ValueSelect<Value extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  empty = "Mixed",
}: {
  /** The accessible name; the row's title stays the visible one. */
  readonly label: string;
  readonly value: Value | null;
  readonly options: readonly ValueOption<Value>[];
  readonly onChange: (next: Value) => void;
  readonly disabled?: boolean | undefined;
  /** Shown when no option applies. */
  readonly empty?: string;
}) {
  const t = useT();
  const selected = options.find((option) => option.value === value);
  return (
    <Select
      value={value}
      disabled={disabled ?? false}
      onValueChange={(next) => {
        const option = options.find((candidate) => candidate.value === next);
        if (option) onChange(option.value);
      }}
    >
      <SelectTrigger
        variant="ghost"
        size="sm"

        aria-label={t(label)}
      >
        <SelectValue>{t(selected?.label ?? empty)}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            disabled={option.disabled ?? false}
            {...(option.detail === undefined ? {} : { className: "min-w-64" })}
          >
            {option.detail === undefined ? (
              <span className="flex items-center gap-2">
                {option.icon}
                {t(option.label)}
              </span>
            ) : (
              <span className="grid gap-0.5">
                <span className="inline-flex items-center gap-1.5">
                  {option.icon}
                  {t(option.label)}
                </span>
                <span className="text-xs leading-4 text-muted-foreground">{option.detail}</span>
              </span>
            )}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

const ON_OFF = [
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
] as const;

/** A two-state setting as a value menu; `labels` names the states when On and Off would not. */
export function ToggleValue({
  label,
  checked,
  mixed = false,
  labels,
  onChange,
  disabled,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly mixed?: boolean;
  readonly labels?: readonly [on: string, off: string];
  readonly onChange: (next: boolean) => void;
  readonly disabled?: boolean;
}) {
  return (
    <ValueSelect
      label={label}
      disabled={disabled}
      value={mixed ? null : checked ? "on" : "off"}
      options={
        labels
          ? [
              { value: "on", label: labels[0] },
              { value: "off", label: labels[1] },
            ]
          : ON_OFF
      }
      onChange={(next) => onChange(next === "on")}
    />
  );
}
