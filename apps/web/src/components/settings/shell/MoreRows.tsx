import { ChevronDownIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useT } from "../../../i18n/useT";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { useSettingsSearchTargetId } from "../settingsLayout";

/**
 * The rest of a section, behind "N more". Its rows stay mounted so the count matches what this
 * scope and platform show, and it opens itself for a search target inside it.
 */
export function MoreRows({
  targetIds,
  children,
}: {
  readonly targetIds: readonly string[];
  readonly children: ReactNode;
}) {
  const t = useT();
  const targetId = useSettingsSearchTargetId();
  const targeted = targetId !== null && targetIds.includes(targetId);
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  // Opening during render puts the row on screen before it asks for scroll and focus.
  if (targeted && !open) setOpen(true);

  const countRows = (node: HTMLDivElement | null) => {
    if (!node) return;
    const update = () =>
      setCount(node.querySelectorAll(':scope > [data-slot="settings-row"]').length);
    update();
    const observer = new MutationObserver(update);
    observer.observe(node, { childList: true });
    return () => observer.disconnect();
  };

  return (
    <div className={cn(count === 0 && "hidden")}>
      <div
        ref={countRows}
        className={cn("divide-y divide-border border-b border-border", !open && "hidden")}
      >
        {children}
      </div>
      <div className="flex h-10 items-center px-2">
        <Button
          size="xs"
          variant="ghost-muted"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? t("Show less") : count === 1 ? t("1 more") : t("{count} more", { count })}
          <ChevronDownIcon aria-hidden className={cn("size-3.5", open && "rotate-180")} />
        </Button>
      </div>
    </div>
  );
}
