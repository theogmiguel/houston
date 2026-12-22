import { formatDuration } from "@houston-app/shared/usageLimits";
import { useState } from "react";

import { useT, type Translate } from "../../i18n/useT";
import { observeResize } from "../../lib/observeResize";
import { formatMoment, rowName, type LimitRow, type LimitRowAccount } from "./usageLimitRows";
import { PROVIDER_PRESENTATION } from "./usageProviders";

const HEIGHT = 268;
const TOP = 28;
const BOTTOM = 26;
const LEFT = 40;
const RIGHT = 12;
/** Axis labels closer than this overlap at the axis type size. */
const LABEL_GAP = 92;
/** An outage band narrower than this cannot hold its own label. */
const LABELLED_BAND = 130;

/** Why a window has no projected line, or null when it has one. */
function noProjectionSentence(entry: LimitRowAccount, t: Translate): string | null {
  switch (entry.projection.status) {
    case "unknown":
      return t("This provider reports no reset time or window length, so no pace can be drawn.");
    case "fresh":
      return t("This window has only just started. There is too little use to project.");
    case "stale":
      return t("This limit was not read recently. Refresh to see where it stands.");
    default:
      return null;
  }
}

export function PaceChart({
  row,
  entry,
  now,
  hour12,
}: {
  readonly row: LimitRow;
  readonly entry: LimitRowAccount;
  readonly now: number;
  readonly hour12: boolean;
}) {
  const t = useT();
  const [width, setWidth] = useState(720);
  const [hover, setHover] = useState<number | null>(null);
  const { projection } = entry;
  const { startsAt, resetsAt, runsOutAt, usedPercent, usedAtReset, status } = projection;
  const sentence = noProjectionSentence(entry, t);

  if (startsAt === null || resetsAt === null) {
    return (
      <p className="py-6 text-sm text-muted-foreground">
        {t("{percent}% left.", { percent: Math.round(100 - usedPercent) })}{" "}
        {status === "limit" ? t("No reset time was reported.") : sentence}
      </p>
    );
  }

  const color =
    row.provider === undefined
      ? "var(--secondary-foreground)"
      : PROVIDER_PRESENTATION[row.provider].color;
  const span = resetsAt - startsAt;
  const plotWidth = Math.max(1, width - LEFT - RIGHT);
  const x = (time: number) => LEFT + ((time - startsAt) / span) * plotWidth;
  // Drawn as what is left, so the line falls and the limit is the floor.
  const y = (used: number) => TOP + (used / 100) * (HEIGHT - TOP - BOTTOM);
  const out = status === "runsOut" ? runsOutAt : status === "limit" ? now : null;
  const endTime = out ?? resetsAt;
  const projected = sentence === null && status !== "limit" ? usedAtReset : null;
  const usedAt = (time: number): number | null => {
    if (time <= now) return (usedPercent * (time - startsAt)) / Math.max(1, now - startsAt);
    if (projected === null) return null;
    return Math.min(
      100,
      usedPercent + ((projected - usedPercent) * (time - now)) / Math.max(1, endTime - now),
    );
  };
  const nowX = x(now);
  const resetX = x(resetsAt);
  const outageWidth = out === null ? 0 : resetX - x(out);
  const hovered = hover === null ? null : usedAt(hover);
  const summary =
    status === "limit"
      ? t("at the limit until {moment}", { moment: formatMoment(resetsAt, now, hour12) })
      : out !== null
        ? t("runs out {moment}", { moment: formatMoment(out, now, hour12) })
        : projected !== null
          ? t("{percent}% left at reset", { percent: Math.round(100 - projected) })
          : t("no projection");

  return (
    <div
      className="relative min-w-0"
      ref={(node) => {
        if (node === null) return;
        const measure = () => setWidth(node.getBoundingClientRect().width);
        measure();
        return observeResize(node, measure);
      }}
    >
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label={t("{name}: {percent}% left now, {summary}. Resets {moment}.", {
          name: rowName(row, t),
          percent: Math.round(100 - usedPercent),
          summary,
          moment: formatMoment(resetsAt, now, hour12),
        })}
        className="block overflow-visible text-3xs tabular-nums"
        onPointerMove={(event) => {
          const offset = event.clientX - event.currentTarget.getBoundingClientRect().left;
          const time = startsAt + ((offset - LEFT) / plotWidth) * span;
          setHover(Math.min(resetsAt, Math.max(startsAt, time)));
        }}
        onPointerLeave={() => setHover(null)}
      >
        {out !== null && outageWidth > 0 ? (
          <rect
            x={x(out)}
            y={y(0)}
            width={outageWidth}
            height={y(100) - y(0)}
            fill="var(--foreground)"
            opacity={0.06}
          />
        ) : null}
        {[0, 50, 100].map((tick) => (
          <g key={tick}>
            <line
              x1={LEFT}
              x2={width - RIGHT}
              y1={y(tick)}
              y2={y(tick)}
              stroke={tick === 100 ? "var(--muted-foreground)" : "var(--border)"}
              strokeWidth={1}
            />
            <text x={LEFT - 8} y={y(tick) + 3} textAnchor="end" fill="var(--muted-foreground)">
              {100 - tick}%
            </text>
          </g>
        ))}
        <text x={LEFT} y={y(0) - 8} fill="var(--muted-foreground)">
          {t("Left")}
        </text>
        <line x1={nowX} x2={nowX} y1={y(100)} y2={y(0)} stroke="var(--border)" />
        <line x1={resetX} x2={resetX} y1={y(100)} y2={y(0)} stroke="var(--border)" />
        {projected !== null ? (
          <line
            data-projected=""
            x1={nowX}
            y1={y(usedPercent)}
            x2={x(endTime)}
            y2={y(projected)}
            stroke={color}
            strokeWidth={2}
            strokeDasharray="5 5"
          />
        ) : null}
        <line
          x1={x(startsAt)}
          y1={y(0)}
          x2={nowX}
          y2={y(usedPercent)}
          stroke={color}
          strokeWidth={2}
        />
        <circle cx={nowX} cy={y(usedPercent)} r={4} fill={color} />
        {status === "runsOut" && out !== null ? (
          <>
            <circle
              cx={x(out)}
              cy={y(100)}
              r={4.5}
              fill="var(--background)"
              stroke="var(--warning)"
              strokeWidth={2.5}
            />
            <text
              x={outageWidth > LABELLED_BAND ? x(out) + 12 : resetX}
              y={y(100) - (outageWidth > LABELLED_BAND ? 10 : 56)}
              textAnchor={outageWidth > LABELLED_BAND ? "start" : "end"}
              className="fill-status-input-ink text-xs font-emphasis"
            >
              {t("Runs out {moment}", { moment: formatMoment(out, now, hour12) })}
            </text>
          </>
        ) : null}
        {out !== null && outageWidth > LABELLED_BAND ? (
          <text
            x={x(out) + outageWidth / 2}
            y={y(50) - 10}
            textAnchor="middle"
            className="text-xs"
            fill="var(--muted-foreground)"
          >
            {t("{duration} without {agent}", {
              duration: formatDuration(resetsAt - out),
              agent: row.agent,
            })}
          </text>
        ) : null}
        <g fill="var(--muted-foreground)">
          {nowX - LEFT > LABEL_GAP ? (
            <text x={LEFT} y={HEIGHT - 8}>
              {formatMoment(startsAt, now, hour12)}
            </text>
          ) : null}
          <text
            x={nowX}
            y={HEIGHT - 8}
            textAnchor={nowX - LEFT < 30 ? "start" : "middle"}
            fill="var(--foreground)"
          >
            {t("Now")}
          </text>
          {resetX - nowX > LABEL_GAP ? (
            <text x={width} y={HEIGHT - 8} textAnchor="end" fill="var(--foreground)">
              {t("Resets {moment}", { moment: formatMoment(resetsAt, now, hour12) })}
            </text>
          ) : null}
        </g>
        {hover !== null && hovered !== null ? (
          <line
            x1={x(hover)}
            x2={x(hover)}
            y1={y(100)}
            y2={y(0)}
            stroke="var(--muted-foreground)"
          />
        ) : null}
      </svg>
      {hover !== null && hovered !== null ? (
        <div
          className="pointer-events-none absolute top-8 z-10 rounded-md border border-border bg-popover px-2 py-1 text-xs whitespace-nowrap tabular-nums shadow-lg"
          style={{ left: Math.max(0, Math.min(x(hover) + 8, width - 190)) }}
        >
          <span className="text-muted-foreground">{formatMoment(hover, now, hour12)}</span>{" "}
          {hover > now
            ? t("{percent}% left at this pace", { percent: Math.round(100 - hovered) })
            : t("{percent}% left on average", { percent: Math.round(100 - hovered) })}
        </div>
      ) : null}
      {sentence ? <p className="mt-1 text-xs text-muted-foreground">{sentence}</p> : null}
    </div>
  );
}
