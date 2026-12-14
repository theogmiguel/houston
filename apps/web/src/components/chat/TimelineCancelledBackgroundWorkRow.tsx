import { cancelledBackgroundWorkPhrase, type MessagesTimelineRow } from "./MessagesTimeline.logic";

const MAX_SHOWN_ENTRIES = 10;

/**
 * What a run's release stopped, shown on that run whether or not the work was awaited: the
 * cause in the server note's wording, then each entry's kind and label, ten at a time.
 */
export function TimelineCancelledBackgroundWorkRow({
  row,
}: {
  row: Extract<MessagesTimelineRow, { kind: "background-work-cancelled" }>;
}) {
  const work = row.work;
  if (work.length === 0) return null;
  const shown = work.slice(0, MAX_SHOWN_ENTRIES);
  const omitted = work.length - shown.length;
  return (
    <section
      data-cancelled-background-work=""
      aria-label="Cancelled background work"
      className="flex min-w-0 flex-col gap-1 py-1.5 text-callout text-(--t2)"
    >
      <p className="min-w-0">
        <span className="font-medium text-(--t1)">{cancelledBackgroundWorkPhrase(work)}</span>
        {", and this background work was cancelled before it finished:"}
      </p>
      <ul className="flex min-w-0 flex-col gap-0.5">
        {shown.map((entry, index) => (
          <li
            key={entry.id ?? `${entry.kind}:${entry.label}:${index}`}
            className="min-w-0 truncate"
          >
            <span className="text-(--houston)">{entry.kind}</span>
            {`: ${entry.label}`}
          </li>
        ))}
        {omitted > 0 ? <li className="text-(--houston)">{`and ${omitted} more`}</li> : null}
      </ul>
    </section>
  );
}
