#!/usr/bin/env node
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeTest from "node:test";

import {
  formatPullRequestBody,
  summarizeModelChanges,
  translateUpstreamManifest,
  translateUpstreamText,
} from "./sync-model-manifest.mjs";

const BUNDLED_PATH = new URL("../../apps/server/src/provider/model-manifest.json", import.meta.url);

function upstreamShaped(manifest) {
  return {
    ...manifest,
    compatibility: manifest.compatibility.map((entry) =>
      Object.fromEntries(
        Object.entries(entry).map(([key, value]) => [
          key === "houstonCodeRange" ? "t3CodeRange" : key,
          value,
        ]),
      ),
    ),
  };
}

/** Upstream no longer lists grok; drops its entries from a copy of the bundled text. */
function withoutGrok(text) {
  const start = text.indexOf('    {\n      "driver": "grok"');
  const end = text.indexOf("\n    },\n", start) + "\n    },\n".length;
  NodeAssert.ok(start !== -1 && text.indexOf('"driver": "grok"', end) === -1);
  return `${text.slice(0, start)}${text.slice(end)}`;
}

function manifest(providers, compatibility = []) {
  return {
    version: 1,
    updatedAt: "2026-11-14T15:58:47Z",
    compatibility,
    currentModels: {},
    providers: Object.fromEntries(
      Object.entries(providers).map(([provider, slugs]) => [
        provider,
        { profiles: {}, models: slugs.map((slug) => ({ slug, name: slug, status: "current" })) },
      ]),
    ),
  };
}

NodeTest.test(
  "an upstream copy of the bundled manifest translates back to it, key order included",
  () => {
    const bundled = JSON.parse(NodeFS.readFileSync(BUNDLED_PATH, "utf8"));
    const translated = translateUpstreamManifest(upstreamShaped(bundled));
    NodeAssert.equal(JSON.stringify(translated), JSON.stringify(bundled));
  },
);

NodeTest.test("an upstream copy of the bundled file translates back to it byte for byte", () => {
  const bundled = NodeFS.readFileSync(BUNDLED_PATH, "utf8");
  const upstream = bundled.replaceAll('"houstonCodeRange":', '"t3CodeRange":');
  NodeAssert.notEqual(upstream, bundled);
  NodeAssert.equal(translateUpstreamText(upstream).text, bundled);
});

NodeTest.test("a t3CodeRange key outside compatibility entries is refused", () => {
  const upstream = manifest({ codex: ["gpt-6"] });
  upstream.providers.codex.models[0].name = '"t3CodeRange": x';
  upstream.providers.codex.profiles = { t3CodeRange: ">=0.0.1" };
  NodeAssert.throws(
    () => translateUpstreamText(JSON.stringify(upstream, null, 2)),
    /\$\.providers\.codex\.profiles\.t3CodeRange/,
  );
});

NodeTest.test("the upstream code range becomes the Houston code range in place", () => {
  const translated = translateUpstreamManifest(
    manifest({}, [{ driver: "codex", t3CodeRange: ">=0.0.46", ranges: [] }]),
  );
  NodeAssert.deepEqual(Object.keys(translated.compatibility[0]), [
    "driver",
    "houstonCodeRange",
    "ranges",
  ]);
  NodeAssert.equal(translated.compatibility[0].houstonCodeRange, ">=0.0.46");
});

NodeTest.test(
  "a compatibility entry without an upstream code range is refused with its index",
  () => {
    NodeAssert.throws(
      () => translateUpstreamManifest(manifest({}, [{ driver: "codex", ranges: [] }])),
      /compatibility\[0\] \(driver "codex"\) has no string t3CodeRange/,
    );
  },
);

NodeTest.test("an unknown top-level key is refused by name", () => {
  NodeAssert.throws(
    () => translateUpstreamManifest({ ...manifest({}), channels: {} }),
    /top-level key "channels"; expected only version, updatedAt, compatibility, currentModels, providers/,
  );
});

NodeTest.test("any other upstream-specific key is refused with its path", () => {
  const upstream = manifest({ codex: ["gpt-6"] });
  upstream.providers.codex.models[0].adapter = { codex: { t3MinVersion: "0.0.50" } };
  NodeAssert.throws(
    () => translateUpstreamManifest(upstream),
    /\$\.providers\.codex\.models\[0\]\.adapter\.codex\.t3MinVersion/,
  );
});

NodeTest.test("model changes list added and removed slugs per provider", () => {
  const before = manifest({ antigravity: ["gemini-3.8-flash-high"], codex: ["gpt-6"] });
  const after = manifest({
    antigravity: ["gemini-4-carbon", "gemini-3.8-flash-high"],
    grok: ["grok-5"],
  });
  NodeAssert.deepEqual(summarizeModelChanges(before, after), [
    { provider: "antigravity", added: ["gemini-4-carbon"], removed: [] },
    { provider: "codex", added: [], removed: ["gpt-6"] },
    { provider: "grok", added: ["grok-5"], removed: [] },
  ]);
});

NodeTest.test("the pull request body puts every upstream value in a code span", () => {
  const body = formatPullRequestBody({
    upstreamSha: "0123456789abcdef0123456789abcdef01234567",
    changes: [{ provider: "antigravity", added: ["gemini-4-carbon"], removed: ["gemini-3"] }],
  });
  NodeAssert.match(body, /- `antigravity`: added `gemini-4-carbon`; removed `gemini-3`/);
  NodeAssert.match(
    body,
    /https:\/\/github\.com\/pingdotgg\/t3code\/blob\/0123456789abcdef0123456789abcdef01234567\/apps\/server\/src\/provider\/model-manifest\.json/,
  );
  NodeAssert.match(body, /## Release notes\n\nNone/);
});

NodeTest.test("a body without model changes says only compatibility or metadata changed", () => {
  const body = formatPullRequestBody({
    upstreamSha: "0123456789abcdef0123456789abcdef01234567",
    changes: [],
  });
  NodeAssert.match(body, /No model was added or removed/);
});

NodeTest.test("a slug that could mention, link or break a code span is refused", () => {
  for (const slug of ["@team", "gpt`6", "a b", "x".repeat(129)]) {
    NodeAssert.throws(
      () =>
        formatPullRequestBody({
          upstreamSha: "0123456789abcdef0123456789abcdef01234567",
          changes: [{ provider: "codex", added: [slug], removed: [] }],
        }),
      /expected 1-128 characters of letters, digits and \._:\/\[\]-/,
    );
  }
});

NodeTest.test("an upstream commit that is not a full SHA is refused", () => {
  NodeAssert.throws(
    () => formatPullRequestBody({ upstreamSha: "main", changes: [] }),
    /upstream commit "main"; expected a 40-character hex SHA/,
  );
});

NodeTest.test(
  "a held compatibility entry keeps Houston's text while the rest follows upstream",
  () => {
    const bundled = NodeFS.readFileSync(BUNDLED_PATH, "utf8");
    const upstream = JSON.parse(bundled.replaceAll('"houstonCodeRange":', '"t3CodeRange":'));
    for (const entry of upstream.compatibility) {
      if (entry.driver === "antigravity") entry.recommendedRange = ">=1.5.1 <2";
      if (entry.driver === "cursor") entry.recommendedRange = ">=2026.06.01";
    }
    upstream.compatibility = upstream.compatibility.filter((entry) => entry.driver !== "grok");
    const { manifest, text } = translateUpstreamText(JSON.stringify(upstream, null, 2), bundled);
    const byDriver = new Map(manifest.compatibility.map((entry) => [entry.driver, entry]));
    const antigravity = (compatibility) =>
      compatibility.filter((entry) => entry.driver === "antigravity");
    NodeAssert.deepEqual(
      antigravity(manifest.compatibility),
      antigravity(JSON.parse(bundled).compatibility),
    );
    NodeAssert.equal(byDriver.get("cursor").recommendedRange, ">=2026.06.01");
    NodeAssert.deepEqual(JSON.parse(text), manifest);
  },
);

NodeTest.test(
  "a held driver's upstream entries, however many, become Houston's entries for it",
  () => {
    const bundled = NodeFS.readFileSync(BUNDLED_PATH, "utf8");
    const renamed = withoutGrok(bundled.replaceAll('"houstonCodeRange":', '"t3CodeRange":'));
    // Composed: upstream splits a driver by t3CodeRange, as it did for antigravity.
    const anchor = '"driver": "antigravity",';
    const close = renamed.indexOf("\n    }", renamed.indexOf(anchor)) + "\n    }".length;
    const split =
      ',\n    {\n      "driver": "antigravity",\n      "t3CodeRange": ">=0.1.10",\n' +
      '      "recommendedRange": ">=1.5.12 <2",\n' +
      '      "ranges": [{ "range": "<1.5.0", "status": "broken" }]\n    }';
    const upstream = `${renamed.slice(0, close)}${split}${renamed.slice(close)}`;
    NodeAssert.equal(
      JSON.parse(upstream).compatibility.length,
      JSON.parse(bundled).compatibility.length,
    );
    const { manifest, text } = translateUpstreamText(upstream, bundled);
    NodeAssert.equal(text, bundled);
    NodeAssert.deepEqual(manifest, JSON.parse(bundled));
  },
);

NodeTest.test("a held driver missing from Houston's manifest is refused with its count", () => {
  const houston = JSON.stringify(manifest({}, [{ driver: "codex", houstonCodeRange: "*" }]));
  const upstream = JSON.stringify(
    manifest({}, [{ driver: "antigravity", t3CodeRange: "*", ranges: [] }]),
  );
  NodeAssert.throws(
    () => translateUpstreamText(upstream, houston),
    /Houston manifest has 0 compatibility entries for held driver "antigravity"; expected at least 1/,
  );
});

NodeTest.test("a held driver missing from upstream's manifest is refused with its count", () => {
  const houston = JSON.stringify(
    manifest({}, [{ driver: "antigravity", houstonCodeRange: "*", ranges: [] }]),
  );
  const upstream = JSON.stringify(manifest({}, [{ driver: "codex", t3CodeRange: "*" }]));
  NodeAssert.throws(
    () => translateUpstreamText(upstream, houston),
    /Upstream manifest has 0 compatibility entries for held driver "antigravity"; expected at least 1/,
  );
});

NodeTest.test("the pull request body names each held driver and why", () => {
  const body = formatPullRequestBody({
    upstreamSha: "0123456789abcdef0123456789abcdef01234567",
    changes: [],
    held: ["antigravity"],
  });
  NodeAssert.match(body, /- `antigravity`: Houston splits these ranges at its own release/);
});

NodeTest.test("a Houston-only driver keeps its entries, in place, when upstream lists none", () => {
  const bundled = NodeFS.readFileSync(BUNDLED_PATH, "utf8");
  const upstream = withoutGrok(bundled.replaceAll('"houstonCodeRange":', '"t3CodeRange":'));
  const { manifest, text } = translateUpstreamText(upstream, bundled);
  NodeAssert.equal(text, bundled);
  NodeAssert.deepEqual(manifest, JSON.parse(bundled));
});

NodeTest.test("a Houston-only driver goes first when no driver before it is upstream", () => {
  const houston = JSON.stringify(
    manifest({}, [
      { driver: "grok", houstonCodeRange: "*", ranges: [] },
      { driver: "codex", houstonCodeRange: "*", ranges: [] },
      { driver: "antigravity", houstonCodeRange: "*", ranges: [] },
    ]),
    null,
    2,
  );
  const upstream = JSON.stringify(
    manifest({}, [
      { driver: "codex", t3CodeRange: ">=1", ranges: [] },
      { driver: "antigravity", t3CodeRange: ">=1", ranges: [] },
    ]),
    null,
    2,
  );
  const { manifest: translated } = translateUpstreamText(upstream, houston);
  NodeAssert.deepEqual(
    translated.compatibility.map((entry) => `${entry.driver}:${entry.houstonCodeRange}`),
    ["grok:*", "codex:>=1", "antigravity:*"],
  );
});

NodeTest.test("a Houston-only driver that upstream lists again is refused with its count", () => {
  const houston = JSON.stringify(
    manifest({}, [
      { driver: "grok", houstonCodeRange: "*", ranges: [] },
      { driver: "antigravity", houstonCodeRange: "*", ranges: [] },
    ]),
  );
  const upstream = JSON.stringify(
    manifest({}, [
      { driver: "grok", t3CodeRange: "*", ranges: [] },
      { driver: "antigravity", t3CodeRange: "*", ranges: [] },
    ]),
  );
  NodeAssert.throws(
    () => translateUpstreamText(upstream, houston),
    /Upstream manifest has 1 compatibility entries for Houston-only driver "grok"; expected 0/,
  );
});

NodeTest.test("the pull request body names each Houston-only driver and why", () => {
  const body = formatPullRequestBody({
    upstreamSha: "0123456789abcdef0123456789abcdef01234567",
    changes: [],
    houstonOnly: ["grok"],
  });
  NodeAssert.match(
    body,
    /drivers upstream does not list:\n\n- `grok`: upstream no longer lists Grok/,
  );
});

/** Compatibility entries every held and Houston-only driver needs, Houston's and upstream's. */
const HOUSTON_COMPATIBILITY = [
  { driver: "grok", houstonCodeRange: "*", ranges: [] },
  { driver: "antigravity", houstonCodeRange: "*", ranges: [] },
];
const UPSTREAM_COMPATIBILITY = [{ driver: "antigravity", t3CodeRange: "*", ranges: [] }];

NodeTest.test("a Codex model new to Houston without a minimum Codex version is refused", () => {
  const houston = JSON.stringify(manifest({ codex: ["gpt-6"] }, HOUSTON_COMPATIBILITY));
  const upstream = manifest({ codex: ["gpt-7", "gpt-6"] }, UPSTREAM_COMPATIBILITY);
  NodeAssert.throws(
    () => translateUpstreamText(JSON.stringify(upstream), houston),
    /Upstream Codex model "gpt-7" has no adapter\.codex\.minVersion, and Codex's model list gives minimal_client_version undefined/,
  );
});

NodeTest.test("a Codex model new to Houston with a minimum Codex version is taken", () => {
  const houston = JSON.stringify(manifest({ codex: ["gpt-6"] }, HOUSTON_COMPATIBILITY));
  const upstream = manifest({ codex: ["gpt-7", "gpt-6"] }, UPSTREAM_COMPATIBILITY);
  upstream.providers.codex.models[0].adapter = { codex: { minVersion: "0.177.3" } };
  const { manifest: translated } = translateUpstreamText(JSON.stringify(upstream), houston);
  NodeAssert.equal(translated.providers.codex.models[0].adapter.codex.minVersion, "0.177.3");
});

NodeTest.test("a new Codex model without a version takes it from Codex's model list", () => {
  const houston = JSON.stringify(manifest({ codex: ["gpt-6"] }, HOUSTON_COMPATIBILITY));
  const upstream = manifest({ codex: ["gpt-7", "gpt-6"] }, UPSTREAM_COMPATIBILITY);
  const { manifest: translated, codexMinVersions } = translateUpstreamText(
    JSON.stringify(upstream, null, 2),
    houston,
    { models: [{ slug: "gpt-7", minimal_client_version: "0.166.0" }] },
  );
  NodeAssert.deepEqual(translated.providers.codex.models[0].adapter, {
    codex: { minVersion: "0.166.0" },
  });
  // A model Houston already lists without a version is left as it is.
  NodeAssert.equal(translated.providers.codex.models[1].adapter, undefined);
  NodeAssert.deepEqual(codexMinVersions, [{ slug: "gpt-7", minVersion: "0.166.0" }]);
  NodeAssert.match(
    formatPullRequestBody({ upstreamSha: "a".repeat(40), changes: [], codexMinVersions }),
    /- `gpt-7`: `0\.166\.0`/,
  );
});

NodeTest.test("a later sync keeps the Codex version Houston committed", () => {
  const committed = manifest({ codex: ["gpt-7"] }, HOUSTON_COMPATIBILITY);
  committed.providers.codex.models[0].adapter = { codex: { minVersion: "0.166.0" } };
  const upstream = manifest({ codex: ["gpt-7"] }, UPSTREAM_COMPATIBILITY);
  const { text, codexMinVersions } = translateUpstreamText(
    JSON.stringify(upstream, null, 2),
    JSON.stringify(committed),
    { models: [] },
  );
  NodeAssert.equal(JSON.parse(text).providers.codex.models[0].adapter.codex.minVersion, "0.166.0");
  NodeAssert.deepEqual(codexMinVersions, []);
});

NodeTest.test("a malformed version in Codex's model list is refused", () => {
  const houston = JSON.stringify(manifest({ codex: ["gpt-6"] }, HOUSTON_COMPATIBILITY));
  const upstream = manifest({ codex: ["gpt-7"] }, UPSTREAM_COMPATIBILITY);
  NodeAssert.throws(
    () =>
      translateUpstreamText(JSON.stringify(upstream, null, 2), houston, {
        models: [{ slug: "gpt-7", minimal_client_version: "latest" }],
      }),
    /minimal_client_version "latest"; expected a version/,
  );
});
