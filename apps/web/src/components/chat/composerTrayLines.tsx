import type { OrchestrationV2ProviderFailureClass } from "@houston-app/contracts";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@houston-app/shared/usageLimits";
import { CircleAlertIcon, XIcon } from "lucide-react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import type { Translate } from "~/i18n/useT";
import { OpenAI } from "../Icons";
import { ChatGptUsageButton } from "../settings/ChatGptUsageButton";
import { Button } from "../ui/button";
import {
  COMPOSER_TRAY_BLOCK_CLS,
  ComposerTrayRow,
  type TrayLine,
  type TrayTone,
} from "../ui/composer-tray";
import { toastManager } from "../ui/toast";
import { ComposerBanner } from "./ComposerBanner";
import { NoticeText, type ComposerBannerStackItem } from "./ComposerBannerStack";
import { copyAdminRequest, getThreadErrorBannerMessage } from "./ThreadErrorBanner";

const BANNER_TONE: Record<ComposerBannerStackItem["variant"], TrayTone> = {
  default: "neutral",
  info: "neutral",
  success: "neutral",
  warning: "warning",
  error: "danger",
};

/** Notices about sending from this composer, each as one tray line; the machine's come first. */
export function bannerTrayLines(items: ReadonlyArray<ComposerBannerStackItem>): TrayLine[] {
  const ordered = [
    ...items.filter((item) => item.group === "environment"),
    ...items.filter((item) => item.group !== "environment"),
  ];
  return ordered.map((item) => ({
    key: item.id,
    kind: item.id.startsWith("usage-limit-recovery:")
      ? "limit"
      : item.variant === "error"
        ? "error"
        : "banner",
    row: <BannerTrayRow item={item} />,
  }));
}

function BannerTrayRow({ item }: { readonly item: ComposerBannerStackItem }) {
  const title = typeof item.title === "string" ? item.title : null;
  return (
    <div
      data-composer-banner-stack="true"
      data-variant={item.variant}
      role={item.variant === "error" || item.variant === "warning" ? "alert" : undefined}
      data-chat-composer-collapsed-controls="true"
      className={COMPOSER_TRAY_BLOCK_CLS}
    >
      <ComposerTrayRow
        icon={item.icon}
        tone={BANNER_TONE[item.variant]}
        iconInheritsColor={Boolean(item.iconClassName)}
        meta={
          item.description ? (
            <NoticeText
              detailsLabel={title === null ? "Show notice details" : `Show details: ${title}`}
              className="w-0 min-w-0 grow truncate @max-[400px]/composer-surface:sr-only"
            >
              {item.description}
            </NoticeText>
          ) : null
        }
        actions={
          item.actions || item.onDismiss ? (
            <>
              {item.actions}
              {item.onDismiss ? (
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={item.dismissLabel ?? "Dismiss warning"}
                  onClick={item.onDismiss}
                >
                  <XIcon />
                </Button>
              ) : null}
            </>
          ) : null
        }
      >
        <NoticeText
          detailsLabel={title === null ? "Show title details" : `Show full title: ${title}`}
          className="min-w-0 truncate"
        >
          {item.title}
        </NoticeText>
      </ComposerTrayRow>
      {item.children ? <ComposerBanner.Children>{item.children}</ComposerBanner.Children> : null}
    </div>
  );
}

export interface ThreadErrorLineProps {
  readonly error: string;
  readonly errorClass: OrchestrationV2ProviderFailureClass | null;
  readonly errorCode: string | null;
  readonly onRetry: (() => void) | undefined;
  readonly onDismiss: () => void;
}

/** The thread's failure as a tray line, with the same recovery actions its card offers. */
export function threadErrorTrayLine(props: ThreadErrorLineProps, t: Translate): TrayLine {
  return { key: "thread-error", kind: "error", row: <ThreadErrorRow {...props} t={t} /> };
}

function ThreadErrorRow({
  error,
  errorClass,
  errorCode,
  onRetry,
  onDismiss,
  t,
}: ThreadErrorLineProps & { readonly t: Translate }) {
  const workspaceLimit = errorCode === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE;
  const chatGptLimit = workspaceLimit || errorCode === CHATGPT_USAGE_LIMIT_CODE;
  const tone = errorClass === "usage_limit" || chatGptLimit ? "warning" : "danger";
  const copyError = () => {
    void writeTextToClipboard(error, "error message").then(
      () => toastManager.add({ type: "success", title: t("Error copied") }),
      () => toastManager.add({ type: "error", title: t("Could not copy the error") }),
    );
  };
  return (
    <div
      role="alert"
      data-composer-failure-card=""
      data-variant={tone}
      className={COMPOSER_TRAY_BLOCK_CLS}
    >
      <ComposerTrayRow
        tone={tone}
        icon={chatGptLimit ? <OpenAI /> : <CircleAlertIcon />}
        actions={
          <>
            {workspaceLimit ? (
              <Button size="xs" variant="ghost" onClick={copyAdminRequest}>
                {t("Copy request for admin")}
              </Button>
            ) : chatGptLimit ? (
              <ChatGptUsageButton size="xs" variant="ghost" />
            ) : (
              <>
                {onRetry ? (
                  <Button variant="ghost" size="xs" onClick={onRetry}>
                    {t("Retry")}
                  </Button>
                ) : null}
                <Button variant="ghost" size="xs" onClick={copyError}>
                  {t("Copy")}
                </Button>
              </>
            )}
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={t("Dismiss error")}
              onClick={onDismiss}
            >
              <XIcon />
            </Button>
          </>
        }
      >
        <NoticeText detailsLabel={t("Show error details")} className="min-w-0 truncate">
          {chatGptLimit
            ? workspaceLimit
              ? t("ChatGPT usage limit reached for your workspace")
              : t("ChatGPT usage limit reached")
            : getThreadErrorBannerMessage(error)}
        </NoticeText>
      </ComposerTrayRow>
    </div>
  );
}
