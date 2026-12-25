#!/usr/bin/env node
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { MAC_FEED, mergeDirectory, mergeMacFeeds, parseFeed } from "./merge-update-manifests.mjs";

function feed(arch, { version = "1.2.3", releaseDate = "'2026-12-13T10:00:00.000Z'" } = {}) {
  return [
    `version: ${version}`,
    "files:",
    `  - url: Houston-${version}-${arch}.zip`,
    `    sha512: zip-${arch}==`,
    "    size: 100",
    "    blockMapSize: 7",
    `  - url: Houston-${version}-${arch}.dmg`,
    `    sha512: dmg-${arch}==`,
    "    size: 200",
    `path: Houston-${version}-${arch}.zip`,
    `sha512: zip-${arch}==`,
    `releaseDate: ${releaseDate}`,
    "",
  ].join("\n");
}

const named = (arch, text) => ({ arch, name: `latest-mac-${arch}.partial.yml`, text });

NodeTest.test("both arches' files land in one feed, x64 naming the legacy path", () => {
  const merged = mergeMacFeeds([
    named("arm64", feed("arm64", { releaseDate: "'2026-12-13T11:00:00.000Z'" })),
    named("x64", feed("x64")),
  ]);
  NodeAssert.equal(
    merged,
    [
      "version: 1.2.3",
      "files:",
      "  - url: Houston-1.2.3-x64.zip",
      "    sha512: zip-x64==",
      "    size: 100",
      "    blockMapSize: 7",
      "  - url: Houston-1.2.3-x64.dmg",
      "    sha512: dmg-x64==",
      "    size: 200",
      "  - url: Houston-1.2.3-arm64.zip",
      "    sha512: zip-arm64==",
      "    size: 100",
      "    blockMapSize: 7",
      "  - url: Houston-1.2.3-arm64.dmg",
      "    sha512: dmg-arm64==",
      "    size: 200",
      "path: Houston-1.2.3-x64.zip",
      "sha512: zip-x64==",
      "releaseDate: '2026-12-13T11:00:00.000Z'",
      "",
    ].join("\n"),
  );
  // The merged feed reads back in the same shape.
  NodeAssert.equal(parseFeed(merged, MAC_FEED).files.length, 4);
});

NodeTest.test("a feed missing one arch is refused by name", () => {
  NodeAssert.throws(
    () => mergeMacFeeds([named("arm64", feed("arm64"))]),
    /expected one macOS feed for each of arm64, x64, found arm64/,
  );
});

NodeTest.test("feeds from two versions are refused", () => {
  NodeAssert.throws(
    () =>
      mergeMacFeeds([
        named("x64", feed("x64")),
        named("arm64", feed("arm64", { version: "1.2.4" })),
      ]),
    /latest-mac-arm64\.partial\.yml is version 1\.2\.4, but latest-mac-x64\.partial\.yml is 1\.2\.3/,
  );
});

NodeTest.test("an unknown top-level key is refused rather than dropped", () => {
  NodeAssert.throws(
    () => parseFeed(`${feed("x64")}releaseNotes: hi\n`, "latest-mac-x64.partial.yml"),
    /latest-mac-x64\.partial\.yml:13: unexpected key "releaseNotes"/,
  );
});

NodeTest.test("the directory's partial feeds become latest-mac.yml", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-feeds-"));
  try {
    NodeFS.writeFileSync(NodePath.join(directory, "latest-mac-x64.partial.yml"), feed("x64"));
    NodeFS.writeFileSync(NodePath.join(directory, "latest-mac-arm64.partial.yml"), feed("arm64"));
    NodeFS.writeFileSync(NodePath.join(directory, "latest-linux.yml"), "version: 1.2.3\n");

    NodeAssert.equal(mergeDirectory(directory), NodePath.join(directory, MAC_FEED));
    NodeAssert.deepEqual(NodeFS.readdirSync(directory).sort(), ["latest-linux.yml", MAC_FEED]);
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

NodeTest.test("a release without macOS feeds is left untouched", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "houston-feeds-"));
  try {
    NodeFS.writeFileSync(NodePath.join(directory, "latest.yml"), "version: 1.2.3\n");
    NodeAssert.equal(mergeDirectory(directory), null);
    NodeAssert.deepEqual(NodeFS.readdirSync(directory), ["latest.yml"]);
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});
