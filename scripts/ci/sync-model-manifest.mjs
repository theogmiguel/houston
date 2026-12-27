#!/usr/bin/env node
// Translates the upstream model manifest into Houston's shape for the scheduled sync
// workflow. Anything the translation does not understand fails the run instead of
// reaching clients, which read the committed file from `main`.
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const UPSTREAM_REPOSITORY = "pingdotgg/t3code";
const MANIFEST_PATH = "apps/server/src/provider/model-manifest.json";
const TOP_LEVEL_KEYS = ["version", "updatedAt", "compatibility", "currentModels", "providers"];
const UPSTREAM_KEY = /t3/i;
// Every slug shipped so far fits; the bound keeps an upstream value from flooding the PR body.
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,127}$/;
const SHA = /^[0-9a-f]{40}$/;
const CODEX_VERSION = /^\d+\.\d+\.\d+$/;
/**
 * Compatibility entries Houston keeps instead of upstream's, with the reason shown in the pull
 * request. Remove a driver once Houston has ported the code its upstream ranges depend on.
 */
export const HELD_COMPATIBILITY = new Map([
  [
    "antigravity",
    "Houston splits these ranges at its own release that moved to the `agy acp` CLI launch (after 0.22.3); upstream's split at its 0.1.10 does not map onto Houston versions, so port upstream's agy ranges into the later entry by hand.",
  ],
]);
/**
 * Drivers whose compatibility entries exist only in Houston's manifest, with the reason shown in
 * the pull request. Houston's entries stay at their place; upstream shipping one again fails the
 * run so a maintainer decides between holding Houston's entries and taking upstream's.
 */
export const HOUSTON_ONLY_COMPATIBILITY = new Map([
  ["grok", "upstream no longer lists Grok, which Houston still runs over ACP."],
]);

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUpstreamKeys(value, path) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectUpstreamKeys(item, `${path}[${index}]`));
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const childPath = `${path}.${key}`;
    if (UPSTREAM_KEY.test(key)) {
      throw new Error(
        `Upstream manifest has key ${childPath}; expected no upstream-specific key outside compatibility[].t3CodeRange. Teach scripts/ci/sync-model-manifest.mjs its Houston equivalent.`,
      );
    }
    rejectUpstreamKeys(child, childPath);
  }
}

export function translateUpstreamManifest(upstream) {
  if (!isRecord(upstream)) {
    throw new Error(`Upstream manifest is ${JSON.stringify(upstream)}; expected a JSON object`);
  }
  for (const key of Object.keys(upstream)) {
    if (!TOP_LEVEL_KEYS.includes(key)) {
      throw new Error(
        `Upstream manifest has top-level key "${key}"; expected only ${TOP_LEVEL_KEYS.join(", ")}`,
      );
    }
  }
  if (!Array.isArray(upstream.compatibility) || !isRecord(upstream.providers)) {
    throw new Error(
      "Upstream manifest lacks a compatibility array or a providers object; expected both",
    );
  }
  const compatibility = upstream.compatibility.map((entry, index) => {
    if (!isRecord(entry) || typeof entry.t3CodeRange !== "string") {
      throw new Error(
        `Upstream manifest compatibility[${index}] (driver ${JSON.stringify(entry?.driver)}) has no string t3CodeRange; expected one per entry`,
      );
    }
    // Houston versions run ahead of upstream's, so every upstream range Houston has
    // ported applies as written; the reviewer drops one whose code was not ported.
    return Object.fromEntries(
      Object.entries(entry).map(([key, value]) => [
        key === "t3CodeRange" ? "houstonCodeRange" : key,
        value,
      ]),
    );
  });
  const translated = { ...upstream, compatibility };
  rejectUpstreamKeys(translated, "$");
  return translated;
}

/** Start and end offsets of each top-level object in the manifest's compatibility array. */
function compatibilitySpans(text) {
  const key = text.indexOf('"compatibility"');
  const start = key === -1 ? -1 : text.indexOf("[", key);
  if (start === -1) {
    throw new Error("Manifest text has no compatibility array; expected one");
  }
  const spans = [];
  let depth = 0;
  let inString = false;
  let objectStart = -1;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (char === "\\") index++;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "[" || char === "{") {
      if (depth === 1 && char === "{") objectStart = index;
      depth++;
    } else if (char === "]" || char === "}") {
      depth--;
      if (depth === 1 && char === "}") spans.push([objectStart, index + 1]);
      if (depth === 0) return spans;
    }
  }
  throw new Error("Manifest compatibility array is not closed; expected valid JSON");
}

/** Indexes into `spans` of the compatibility entries for `driver`. */
function driverSpanIndexes(text, spans, driver) {
  return spans.flatMap(([start, end], index) =>
    JSON.parse(text.slice(start, end)).driver === driver ? [index] : [],
  );
}

/** Offset just past the JSON object that `index` lies directly in. */
function objectEnd(text, index) {
  let depth = 1;
  let inString = false;
  for (let at = index; at < text.length; at++) {
    const char = text[at];
    if (inString) {
      if (char === "\\") at++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return at + 1;
  }
  throw new Error("Manifest model is not closed; expected valid JSON");
}

/**
 * A Codex model new to Houston must name the oldest Codex runtime that serves it, so an older
 * managed runtime shows an update hint instead of silently missing the model. Where upstream
 * leaves it out, Houston's committed version stays, and a new model takes the
 * `minimal_client_version` from Codex's own model list. `manifest` is changed in place.
 */
function fillCodexMinVersions(text, manifest, current, codexModels) {
  const committed = new Map(
    (current.providers?.codex?.models ?? []).map((model) => [
      model.slug,
      model.adapter?.codex?.minVersion,
    ]),
  );
  const listed = new Map(
    (Array.isArray(codexModels?.models) ? codexModels.models : []).map((model) => [
      model.slug,
      model.minimal_client_version,
    ]),
  );
  const filled = [];
  let output = text;
  for (const model of manifest.providers?.codex?.models ?? []) {
    const own = model.adapter?.codex?.minVersion;
    if (typeof own === "string" && own.length > 0) continue;
    const isKnown = committed.has(model.slug);
    const minVersion = isKnown ? committed.get(model.slug) : listed.get(model.slug);
    if (isKnown && minVersion === undefined) continue;
    if (typeof minVersion !== "string" || !CODEX_VERSION.test(minVersion) || model.adapter) {
      throw new Error(
        `Upstream Codex model ${JSON.stringify(model.slug)} has no adapter.codex.minVersion, and Codex's model list gives minimal_client_version ${JSON.stringify(listed.get(model.slug))}; expected a version such as "0.177.3" from one of them. Add it upstream, or hold the sync until it is there.`,
      );
    }
    model.adapter = { codex: { minVersion } };
    const models = output.indexOf(
      '"models"',
      output.indexOf('"codex"', output.indexOf('"providers"')),
    );
    const slug = output.indexOf(`"slug": ${JSON.stringify(model.slug)}`, models);
    if (models === -1 || slug === -1) {
      throw new Error(
        `Upstream manifest text has no "slug": ${JSON.stringify(model.slug)} under providers.codex.models; expected one`,
      );
    }
    const end = objectEnd(output, slug);
    const body = output.slice(0, end - 1).trimEnd();
    const closing = output.slice(body.length);
    output = `${body}, "adapter": ${JSON.stringify(model.adapter)}${closing}`;
    if (!isKnown) filled.push({ slug: model.slug, minVersion });
  }
  return { text: output, filled };
}

/**
 * Renames keys in the upstream text rather than re-serialising the object, so the
 * formatter's layout survives and the pull request diff shows only real changes. Each held
 * driver's upstream entries, however many, become Houston's entries for it from
 * `currentText`, the committed file, in their order and at the position of upstream's first.
 */
export function translateUpstreamText(text, currentText, codexModels) {
  const translated = translateUpstreamManifest(JSON.parse(text));
  let output = text.replaceAll('"t3CodeRange":', '"houstonCodeRange":');
  if (!output.endsWith("\n")) output = `${output}\n`;
  const expected = { ...translated, compatibility: [...translated.compatibility] };
  for (const driver of currentText === undefined ? [] : HELD_COMPATIBILITY.keys()) {
    const currentSpans = compatibilitySpans(currentText);
    const heldIndexes = driverSpanIndexes(currentText, currentSpans, driver);
    if (heldIndexes.length === 0) {
      throw new Error(
        `Houston manifest has 0 compatibility entries for held driver "${driver}"; expected at least 1`,
      );
    }
    const spans = compatibilitySpans(output);
    const indexes = driverSpanIndexes(output, spans, driver);
    if (indexes.length === 0) {
      throw new Error(
        `Upstream manifest has 0 compatibility entries for held driver "${driver}"; expected at least 1`,
      );
    }
    const heldEntries = heldIndexes.map((index) => currentText.slice(...currentSpans[index]));
    // The formatter puts the same separator between every pair of entries.
    const separator =
      currentSpans.length > 1
        ? currentText.slice(currentSpans[0][1], currentSpans[1][0])
        : ",\n    ";
    const held = heldEntries.join(separator);
    // Later entries go first, each with the separator before it, so earlier offsets stay valid.
    for (const index of indexes.slice(1).toReversed()) {
      output = `${output.slice(0, spans[index - 1][1])}${output.slice(spans[index][1])}`;
    }
    const [start, end] = spans[indexes[0]];
    output = `${output.slice(0, start)}${held}${output.slice(end)}`;
    const first = expected.compatibility.findIndex((entry) => entry.driver === driver);
    expected.compatibility = expected.compatibility.flatMap((entry, index) =>
      index === first
        ? heldEntries.map((entry) => JSON.parse(entry))
        : entry.driver === driver
          ? []
          : [entry],
    );
  }
  for (const driver of currentText === undefined ? [] : HOUSTON_ONLY_COMPATIBILITY.keys()) {
    const currentSpans = compatibilitySpans(currentText);
    const keptIndexes = driverSpanIndexes(currentText, currentSpans, driver);
    if (keptIndexes.length === 0) {
      throw new Error(
        `Houston manifest has 0 compatibility entries for Houston-only driver "${driver}"; expected at least 1`,
      );
    }
    const spans = compatibilitySpans(output);
    const upstreamCount = driverSpanIndexes(output, spans, driver).length;
    if (upstreamCount > 0) {
      throw new Error(
        `Upstream manifest has ${upstreamCount} compatibility entries for Houston-only driver "${driver}"; expected 0. Move it to HELD_COMPATIBILITY or drop it from HOUSTON_ONLY_COMPATIBILITY in scripts/ci/sync-model-manifest.mjs`,
      );
    }
    if (spans.length === 0) {
      throw new Error("Upstream manifest has 0 compatibility entries; expected at least 1");
    }
    const keptEntries = keptIndexes.map((index) => currentText.slice(...currentSpans[index]));
    const separator =
      currentSpans.length > 1
        ? currentText.slice(currentSpans[0][1], currentSpans[1][0])
        : ",\n    ";
    // Houston's entries follow the nearest driver before them in Houston's file that upstream
    // still lists, or open the array when there is none.
    const outputDrivers = spans.map(([start, end]) => JSON.parse(output.slice(start, end)).driver);
    let anchor = -1;
    for (let index = keptIndexes[0] - 1; index >= 0 && anchor === -1; index--) {
      const previous = JSON.parse(currentText.slice(...currentSpans[index])).driver;
      anchor = outputDrivers.lastIndexOf(previous);
    }
    const kept = keptEntries.join(separator);
    output =
      anchor === -1
        ? `${output.slice(0, spans[0][0])}${kept}${separator}${output.slice(spans[0][0])}`
        : `${output.slice(0, spans[anchor][1])}${separator}${kept}${output.slice(spans[anchor][1])}`;
    expected.compatibility.splice(anchor + 1, 0, ...keptEntries.map((entry) => JSON.parse(entry)));
  }
  let codexMinVersions = [];
  if (currentText !== undefined) {
    const gated = fillCodexMinVersions(output, expected, JSON.parse(currentText), codexModels);
    output = gated.text;
    codexMinVersions = gated.filled;
  }
  if (JSON.stringify(JSON.parse(output)) !== JSON.stringify(expected)) {
    throw new Error(
      "Editing the upstream text changed more than its compatibility entries and Codex minimum versions; expected only those",
    );
  }
  return { manifest: expected, text: output, codexMinVersions };
}

function modelSlugs(manifest, provider) {
  const models = manifest.providers?.[provider]?.models;
  return Array.isArray(models) ? models.map((model) => model.slug) : [];
}

export function summarizeModelChanges(before, after) {
  const providers = [
    ...new Set([...Object.keys(before.providers ?? {}), ...Object.keys(after.providers ?? {})]),
  ].toSorted();
  return providers.flatMap((provider) => {
    const was = modelSlugs(before, provider);
    const is = modelSlugs(after, provider);
    const added = is.filter((slug) => !was.includes(slug));
    const removed = was.filter((slug) => !is.includes(slug));
    return added.length === 0 && removed.length === 0 ? [] : [{ provider, added, removed }];
  });
}

function code(value) {
  if (typeof value !== "string" || !SLUG.test(value)) {
    throw new Error(
      `Upstream value ${JSON.stringify(value)} cannot go into the pull request body; expected 1-128 characters of letters, digits and ._:/[]-`,
    );
  }
  return `\`${value}\``;
}

export function formatPullRequestBody({
  upstreamSha,
  changes,
  held = [],
  houstonOnly = [],
  codexMinVersions = [],
}) {
  if (!SHA.test(upstreamSha)) {
    throw new Error(`Got upstream commit "${upstreamSha}"; expected a 40-character hex SHA`);
  }
  const source = `https://github.com/${UPSTREAM_REPOSITORY}/blob/${upstreamSha}/${MANIFEST_PATH}`;
  const lines = changes.map(({ provider, added, removed }) => {
    const parts = [];
    if (added.length > 0) parts.push(`added ${added.map(code).join(", ")}`);
    if (removed.length > 0) parts.push(`removed ${removed.map(code).join(", ")}`);
    return `- ${code(provider)}: ${parts.join("; ")}`;
  });
  return [
    "## What changed",
    "",
    `Syncs \`${MANIFEST_PATH}\` with the [upstream manifest](${source}). Each compatibility entry's \`t3CodeRange\` becomes \`houstonCodeRange\`; any other difference is listed below.`,
    "",
    ...(lines.length > 0
      ? lines
      : ["No model was added or removed; compatibility ranges or model metadata changed."]),
    ...(held.length > 0
      ? [
          "",
          "Kept Houston's compatibility entry instead of upstream's for:",
          "",
          ...held.map((driver) => `- ${code(driver)}: ${HELD_COMPATIBILITY.get(driver)}`),
        ]
      : []),
    ...(houstonOnly.length > 0
      ? [
          "",
          "Kept Houston's compatibility entries for drivers upstream does not list:",
          "",
          ...houstonOnly.map(
            (driver) => `- ${code(driver)}: ${HOUSTON_ONLY_COMPATIBILITY.get(driver)}`,
          ),
        ]
      : []),
    ...(codexMinVersions.length > 0
      ? [
          "",
          "Upstream names no minimum Codex version for these models, so it comes from [Codex's model list](https://github.com/openai/codex/blob/main/codex-rs/models-manager/models.json):",
          "",
          ...codexMinVersions.map(({ slug, minVersion }) => `- ${code(slug)}: ${code(minVersion)}`),
        ]
      : []),
    "",
    "## Why",
    "",
    "Clients read this file from `main` within an hour of a merge, so the model picker follows upstream without a release.",
    "",
    "## Review",
    "",
    "- A model or compatibility range upstream added may depend on adapter code Houston has not ported. Check the upstream history of the file before merging and drop entries Houston cannot serve.",
    "- Merging publishes the change to every client.",
    "",
    "## Release notes",
    "",
    "None",
    "",
  ].join("\n");
}

function main() {
  const { values } = NodeUtil.parseArgs({
    options: {
      upstream: { type: "string" },
      "codex-models": { type: "string" },
      target: { type: "string" },
      "upstream-sha": { type: "string" },
      body: { type: "string" },
    },
  });
  for (const name of ["upstream", "codex-models", "target", "upstream-sha", "body"]) {
    if (values[name] === undefined) {
      throw new Error(
        `Missing --${name}; expected --upstream <file> --codex-models <file> --target <file> --upstream-sha <sha> --body <file>`,
      );
    }
  }
  const currentText = NodeFS.readFileSync(values.target, "utf8");
  const {
    manifest: after,
    text,
    codexMinVersions,
  } = translateUpstreamText(
    NodeFS.readFileSync(values.upstream, "utf8"),
    currentText,
    JSON.parse(NodeFS.readFileSync(values["codex-models"], "utf8")),
  );
  const body = formatPullRequestBody({
    upstreamSha: values["upstream-sha"],
    changes: summarizeModelChanges(JSON.parse(currentText), after),
    held: [...HELD_COMPATIBILITY.keys()],
    houstonOnly: [...HOUSTON_ONLY_COMPATIBILITY.keys()],
    codexMinVersions,
  });
  NodeFS.writeFileSync(values.target, text);
  NodeFS.writeFileSync(values.body, body);
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) main();
