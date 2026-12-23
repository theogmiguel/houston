import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { PullRequestTabButton } from "../ui/pull-request-page-buttons";
import { PR_TAB_COUNT_CLS } from "../ui/pull-request-page-recipes";

export interface PullRequestPageTab<Value extends string> {
  readonly value: Value;
  readonly label: string;
  /** A count or a state glyph after the label. */
  readonly end?: ReactNode;
}

export function PullRequestPageTabs<Value extends string>({
  tabs,
  value,
  onValueChange,
  onTabIntent,
}: {
  tabs: ReadonlyArray<PullRequestPageTab<Value>>;
  value: Value;
  onValueChange?: (value: Value) => void;
  onTabIntent?: (value: Value) => void;
}) {
  return (
    <nav
      aria-label="Pull request tabs"
      className="-ms-2 flex min-w-0 flex-wrap items-center gap-0.5"
    >
      {tabs.map((tab) => (
        <PullRequestTabButton
          key={tab.value}
          aria-current={tab.value === value ? "page" : undefined}
          onClick={() => onValueChange?.(tab.value)}
          onPointerEnter={onTabIntent ? () => onTabIntent(tab.value) : undefined}
          onFocus={onTabIntent ? () => onTabIntent(tab.value) : undefined}
        >
          {tab.label}
          {tab.end === undefined ? null : (
            <span className={cn("flex [&>svg]:size-3.5", PR_TAB_COUNT_CLS)}>{tab.end}</span>
          )}
        </PullRequestTabButton>
      ))}
    </nav>
  );
}
