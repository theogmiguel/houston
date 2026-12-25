import { TerminalShellSetting } from "../../TerminalShellSetting";
import { TabSection } from "../../shell/TabSection";

export function TerminalSection() {
  return (
    <TabSection id="terminal">
      <TerminalShellSetting />
    </TabSection>
  );
}
