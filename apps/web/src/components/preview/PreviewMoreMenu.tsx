import type { DesktopPreviewColorScheme } from "@houston-app/contracts";
import { Ellipsis, Minus, Plus as PlusIcon, RotateCcw } from "lucide-react";

import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuGroup,
  MenuGroupLabel,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import type { ToolbarOverflowAction } from "./PreviewChromeRow";

const COLOR_SCHEME_OPTIONS: ReadonlyArray<{
  value: DesktopPreviewColorScheme;
  label: string;
}> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export interface PreviewMoreMenuActions {
  readonly hardReload: () => void;
  readonly setColorScheme: (colorScheme: DesktopPreviewColorScheme) => void;
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly resetZoom: () => void;
  readonly clearCookies: () => void;
  readonly clearCache: () => void;
  readonly openDevTools?: () => void;
  readonly toggleNativePictureInPicture?: () => void;
}

interface Props {
  enabled: boolean;
  /** Null when the tab has no host to run them; the toolbar actions still list. */
  actions: PreviewMoreMenuActions | null;
  /** Toolbar actions without a button of their own, listed first. */
  toolbarActions: readonly ToolbarOverflowAction[];
  zoomFactor: number;
  colorScheme: DesktopPreviewColorScheme;
  nativePictureInPicture: boolean;
  profileName: string | undefined;
  move?: { readonly label: string; readonly onMove: () => void };
}

const MenuTriggerButton = () => (
  <Tooltip>
    <TooltipTrigger
      render={
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              type="button"
              className="text-muted-foreground"
              aria-label="Preview menu"
            />
          }
        />
      }
    >
      <Ellipsis />
    </TooltipTrigger>
    <TooltipPopup>More</TooltipPopup>
  </Tooltip>
);

export function PreviewMoreMenu({
  enabled,
  actions,
  zoomFactor,
  colorScheme,
  toolbarActions,
  nativePictureInPicture,
  profileName,
  move,
}: Props) {
  const zoomLabel = `${Math.round(zoomFactor * 100)}%`;
  const disabled = !enabled;
  if (!actions && toolbarActions.length === 0 && !move) return null;
  return (
    <Menu>
      <MenuTriggerButton />
      <MenuPopup align="end" sideOffset={6}>
        {toolbarActions.map((action) => (
          <MenuItem key={action.id} onClick={action.onSelect} disabled={action.disabled}>
            {action.label}
          </MenuItem>
        ))}
        {move ? <MenuItem onClick={move.onMove}>{move.label}</MenuItem> : null}
        {actions ? (
          <>
            {toolbarActions.length > 0 || move ? <MenuSeparator /> : null}
            <MenuItem onClick={actions.hardReload} disabled={disabled}>
              Hard reload
            </MenuItem>
            {actions.openDevTools ? (
              <MenuItem onClick={actions.openDevTools} disabled={disabled}>
                Open DevTools
              </MenuItem>
            ) : null}
            {actions.toggleNativePictureInPicture ? (
              <MenuItem onClick={actions.toggleNativePictureInPicture} disabled={disabled}>
                {nativePictureInPicture
                  ? "Close separate preview window"
                  : "Open separate preview window"}
              </MenuItem>
            ) : null}
            <MenuSub>
              <MenuSubTrigger disabled={disabled}>Appearance</MenuSubTrigger>
              <MenuSubPopup>
                <MenuRadioGroup
                  value={colorScheme}
                  onValueChange={(value) =>
                    actions.setColorScheme(value as DesktopPreviewColorScheme)
                  }
                >
                  {COLOR_SCHEME_OPTIONS.map((option) => (
                    <MenuRadioItem key={option.value} value={option.value}>
                      {option.label}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuSubPopup>
            </MenuSub>
            <MenuSeparator />
            <MenuItem
              closeOnClick={false}
              onClick={(event: React.MouseEvent) => event.preventDefault()}
              className="justify-between"
              disabled={disabled}
            >
              <span>Zoom</span>
              <span className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="icon-xs"
                  type="button"
                  onClick={actions.zoomOut}
                  aria-label="Zoom out"
                  disabled={disabled}
                >
                  <Minus />
                </Button>
                <span className="min-w-12 text-center text-xs tabular-nums text-muted-foreground">
                  {zoomLabel}
                </span>
                <Button
                  variant="outline"
                  size="icon-xs"
                  type="button"
                  onClick={actions.zoomIn}
                  aria-label="Zoom in"
                  disabled={disabled}
                >
                  <PlusIcon />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  type="button"
                  onClick={actions.resetZoom}
                  aria-label="Reset zoom"
                  disabled={disabled}
                >
                  <RotateCcw />
                </Button>
              </span>
            </MenuItem>
            <MenuSeparator />
            <MenuGroup>
              {profileName ? (
                <MenuGroupLabel className="max-w-64">
                  <span className="block truncate">Profile: {profileName}</span>
                </MenuGroupLabel>
              ) : null}
              <MenuItem onClick={actions.clearCookies}>Clear cookies</MenuItem>
              <MenuItem onClick={actions.clearCache}>Clear cache</MenuItem>
            </MenuGroup>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
