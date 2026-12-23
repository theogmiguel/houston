import { RefreshIcon } from "~/components/ui/refresh-icon";
import { ChevronLeft, ChevronRight, RotateCw, SquareMousePointer } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useState,
} from "react";

import { SurfaceBar, SurfaceBarButton } from "~/components/ui/surface-bar";
import { cn } from "~/lib/utils";
import { PreviewAddressLabel } from "~/components/ui/preview-address-label";
import { previewAddressSecurity, previewAddressSecurityLabel } from "./previewAddressSecurity";

interface Props {
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  refreshDisabled: boolean;
  inputDisabled?: boolean | undefined;
  /** Owned by the caller so its shortcut handler can focus the address bar directly. */
  urlInputRef: RefObject<HTMLInputElement | null>;
  onBack: () => void;
  onForward: () => void;
  onRefresh: () => void;
  onSubmit: (url: string) => void;
  onOpenInBrowser?: (() => void) | undefined;
  onCapture?: ((record: boolean) => void) | undefined;
  captureDisabled?: boolean | undefined;
  recording?: boolean | undefined;
  onPictureInPicture?: (() => void) | undefined;
  pictureInPicture?: boolean | undefined;
  pictureInPictureDisabled?: boolean | undefined;
  onDeviceSize?: (() => void) | undefined;
  deviceSizeActive?: boolean | undefined;
  onPickElement?: (() => void) | undefined;
  pickActive?: boolean | undefined;
  pickDisabled?: boolean | undefined;
  pickDisabledReason?: string | undefined;
  onToggleFullScreen?: (() => void) | undefined;
  fullScreen?: boolean | undefined;
  /**
   * Renders the overflow menu. It receives the toolbar actions that have no button of their own
   * so the menu can list them first, keeping every action reachable in a narrow panel.
   */
  renderMenu?: ((actions: readonly ToolbarOverflowAction[]) => ReactNode) | undefined;
  leadingActions?: ReactNode;
}

export interface ToolbarOverflowAction {
  readonly id: string;
  readonly label: string;
  readonly onSelect: () => void;
  readonly disabled?: boolean | undefined;
}

function addressParts(url: string): { host: string; path: string } | null {
  try {
    const parsed = new URL(url);
    return { host: parsed.host, path: `${parsed.pathname}${parsed.search}${parsed.hash}` };
  } catch {
    return url.length > 0 ? { host: url, path: "" } : null;
  }
}

export function PreviewChromeRow({
  url,
  loading,
  canGoBack,
  canGoForward,
  refreshDisabled,
  inputDisabled,
  urlInputRef: inputRef,
  onBack,
  onForward,
  onRefresh,
  onSubmit,
  onOpenInBrowser,
  onCapture,
  captureDisabled,
  recording,
  onPictureInPicture,
  pictureInPicture,
  pictureInPictureDisabled,
  onDeviceSize,
  deviceSizeActive,
  onPickElement,
  pickActive,
  pickDisabled,
  pickDisabledReason,
  onToggleFullScreen,
  fullScreen,
  renderMenu,
  leadingActions,
}: Props) {
  const [draft, setDraft] = useState(url);
  const [inputFocused, setInputFocused] = useState(false);
  const parts = addressParts(url);
  const security = previewAddressSecurity(url);
  const showParts = !inputFocused && parts !== null;

  // Only annotate keeps a button: the address field needs the width, and a recording keeps a
  // stop button while it runs so it cannot be forgotten.
  const overflowActions: ToolbarOverflowAction[] = [];
  if (onOpenInBrowser) {
    overflowActions.push({
      id: "open-external",
      label: "Open in system browser",
      onSelect: onOpenInBrowser,
    });
  }
  if (onDeviceSize) {
    overflowActions.push({
      id: "device-toolbar",
      label: deviceSizeActive ? "Hide device toolbar" : "Show device toolbar",
      onSelect: onDeviceSize,
    });
  }
  if (onToggleFullScreen) {
    overflowActions.push({
      id: "full-screen",
      label: fullScreen ? "Exit full screen" : "Full screen",
      onSelect: onToggleFullScreen,
    });
  }
  if (onCapture && !recording) {
    overflowActions.push(
      {
        id: "capture-screenshot",
        label: "Capture screenshot",
        onSelect: () => onCapture(false),
        disabled: captureDisabled,
      },
      {
        id: "record-screen",
        label: "Record screen",
        onSelect: () => onCapture(true),
        disabled: captureDisabled,
      },
    );
  }
  if (onPictureInPicture) {
    overflowActions.push({
      id: "float-preview",
      label: pictureInPicture ? "Close floating preview" : "Float preview over chat",
      onSelect: onPictureInPicture,
      disabled: pictureInPictureDisabled,
    });
  }

  const submit = (event?: FormEvent | KeyboardEvent) => {
    event?.preventDefault();
    const next = draft.trim();
    if (next.length === 0) return;
    onSubmit(next);
    inputRef.current?.blur();
  };

  return (
    <div className="relative">
      <form onSubmit={submit}>
        <SurfaceBar
          start={
            <div className="flex items-center gap-0.5" role="group" aria-label="Navigation">
              <SurfaceBarButton label="Back" disabled={!canGoBack} onClick={onBack}>
                <ChevronLeft />
              </SurfaceBarButton>
              <SurfaceBarButton label="Forward" disabled={!canGoForward} onClick={onForward}>
                <ChevronRight />
              </SurfaceBarButton>
              <SurfaceBarButton
                label={loading ? "Stop" : "Reload"}
                tooltip={loading ? "Loading…" : "Reload"}
                disabled={refreshDisabled}
                onClick={onRefresh}
              >
                {loading ? <RefreshIcon refreshing /> : <RotateCw />}
              </SurfaceBarButton>
            </div>
          }
          actions={
            <>
              {onPickElement ? (
                <SurfaceBarButton
                  label={pickActive ? "Cancel annotation" : "Annotate preview"}
                  tooltip={
                    pickActive
                      ? "Cancel annotation (Esc)"
                      : "Annotate elements, regions, and drawings"
                  }
                  pressed={Boolean(pickActive)}
                  disabled={pickDisabled}
                  disabledReason={pickDisabledReason}
                  onClick={onPickElement}
                >
                  <SquareMousePointer />
                </SurfaceBarButton>
              ) : null}
              {onCapture && recording ? (
                <SurfaceBarButton label="Stop recording" onClick={() => onCapture(false)}>
                  <span className="size-2 rounded-full bg-destructive motion-safe:animate-status-pulse" />
                </SurfaceBarButton>
              ) : null}
              {renderMenu?.(overflowActions)}
            </>
          }
        >
          {leadingActions}
          <div
            className={cn(
              "relative flex h-7 min-w-0 flex-1 items-center rounded-(--r-ctl) bg-(--field) px-2.5 font-mono text-xs",
              url.length === 0 && "ring-1 ring-(--line-strong) ring-inset",
            )}
          >
            {showParts ? (
              <span
                aria-hidden
                className="pointer-events-none flex min-w-0 flex-1 items-center overflow-hidden"
              >
                {security === "not-secure" ? (
                  <PreviewAddressLabel
                    label={previewAddressSecurityLabel(security)}
                    tone="warning"
                  />
                ) : null}
                {/* The path gives way first, then the host, each ending in an ellipsis. */}
                <span className="max-w-full shrink-0 truncate text-foreground">{parts.host}</span>
                <span className="min-w-0 truncate text-muted-foreground">{parts.path}</span>
              </span>
            ) : null}
            <input
              ref={inputRef}
              value={inputFocused ? draft : url}
              onChange={(event) => setDraft(event.target.value)}
              onFocus={() => {
                setDraft(url);
                setInputFocused(true);
                queueMicrotask(() => inputRef.current?.select());
              }}
              onBlur={() => setInputFocused(false)}
              onKeyDown={(event) => {
                if (event.key === "Enter") submit(event);
                if (event.key === "Escape") {
                  event.preventDefault();
                  setDraft(url);
                  inputRef.current?.blur();
                }
              }}
              placeholder="Search or enter URL"
              aria-label="Search or enter URL"
              data-workspace-focus-default
              spellCheck={false}
              disabled={inputDisabled}
              data-preview-url-input
              className={cn(
                "absolute inset-0 h-full w-full rounded-(--r-ctl) bg-transparent px-2.5 font-mono text-xs text-foreground outline-none placeholder:font-sans placeholder:text-body placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                showParts && "text-transparent caret-transparent selection:bg-transparent",
              )}
            />
          </div>
        </SurfaceBar>
      </form>
      <div
        aria-hidden
        data-loading={loading}
        className="preview-loading-progress pointer-events-none absolute bottom-0 left-0 z-10 h-0.5 w-full origin-left rounded-r-full bg-primary"
        style={{ boxShadow: "0 0 6px 1px var(--color-ring)" }}
      />
    </div>
  );
}
