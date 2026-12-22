import { ChevronDownIcon } from "lucide-react";

import { useT } from "../../../../i18n/useT";
import { cn } from "../../../../lib/utils";
import { Button } from "../../../ui/button";

/** The quiet value of a setting whose editor opens under its row. */
export function DisclosureValue({
  label,
  value,
  open,
  onOpenChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={`${t(label)}: ${t(value)}`}
      aria-expanded={open}
      onClick={() => onOpenChange(!open)}
    >
      <span className="font-normal">{t(value)}</span>
      <ChevronDownIcon aria-hidden className={cn("size-3.5", open && "rotate-180")} />
    </Button>
  );
}
