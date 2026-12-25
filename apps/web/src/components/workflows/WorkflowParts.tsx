import { useState } from "react";
import { MessageSquareIcon } from "lucide-react";
import type { WorkflowQuestionView } from "@houston-app/client-runtime/workflow-thread";
import type { WorkflowRunUsage } from "@houston-app/contracts";

import { Button } from "../ui/button";
import { Progress } from "../ui/progress";
import { Text } from "../ui/text";
import { Textarea } from "../ui/textarea";
import { WORKFLOW_LINK } from "../ui/workflow-recipes";
import { ThreadStatusKindInkGlyph, type ThreadStatusKind } from "../ui/thread-state-glyph";
import { formatTokens } from "./workflowPresentation";

export function WorkflowStatusGlyph({ kind }: { readonly kind: ThreadStatusKind }) {
  return <ThreadStatusKindInkGlyph kind={kind} />;
}

/** Token use against the budget the workflow declared; absent when the run declared none. */
export function WorkflowUsageMeter({ usage }: { readonly usage: WorkflowRunUsage | undefined }) {
  if (usage === undefined || usage.budget === null) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-baseline justify-between gap-2">
        <Text variant="caption" tone="muted">
          Tokens
        </Text>
        <Text variant="caption" tone="secondary" tabular>
          {formatTokens(usage.tokens)} of {formatTokens(usage.budget)}
        </Text>
      </div>
      <Progress
        value={usage.tokens}
        max={usage.budget}
        label={`${formatTokens(usage.tokens)} of ${formatTokens(usage.budget)} tokens used`}
      />
    </div>
  );
}

/**
 * A run's question: its title, one button per choice. A choice that requires a reason opens a
 * field first and stays disabled until the reason is typed.
 */
export function WorkflowQuestionForm({
  view,
  busy,
  showTitle = true,
  onTalkItThrough,
  onAnswer,
}: {
  readonly view: WorkflowQuestionView;
  /** Off where the title is already on screen, such as the row the form opens under. */
  readonly showTitle?: boolean;
  readonly busy: boolean;
  readonly onTalkItThrough?: (() => void) | undefined;
  readonly onAnswer: (choice: string, reason: string | null) => void;
}) {
  const [reasonFor, setReasonFor] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const pending = view.choices.find((choice) => choice.id === reasonFor) ?? null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {showTitle ? (
        <Text variant="body" weight="medium" breakWords>
          {view.title}
        </Text>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {view.choices.map((choice) => (
          <Button
            key={choice.id}
            size="xs"
            disabled={busy}
            variant={choice.requireReason || choice.id === reasonFor ? "outline" : "primary"}
            aria-pressed={reasonFor === choice.id ? true : undefined}
            title={choice.description ?? undefined}
            onClick={() => {
              if (choice.requireReason) {
                setReasonFor(choice.id);
                return;
              }
              onAnswer(choice.id, null);
            }}
          >
            {choice.id}
          </Button>
        ))}
        {onTalkItThrough === undefined ? null : (
          <Button size="xs" variant="ghost" onClick={onTalkItThrough}>
            <MessageSquareIcon aria-hidden />
            Talk it through
          </Button>
        )}
      </div>
      {view.links.length === 0 ? null : (
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {view.links.map((link) => (
            <a
              key={link.url}
              href={link.url}
              target="_blank"
              rel="noreferrer noopener"
              className={WORKFLOW_LINK}
            >
              {link.label}
            </a>
          ))}
        </div>
      )}
      {pending === null ? null : (
        <div className="flex flex-col gap-1.5">
          <Textarea
            autoFocus
            rows={2}
            value={reason}
            aria-label={`Why: ${pending.id}`}
            placeholder="A reason is required to choose this"
            onChange={(event) => setReason(event.currentTarget.value)}
          />
          <div className="flex items-center justify-end gap-1.5">
            <Button size="xs" variant="ghost" onClick={() => setReasonFor(null)}>
              Cancel
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busy || reason.trim().length === 0}
              onClick={() => onAnswer(pending.id, reason.trim())}
            >
              {pending.id}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
