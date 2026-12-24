import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";
import { InlineButton } from "./button";
import {
  PR_ACTIVITY_BUTTON_CLS,
  PR_ACTIVITY_LINE_CLS,
  PR_ACTIVITY_STRONG_CLS,
  PR_BODY_CLS,
  PR_META_LINK_CLS,
  PR_TAB_CLS,
} from "./pull-request-page-recipes";

type ButtonProps = Omit<ComponentProps<typeof InlineButton>, "className" | "tone">;

export function PullRequestTabButton(props: ButtonProps) {
  return (
    <InlineButton
      {...props}
      className={cn("flex h-7 items-center gap-1.5 px-2 max-phone:h-11", PR_TAB_CLS)}
    />
  );
}

export const PR_ACTIVITY_ROW_LAYOUT = "flex min-h-7 w-full min-w-0 items-center gap-2.5";

export function PullRequestActivityRowButton(props: ButtonProps) {
  return (
    <InlineButton
      {...props}
      className={cn(PR_ACTIVITY_ROW_LAYOUT, PR_ACTIVITY_LINE_CLS, PR_ACTIVITY_BUTTON_CLS)}
    />
  );
}

export function PullRequestCheckRowButton(props: ButtonProps) {
  return (
    <InlineButton
      {...props}
      className={cn(
        "flex min-h-7 w-full min-w-0 items-center gap-2 [&>svg]:size-4",
        PR_BODY_CLS,
        props.disabled ? undefined : PR_ACTIVITY_BUTTON_CLS,
      )}
    />
  );
}

export function PullRequestAuthorButton(props: ButtonProps) {
  return <InlineButton {...props} className={cn(PR_ACTIVITY_STRONG_CLS, PR_ACTIVITY_BUTTON_CLS)} />;
}

export function PullRequestMetaLink({
  truncate = false,
  ...props
}: ButtonProps & { truncate?: boolean }) {
  return (
    <InlineButton
      {...props}
      className={cn(
        truncate ? "min-w-0 truncate" : "inline-flex shrink-0 items-center",
        PR_META_LINK_CLS,
      )}
    />
  );
}
