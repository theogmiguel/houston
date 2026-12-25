import { SearchIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "~/lib/utils";
import {
  Autocomplete,
  AutocompleteCollection,
  AutocompleteGroup,
  AutocompleteGroupLabel,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompleteListHeading,
  AutocompleteListVirtualized,
} from "~/components/ui/autocomplete";
import { COMMAND_INPUT_CLASS, COMMAND_INPUT_FRAME_CLASS } from "~/components/ui/command-dialog";
import { Button } from "~/components/ui/button";
import { Kbd, KbdGroup } from "./kbd";

function Command({
  autoHighlight = "always",
  keepHighlight = true,
  ...props
}: React.ComponentProps<typeof Autocomplete>) {
  return (
    <Autocomplete
      autoHighlight={autoHighlight}
      inline
      keepHighlight={keepHighlight}
      open
      {...props}
    />
  );
}

function CommandInput({
  className,
  placeholder,
  endAddon,
  ...props
}: React.ComponentProps<typeof AutocompleteInput> & { endAddon?: React.ReactNode }) {
  return (
    <div className={COMMAND_INPUT_FRAME_CLASS}>
      <AutocompleteInput
        autoFocus
        className={cn(
          COMMAND_INPUT_CLASS,
          endAddon && "*:data-[slot=autocomplete-input]:pe-16!",
          className,
        )}
        placeholder={placeholder}
        size="lg"
        startAddon={<SearchIcon className="translate-x-0.5 text-icon-muted" />}
        {...props}
      />
      {endAddon ? (
        <span className="pointer-events-none absolute inset-y-0 end-[var(--command-shell-inset)] flex items-center">
          {endAddon}
        </span>
      ) : null}
    </div>
  );
}

function CommandList({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof AutocompleteList> & { variant?: "default" | "menu" }) {
  return (
    <AutocompleteList
      className={cn(
        variant === "menu"
          ? "not-empty:scroll-py-1.5 not-empty:p-1.5"
          : "not-empty:scroll-py-2 not-empty:p-2",
        className,
      )}
      data-slot="command-list"
      {...props}
    />
  );
}

function CommandListVirtualized({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteListVirtualized>) {
  return (
    <AutocompleteListVirtualized
      className={cn("flex max-h-[inherit] min-h-0 flex-col", className)}
      data-slot="command-list"
      {...props}
    />
  );
}

function CommandListHeading({
  className,
  ...props
}: React.ComponentProps<typeof AutocompleteListHeading>) {
  return (
    <AutocompleteListHeading className={className} data-slot="command-group-label" {...props} />
  );
}

function CommandPanel({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "relative min-h-0 overflow-hidden rounded-t-[var(--r-group)] not-has-[+[data-slot=command-footer]]:rounded-b-[var(--r-group)] bg-transparent **:data-[slot=scroll-area-scrollbar]:mt-2 [touch-action:pan-y]",
        className,
      )}
      {...props}
    />
  );
}

function CommandGroup({ className, ...props }: React.ComponentProps<typeof AutocompleteGroup>) {
  return <AutocompleteGroup className={className} data-slot="command-group" {...props} />;
}

function CommandGroupLabel({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof AutocompleteGroupLabel> & { variant?: "default" | "menu" }) {
  return (
    <AutocompleteGroupLabel
      className={cn(
        variant === "menu" && "px-2 py-1 font-normal text-muted-foreground text-xs",
        className,
      )}
      data-slot="command-group-label"
      {...props}
    />
  );
}

function CommandCollection({ ...props }: React.ComponentProps<typeof AutocompleteCollection>) {
  return <AutocompleteCollection data-slot="command-collection" {...props} />;
}

// Pass active to override primitive hover/keyboard highlights when the palette tracks its own row.
function CommandItem({
  className,
  active,
  ...props
}: React.ComponentProps<typeof AutocompleteItem> & { active?: boolean }) {
  return (
    <AutocompleteItem
      className={cn(
        "min-h-9 rounded-[var(--r-selection)] px-2.5 py-1.5 data-selected:bg-foreground/[0.06] data-highlighted:bg-foreground/[0.09] data-highlighted:text-foreground [&[data-highlighted][data-selected]]:bg-foreground/[0.09] [&[data-highlighted][data-selected]]:text-foreground",
        active !== undefined &&
          "cursor-pointer hover:bg-transparent hover:text-inherit data-highlighted:bg-transparent data-highlighted:text-inherit data-selected:bg-transparent data-selected:text-inherit [&[data-highlighted][data-selected]]:bg-transparent [&[data-highlighted][data-selected]]:text-inherit",
        active && "bg-[var(--sel)]! text-hover-foreground!",
        className,
      )}
      data-active={active || undefined}
      data-slot="command-item"
      {...props}
    />
  );
}

// "Ctrl+Shift+N" and "⌘⇧N" become one key each; a trailing "+" is the plus key itself.
const SHORTCUT_KEY_SEPARATOR = /\+(?!$)|(?<=[⌃⌥⇧⌘])/;

function CommandShortcut({ className, children, ...props }: React.ComponentProps<"kbd">) {
  const keys = typeof children === "string" ? children.split(SHORTCUT_KEY_SEPARATOR) : null;
  return (
    <KbdGroup className={cn("ms-auto", className)} data-slot="command-shortcut" {...props}>
      {keys
        ? keys.map((key, index) => <Kbd key={index === keys.length - 1 ? "key" : key}>{key}</Kbd>)
        : children}
    </KbdGroup>
  );
}

function CommandFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "relative flex items-center justify-between gap-2 rounded-b-[calc(var(--r-group)-1px)] border-t border-border px-[var(--command-content-inset)] py-2 font-medium text-xs text-muted-foreground [&_[data-slot=kbd-group]]:font-sans [&_[data-slot=kbd]]:bg-foreground/[0.08] [&_[data-slot=kbd]]:text-foreground [&_[data-slot=kbd]]:ring-0",
        className,
      )}
      data-slot="command-footer"
      {...props}
    />
  );
}

/** Rows that stay under the list while it scrolls and filters. */
function CommandFixedRows({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("shrink-0 border-t border-border p-2", className)}
      data-slot="command-fixed-rows"
      {...props}
    />
  );
}

/** Names the folder a picker is listing, with a link to the setting that chooses it. */
function CommandScopeBar({
  title,
  path,
  actionLabel,
  onAction,
}: {
  title: string;
  path?: string | undefined;
  actionLabel?: string | undefined;
  onAction?: (() => void) | undefined;
}) {
  return (
    <div className="flex items-start justify-between gap-3 px-4 pt-3 pb-1">
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
        {title}
        {path === undefined ? null : (
          <>
            {" "}
            <span className="font-mono">{path}</span>
          </>
        )}
      </span>
      {actionLabel !== undefined && onAction !== undefined ? (
        <CommandFooterAction onClick={onAction}>{actionLabel}</CommandFooterAction>
      ) : null}
    </div>
  );
}

function CommandStatus({
  role = "status",
  children,
}: {
  role?: "status" | "alert" | undefined;
  children: React.ReactNode;
}) {
  return (
    <div role={role} className="px-4 py-3 text-sm text-muted-foreground">
      {children}
    </div>
  );
}

function CommandFooterAction({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "size" | "variant">) {
  return (
    <Button
      {...props}
      variant="ghost-muted"
      size="xs"
      className={cn("h-auto px-2 text-xs hover:bg-transparent", className)}
    />
  );
}

export {
  Command,
  CommandCollection,
  CommandFixedRows,
  CommandFooter,
  CommandFooterAction,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandListHeading,
  CommandListVirtualized,
  CommandPanel,
  CommandScopeBar,
  CommandShortcut,
  CommandStatus,
};
