import { RotateCw, X } from "lucide-react";

import { isValidHistoryTimestamp, type BrowserHistoryEntry } from "~/browserHistoryStore";
import { RelativeTime } from "~/components/RelativeTime";

import { Button } from "../ui/button";
import { PreviewPageRow } from "../ui/preview-page-list";

interface Props {
  entry: BrowserHistoryEntry;
  onOpen: () => void;
  onRemove: () => void;
}

export function PreviewRecentUrlCard({ entry, onOpen, onRemove }: Props) {
  const parsed = new URL(entry.url);
  const path = parsed.pathname === "/" ? "" : parsed.pathname;
  const label = `${parsed.host}${path}${parsed.search}${parsed.hash}`;
  return (
    <PreviewPageRow
      leading={<RotateCw className="size-3.5" />}
      address={label}
      title={entry.title ?? undefined}
      detail={
        isValidHistoryTimestamp(entry.lastVisitedAt) ? (
          <RelativeTime timestamp={new Date(entry.lastVisitedAt).toISOString()} />
        ) : null
      }
      onOpen={onOpen}
      action={
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`Remove ${label} from history`}
          onClick={onRemove}
        >
          <X />
        </Button>
      }
    />
  );
}
