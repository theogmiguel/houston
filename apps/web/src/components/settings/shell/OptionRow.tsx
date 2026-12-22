import type { ComponentProps, ReactNode } from "react";

import { SettingsRow, SettingsRowLayoutContext } from "../settingsLayout";

/**
 * `SettingsRow` as one line: the same inheritance, managed, offline, reset and search-target logic,
 * without the description. `status` is for an error or a state the person has to act on.
 */
export function OptionRow({
  label,
  title,
  ...rowProps
}: Omit<ComponentProps<typeof SettingsRow>, "description" | "title"> & {
  /** The setting's catalogue title, from `searchableSetting`. */
  readonly title?: ReactNode;
  /** Shown instead of the catalogue title. */
  readonly label?: ReactNode;
}) {
  return (
    <SettingsRowLayoutContext value="line">
      <SettingsRow {...rowProps} title={label ?? title} />
    </SettingsRowLayoutContext>
  );
}
