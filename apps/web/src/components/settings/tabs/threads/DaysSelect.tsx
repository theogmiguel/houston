import { useState } from "react";

import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../../../ui/number-field";
import { useT, type Translate } from "../../../../i18n/useT";
import { ValueSelect } from "./ValueSelect";

// The waits people pick; anything else is typed under "Custom".
const PRESET_DAYS = [1, 3, 7, 14, 30] as const;

function daysLabel(days: number, t: Translate) {
  return days === 1 ? t("1 day") : t("{count} days", { count: days });
}

function DaysStepper({
  label,
  value,
  min,
  max,
  onCommit,
}: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly onCommit: (days: number) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(value);
  const [savedValue, setSavedValue] = useState(value);
  if (savedValue !== value) {
    setSavedValue(value);
    setDraft(value);
  }

  return (
    <NumberField
      value={draft}
      min={min}
      max={max}
      step={1}
      size="sm"
      className="w-auto"
      onValueChange={(next) => {
        if (next !== null) setDraft(next);
      }}
      onValueCommitted={(next) => {
        if (next === null) {
          setDraft(value);
          return;
        }
        const days = Math.min(max, Math.max(min, Math.round(next)));
        setDraft(days);
        onCommit(days);
      }}
    >
      <NumberFieldGroup>
        <NumberFieldDecrement aria-label={t("Decrease {label}", { label: t(label) })} />
        <NumberFieldInput
          aria-label={t("{label} in days", { label: t(label) })}
          size={String(draft).length}
          className="field-sizing-content w-auto min-w-[1ch] grow-0 text-center"
        />
        <span aria-hidden="true" className="self-center pr-2 text-xs">
          {t("days")}
        </span>
        <NumberFieldIncrement aria-label={t("Increase {label}", { label: t(label) })} />
      </NumberFieldGroup>
    </NumberField>
  );
}

/** A number of days or "Never". A value outside the presets stays listed and editable. */
export function DaysSelect({
  label,
  value,
  onChange,
  min = 1,
  max,
  mixed = false,
}: {
  readonly label: string;
  readonly value: number | null;
  readonly onChange: (days: number | null) => void;
  readonly min?: number;
  readonly max: number;
  readonly mixed?: boolean;
}) {
  const t = useT();
  const [custom, setCustom] = useState(false);
  const days: number[] = min === 0 ? [0, ...PRESET_DAYS] : [...PRESET_DAYS];
  if (value !== null && !days.includes(value)) days.push(value);
  days.sort((left, right) => left - right);
  return (
    <>
      {custom && value !== null ? (
        <DaysStepper label={label} value={value} min={min} max={max} onCommit={onChange} />
      ) : null}
      <ValueSelect
        label={label}
        value={mixed ? null : value === null ? "never" : String(value)}
        options={[
          ...days.map((entry) => ({ value: String(entry), label: daysLabel(entry, t) })),
          { value: "never", label: "Never" },
          { value: "custom", label: "Custom…" },
        ]}
        onChange={(next) => {
          setCustom(next === "custom");
          if (next === "custom") {
            if (value === null) onChange(PRESET_DAYS[1]);
          } else onChange(next === "never" ? null : Number(next));
        }}
      />
    </>
  );
}
