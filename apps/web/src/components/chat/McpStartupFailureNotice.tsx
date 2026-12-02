import type {
  OrchestrationV2TurnItem,
  TimestampFormat,
} from "@houston-app/contracts";
import { CircleAlertIcon } from "lucide-react";

import { Glyph } from "../ui/glyph";
import { Text } from "../ui/text";
import { TimelineRowTimestamp } from "./TimelineRowParts";
import { WorkLogRow } from "./WorkLog";

/** A provider's bounded reason for a server it could not start; shown once per thread. */
export function McpStartupFailureNotice({
  item,
  createdAt,
  timestampFormat,
}: {
  readonly item: Extract<OrchestrationV2TurnItem, { type: "system_notice" }>;
  readonly createdAt: string;
  readonly timestampFormat: TimestampFormat;
}) {
  return (
    <WorkLogRow
      data-v2-item-type="system_notice"
      icon={<Glyph icon={CircleAlertIcon} tone="warning" />}
      meta={<TimelineRowTimestamp createdAt={createdAt} timestampFormat={timestampFormat} />}
      wrapLabel
      label={
        <Text as="p" variant="body" tone="secondary">
          {item.message}
        </Text>
      }
    />
  );
}
