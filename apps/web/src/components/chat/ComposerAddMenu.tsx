import {
  AtSignIcon,
  PaperclipIcon,
  PlusIcon,
  SparklesIcon,
  SquareSlashIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { useRef } from "react";

import { useT } from "~/i18n/useT";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { composerFloatingLayerProps } from "./composerEventScope";

/**
 * The composer's `+`: everything that can go into a message. The character entries type their
 * trigger, which opens the same list typing it would.
 */
export function ComposerAddMenu({
  addComposerAttachments,
  focusComposer,
  onInsert,
  canAttach,
  canMention,
  canUseSkills,
  canRunTerminalCommand,
}: {
  readonly addComposerAttachments: (files: File[]) => Promise<boolean>;
  readonly focusComposer: () => void;
  readonly onInsert: (trigger: "@" | "$" | "/" | "!") => void;
  readonly canAttach: boolean;
  /** False while a question takes a literal or choice-only answer. */
  readonly canMention: boolean;
  readonly canUseSkills: boolean;
  readonly canRunTerminalCommand: boolean;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  // A picked entry hands focus to the editor, so closing must not pull it back to the button.
  const pickedRef = useRef(false);
  const pick = (action: () => void) => () => {
    pickedRef.current = true;
    action();
  };
  const triggers = [
    { trigger: "@", label: t("Mention"), icon: <AtSignIcon />, shown: canMention },
    { trigger: "$", label: t("Skill"), icon: <SparklesIcon />, shown: canUseSkills },
    { trigger: "/", label: t("Command"), icon: <SquareSlashIcon />, shown: canMention },
    {
      trigger: "!",
      label: t("Terminal command"),
      icon: <SquareTerminalIcon />,
      shown: canRunTerminalCommand,
    },
  ] as const;
  if (!canAttach && !triggers.some((entry) => entry.shown)) return null;
  return (
    <>
      {canAttach ? (
        <input
          ref={inputRef}
          data-composer-attach-input=""
          type="file"
          multiple
          className="hidden"
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            // Inserting a chip refocuses the editor after the draft renders; focusing
            // synchronously here would report the editor's stale text over the new prompt.
            void addComposerAttachments(files).then((inserted) => {
              if (!inserted) focusComposer();
            });
          }}
        />
      ) : null}
      <Menu
        onOpenChange={(open) => {
          if (open) pickedRef.current = false;
        }}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-sm"
                    aria-label={t("Add to the message")}
                  />
                }
              />
            }
          >
            <PlusIcon />
          </TooltipTrigger>
          <TooltipPopup>{t("Add to the message")}</TooltipPopup>
        </Tooltip>
        <MenuPopup
          {...composerFloatingLayerProps}
          side="top"
          align="start"
          finalFocus={() => !pickedRef.current}
          className="min-w-64"
        >
          {canAttach ? (
            <MenuItem onClick={() => inputRef.current?.click()}>
              <PaperclipIcon />
              {t("Files and images")}
            </MenuItem>
          ) : null}
          {triggers.map((entry) =>
            entry.shown ? (
              <MenuItem key={entry.trigger} onClick={pick(() => onInsert(entry.trigger))}>
                {entry.icon}
                <span className="flex-1">{entry.label}</span>
                <Kbd>{entry.trigger}</Kbd>
              </MenuItem>
            ) : null,
          )}
        </MenuPopup>
      </Menu>
    </>
  );
}
