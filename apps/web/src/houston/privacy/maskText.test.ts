import { describe, expect, it } from "vite-plus/test";

import { applyMaskSpans, createTextMasker, homeUserNameFromPath, originalOffset } from "./maskText";

const masker = createTextMasker({ accountNames: ["octocat", "theo", "theo@example.com"] });
const mask = masker.mask;

describe("home paths", () => {
  it.each([
    ["/home/theo/Houston", "~/Houston"],
    ["/Users/jane/Library/App Support", "~/Library/App Support"],
    ["/var/home/jane/src", "~/src"],
    ["/root/.config/tool", "~/.config/tool"],
    ["/mnt/c/Users/jane/Desktop", "~/Desktop"],
    ["C:\\Users\\jane\\repo\\file.ts", "~\\repo\\file.ts"],
    ["c:/Users/jane/repo", "~/repo"],
    ["cd /home/jane/app && ls", "cd ~/app && ls"],
    ['open "/home/jane/a b"', 'open "~/a b"'],
  ])("%s", (input, expected) => {
    expect(mask(input)).toBe(expected);
  });

  it("keeps paths outside a home directory", () => {
    expect(mask("/usr/local/bin/node /etc/hosts /srv/data")).toBe(
      "/usr/local/bin/node /etc/hosts /srv/data",
    );
  });

  it("does not treat a longer word as a home root", () => {
    expect(mask("/myhome/jane/x /rooted/y")).toBe("/myhome/jane/x /rooted/y");
  });

  it("masks the user name inside a home path once, not twice", () => {
    expect(mask("/home/theo/theo-notes")).toBe("~/theo-notes");
  });
});

describe("e-mail addresses", () => {
  it("masks an address in running text", () => {
    expect(mask("Contact jane.doe+tag@corp.example.co.uk today")).toBe("Contact ‹e-mail› today");
  });

  it("leaves a git remote address and a scoped package alone", () => {
    expect(mask("git@github.com:owner/repo.git @types/node")).toBe(
      "git@github.com:owner/repo.git @types/node",
    );
  });

  it("masks a known account address as an account", () => {
    expect(mask("by theo@example.com and other@example.com")).toBe("by ‹account› and ‹e-mail›");
  });
});

describe("account names", () => {
  it("masks a known login as a whole word, case-insensitively", () => {
    expect(mask("Reviewed by OctoCat, @octocat approved")).toBe(
      "Reviewed by ‹account›, @‹account› approved",
    );
  });

  it("does not mask a longer word or an identifier containing the login", () => {
    expect(mask("octocats octocat-bot my.octocat octocatx")).toBe(
      "octocats octocat-bot my.octocat octocatx",
    );
  });

  it("ignores names shorter than three characters", () => {
    const short = createTextMasker({ accountNames: ["al", "me"] });
    expect(short.mask("al and me")).toBe("al and me");
  });

  it("escapes regular expression characters in a name", () => {
    const odd = createTextMasker({ accountNames: ["a.b+c"] });
    expect(odd.mask("a.b+c and aXb+c")).toBe("‹account› and aXb+c");
  });
});

describe("tokens", () => {
  it.each([
    ["ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8", "‹token›"],
    ["gho_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8", "‹token›"],
    ["github_pat_" + "11ABCDEFG0abcdefghij_klmnopqrstuvwxyz0123456789", "‹token›"],
    ["sk-" + "proj-abcdefghijklmnopqrstuvwxyz012345", "‹token›"],
    ["sk-ant-" + "api03-abcdefghijklmnopqrstuvwxyz", "‹token›"],
    ["xoxb-" + "123456789012-abcdefghijklmnop", "‹token›"],
    ["xoxp-" + "123456789012-abcdefghijklmnop", "‹token›"],
    ["AKIA" + "IOSFODNN7EXAMPLE", "‹token›"],
  ])("%s", (input, expected) => {
    expect(mask(input)).toBe(expected);
  });

  it("keeps the label and masks the value after token=, key= and Bearer", () => {
    const secret = "Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA==";
    expect(mask(`curl -H "Authorization: Bearer ${secret}"`)).toBe(
      'curl -H "Authorization: Bearer ‹token›"',
    );
    expect(mask(`?token=${secret}&x=1`)).toBe("?token=‹token›&x=1");
    expect(mask(`API_KEY="${secret}"`)).toBe('API_KEY="‹token›"');
    expect(mask(`key: ${"0123456789abcdef".repeat(4)}`)).toBe("key: ‹token›");
  });

  it("leaves short values after token= alone", () => {
    expect(mask("token=abc123")).toBe("token=abc123");
  });

  it("leaves a git commit hash alone", () => {
    expect(mask("commit 8d78660fbb4cc30aa17e3c7e1c7bd89ee1d6a2f4")).toBe(
      "commit 8d78660fbb4cc30aa17e3c7e1c7bd89ee1d6a2f4",
    );
  });
});

describe("mixed text", () => {
  it("masks every kind in one string", () => {
    const token = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
    expect(mask(`/home/theo/Houston by octocat <jane@corp.io> ${token}`)).toBe(
      "~/Houston by ‹account› <‹e-mail›> ‹token›",
    );
  });

  it("returns the same string when nothing matches", () => {
    const text = "Plain text with no personal data in it.";
    expect(mask(text)).toBe(text);
  });

  it("is stable across calls", () => {
    const text = "/home/theo/a octocat";
    expect(mask(text)).toBe(mask(text));
    expect(masker.spans(text)).toBe(masker.spans(text));
  });
});

describe("offset mapping", () => {
  const original = "see /home/theo/x by octocat";
  const spans = masker.spans(original);
  const masked = applyMaskSpans(original, spans);

  it("masks the sample as expected", () => {
    expect(masked).toBe("see ~/x by ‹account›");
  });

  it("maps offsets outside markers one to one", () => {
    expect(originalOffset(spans, 0, "start")).toBe(0);
    expect(originalOffset(spans, 5, "start")).toBe(original.indexOf("/home/theo") + 10);
    expect(originalOffset(spans, masked.length, "end")).toBe(original.length);
  });

  it("snaps an offset inside a marker to keep the whole original value", () => {
    const inside = masked.indexOf("‹account›") + 3;
    expect(original.slice(originalOffset(spans, inside, "start"))).toBe("octocat");
    expect(original.slice(0, originalOffset(spans, inside, "end"))).toBe(original);
  });
});

describe("homeUserNameFromPath", () => {
  it.each([
    ["/home/theo/.houston/v2", "theo"],
    ["/Users/jane/Library", "jane"],
    ["C:\\Users\\jane\\AppData", "jane"],
    ["/srv/app", null],
  ])("%s", (path, expected) => {
    expect(homeUserNameFromPath(path)).toBe(expected);
  });
});
