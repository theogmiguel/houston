import type {
  EnvironmentId,
  OrchestrationV2TurnItem,
  TimestampFormat,
} from "@houston-app/contracts";
import { CheckIcon, CircleAlertIcon } from "lucide-react";

import { useT } from "~/i18n/useT";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Glyph } from "../ui/glyph";
import { Input } from "../ui/input";
import { MOTION_DISCLOSURE_REVEAL } from "../ui/motion-recipes";
import { Spinner } from "../ui/spinner";
import { Swap } from "../ui/swap";
import { Text } from "../ui/text";
import { mcpSignInCoversNotice } from "./mcpSignInNoticeLogic";
import { useMcpServerSignIn } from "./useMcpServerSignIn";
import { TimelineRowTimestamp } from "./TimelineRowParts";
import { WorkLogRow } from "./WorkLog";

/**
 * A sign-in notice for a server Houston itself signs in to and proxies, so one sign-in from
 * here serves every agent in the thread instead of each provider running its own flow.
 */
export function McpServerSignInNotice({
  item,
  server,
  owner,
  environmentId,
  createdAt,
  timestampFormat,
  signedInAt,
  onSignedIn,
}: {
  readonly item: Extract<OrchestrationV2TurnItem, { type: "system_notice" }>;
  readonly server: string;
  readonly owner: string;
  readonly environmentId: EnvironmentId;
  readonly createdAt: string;
  readonly timestampFormat: TimestampFormat;
  readonly signedInAt: string | undefined;
  readonly onSignedIn: (server: string, signedInAt: string) => void;
}) {
  const t = useT();
  const flow = useMcpServerSignIn({
    environmentId,
    owner,
    server,
    onSignedIn: (at) => onSignedIn(server, at),
  });
  const signedIn = mcpSignInCoversNotice(signedInAt, createdAt);
  const rejected = flow.error?.kind === "callback-rejected";
  const fieldError = rejected
    ? t("Expected the http://127.0.0.1 address the sign-in ended on.")
    : null;
  const noticeError = flow.error !== null && !rejected ? flow.error.message : null;
  const showSignIn = !signedIn && flow.phase === "idle";
  const showForm = !signedIn && flow.needsPaste && flow.phase !== "idle";
  const waiting = !signedIn && !flow.needsPaste && flow.phase === "awaiting";
  const continueDisabled = flow.phase === "completing" || flow.callbackUrl.trim().length === 0;

  return (
    <WorkLogRow
      data-v2-item-type="system_notice"
      icon={
        signedIn ? (
          <Glyph icon={CheckIcon} tone="success" />
        ) : (
          <Glyph icon={CircleAlertIcon} tone="warning" />
        )
      }
      trailing={
        <>
          <TimelineRowTimestamp createdAt={createdAt} timestampFormat={timestampFormat} />
          {showSignIn ? (
            <Button
              type="button"
              size="xs"
              disabled={flow.starting}
              onClick={() => void flow.begin()}
            >
              {flow.starting ? <Spinner size="xs" /> : null}
              {t("Sign in")}
            </Button>
          ) : null}
        </>
      }
      wrapLabel
      label={
        <div className="flex min-w-0 flex-col gap-1">
          <Swap
            swapKey={signedIn ? "signed-in" : "needs-sign-in"}
            className="inline-block max-w-full"
          >
            <Text as="p" variant="body" tone={signedIn ? "success" : "secondary"}>
              {signedIn ? (
                <>
                  <Text as="span" mono tone="inherit">
                    {server}
                  </Text>{" "}
                  {t("signed in")}
                </>
              ) : (
                item.message
              )}
            </Text>
          </Swap>
          {noticeError !== null ? (
            <Text as="p" role="alert" variant="callout" tone="danger">
              {noticeError}
            </Text>
          ) : null}
        </div>
      }
    >
      {waiting ? (
        <Text as="p" className="ms-7 mt-1" variant="callout" tone="secondary">
          {t("Finish signing in on the page that opened, then come back.")}
        </Text>
      ) : null}
      {showForm ? (
        <form
          className={cn("ms-7 mt-1 flex max-w-xl min-w-0 flex-col gap-1", MOTION_DISCLOSURE_REVEAL)}
          onSubmit={flow.submit}
          autoComplete="off"
        >
          <Text as="p" variant="callout" tone="secondary">
            {t("Paste the address of the page that opened at 127.0.0.1.")}
          </Text>
          <div className="flex min-w-0 items-start gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <Input
                aria-label={t("Address the sign-in ended on")}
                aria-invalid={rejected || undefined}
                aria-describedby={
                  fieldError !== null ? `${item.id}-mcp-oauth-sign-in-error` : undefined
                }
                type="text"
                font="mono"
                value={flow.callbackUrl}
                onChange={(event) => flow.setCallbackUrl(event.target.value)}
                readOnly={flow.phase === "completing"}
                placeholder={t("Paste address")}
                autoComplete="off"
                spellCheck={false}
              />
              {fieldError !== null ? (
                <Text
                  as="p"
                  id={`${item.id}-mcp-oauth-sign-in-error`}
                  role="alert"
                  variant="callout"
                  tone="danger"
                >
                  {fieldError}
                </Text>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button type="submit" size="xs" variant="primary" disabled={continueDisabled}>
                {flow.phase === "completing" ? <Spinner size="xs" /> : null}
                {flow.phase === "completing" ? t("Signing in") : t("Continue")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={flow.phase === "completing"}
                onClick={() => void flow.begin()}
              >
                {t("Open again")}
              </Button>
            </div>
          </div>
        </form>
      ) : null}
    </WorkLogRow>
  );
}
