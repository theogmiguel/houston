// A doc comment whose star-prefixed lines carry a copyright or permission notice. Anchoring on
// whole lines keeps a "/**" inside a string from matching.
const LICENCE_DOC_COMMENT =
  /^([ \t]*)\/\*\*(?=(?:\r?\n[ \t]*\*(?!\/)[^\n]*)*?(?:Copyright \(c\)|Permission is hereby granted))/gm;

/**
 * Marks licence notices written as doc comments (vendored code inside dependencies) as legal
 * comments, so a build that drops doc comments still ships them.
 */
export function keepLicenceComments() {
  return {
    name: "houston:keep-licence-comments",
    transform(code: string) {
      const marked = code.replace(LICENCE_DOC_COMMENT, "$1/*!");
      // Same length, so the module's existing source map still applies.
      return marked === code ? null : { code: marked, map: null };
    },
  };
}
