import {
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  type RuntimeRequestId,
} from "@houston-app/contracts";
import { memo } from "react";
import { EllipsisIcon, TriangleAlertIcon } from "lucide-react";
import { Button, InlineButton } from "../ui/button";
import { ComposerActionPill } from "../ui/composer-action-pill";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { composerFloatingLayerProps } from "./composerEventScope";
import { useT } from "~/i18n/useT";

interface ComposerPendingApprovalActionsProps {
  presentation?: "composer" | "inline";
  requestId: RuntimeRequestId;
  isResponding: boolean;
  canRespond: boolean;
  disabled?: boolean;
  /** Full-height, equal-width decisions for a touch screen. */
  phone?: boolean;
  options?: ReadonlyArray<ProviderApprovalOption> | undefined;
  onRespondToApproval: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
}

const DEFAULT_APPROVAL_OPTIONS = [
  { decision: "cancel", label: "Cancel" },
  { decision: "decline", label: "Decline" },
  { decision: "acceptForSession", label: "Allow this session" },
  { decision: "accept", label: "Approve" },
] satisfies ReadonlyArray<ProviderApprovalOption>;

// A standing grant is never cut short: one too long for a row pill reads in full in the menu.
const ROW_GRANT_LABEL_MAX_CHARS = 24;

export const ComposerPendingApprovalActions = memo(function ComposerPendingApprovalActions({
  presentation = "composer",
  requestId,
  isResponding,
  canRespond,
  disabled = false,
  phone = false,
  options = DEFAULT_APPROVAL_OPTIONS,
  onRespondToApproval,
}: ComposerPendingApprovalActionsProps) {
  const t = useT();
  // The named decisions sit in the row, in the offered order; the rest wait in the menu.
  const isPrimary = (option: ProviderApprovalOption) =>
    option.decision === "decline" ||
    option.decision === "accept" ||
    (presentation === "composer" &&
      !phone &&
      option.decision === "acceptForSession" &&
      t(option.label).length <= ROW_GRANT_LABEL_MAX_CHARS);
  const primaryOptions = options.filter(isPrimary);
  const moreOptions = options.filter((option) => !isPrimary(option));

  return (
    <>
      {primaryOptions.map((option) => {
        const buttonProps = {
          disabled: disabled || isResponding || !canRespond,
          "aria-description": option.warning,
          onClick: () => {
            if (!disabled && !isResponding && canRespond) {
              void onRespondToApproval(requestId, option.decision);
            }
          },
        };
        const content = (
          <>
            {option.warning ? <TriangleAlertIcon className="size-3 shrink-0" /> : null}
            <span
              className={
                presentation === "inline"
                  ? "whitespace-normal"
                  : option.decision === "acceptForSession" && !phone
                    ? "whitespace-nowrap"
                    : phone
                      ? "truncate"
                      : "max-w-40 truncate"
              }
            >
              {t(option.label)}
            </span>
          </>
        );
        const button =
          presentation === "inline" ? (
            <InlineButton
              key={option.decision}
              {...buttonProps}
              tone={option.decision === "accept" ? "default" : "muted"}
            >
              {content}
            </InlineButton>
          ) : (
            <ComposerActionPill
              key={option.decision}
              {...buttonProps}
              tone={option.decision === "accept" ? "primary" : "quiet"}
              {...(phone ? { className: "min-w-0 flex-1 text-sm" } : {})}
            >
              {content}
            </ComposerActionPill>
          );
        return option.warning ? (
          <Tooltip key={option.decision}>
            <TooltipTrigger render={button} />
            <TooltipPopup side="top">{t(option.warning)}</TooltipPopup>
          </Tooltip>
        ) : (
          button
        );
      })}
      {moreOptions.length > 0 ? (
        <Menu>
          <MenuTrigger
            disabled={disabled || isResponding || !canRespond}
            render={
              presentation === "inline" ? (
                <InlineButton tone="muted" aria-label={t("More approval options")} />
              ) : (
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={t("More approval options")}
                  {...(phone ? { className: "size-11 shrink-0" } : {})}
                />
              )
            }
          >
            {presentation === "inline" ? t("More") : <EllipsisIcon />}
          </MenuTrigger>
          <MenuPopup {...composerFloatingLayerProps} side="top" align="end" width="content">
            {moreOptions.map((option) => {
              const item = (
                <MenuItem
                  key={option.decision}
                  disabled={disabled || isResponding || !canRespond}
                  aria-description={option.warning}
                  onClick={() => {
                    if (!disabled && !isResponding && canRespond)
                      void onRespondToApproval(requestId, option.decision);
                  }}
                >
                  {option.warning ? <TriangleAlertIcon className="size-3 text-warning" /> : null}
                  <span className="min-w-0 whitespace-normal wrap-break-word">{option.label}</span>
                </MenuItem>
              );
              return option.warning ? (
                <Tooltip key={option.decision}>
                  <TooltipTrigger render={item} />
                  <TooltipPopup side="top">{t(option.warning)}</TooltipPopup>
                </Tooltip>
              ) : (
                item
              );
            })}
          </MenuPopup>
        </Menu>
      ) : null}
    </>
  );
});
