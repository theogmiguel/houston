import { makeManualOnlyProviderMaintenanceCapabilities } from "@houston-app/provider-core/server/maintenanceResolver";
import { FX_DRIVER_KIND } from "./acpSupport.ts";

// fx installs from its own setup script and updates with `fx upgrade`; there
// is no npm package to read a latest version from.
export const FX_MAINTENANCE_CAPABILITIES = makeManualOnlyProviderMaintenanceCapabilities({
  provider: FX_DRIVER_KIND,
  packageName: null,
  manualReason: "fx updates with `fx upgrade`, which Houston does not run",
});
