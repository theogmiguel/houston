import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_INTERFACE_FONT_SIZE } from "@houston-app/contracts/settings";
import { collectLimitAccounts } from "@houston-app/shared/usageLimits";

import { useNowMinuteMs } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { useViewportSize } from "../../hooks/useViewportSize";
import { environmentPresentations } from "../../state/presentation";
import { providerClients } from "../settings/providerDriverMeta";
import { redactedPlaceholder } from "../settings/RedactedSensitiveText";
import {
  USAGE_SUMMARY_CLS,
  USAGE_SUMMARY_EMAIL_CLS,
  USAGE_SUMMARY_FILL_CLS,
  USAGE_SUMMARY_GROUP_CLS,
  USAGE_SUMMARY_HEADING_CLS,
  USAGE_SUMMARY_LABEL_CLS,
  USAGE_SUMMARY_MORE_CLS,
  USAGE_SUMMARY_NAME_CLS,
  USAGE_SUMMARY_PERCENT_CLS,
  USAGE_SUMMARY_PLAN_CLS,
  USAGE_SUMMARY_RESET_CLS,
  USAGE_SUMMARY_ROW_CLS,
  USAGE_SUMMARY_ROW_HEAD_CLS,
  USAGE_SUMMARY_TRACK_CLS,
} from "../ui/usage-limits-recipes";
import { usageRemainingFill } from "../usage/usageRemaining";
import { useT } from "~/i18n/useT";
import {
  collectUsageSummaryGroups,
  compactPlan,
  fitUsageSummary,
  type UsageSummaryGroup,
} from "./sidebarUsageSummary.logic";

function Redacted({ value }: { readonly value: string }) {
  return <span className={USAGE_SUMMARY_EMAIL_CLS}>{redactedPlaceholder(value)}</span>;
}

/** An email names the account only where several accounts of one provider need telling apart. */
function GroupHeading({
  account,
  showEmail,
}: {
  readonly account: UsageSummaryGroup["account"];
  readonly showEmail: boolean;
}) {
  const label = account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver;
  return (
    <div className={USAGE_SUMMARY_HEADING_CLS}>
      <span className={USAGE_SUMMARY_NAME_CLS}>
        {label.includes("@") ? <Redacted value={label} /> : label}
        {showEmail && account.email && !account.displayName ? (
          <>
            {" · "}
            <Redacted value={account.email} />
          </>
        ) : null}
      </span>
      {account.plan ? (
        <span className={USAGE_SUMMARY_PLAN_CLS}>{compactPlan(account.plan)}</span>
      ) : null}
    </div>
  );
}

/** The sidebar Usage button's tooltip: remaining subscription quota, trimmed to fit the window. */
export function SidebarUsageSummary() {
  const t = useT();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const now = useNowMinuteMs();
  const { height } = useViewportSize();
  const fontSize = usePrimarySettings((settings) => settings.fontSizeInterface);
  const groups = collectUsageSummaryGroups(collectLimitAccounts(presentations, now), now);
  if (groups.length === 0) return <>{t("Usage")}</>;
  const { shown, hidden } = fitUsageSummary(groups, {
    height,
    fontScale: fontSize / DEFAULT_INTERFACE_FONT_SIZE,
  });
  return (
    <div className={USAGE_SUMMARY_CLS}>
      {shown.map((group) => (
        <div key={group.key} className={USAGE_SUMMARY_GROUP_CLS}>
          <GroupHeading
            account={group.account}
            showEmail={groups.some(
              (other) => other !== group && other.account.driver === group.account.driver,
            )}
          />
          {group.rows.map((row) => (
            <div key={row.id} className={USAGE_SUMMARY_ROW_CLS}>
              <div className={USAGE_SUMMARY_ROW_HEAD_CLS}>
                <span className={USAGE_SUMMARY_LABEL_CLS}>{row.label}</span>
                <span className={USAGE_SUMMARY_PERCENT_CLS}>
                  {t("{percent}% left", { percent: row.remaining })}
                </span>
              </div>
              <div aria-hidden className={USAGE_SUMMARY_TRACK_CLS}>
                <div
                  className={USAGE_SUMMARY_FILL_CLS}
                  style={{
                    width: `${row.remaining}%`,
                    backgroundColor: usageRemainingFill(row.remaining),
                  }}
                />
              </div>
              {row.resetsIn ? (
                <span className={USAGE_SUMMARY_RESET_CLS}>{row.resetsIn}</span>
              ) : null}
            </div>
          ))}
        </div>
      ))}
      {hidden > 0 ? (
        <div className={USAGE_SUMMARY_MORE_CLS}>{t("and {count} more", { count: hidden })}</div>
      ) : null}
    </div>
  );
}
