import type { HoustonBotRevision } from "@houston-app/contracts/houston/bots";

import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { SettingsSection } from "../settingsLayout";
import { diffInstructionLines, type InstructionDiffLine } from "../botsSettings.logic";
import { Field, formatTime } from "./shared";

export function BotInstructions({
  revisions,
  currentN,
  fromN,
  toN,
  hasMore,
  loadingOlder,
  onFromN,
  onToN,
  onRestore,
  onLoadOlder,
}: {
  readonly revisions: ReadonlyArray<HoustonBotRevision>;
  readonly currentN: number;
  readonly fromN: number | null;
  readonly toN: number | null;
  readonly hasMore: boolean;
  readonly loadingOlder: boolean;
  readonly onFromN: (n: number) => void;
  readonly onToN: (n: number) => void;
  readonly onRestore: (n: number) => void;
  readonly onLoadOlder: () => void;
}) {
  const fromRevision = revisions.find((revision) => revision.n === fromN) ?? null;
  const toRevision = revisions.find((revision) => revision.n === toN) ?? null;
  const diff: ReadonlyArray<InstructionDiffLine> =
    fromRevision === null || toRevision === null
      ? []
      : diffInstructionLines(fromRevision.text, toRevision.text);

  return (
    <SettingsSection title="Instructions history">
      {revisions.length === 0 ? (
        <p className="text-sm text-muted-foreground">No revisions yet.</p>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Compare">
              <Select
                value={String(fromN ?? "")}
                onValueChange={(value) => {
                  if (typeof value === "string") onFromN(Number(value));
                }}
              >
                <SelectTrigger size="sm" aria-label="Compare from revision">
                  <SelectValue placeholder="Choose a revision" />
                </SelectTrigger>
                <SelectPopup>
                  {revisions.map((revision) => (
                    <SelectItem key={revision.n} value={String(revision.n)}>
                      Revision {revision.n}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </Field>
            <Field label="With">
              <Select
                value={String(toN ?? "")}
                onValueChange={(value) => {
                  if (typeof value === "string") onToN(Number(value));
                }}
              >
                <SelectTrigger size="sm" aria-label="Compare with revision">
                  <SelectValue placeholder="Choose a revision" />
                </SelectTrigger>
                <SelectPopup>
                  {revisions.map((revision) => (
                    <SelectItem key={revision.n} value={String(revision.n)}>
                      Revision {revision.n}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </Field>
          </div>
          <ul className="space-y-1">
            {revisions.map((revision) => (
              <li key={revision.n} className="flex items-center justify-between gap-2 text-xs">
                <span>
                  Revision {revision.n} · {formatTime(revision.acceptedAt)} ·{" "}
                  {revision.acceptedByLabel}
                  {revision.restoredFrom === null
                    ? ""
                    : ` · restored from ${revision.restoredFrom}`}
                </span>
                {revision.n === currentN ? (
                  <span className="text-muted-foreground">Current</span>
                ) : (
                  <Button
                    type="button"
                    size="micro"
                    variant="ghost"
                    onClick={() => onRestore(revision.n)}
                  >
                    Restore
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {hasMore || loadingOlder ? (
            <Button
              type="button"
              size="micro"
              variant="ghost"
              disabled={loadingOlder}
              onClick={onLoadOlder}
            >
              {loadingOlder ? "Loading older revisions…" : "Load older revisions"}
            </Button>
          ) : null}
          <div
            aria-label="Instructions difference"
            className="max-h-64 overflow-auto rounded-md border border-border p-2 font-mono text-xs"
          >
            {diff.map((line) => (
              <div
                key={`${line.kind}:${line.text}`}
                className={
                  line.kind === "added"
                    ? "bg-status-ready/10 text-success-foreground"
                    : line.kind === "removed"
                      ? "bg-status-failed/10 text-status-failed-ink"
                      : "text-muted-foreground"
                }
              >
                {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
                {line.text || " "}
              </div>
            ))}
          </div>
        </div>
      )}
    </SettingsSection>
  );
}
