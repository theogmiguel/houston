import type { ProjectIconColor } from "@houston-app/contracts";
import type { HoustonLayoutWorkspaceIcon } from "@houston-app/contracts/houston/layoutWorkspaces";
import { createElement, lazy, type ComponentProps, type ReactNode, Suspense } from "react";

import { cn } from "~/lib/utils";

import { RenderErrorBoundary } from "../RenderErrorBoundary";

import { SIDEBAR_RAIL_ROW_CLOSED_CLS } from "./sidebar-sections";
import { workspaceIconColorClassName } from "./workspace-icon-colors";

/** Drawn for a name this Lucide build does not have, such as one an agent made up. */
const UNKNOWN_ICON = "shapes";

// Every Lucide icon loads as one chunk, and only once a workspace has an icon.
const LucideGlyph = lazy(() =>
  import("../../lib/lucideIconByName").then(({ lucideIconByName }) => ({
    default: function LucideGlyph(props: { name: string; className: string }) {
      const icon = lucideIconByName(props.name) ?? lucideIconByName(UNKNOWN_ICON);
      return icon ? createElement(icon, { className: props.className, "aria-hidden": true }) : null;
    },
  })),
);

const monogramSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** One or two characters on a tinted tile of their color, sized by `className`. */
export function WorkspaceMonogram(props: {
  text: string;
  color: ProjectIconColor;
  className: string;
}) {
  // One character is drawn narrower than two, so both fill the tile alike.
  const single = Array.from(monogramSegmenter.segment(props.text)).length === 1;
  return (
    <span aria-hidden className={cn("inline-flex shrink-0", props.className)}>
      <svg
        viewBox="0 0 16 16"
        className={cn(
          "size-full overflow-hidden rounded-[25%] font-mono select-none",
          workspaceIconColorClassName(props.color),
        )}
        style={{ backgroundColor: "color-mix(in srgb, currentColor 14%, transparent)" }}
      >
        <text
          x="8"
          y="10.8"
          textAnchor="middle"
          fill="currentColor"
          fontSize="8.25"
          fontWeight="700"
          textLength={single ? 6 : 12}
          lengthAdjust="spacingAndGlyphs"
          textRendering="geometricPrecision"
        >
          {props.text}
        </text>
      </svg>
    </span>
  );
}

/** A workspace's icon. A Lucide icon sits in a softly tinted badge of its color; an unknown name draws a fallback. */
export function WorkspaceIconGlyph(props: { icon: HoustonLayoutWorkspaceIcon; className: string }) {
  const { icon } = props;
  switch (icon.kind) {
    case "emoji":
      return (
        <span
          aria-hidden
          className={cn(
            "inline-grid shrink-0 place-items-center text-xs leading-none",
            props.className,
          )}
        >
          {icon.emoji}
        </span>
      );
    case "monogram":
      return <WorkspaceMonogram text={icon.text} color={icon.color} className={props.className} />;
    case "lucide": {
      const colorClass = workspaceIconColorClassName(icon.color);
      const glyphClass = "size-[70%]";
      const placeholder = <span aria-hidden className={glyphClass} />;
      // A chunk that fails to load leaves the badge empty instead of failing the sidebar.
      return (
        <span
          aria-hidden
          className={cn(
            "inline-grid shrink-0 place-items-center rounded-[25%]",
            props.className,
            colorClass,
          )}
          style={{ backgroundColor: "color-mix(in srgb, currentColor 13%, transparent)" }}
        >
          <RenderErrorBoundary fallback={placeholder} resetKeys={[icon.name]}>
            <Suspense fallback={placeholder}>
              <LucideGlyph name={icon.name} className={glyphClass} />
            </Suspense>
          </RenderErrorBoundary>
        </span>
      );
    }
  }
}

/** The color a workspace's guide line takes from its icon; an emoji brings none. */
export function workspaceIconColor(
  icon: HoustonLayoutWorkspaceIcon | undefined,
): ProjectIconColor | null {
  return icon === undefined || icon.kind === "emoji" ? null : icon.color;
}

/**
 * A row under a workspace heading, hung from the guide line by a branch into its vertical middle
 * (the default layout's title line). The line crosses the gap above and stops at the last row; an
 * emoji icon leaves it neutral, and a phone draws none.
 */
export function WorkspaceBranch({
  last,
  onScreen,
  children,
  closed = false,
  ...rest
}: Omit<ComponentProps<"div">, "children" | "className"> & {
  /** The row's slot is closed while its card is lifted by a drag. */
  closed?: boolean;
  last: boolean;
  onScreen: boolean;
  icon?: HoustonLayoutWorkspaceIcon | undefined;
  children: ReactNode;
}) {
  return (
    <div
      data-workspace-branch=""
      className={cn("group/branch relative", closed && SIDEBAR_RAIL_ROW_CLOSED_CLS)}
      {...rest}
    >
      {/* One opacity group: the line and the branch share pixels where they meet, and two
          translucent strokes would add up there. */}
      <span
        aria-hidden
        data-workspace-rail=""
        className={cn(
          "pointer-events-none absolute -start-1.75 -top-1 bottom-0 hidden w-1.75 text-sidebar-foreground group-first/branch:-top-0.5 sm:block",
          onScreen ? "opacity-40" : "opacity-20",
        )}
      >
        {last ? null : <span className="absolute inset-y-0 start-0 w-px bg-current" />}
        <span
          data-workspace-elbow=""
          className="absolute start-0 top-0 h-[calc(50%+2px)] w-full rounded-es-(--r-badge) border-s border-b border-current group-first/branch:h-[calc(50%+1px)]"
        />
      </span>
      {children}
    </div>
  );
}
