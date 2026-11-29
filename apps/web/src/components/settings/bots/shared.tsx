import { squashAtomCommandFailure } from "@houston-app/client-runtime/state/runtime";
import type { ReactNode } from "react";

export const ETIQUETTE = "text-2xs font-medium uppercase tracking-wide text-muted-foreground";

export function messageOf(result: { readonly _tag: string }): string | null {
  if (result._tag !== "Failure") return null;
  const cause = squashAtomCommandFailure(result as never);
  return cause instanceof Error ? cause.message : String(cause);
}

export function Field({
  label,
  children,
  hint,
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly hint?: string;
}) {
  return (
    <label className="block space-y-1">
      <span className={ETIQUETTE}>{label}</span>
      {children}
      {hint === undefined ? null : (
        <span className="block text-xs text-muted-foreground">{hint}</span>
      )}
    </label>
  );
}

export function formatTime(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return iso;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(at));
}
