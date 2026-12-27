import { isDesktopHost } from "../../../../env";
import {
  BrowserAppearanceSetting,
  BrowserAutoShowFloatingPreviewSetting,
  BrowserDefaultProfileSetting,
  BrowserLinkTargetSetting,
  BrowserRecordingFrameRateSetting,
  BrowserRecordingInputSettings,
  BrowserSearchEngineSetting,
  BrowserViewportSetting,
  BrowserZoomSetting,
} from "../../IntegrationsSettings";
import { TabSection } from "../../shell/TabSection";
import { LinkRow } from "../../shell/LinkRow";
import { previewBridge } from "../../../preview/previewBridge";

export function BrowserSection() {
  const desktopOnly = !isDesktopHost;
  return (
    <TabSection id="browser">
      <BrowserLinkTargetSetting disabled={desktopOnly} />
      {/* Not desktop-only: web clients search from server-run browser tabs too. */}
      <BrowserSearchEngineSetting />
      <BrowserAutoShowFloatingPreviewSetting disabled={desktopOnly} />
      <BrowserDefaultProfileSetting disabled={desktopOnly} />
      <BrowserViewportSetting disabled={desktopOnly} />
      <BrowserZoomSetting disabled={desktopOnly} />
      <BrowserAppearanceSetting disabled={desktopOnly} />
      {previewBridge ? (
        <>
          <BrowserRecordingFrameRateSetting disabled={desktopOnly} />
          <BrowserRecordingInputSettings disabled={desktopOnly} />
        </>
      ) : null}
      <LinkRow id="browser" label="Browser profiles" to="/settings/browser" />
    </TabSection>
  );
}
