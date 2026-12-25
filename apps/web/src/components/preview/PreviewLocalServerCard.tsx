import { LiveDot } from "../ui/live-dot";
import { PreviewPageRow } from "../ui/preview-page-list";

import type { PreviewableServer } from "./useDiscoveredLocalServers";

export function PreviewLocalServerCard({
  server,
  onOpen,
}: {
  server: PreviewableServer;
  onOpen: () => void;
}) {
  return (
    <PreviewPageRow
      leading={<LiveDot label="Live" />}
      address={`${server.host}:${server.port}`}
      detail={server.processName ?? "Listening"}
      onOpen={onOpen}
    />
  );
}
