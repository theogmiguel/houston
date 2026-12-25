import { ProviderDriverKind } from "@houston-app/contracts";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@houston-app/provider-core/server/maintenanceResolver";

export const KIRO_DRIVER_KIND = ProviderDriverKind.make("kiro");

// Kiro updates itself in the background (`kiro-cli update` reports only), so
// Houston offers no one-click update.
export const KIRO_MAINTENANCE_CAPABILITIES = makeManualOnlyProviderMaintenanceCapabilities({
  provider: KIRO_DRIVER_KIND,
  packageName: null,
  manualReason: "Kiro updates itself in the background and its `update` command only reports",
});
