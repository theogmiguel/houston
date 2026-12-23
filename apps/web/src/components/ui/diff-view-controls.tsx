import { Columns2Icon, ListTreeIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./menu";
import { SurfaceBarButton, SurfaceBarMenuButton } from "./surface-bar";

/**
 * The diff panel's view controls: the file tree and split toggles, then one menu with the rest.
 * Place it inside an `@container/diff-toolbar` row: narrow rows move the toggles into the menu.
 */
export function DiffViewControls({
  diffLayout,
  onDiffLayoutChange,
  wordWrap,
  onWordWrapChange,
  ignoreWhitespace,
  onIgnoreWhitespaceChange,
  hasFiles,
  fileTreeOpen,
  onFileTreeOpenChange,
  allFilesCollapsed,
  onToggleAllFiles,
  refresh,
  testFileCount = 0,
  hideTestFiles = false,
  onHideTestFilesChange,
  menuExtra,
}: {
  diffLayout: "stacked" | "split";
  onDiffLayoutChange: (diffLayout: "stacked" | "split") => void;
  wordWrap: boolean;
  onWordWrapChange: (wordWrap: boolean) => void;
  ignoreWhitespace: boolean;
  onIgnoreWhitespaceChange: (ignoreWhitespace: boolean) => void;
  /** Fold-all and the file tree only mean something once there are files. */
  hasFiles: boolean;
  fileTreeOpen: boolean;
  onFileTreeOpenChange: (open: boolean) => void;
  allFilesCollapsed: boolean;
  onToggleAllFiles: () => void;
  refresh?: { refreshing: boolean; onRefresh: () => void } | undefined;
  testFileCount?: number;
  hideTestFiles?: boolean;
  onHideTestFilesChange?: (hidden: boolean) => void;
  /** Entries the host adds to the one overflow menu, below the view controls. */
  menuExtra?: ReactNode;
}) {
  // The menu is portaled out of the toolbar, so its container query cannot apply. A sentinel
  // inside the toolbar reports which side of the fold-in width the toolbar is on when it opens.
  const wideSentinelRef = useRef<HTMLSpanElement>(null);
  const [narrow, setNarrow] = useState(false);
  const measureNarrow = () => {
    const sentinel = wideSentinelRef.current;
    if (sentinel !== null) setNarrow(getComputedStyle(sentinel).display === "none");
  };
  const setDiffLayout = (value: unknown) => {
    if (value === "stacked" || value === "split") onDiffLayoutChange(value);
  };

  const treeFolds = hasFiles && narrow;

  return (
    <>
      {hasFiles && (
        <div className="hidden items-center @md/diff-toolbar:flex">
          <SurfaceBarButton
            label={fileTreeOpen ? "Hide file tree" : "Show file tree"}
            pressed={fileTreeOpen}
            onClick={() => onFileTreeOpenChange(!fileTreeOpen)}
          >
            <ListTreeIcon />
          </SurfaceBarButton>
        </div>
      )}
      <div className="hidden @2xs/diff-toolbar:phone:flex">
        <SurfaceBarButton
          label={diffLayout === "split" ? "Stacked diff view" : "Split diff view"}
          tooltip={diffLayout === "split" ? "Stacked view" : "Split view"}
          pressed={diffLayout === "split"}
          onClick={() => onDiffLayoutChange(diffLayout === "split" ? "stacked" : "split")}
        >
          <Columns2Icon />
        </SurfaceBarButton>
      </div>
      <span
        ref={wideSentinelRef}
        aria-hidden
        className="pointer-events-none hidden size-0 @md/diff-toolbar:block"
      />
      <DropdownMenu onOpenChange={(open) => open && measureNarrow()}>
        <DropdownMenuTrigger render={<SurfaceBarMenuButton label="Diff options" />} />
        <DropdownMenuContent align="end">
          {narrow ? (
            <>
              <DropdownMenuRadioGroup value={diffLayout} onValueChange={setDiffLayout}>
                <DropdownMenuRadioItem value="stacked">Stacked view</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="split">Split view</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
            </>
          ) : null}
          {refresh && (
            <DropdownMenuItem disabled={refresh.refreshing} onClick={refresh.onRefresh}>
              {refresh.refreshing ? "Refreshing diff…" : "Refresh diff"}
            </DropdownMenuItem>
          )}
          {hasFiles && (
            <DropdownMenuItem onClick={onToggleAllFiles}>
              {allFilesCollapsed ? "Expand all files" : "Collapse all files"}
            </DropdownMenuItem>
          )}
          <DropdownMenuCheckboxItem
            checked={wordWrap}
            onCheckedChange={(checked) => onWordWrapChange(Boolean(checked))}
          >
            Wrap lines
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={ignoreWhitespace}
            onCheckedChange={(checked) => onIgnoreWhitespaceChange(Boolean(checked))}
          >
            Hide whitespace changes
          </DropdownMenuCheckboxItem>
          {testFileCount > 0 && onHideTestFilesChange && (
            <DropdownMenuCheckboxItem
              checked={hideTestFiles}
              onCheckedChange={(checked) => onHideTestFilesChange(Boolean(checked))}
            >
              Hide test files
            </DropdownMenuCheckboxItem>
          )}
          {treeFolds && (
            <DropdownMenuCheckboxItem
              checked={fileTreeOpen}
              onCheckedChange={(checked) => onFileTreeOpenChange(Boolean(checked))}
            >
              File tree
            </DropdownMenuCheckboxItem>
          )}
          {menuExtra ? <DropdownMenuSeparator /> : null}
          {menuExtra}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
