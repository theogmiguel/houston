import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import { isPickerResizable, pickerContentHeight } from "./DesktopFrontendPicker.ts";
import { pickerHtml } from "./DesktopFrontendPages.ts";

describe("DesktopFrontendPicker window sizing", () => {
  it("is resizable only on Linux, where Wayland clips a fixed-size dialog", () => {
    assert.isTrue(isPickerResizable("linux"));
    assert.isFalse(isPickerResizable("darwin"));
    assert.isFalse(isPickerResizable("win32"));
  });

  it("grows a resizable picker to the content but never shrinks it", () => {
    assert.strictEqual(pickerContentHeight(420, 355, true), 420);
    assert.isUndefined(pickerContentHeight(380, 420, true));
    assert.isUndefined(pickerContentHeight(300, 600, true));
  });

  it("keeps a fixed picker exactly as tall as its content, within the limits", () => {
    assert.strictEqual(pickerContentHeight(420, 355, false), 420);
    assert.strictEqual(pickerContentHeight(380, 420, false), 380);
    assert.strictEqual(pickerContentHeight(100, 420, false), 355);
    assert.strictEqual(pickerContentHeight(900, 355, false), 480);
    assert.isUndefined(pickerContentHeight(355, 355, false));
  });
});

describe("DesktopFrontendPages picker", () => {
  const html = pickerHtml(
    "/a/very/long/path",
    "en",
    (text) => text,
    'Could not use "/a/very/long/path".',
  );

  // A long path in the error has no spaces to wrap at; without these rules it widens the whole
  // dialog past a narrow window and adds a horizontal scrollbar.
  it("lets a long unbroken error wrap inside a narrow window", () => {
    assert.match(html, /\.error \{[^}]*overflow-wrap: anywhere/);
  });

  it("lets the form column shrink below its widest word", () => {
    assert.match(html, /form:not\(\[hidden\]\) \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  });

  // The window is a fixed size and its content grows with an error message, so the buttons
  // stay in a footer outside the scrolling region rather than sliding out of view.
  it("keeps the actions outside the scrolling content", () => {
    assert.match(html, /form:not\(\[hidden\]\) \{[^}]*grid-template-rows: minmax\(0, 1fr\) auto/);
    assert.match(html, /\.main \{[^}]*overflow: auto/);
    assert.match(html, /\.main \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
    assert.match(html, /<\/div>\s*<footer>/);
    assert.notMatch(
      html.slice(html.indexOf('<div class="main">'), html.indexOf("</div>\n<footer>")),
      /<footer>/,
    );
  });
});
