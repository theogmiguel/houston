import { ProviderDriverKind } from "@houston-app/contracts";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@houston-app/provider-core/server/maintenanceResolver";

export const CURSOR_DRIVER_KIND = ProviderDriverKind.make("cursor");

export const CURSOR_MAINTENANCE_CAPABILITIES = makeManualOnlyProviderMaintenanceCapabilities({
  provider: CURSOR_DRIVER_KIND,
  packageName: null,
  manualReason: "Houston has no verified update command for the Cursor CLI",
});
