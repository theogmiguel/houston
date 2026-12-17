import type { EnvironmentId, ThreadId } from "@houston-app/contracts";
import {
  failoverTargetKey as targetKey,
  knownThreadFailoverOverride,
} from "@houston-app/contracts";
import { scopeThreadRef } from "@houston-app/client-runtime/environment";
import { ArrowRightLeftIcon, ChevronDownIcon } from "lucide-react";

import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { useEnvironmentProviders } from "~/state/environments";
import { useThreadProjection } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { ThreadDetailsRowButton, ThreadDetailsRowContent } from "../ui/thread-details-row";
import {
  findFailoverTarget,
  useFailoverSettings,
  useFailoverTargets,
  type FailoverTargetOption,
} from "./failoverTargets";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { Text } from "../ui/text";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const INHERIT = "inherit";
const NONE = "none";

function TargetName({ option }: { readonly option: FailoverTargetOption }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <ProviderInstanceIcon
        driverKind={option.entry.driverKind}
        displayName={option.entry.displayName}
        accentColor={option.entry.accentColor}
        showBadge={option.showBadge}
        size="compact"
      />
      <span className="min-w-0 truncate">{option.label}</span>
    </span>
  );
}

/**
 * The thread's fallback at a usage limit: its provider's choice unless the thread overrides it.
 * Rendered only while Failover is on in Settings ▸ Labs.
 */
export function ThreadDetailsFallback(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly defaultOpen?: boolean;
}) {
  const failover = useFailoverSettings(props.environmentId);
  const projection = useThreadProjection(scopeThreadRef(props.environmentId, props.threadId));
  const providersByEnvironment = useEnvironmentProviders();
  const providers = providersByEnvironment.get(props.environmentId) ?? [];
  const options = useFailoverTargets(
    props.environmentId,
    projection?.projection.thread.projectId ?? null,
    providers,
  );
  const setFailover = useOrchestrationCommand(threadEnvironment.setFailover, {
    reportFailure: false,
  });
  const thread = projection?.projection.thread;
  if (failover === undefined || !failover.enabled || thread === undefined) return null;
  const primary = options.find((option) => option.entry.instanceId === thread.providerInstanceId);
  const primaryName = primary?.entry.displayName ?? String(thread.providerInstanceId);
  const targets = options.filter(
    (option) => option.target.instanceId !== thread.providerInstanceId,
  );
  const inherited = findFailoverTarget(
    targets,
    failover.providers[thread.providerInstanceId]?.fallback ?? null,
  );
  const override = knownThreadFailoverOverride(thread.failover?.override);
  const effective =
    override.kind === "inherit"
      ? inherited
      : override.kind === "target"
        ? findFailoverTarget(targets, override.target)
        : undefined;
  const value =
    override.kind === "inherit"
      ? INHERIT
      : override.kind === "none"
        ? NONE
        : override.kind === "target"
          ? targetKey(override.target)
          : INHERIT;
  const choose = (next: string) => {
    const target = targets.find((candidate) => targetKey(candidate.target) === next);
    void setFailover({
      environmentId: props.environmentId,
      input:
        next === INHERIT
          ? { threadId: props.threadId, override: "inherit" }
          : target
            ? { threadId: props.threadId, override: "target", target: target.target }
            : { threadId: props.threadId, override: "none" },
    });
  };
  return (
    <ThreadDetailsSection
      headingId="thread-details-fallback-heading"
      title="Fallback"
      showHeading={false}
    >
      <Menu {...(props.defaultOpen ? { defaultOpen: true } : {})}>
        <MenuTrigger
          render={
            <ThreadDetailsRowButton aria-label={`Fallback when ${primaryName} reaches a limit`} />
          }
        >
          <ThreadDetailsRowContent
            icon={<ArrowRightLeftIcon aria-hidden />}
            label="Fallback"
            value={effective ? effective.label : "None"}
            right={<ChevronDownIcon aria-hidden className="size-3.5" />}
          />
          <div className="col-span-2 ps-6">
            <Text as="span" variant="caption" tone="muted" truncate>
              {override.kind === "inherit"
                ? `Inherited from ${primaryName}'s settings`
                : "Set for this thread"}
            </Text>
          </div>
        </MenuTrigger>
        <MenuPopup align="end" className="w-72">
          <MenuRadioGroup value={value} onValueChange={(next) => choose(String(next))}>
            <MenuGroup>
              <MenuGroupLabel>{`When ${primaryName} reaches a usage limit`}</MenuGroupLabel>
              <MenuRadioItem value={INHERIT}>
                <span className="flex min-w-0 flex-col py-1">
                  <span>Use the provider default</span>
                  <Text as="span" variant="caption" tone="muted">
                    {`Inherited from ${primaryName}'s settings: ${inherited ? inherited.label : "none"}`}
                  </Text>
                </span>
              </MenuRadioItem>
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Fallback for this thread</MenuGroupLabel>
              {targets.map((option) => (
                <MenuRadioItem key={targetKey(option.target)} value={targetKey(option.target)}>
                  <span className="flex min-w-0 items-center">
                    <TargetName option={option} />
                    {option === inherited ? <MenuItemDetail>Default</MenuItemDetail> : null}
                  </span>
                </MenuRadioItem>
              ))}
            </MenuGroup>
            <MenuSeparator />
            <MenuRadioItem value={NONE}>No fallback for this thread</MenuRadioItem>
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </ThreadDetailsSection>
  );
}
