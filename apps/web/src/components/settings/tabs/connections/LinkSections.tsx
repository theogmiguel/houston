import type { ReactNode } from "react";

import { useSettingsSearchTarget } from "../../settingsLayout";
import { SettingsGroup } from "../../SettingsGroup";
import { LinkRow } from "../../shell/LinkRow";
import { findSettingsSection, settingsSectionDomId } from "../../shell/sections";
import type { SettingsSectionId } from "../../shell/sections";
import { TabSection } from "../../shell/TabSection";

export function ToolsSection() {
  return (
    <TabSection id="tools">
      <LinkRow label="MCP servers, skills, rules and plugins" to="/settings/tools" />
      <LinkRow label="Source control and issue trackers" to="/settings/source-control" />
    </TabSection>
  );
}

export function LocalModelsSection() {
  return (
    <TabSection id="local-models">
      <LinkRow label="Inference servers" to="/settings/inference" />
    </TabSection>
  );
}

/** A section that is only a way into another screen: one row, listed like any other section. */
function ScreenRow({ id, children }: { id: SettingsSectionId; children: ReactNode }) {
  const targetRef = useSettingsSearchTarget<HTMLDivElement>(settingsSectionDomId(id));
  return (
    <div
      ref={targetRef}
      id={settingsSectionDomId(id)}
      data-settings-section={id}
      tabIndex={-1}
      className="outline-none"
    >
      {children}
    </div>
  );
}

const SCREEN_ROWS = [
  { id: "machines", to: "/settings/machines" },
  { id: "devices", to: "/settings/devices" },
  { id: "task-sources", to: "/settings/task-sources" },
  { id: "access", to: "/settings/access" },
  { id: "secrets", to: "/settings/secrets" },
] as const;

export function ScreenSections() {
  return (
    <SettingsGroup className="rounded-(--r-group) border-(--card-edge)">
      {SCREEN_ROWS.map(({ id, to }) => {
        const { section } = findSettingsSection(id)!;
        return (
          <ScreenRow key={id} id={id}>
            <LinkRow label={section.title} icon={section.icon} to={to} />
          </ScreenRow>
        );
      })}
    </SettingsGroup>
  );
}
