import type { CSSProperties, ReactNode } from "react";
import {
  AppWindowIcon,
  MessageSquareTextIcon,
  PaletteIcon,
  PanelLeftIcon,
  TypeIcon,
  type LucideIcon,
} from "lucide-react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  type ChatWidth,
  type EffortDisplay,
  MAX_APPEARANCE_CONTRAST,
  MAX_GLASS_OPACITY,
  MIN_APPEARANCE_CONTRAST,
  MIN_GLASS_OPACITY,
} from "@houston-app/contracts/settings";
import { formatAppearanceContrast } from "../../appearanceContrast";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsRowLayoutContext,
  useSettingsSearchTarget,
} from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { LayoutSettingsSection } from "../../layout/LayoutSettingsSection";
import { CodeFontRow, InterfaceFontRow, TypographyRows, WordWrapRow } from "./TypographySettings";
import { SidebarRowLayoutRow } from "./SidebarRowLayoutRow";
import { ThreadDetailsItemsRow } from "./ThreadDetailsItemsRow";

const CHAT_WIDTH_LABELS: Record<ChatWidth, string> = {
  comfortable: "Comfortable",
  wide: "Wide",
  full: "Full",
};

const EFFORT_DISPLAY_LABELS: Record<EffortDisplay, string> = {
  label: "Word",
  bars: "Bars",
};

import { useT } from "../../i18n/useT";
import { SettingsGroup } from "./SettingsGroup";
import { ThemeAppearanceTiles } from "./ThemeAppearanceTiles";
import { AnimationsRow, EditOnScreenButton, ThemeLinkRow } from "./tabs/app/LookSection";
import {
  CustomFrontendRow,
  EnvironmentIdentificationRow,
  ProjectGroupingRow,
  ProjectOrderRow,
} from "./tabs/app/WindowSection";

function LookCard({
  id,
  title,
  icon: Icon,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly icon: LucideIcon;
  readonly children: ReactNode;
}) {
  const t = useT();
  const targetRef = useSettingsSearchTarget<HTMLElement>(id);
  return (
    <section ref={targetRef} id={id} tabIndex={-1} className="space-y-2">
      <h2
        data-settings-scroll-target
        className="flex min-h-7 items-center gap-2 text-heading font-semibold"
      >
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {t(title)}
      </h2>
      <SettingsGroup className="rounded-(--r-group) border-(--card-edge) empty:hidden">
        {children}
      </SettingsGroup>
    </section>
  );
}

export function AppearanceSettingsPanel() {
  const t = useT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const glassOpacityRatio =
    (settings.glassOpacity - MIN_GLASS_OPACITY) / (MAX_GLASS_OPACITY - MIN_GLASS_OPACITY);
  const glassOpacitySliderStyle = {
    "--settings-slider-progress": `${glassOpacityRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - glassOpacityRatio}rem`,
  } as CSSProperties;
  const appearanceContrastRatio =
    (settings.appearanceContrast - MIN_APPEARANCE_CONTRAST) /
    (MAX_APPEARANCE_CONTRAST - MIN_APPEARANCE_CONTRAST);
  const appearanceContrastSliderStyle = {
    "--settings-slider-progress": `${appearanceContrastRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - appearanceContrastRatio}rem`,
  } as CSSProperties;

  return (
    <SettingsPageContainer headerAction={<EditOnScreenButton />}>
      <SettingsRowLayoutContext value="line">
        <LookCard id="appearance-interface" title="Colors" icon={PaletteIcon}>
          <ThemeAppearanceTiles />
          <ThemeLinkRow />
          <SettingsRow
            {...searchableSetting("setting-appearance-contrast")}
            description="Adjust the contrast of colors and borders across the interface."
            resetAction={
              settings.appearanceContrast !== DEFAULT_UNIFIED_SETTINGS.appearanceContrast ? (
                <SettingResetButton
                  label="contrast"
                  onClick={() =>
                    updateSettings({
                      appearanceContrast: DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
                    })
                  }
                />
              ) : null
            }
            control={
              <div className="flex w-full items-center gap-3 sm:w-52">
                <span
                  aria-hidden="true"
                  className="min-w-9 text-right max-phone:w-10 max-phone:min-w-10 font-sans text-xs tabular-nums text-muted-foreground"
                >
                  {formatAppearanceContrast(settings.appearanceContrast)}
                </span>
                <input
                  aria-label={t("Contrast")}
                  className="settings-slider min-w-0 flex-1"
                  id="appearance-contrast"
                  max={MAX_APPEARANCE_CONTRAST}
                  min={MIN_APPEARANCE_CONTRAST}
                  onChange={(event) => {
                    const appearanceContrast = Number(event.currentTarget.value);
                    if (
                      Number.isInteger(appearanceContrast) &&
                      appearanceContrast >= MIN_APPEARANCE_CONTRAST &&
                      appearanceContrast <= MAX_APPEARANCE_CONTRAST
                    ) {
                      updateSettings({ appearanceContrast });
                    }
                  }}
                  step={5}
                  style={appearanceContrastSliderStyle}
                  type="range"
                  value={settings.appearanceContrast}
                />
              </div>
            }
          />

          <SettingsRow
            {...searchableSetting("setting-glass-opacity")}
            description="Higher values make composer banners and translucent controls more solid."
            resetAction={
              settings.glassOpacity !== DEFAULT_UNIFIED_SETTINGS.glassOpacity ? (
                <SettingResetButton
                  label="glass opacity"
                  onClick={() =>
                    updateSettings({ glassOpacity: DEFAULT_UNIFIED_SETTINGS.glassOpacity })
                  }
                />
              ) : null
            }
            control={
              <div className="flex w-full items-center gap-3 sm:w-52">
                <span
                  aria-hidden="true"
                  className="min-w-8 text-right max-phone:w-10 max-phone:min-w-10 font-sans text-xs tabular-nums text-muted-foreground"
                >
                  {settings.glassOpacity}
                  <span className="phone:hidden">%</span>
                </span>
                <input
                  aria-label={t("Glass opacity")}
                  className="settings-slider min-w-0 flex-1"
                  id="glass-opacity"
                  max={MAX_GLASS_OPACITY}
                  min={MIN_GLASS_OPACITY}
                  onChange={(event) => {
                    const glassOpacity = Number(event.currentTarget.value);
                    if (
                      Number.isInteger(glassOpacity) &&
                      glassOpacity >= MIN_GLASS_OPACITY &&
                      glassOpacity <= MAX_GLASS_OPACITY
                    ) {
                      updateSettings({ glassOpacity });
                    }
                  }}
                  step={5}
                  style={glassOpacitySliderStyle}
                  type="range"
                  value={settings.glassOpacity}
                />
              </div>
            }
          />
        </LookCard>
        <LookCard id="appearance-sidebar" title="Sidebar" icon={PanelLeftIcon}>
          <SidebarRowLayoutRow />
          <ProjectGroupingRow />
          <ProjectOrderRow />
        </LookCard>
        <LookCard id="appearance-window" title="Interface" icon={AppWindowIcon}>
          <AnimationsRow />
          <EnvironmentIdentificationRow />
          <CustomFrontendRow />
        </LookCard>
        <LookCard id="typography" title="Text" icon={TypeIcon}>
          <InterfaceFontRow />
          <CodeFontRow />
          <TypographyRows />
          <WordWrapRow />
        </LookCard>
        <LookCard id="appearance-chat" title="Chat" icon={MessageSquareTextIcon}>
          <SettingsRow
            {...searchableSetting("chat-width")}
            description="Set how wide messages and the composer can grow on large screens."
            resetAction={
              settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? (
                <SettingResetButton
                  label="chat width"
                  onClick={() => updateSettings({ chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth })}
                />
              ) : null
            }
            control={
              <div>
                <Select
                  value={settings.chatWidth}
                  onValueChange={(value) => {
                    if (value === "comfortable" || value === "wide" || value === "full")
                      updateSettings({ chatWidth: value });
                  }}
                >
                  <SelectTrigger size="sm" className="w-full min-w-0" aria-label={t("Chat width")}>
                    <SelectValue>{t(CHAT_WIDTH_LABELS[settings.chatWidth])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value="comfortable">{t("Comfortable (default)")}</SelectItem>
                    <SelectItem value="wide">{t("Wide")}</SelectItem>
                    <SelectItem value="full">{t("Full")}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            }
          />
          <SettingsRow
            {...searchableSetting("effort-display")}
            description="Show reasoning effort in the composer as its name, such as High, or as bars."
            resetAction={
              settings.effortDisplay !== DEFAULT_UNIFIED_SETTINGS.effortDisplay ? (
                <SettingResetButton
                  label="effort display"
                  onClick={() =>
                    updateSettings({ effortDisplay: DEFAULT_UNIFIED_SETTINGS.effortDisplay })
                  }
                />
              ) : null
            }
            control={
              <div>
                <Select
                  value={settings.effortDisplay}
                  onValueChange={(value) => {
                    if (value === "bars" || value === "label")
                      updateSettings({ effortDisplay: value });
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="w-full min-w-0"
                    aria-label={t("Effort display")}
                  >
                    <SelectValue>{t(EFFORT_DISPLAY_LABELS[settings.effortDisplay])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value="label">{t("Word (default)")}</SelectItem>
                    <SelectItem value="bars">{t("Bars")}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            }
          />
          <SettingsRow
            {...searchableSetting("math-rendering")}
            description="Typeset LaTeX math, such as $x^2$ or \[x^2\], in messages and Markdown previews. The composer keeps TeX source editable."
            resetAction={
              settings.mathRenderingEnabled !== DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled ? (
                <SettingResetButton
                  label="math rendering"
                  onClick={() =>
                    updateSettings({
                      mathRenderingEnabled: DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled,
                    })
                  }
                />
              ) : null
            }
            control={
              <Switch
                checked={settings.mathRenderingEnabled}
                onCheckedChange={(checked) =>
                  updateSettings({ mathRenderingEnabled: Boolean(checked) })
                }
                aria-label={t("Render math")}
              />
            }
          />
          <SettingsRow
            {...searchableSetting("web-media")}
            description="Off, an image, video or audio file from the web in a message loads only when you click it, so its host learns nothing until then."
            resetAction={
              settings.autoLoadWebMedia !== DEFAULT_UNIFIED_SETTINGS.autoLoadWebMedia ? (
                <SettingResetButton
                  label="web media"
                  onClick={() =>
                    updateSettings({
                      autoLoadWebMedia: DEFAULT_UNIFIED_SETTINGS.autoLoadWebMedia,
                    })
                  }
                />
              ) : null
            }
            control={
              <Switch
                checked={settings.autoLoadWebMedia}
                onCheckedChange={(checked) =>
                  updateSettings({ autoLoadWebMedia: Boolean(checked) })
                }
                aria-label={t("Load web images and media automatically")}
              />
            }
          />
          <SettingsRow
            {...searchableSetting("website-icons")}
            description="Show each site's icon beside links, preview tabs and tool calls. Icons come from Google or from the site itself; off, a generic icon shows and none is requested."
            resetAction={
              settings.websiteIconsEnabled !== DEFAULT_UNIFIED_SETTINGS.websiteIconsEnabled ? (
                <SettingResetButton
                  label="website icons"
                  onClick={() =>
                    updateSettings({
                      websiteIconsEnabled: DEFAULT_UNIFIED_SETTINGS.websiteIconsEnabled,
                    })
                  }
                />
              ) : null
            }
            control={
              <Switch
                checked={settings.websiteIconsEnabled}
                onCheckedChange={(checked) =>
                  updateSettings({ websiteIconsEnabled: Boolean(checked) })
                }
                aria-label={t("Website icons")}
              />
            }
          />
          <SettingsRow
            {...searchableSetting("composer-context")}
            description="Keep branch and worktree controls below the composer after a thread starts."
            resetAction={
              settings.persistComposerContextStrip !==
              DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip ? (
                <SettingResetButton
                  label="composer context"
                  onClick={() =>
                    updateSettings({
                      persistComposerContextStrip:
                        DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip,
                    })
                  }
                />
              ) : null
            }
            control={
              <Switch
                checked={settings.persistComposerContextStrip}
                onCheckedChange={(checked) =>
                  updateSettings({ persistComposerContextStrip: Boolean(checked) })
                }
                aria-label={t("Keep composer context visible in active threads")}
              />
            }
          />
          <ThreadDetailsItemsRow />
        </LookCard>
        <LayoutSettingsSection />
      </SettingsRowLayoutContext>
    </SettingsPageContainer>
  );
}
