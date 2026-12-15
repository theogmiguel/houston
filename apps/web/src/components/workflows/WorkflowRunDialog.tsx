import type { EnvironmentId } from "@houston-app/contracts";

import { Dialog, DialogPopup } from "../ui/dialog";
import { WorkflowRunPane } from "./WorkflowRunPane";

/** A run that no thread started, opened over whatever is on screen: a trigger's run has no parent to open in. */
export function WorkflowRunDialog({
  environmentId,
  runId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string | null;
  readonly onClose: () => void;
}) {
  return (
    <Dialog open={runId !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-2xl">
        {runId === null ? null : (
          <div className="flex max-h-[80vh] min-h-64 min-w-0 flex-col">
            <WorkflowRunPane environmentId={environmentId} runId={runId} bottomInset={0} />
          </div>
        )}
      </DialogPopup>
    </Dialog>
  );
}
