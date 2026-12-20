import { CircleAlertIcon } from "lucide-react";
import { createElement, Suspense, use, useState, type ComponentType } from "react";

import { RenderErrorBoundary } from "../components/RenderErrorBoundary";
import { Button } from "../components/ui/button";
import { PanelEmptyState } from "../components/ui/empty-state";
import { Spinner } from "../components/ui/spinner";
import { useT } from "../i18n/useT";
import { validateIssuesSearch } from "../components/issue/issuesSearch";
import { validatePullRequestsSearch } from "../components/pullRequest/pullRequestsSearch";
import { validateTasksSearch } from "../components/tasks/tasksSearch";
import type { LayoutPageContent } from "./layoutModel";
import { LayoutPageLocationContext, parseLayoutPageLocation } from "./pageNavigation";

const PAGE_LOADERS: Record<LayoutPageContent["kind"], () => Promise<ComponentType>> = {
  "pull-requests": () =>
    import("../components/pullRequest/PullRequestsPage").then((module) => module.PullRequestsPage),
  issues: () => import("../components/issue/IssuesPage").then((module) => module.IssuesPage),
  tasks: () => import("../components/tasks/TasksPage").then((module) => module.TasksPage),
};

const pageLoads = new Map<string, Promise<ComponentType>>();

/**
 * The page's module for one load attempt. A rejected load stays rejected for that attempt, so a
 * retry starts a new one instead of rendering the failure again.
 */
function loadPage(kind: LayoutPageContent["kind"], attempt: number): Promise<ComponentType> {
  const key = `${kind}:${attempt}`;
  let load = pageLoads.get(key);
  if (load === undefined) {
    load = PAGE_LOADERS[kind]();
    pageLoads.set(key, load);
  }
  return load;
}

function PageContent({
  kind,
  attempt,
}: {
  readonly kind: LayoutPageContent["kind"];
  readonly attempt: number;
}) {
  return createElement(use(loadPage(kind, attempt)));
}

function PageFailure({ onRetry }: { readonly onRetry: () => void }) {
  const t = useT();
  return (
    <PanelEmptyState
      tone="error"
      icon={<CircleAlertIcon />}
      title={t("Couldn't load this page")}
      action={
        <Button size="xs" variant="outline" onClick={onRetry}>
          {t("Retry")}
        </Button>
      }
    />
  );
}

/** A page opened as a tab, rendered in the pane against the tab's own URL. */
export function LayoutPageTab({ content }: { readonly content: LayoutPageContent }) {
  const [attempt, setAttempt] = useState(0);
  const parsed = parseLayoutPageLocation(content);
  // The route validates its own search, so the tab sees the same shape the routed page does.
  const location =
    content.kind === "pull-requests"
      ? {
          ...parsed,
          search: validatePullRequestsSearch(parsed.search),
        }
      : content.kind === "issues"
        ? { ...parsed, search: validateIssuesSearch(parsed.search) }
        : content.kind === "tasks"
          ? { ...parsed, search: validateTasksSearch(parsed.search) }
          : parsed;
  return (
    <LayoutPageLocationContext value={location}>
      <div
        data-layout-page-tab={content.kind}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        <RenderErrorBoundary
          resetKeys={[content.kind, attempt]}
          fallback={<PageFailure onRetry={() => setAttempt((count) => count + 1)} />}
        >
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center">
                <Spinner size="md" tone="muted" />
              </div>
            }
          >
            <PageContent kind={content.kind} attempt={attempt} />
          </Suspense>
        </RenderErrorBoundary>
      </div>
    </LayoutPageLocationContext>
  );
}
