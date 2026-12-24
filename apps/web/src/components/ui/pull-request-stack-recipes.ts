/** Visual recipes for a folded native pull request stack. Feature code composes these with layout utilities. */
export const STACK_CHAIN_ARROW = "text-muted-foreground/70";
export const STACK_LAYER_NUMBER_WORST = "text-foreground";
export const STACK_CHEVRON = "text-muted-foreground transition-transform";
export const STACK_CHEVRON_OPEN = "rotate-180";
export const STACK_DOT = "rounded-full";

const DOT_BY_TONE = {
  merged: "bg-merged-foreground",
  closed: "bg-muted-foreground",
  draft: "border-[1.5px] border-muted-foreground bg-card",
  failing: "bg-destructive",
  pending: "bg-warning",
  ready: "bg-success",
} as const;

export function stackLayerDotClass(tone: keyof typeof DOT_BY_TONE): string {
  return DOT_BY_TONE[tone];
}
