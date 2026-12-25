import type { KeyboardEvent, ReactNode } from "react";

const NEXT_KEYS: Readonly<Record<string, "previous" | "next" | "up" | "down">> = {
  ArrowLeft: "previous",
  ArrowRight: "next",
  ArrowUp: "up",
  ArrowDown: "down",
};

/**
 * Arrow keys over the `role="radio"` descendants: they move and choose, as in a native radio group.
 * Up and down jump a visual row, which is one item in a list.
 */
function onThemeRadioKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  const move = NEXT_KEYS[event.key];
  if (!move || !(event.target instanceof HTMLElement)) return;
  if (event.target.getAttribute("role") !== "radio") return;
  const radios = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const index = radios.indexOf(event.target);
  const top = radios[0]?.getBoundingClientRect().top;
  const columns = Math.max(
    1,
    radios.filter((radio) => radio.getBoundingClientRect().top === top).length,
  );
  const step = move === "previous" ? -1 : move === "next" ? 1 : move === "up" ? -columns : columns;
  event.preventDefault();
  const next = radios[index + step];
  if (!next) return;
  next.focus();
  next.click();
}

export function ThemeRadioGroup({
  label,
  className,
  children,
}: {
  readonly label: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={className} onKeyDown={onThemeRadioKeyDown}>
      {children}
    </div>
  );
}
