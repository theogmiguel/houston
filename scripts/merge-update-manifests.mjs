#!/usr/bin/env node
// Joins the per-arch latest-mac-<arch>.partial.yml feeds each macOS build job uploads into the
// one latest-mac.yml electron-updater reads; it picks the zip whose URL contains "arm64" on
// Apple silicon and the other one on Intel.

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

export const MAC_FEED = "latest-mac.yml";
export const MAC_FEED_ARCHES = ["x64", "arm64"];
const PARTIAL_FEED = /^latest-mac-(?<arch>[A-Za-z0-9]+)\.partial\.yml$/;
const TOP_LEVEL = /^(?<key>[A-Za-z][A-Za-z0-9]*):(?:\s+(?<value>.*?))?\s*$/;
const ENTRY_START = /^ {2}- (?<key>[A-Za-z][A-Za-z0-9]*):\s+(?<value>.*?)\s*$/;
const ENTRY_FIELD = /^ {4}(?<key>[A-Za-z][A-Za-z0-9]*):\s+(?<value>.*?)\s*$/;
const KNOWN_KEYS = new Set(["version", "files", "path", "sha512", "releaseDate"]);

function unquote(value) {
  return value.replace(/^'(.*)'$/, "$1").replace(/^"(.*)"$/, "$1");
}

/** Reads the subset of YAML electron-builder writes for an update feed. */
export function parseFeed(text, name) {
  const feed = { top: new Map(), files: [] };
  let inFiles = false;
  let current = null;
  text.split("\n").forEach((line, index) => {
    if (line.trim() === "") return;
    const where = `${name}:${index + 1}`;
    const entryStart = ENTRY_START.exec(line);
    if (entryStart !== null && inFiles) {
      current = new Map([[entryStart.groups.key, entryStart.groups.value]]);
      feed.files.push(current);
      return;
    }
    const entryField = ENTRY_FIELD.exec(line);
    if (entryField !== null && current !== null) {
      current.set(entryField.groups.key, entryField.groups.value);
      return;
    }
    const top = TOP_LEVEL.exec(line);
    if (top === null) {
      throw new Error(
        `${where}: cannot read ${JSON.stringify(line)}; expected electron-builder's feed shape (top-level "key: value" lines and a "files:" list of "  - url: ..." entries)`,
      );
    }
    const { key, value } = top.groups;
    if (!KNOWN_KEYS.has(key)) {
      throw new Error(
        `${where}: unexpected key ${JSON.stringify(key)}; expected only ${[...KNOWN_KEYS].join(", ")}`,
      );
    }
    inFiles = key === "files";
    current = null;
    if (!inFiles) feed.top.set(key, value ?? "");
  });
  for (const key of ["version", "path", "sha512"]) {
    if (!feed.top.has(key)) throw new Error(`${name} has no ${key}; expected ${key}: <value>`);
  }
  if (feed.files.length === 0) throw new Error(`${name} lists no files; expected the zip and DMG`);
  for (const file of feed.files) {
    if (!file.has("url")) throw new Error(`${name} has a files entry without a url`);
  }
  return feed;
}

/** Joins one feed per arch; the x64 feed names the top-level path older updaters read. */
export function mergeMacFeeds(feeds) {
  const arches = feeds.map((feed) => feed.arch).sort();
  const expected = [...MAC_FEED_ARCHES].sort();
  if (arches.join(",") !== expected.join(",")) {
    throw new Error(
      `expected one macOS feed for each of ${expected.join(", ")}, found ${arches.join(", ") || "none"}`,
    );
  }
  const ordered = MAC_FEED_ARCHES.map((arch) => feeds.find((feed) => feed.arch === arch));
  const parsed = ordered.map((feed) => ({ ...feed, ...parseFeed(feed.text, feed.name) }));
  const [primary] = parsed;
  const version = unquote(primary.top.get("version"));
  for (const feed of parsed) {
    const found = unquote(feed.top.get("version"));
    if (found !== version) {
      throw new Error(
        `${feed.name} is version ${found}, but ${primary.name} is ${version}; both arches must come from one release`,
      );
    }
  }
  const urls = new Set();
  const files = [];
  for (const feed of parsed) {
    for (const file of feed.files) {
      const url = unquote(file.get("url"));
      if (urls.has(url)) throw new Error(`${url} is listed by more than one macOS feed`);
      urls.add(url);
      files.push(file);
    }
  }
  const releaseDates = parsed
    .map((feed) => feed.top.get("releaseDate"))
    .filter((value) => value !== undefined)
    .sort((left, right) => unquote(left).localeCompare(unquote(right)));

  const lines = [`version: ${primary.top.get("version")}`, "files:"];
  for (const file of files) {
    [...file].forEach(([key, value], index) => {
      lines.push(`${index === 0 ? "  - " : "    "}${key}: ${value}`);
    });
  }
  lines.push(`path: ${primary.top.get("path")}`, `sha512: ${primary.top.get("sha512")}`);
  if (releaseDates.length > 0) lines.push(`releaseDate: ${releaseDates.at(-1)}`);
  return `${lines.join("\n")}\n`;
}

/** Replaces the partial feeds in `directory` with latest-mac.yml; a run without them is a no-op. */
export function mergeDirectory(directory) {
  const partials = NodeFS.readdirSync(directory)
    .map((name) => ({ name, match: PARTIAL_FEED.exec(name) }))
    .filter((entry) => entry.match !== null);
  if (partials.length === 0) return null;
  const target = NodePath.join(directory, MAC_FEED);
  if (NodeFS.existsSync(target)) {
    throw new Error(
      `${target} already exists beside ${partials.map((entry) => entry.name).join(", ")}; expected only the per-arch feeds`,
    );
  }
  const merged = mergeMacFeeds(
    partials.map((entry) => ({
      arch: entry.match.groups.arch,
      name: entry.name,
      text: NodeFS.readFileSync(NodePath.join(directory, entry.name), "utf8"),
    })),
  );
  NodeFS.writeFileSync(target, merged);
  for (const entry of partials) NodeFS.rmSync(NodePath.join(directory, entry.name));
  return target;
}

if (
  NodeProcess.argv[1] !== undefined &&
  NodeURL.pathToFileURL(NodeProcess.argv[1]).href === import.meta.url
) {
  try {
    const directory = NodeProcess.argv[2];
    if (directory === undefined)
      throw new Error("usage: merge-update-manifests.mjs <artifacts-dir>");
    const written = mergeDirectory(directory);
    console.log(
      written === null
        ? `no per-arch macOS feeds in ${directory}; this release ships no macOS updater feed`
        : `wrote ${written}`,
    );
  } catch (error) {
    console.error(
      `[merge-update-manifests] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
