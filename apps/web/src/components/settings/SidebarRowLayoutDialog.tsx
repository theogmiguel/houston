import { useRef } from "react";

import { useT } from "~/i18n/useT";
import {
  DEFAULT_SIDEBAR_ROW_LAYOUT,
  isDefaultSidebarRowLayout,
} from "../../threads/sidebarRowLayout";
import { useStoredSidebarRowLayout } from "../sidebar/sidebarRowLayoutContext";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SidebarRowLayoutEditor } from "./SidebarRowLayoutEditor";
import { saveSidebarRowLayout } from "./sidebarRowLayoutSettings";

/** Where the editor opens from: the sidebar's View options and Settings ▸ Appearance. */
export function SidebarRowLayoutDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const layout = useStoredSidebarRowLayout();
  const isDefault = isDefaultSidebarRowLayout(layout);
  const doneRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("Sidebar thread rows")}</DialogTitle>
          <DialogDescription>
            {t("Choose what each thread row shows, and where.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <SidebarRowLayoutEditor />
        </DialogPanel>
        <DialogFooter className="sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            disabled={isDefault}
            onClick={() => {
              void saveSidebarRowLayout(DEFAULT_SIDEBAR_ROW_LAYOUT);
              // Reset disables itself, which would drop focus out of the dialog.
              doneRef.current?.focus();
            }}
          >
            {t("Reset")}
          </Button>
          <DialogClose render={<Button ref={doneRef} type="button" />}>{t("Done")}</DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
