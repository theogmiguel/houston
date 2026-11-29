import type { EnvironmentId } from "@houston-app/contracts";
import type { HoustonBotRunSummary } from "@houston-app/contracts/houston/bots";
import { Link } from "@tanstack/react-router";

import { formatTime } from "./shared";

const RUN_STATE_LABELS: Readonly<Record<string, string>> = {
  running: "Running",
  waiting: "Waiting for you",
  finished: "Finished",
  quiet: "Quiet",
  failed: "Failed",
  stopped: "Stopped",
  skipped: "Skipped",
  missed: "Missed",
  other: "Other",
};

export function BotRuns({
  environmentId,
  runs,
  loading,
}: {
  readonly environmentId: EnvironmentId;
  readonly runs: ReadonlyArray<HoustonBotRunSummary>;
  readonly loading: boolean;
}) {
  if (loading) return <p className="text-sm text-muted-foreground">Loading runs…</p>;
  if (runs.length === 0) return <p className="text-sm text-muted-foreground">No runs yet.</p>;
  return (
    <ul className="divide-y divide-border">
      {runs.slice(0, 10).map((run) => (
        <li key={run.id} className="flex items-start justify-between gap-3 py-2 text-sm">
          <div className="min-w-0">
            <span className="font-medium">{RUN_STATE_LABELS[run.state] ?? run.state}</span>
            {run.reason === null ? null : (
              <span className="text-muted-foreground"> · {run.reason}</span>
            )}
            <span className="block text-xs text-muted-foreground">
              Started {formatTime(run.startedAt)} · revision {run.revisionN}
              {run.endedAt === null ? "" : ` · ended ${formatTime(run.endedAt)}`}
            </span>
          </div>
          {run.threadId === null ? null : (
            <Link
              to="/$environmentId/$threadId"
              params={{ environmentId, threadId: run.threadId }}
              className="shrink-0 text-xs underline underline-offset-2"
            >
              Open thread
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}
