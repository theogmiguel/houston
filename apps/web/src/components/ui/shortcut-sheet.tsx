import { SearchIcon } from "lucide-react";
import type { ReactNode } from "react";

import { InputGroup, InputGroupAddon, InputGroupInput } from "./input-group";
import { type InputProps } from "./input";
import { Kbd } from "./kbd";

/** The sheet's column: the field stays put and the groups under it scroll. */
export function ShortcutSheetFrame({ children }: { children: ReactNode }) {
  return <div className="flex max-h-[min(33rem,80dvh)] min-h-0 flex-col gap-4 p-5">{children}</div>;
}

/** The sheet's one field: it filters by text, and shows the keys last pressed in it. */
export function ShortcutSheetSearch(props: InputProps) {
  return (
    <InputGroup size="lg">
      <InputGroupAddon>
        <SearchIcon />
      </InputGroupAddon>
      <InputGroupInput {...props} />
    </InputGroup>
  );
}

/** A named block of shortcuts in one column. */
export function ShortcutSheetGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col">
      <h3 className="pb-1.5 text-caption text-muted-foreground">{label}</h3>
      {children}
    </section>
  );
}

/** A shortcut under the name a person would use, its keys on the same line. */
export function ShortcutSheetRow({ label, keys }: { label: string; keys: readonly string[] }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-3 text-body text-foreground">
      <span className="min-w-0 truncate">{label}</span>
      <span className="flex shrink-0 gap-1">
        {keys.map((key) => (
          <Kbd key={key}>{key}</Kbd>
        ))}
      </span>
    </div>
  );
}

export function ShortcutSheetEmpty({ children }: { children: ReactNode }) {
  return <p className="py-8 text-center text-body text-muted-foreground">{children}</p>;
}
