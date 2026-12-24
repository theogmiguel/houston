import type { EnvironmentId } from "@houston-app/contracts";
import { Globe } from "lucide-react";

import type { BrowserHistoryEntry } from "~/browserHistoryStore";
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from "~/components/ui/empty";
import { PreviewPageList } from "../ui/preview-page-list";

import { PortForwardingPanel } from "./PortForwardingPanel";
import { PreviewLocalServerCard } from "./PreviewLocalServerCard";
import { PreviewRecentUrlCard } from "./PreviewRecentUrlCard";
import { useDiscoveredLocalServers } from "./useDiscoveredLocalServers";

interface Props {
  environmentId: EnvironmentId;
  configuredUrls?: ReadonlyArray<string> | undefined;
  recentEntries: ReadonlyArray<BrowserHistoryEntry>;
  onRemoveRecent: (url: string) => void;
  onOpenUrl: (url: string) => void;
}

export function PreviewEmptyState({
  environmentId,
  configuredUrls,
  recentEntries,
  onRemoveRecent,
  onOpenUrl,
}: Props) {
  const servers = useDiscoveredLocalServers({
    environmentId,
    configuredUrls,
  });
  const recents = recentEntries.filter((entry) => URL.canParse(entry.url)).slice(0, 8);
  const empty = servers.length === 0 && recents.length === 0;

  return (
    <div className="scrollbar-gutter-both flex h-full min-h-0 overflow-y-auto px-4 pt-14 pb-8">
      <div className="mx-auto flex w-full max-w-md flex-col gap-5">
        {empty ? (
          <Empty>
            <EmptyMedia variant="icon">
              <Globe className="size-4.5 text-muted-foreground" />
            </EmptyMedia>
            <EmptyTitle>No preview yet</EmptyTitle>
            <EmptyDescription>
              Type a URL above, or run a dev script. Local servers this thread starts will show up
              here automatically.
            </EmptyDescription>
          </Empty>
        ) : null}
        {servers.length > 0 ? (
          <PreviewPageList title="Running in this thread">
            {servers.map((server) => (
              <PreviewLocalServerCard
                key={`${server.host}:${server.port}`}
                server={server}
                onOpen={() => onOpenUrl(server.requestedUrl)}
              />
            ))}
          </PreviewPageList>
        ) : null}
        {recents.length > 0 ? (
          <PreviewPageList title="Recent">
            {recents.map((entry) => (
              <PreviewRecentUrlCard
                key={entry.url}
                entry={entry}
                onOpen={() => onOpenUrl(entry.url)}
                onRemove={() => onRemoveRecent(entry.url)}
              />
            ))}
          </PreviewPageList>
        ) : null}
        <PortForwardingPanel environmentId={environmentId} />
      </div>
    </div>
  );
}
