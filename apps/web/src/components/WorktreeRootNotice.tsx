import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@houston-app/client-runtime/state/project-grouping";
import type { EnvironmentId, ProjectId, ProjectWorktreeRootNotice } from "@houston-app/contracts";
import { Link } from "@tanstack/react-router";
import { TriangleAlertIcon } from "lucide-react";
import type { ComposerBannerStackItem } from "./chat/ComposerBannerStack";
import { Alert, AlertDescription } from "./ui/alert";
import { Button, InlineButton } from "./ui/button";
import { useClientSettings } from "~/hooks/useSettings";
import { useProjects } from "~/state/entities";

function useOwningProjectKey(
  environmentId: EnvironmentId,
  notice: ProjectWorktreeRootNotice,
): string | null {
  const projects = useProjects();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  if (notice.owningProjectId === null) return null;
  const owner = projects.find(
    (project) => project.environmentId === environmentId && project.id === notice.owningProjectId,
  );
  return owner === undefined ? null : deriveLogicalProjectKeyFromSettings(owner, groupingSettings);
}

export function WorktreeRootOwnerLink({
  notice,
  environmentId,
  variant = "link",
}: {
  readonly notice: ProjectWorktreeRootNotice;
  readonly environmentId: EnvironmentId;
  readonly variant?: "link" | "button";
}) {
  const ownerKey = useOwningProjectKey(environmentId, notice);
  if (ownerKey === null || notice.owningProjectTitle === null) return null;
  const label = `Open ${notice.owningProjectTitle}`;
  if (variant === "button") {
    return (
      <Button
        size="xs"
        variant="outline"
        render={
          <Link
            to="/projects/$projectKey"
            params={{ projectKey: ownerKey }}
            data-worktree-root-owner-link=""
          />
        }
      >
        {label}
      </Button>
    );
  }
  return (
    <InlineButton
      render={
        <Link
          to="/projects/$projectKey"
          params={{ projectKey: ownerKey }}
          data-worktree-root-owner-link=""
        />
      }
    >
      {label}
    </InlineButton>
  );
}

export function WorktreeRootNotice({
  notice,
  environmentId,
  compact = false,
}: {
  readonly notice: ProjectWorktreeRootNotice;
  readonly environmentId: EnvironmentId;
  readonly compact?: boolean;
}) {
  return (
    <Alert variant={compact ? "sidebar" : "warning"} role="note" data-worktree-root-notice="">
      <TriangleAlertIcon aria-hidden />
      <AlertDescription>
        <span>{notice.message}</span>
        <WorktreeRootOwnerLink notice={notice} environmentId={environmentId} />
      </AlertDescription>
    </Alert>
  );
}

/** The composer's banner for a project whose root sits in Houston's worktrees area. */
export function worktreeRootNoticeBannerItem(input: {
  readonly notice: ProjectWorktreeRootNotice;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}): ComposerBannerStackItem {
  return {
    id: `worktree-root:${input.projectId}`,
    variant: "warning",
    group: "attention",
    icon: <TriangleAlertIcon />,
    title: input.notice.message,
    actions:
      input.notice.owningProjectId === null ? undefined : (
        <WorktreeRootOwnerLink
          notice={input.notice}
          environmentId={input.environmentId}
          variant="button"
        />
      ),
  };
}
