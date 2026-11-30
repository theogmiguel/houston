import { useState } from "react";

import { useT } from "~/i18n/useT";
import {
  DEFAULT_SIDEBAR_ROW_LAYOUT,
  isDefaultSidebarRowLayout,
} from "../../threads/sidebarRowLayout";
import { useStoredSidebarRowLayout } from "../sidebar/sidebarRowLayoutContext";
import { Button } from "../ui/button";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { SidebarRowLayoutDialog } from "./SidebarRowLayoutDialog";
import { saveSidebarRowLayout } from "./sidebarRowLayoutSettings";

/** Settings ▸ Appearance: opens the editor for what each sidebar thread card shows. */
export function SidebarRowLayoutRow() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const isDefault = isDefaultSidebarRowLayout(useStoredSidebarRowLayout());
  return (
    <>
      <SettingsRow
        {...searchableSetting("sidebar-row-layout")}
        description="Choose what sidebar thread cards show, and where."
        resetAction={
          isDefault ? null : (
            <SettingResetButton
              label="sidebar thread rows"
              onClick={() => void saveSidebarRowLayout(DEFAULT_SIDEBAR_ROW_LAYOUT)}
            />
          )
        }
        control={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full sm:w-40"
            onClick={() => setOpen(true)}
          >
            {t("Customize")}
          </Button>
        }
      />
      <SidebarRowLayoutDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
