import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@houston-app/contracts";
import { memo } from "react";
import { CheckIcon, StarIcon } from "lucide-react";
import { getDisplayModelName } from "./providerIconUtils";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ComboboxItem } from "../ui/combobox";
import { Kbd } from "../ui/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import { modelPickerModelKey } from "./modelPickerKeys";
import { formatModelPickerTraits, type ModelPickerTraits } from "./modelPickerTraits";

const REGEX_SPECIAL_CHARS = /[.*+?^${}()|[\]\\]/g;

function escapeRegExp(value: string): string {
  return value.replace(REGEX_SPECIAL_CHARS, "\\$&");
}

// Each row reads this per render; the bound sits far above the number of configured providers.
const PROVIDER_PREFIX_CACHE_MAX = 64;
const providerPrefixPatterns = new Map<string, RegExp>();

function providerPrefixPattern(provider: string): RegExp {
  let pattern = providerPrefixPatterns.get(provider);
  if (pattern === undefined) {
    if (providerPrefixPatterns.size >= PROVIDER_PREFIX_CACHE_MAX) providerPrefixPatterns.clear();
    pattern = new RegExp(`^${escapeRegExp(provider)}\\s+\\S`, "i");
    providerPrefixPatterns.set(provider, pattern);
  }
  return pattern;
}

export function getProviderRowLabel(
  providerDisplayName: string,
  subProvider: string | undefined,
): string {
  const provider = providerDisplayName.trim();
  const sub = subProvider?.trim();
  if (!sub) {
    return providerDisplayName;
  }
  if (provider && providerPrefixPattern(provider).test(sub)) {
    return sub;
  }
  return `${providerDisplayName} · ${sub}`;
}

/**
 * Inside one provider's tab the rail already names the provider, so "Claude Opus 5.5" reads
 * "Opus 5.5". The instance's own name ("Claude Personal") and the driver's name ("Claude") are
 * both tried, since a renamed instance still lists its driver's models.
 */
export function stripProviderPrefix(
  name: string,
  providerNames: ReadonlyArray<string | undefined>,
): string {
  for (const candidate of providerNames) {
    const provider = candidate?.trim();
    if (!provider || !providerPrefixPattern(provider).test(name)) continue;
    return name.slice(provider.length).trimStart();
  }
  return name;
}

/** What a row calls its model: the provider's name drops where the tab already names it. */
export function modelRowName(input: {
  slug: string;
  name: string;
  subProvider?: string | undefined;
  providerDisplayName: string;
  driverKind: ProviderDriverKind;
  showProvider: boolean;
}): string {
  const displayName = getDisplayModelName(input);
  return input.showProvider
    ? displayName
    : stripProviderPrefix(displayName, [
        input.providerDisplayName,
        PROVIDER_DISPLAY_NAMES[input.driverKind],
      ]);
}

export const ModelListRow = memo(function ModelListRow(props: {
  index: number;
  slug: string;
  name: string;
  subProvider?: string | undefined;
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  providerDisplayName: string;
  providerAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  traits?: ModelPickerTraits | undefined;
  isFavorite: boolean;
  isSelected: boolean;
  /** The list mixes providers, so the row shows its provider's icon. */
  showProvider: boolean;
  /** The typed text, drawn in bold where the name contains it. */
  match?: string | undefined;
  /** Tells apart two rows that would otherwise read the same. */
  note?: string | null;
  /** A phone row is full width with a 44px floor and the sheet's 16px gutter. */
  phone?: boolean;
  showNewBadge?: boolean;
  unavailable?: boolean;
  jumpLabel?: string | null;
  disabledReason?: string | null;
  onToggleFavorite: (instanceId: ProviderInstanceId, slug: string) => void;
}) {
  // Every row of a provider repeats the same effort, so only the selected row states it.
  const traitsLabel = props.traits
    ? formatModelPickerTraits(props.isSelected ? props.traits : { ...props.traits, effort: null })
    : null;
  const providerLabel = props.showProvider
    ? getProviderRowLabel(props.providerDisplayName, props.subProvider)
    : (props.subProvider ?? null);
  const displayName = getDisplayModelName(props);
  const rowName = modelRowName(props);
  const detail = [traitsLabel, providerLabel].filter((label) => label !== null).join(" · ");
  const matchAt = props.match ? rowName.toLowerCase().indexOf(props.match.toLowerCase()) : -1;
  const matchEnd = matchAt + (props.match?.length ?? 0);
  const favoriteLabel = props.isFavorite ? "Remove from favorites" : "Add to favorites";

  // The star keeps its space whether or not it shows, so a row never shifts on hover; touch has
  // no hover, so there it always shows.
  const star = (
    <span
      className={cn(
        "flex size-3.5 shrink-0 items-center justify-center",
        !props.isFavorite &&
          "opacity-0 focus-within:opacity-100 group-hover:opacity-100 group-data-highlighted:opacity-100 pointer-coarse:opacity-100",
      )}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded-xs text-(--houston) outline-none hover:text-(--t1) focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-64"
              onClick={(event) => {
                event.stopPropagation();
                props.onToggleFavorite(props.instanceId, props.slug);
              }}
              onKeyDown={(event) => {
                event.stopPropagation();
              }}
              disabled={Boolean(props.disabledReason)}
              aria-label={favoriteLabel}
            >
              <StarIcon className={cn("size-3.5", props.isFavorite && "fill-current")} />
            </button>
          }
        />
        <TooltipPopup side="top" align="center">
          {favoriteLabel}
        </TooltipPopup>
      </Tooltip>
    </span>
  );

  const row = (
    <ComboboxItem
      hideIndicator
      selectedFill={false}
      index={props.index}
      value={modelPickerModelKey(props.instanceId, props.slug)}
      disabled={Boolean(props.disabledReason)}
      density={props.phone ? "phone" : "default"}
      className={cn(
        "group relative w-full !min-w-0 max-w-full cursor-pointer",
        !props.phone && "h-8 sm:min-h-8",
        props.disabledReason &&
          "data-disabled:pointer-events-auto data-disabled:cursor-not-allowed",
      )}
    >
      <div className="flex w-full min-w-0 items-center gap-2 text-left">
        {props.showProvider ? (
          <ProviderInstanceIcon
            driverKind={props.driverKind}
            displayName={props.providerDisplayName}
            accentColor={props.providerAccentColor}
            acpRegistryAgentId={props.acpRegistryAgentId}
            acpRegistryIconUrl={props.acpRegistryIconUrl}
            badgeContent="none"
            size="compact"
            className="z-0"
            iconClassName="size-3.5"
          />
        ) : null}
        <span
          className="min-w-0 truncate text-(--t1) text-body"
          data-model-row-name
          // Names the row in full on hover only when it is cut off.
          onPointerEnter={(event) => {
            const name = event.currentTarget;
            name.title = name.scrollWidth > name.clientWidth ? displayName : "";
          }}
        >
          {matchAt < 0 ? (
            rowName
          ) : (
            <>
              {rowName.slice(0, matchAt)}
              <b className="font-semibold">{rowName.slice(matchAt, matchEnd)}</b>
              {rowName.slice(matchEnd)}
            </>
          )}
        </span>
        {props.note ? (
          <span className="min-w-0 truncate text-muted-foreground text-xs">{props.note}</span>
        ) : null}
        {props.showNewBadge ? (
          <span className="shrink-0 text-muted-foreground text-xs" aria-label="New model">
            New
          </span>
        ) : null}
        {props.unavailable ? (
          <span className="shrink-0 text-muted-foreground text-xs">Unavailable</span>
        ) : null}
        <span className="flex-1" />
        {star}
        {props.isSelected ? (
          <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-(--t1)" />
        ) : null}
        {props.jumpLabel && !props.phone ? <Kbd className="shrink-0">{props.jumpLabel}</Kbd> : null}
      </div>
    </ComboboxItem>
  );

  const tooltip = props.disabledReason ?? detail;
  if (!tooltip) {
    return row;
  }

  return (
    <Tooltip>
      <TooltipTrigger render={row} />
      <TooltipPopup side="left" align="center">
        {tooltip}
      </TooltipPopup>
    </Tooltip>
  );
});
