import type { ProjectIconColor } from "@houston-app/contracts";

/**
 * The colors a workspace icon can take. `className` inks the icon, the workspace's guide line and
 * the picker's swatch (filled with the current color). Tailwind sees each class here in full, so
 * none is built from parts.
 */
export const WORKSPACE_ICON_COLORS: ReadonlyArray<{
  readonly value: ProjectIconColor;
  readonly label: string;
  readonly className: string;
}> = [
  {
    value: "gray",
    label: "Gray",
    className: "text-(--workspace-gray)",
  },
  {
    value: "red",
    label: "Red",
    className: "text-(--workspace-red)",
  },
  {
    value: "orange",
    label: "Orange",
    className: "text-(--workspace-orange)",
  },
  {
    value: "amber",
    label: "Amber",
    className: "text-(--workspace-amber)",
  },
  {
    value: "yellow",
    label: "Yellow",
    className: "text-(--workspace-yellow)",
  },
  {
    value: "lime",
    label: "Lime",
    className: "text-(--workspace-lime)",
  },
  {
    value: "green",
    label: "Green",
    className: "text-(--workspace-green)",
  },
  {
    value: "emerald",
    label: "Emerald",
    className: "text-(--workspace-emerald)",
  },
  {
    value: "teal",
    label: "Teal",
    className: "text-(--workspace-teal)",
  },
  {
    value: "cyan",
    label: "Cyan",
    className: "text-(--workspace-cyan)",
  },
  {
    value: "sky",
    label: "Sky",
    className: "text-(--workspace-sky)",
  },
  {
    value: "blue",
    label: "Blue",
    className: "text-(--workspace-blue)",
  },
  {
    value: "indigo",
    label: "Indigo",
    className: "text-(--workspace-indigo)",
  },
  {
    value: "violet",
    label: "Violet",
    className: "text-(--workspace-violet)",
  },
  {
    value: "purple",
    label: "Purple",
    className: "text-(--workspace-purple)",
  },
  {
    value: "fuchsia",
    label: "Fuchsia",
    className: "text-(--workspace-fuchsia)",
  },
  {
    value: "pink",
    label: "Pink",
    className: "text-(--workspace-pink)",
  },
  {
    value: "rose",
    label: "Rose",
    className: "text-(--workspace-rose)",
  },
];

const COLOR_CLASSES = new Map(
  WORKSPACE_ICON_COLORS.map(({ value, className }) => [value, className]),
);

export function workspaceIconColorClassName(color: ProjectIconColor): string {
  return COLOR_CLASSES.get(color) ?? "";
}
