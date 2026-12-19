import { applyMaskSpans, originalOffset, type MaskSpan, type TextMasker } from "./maskText";

/**
 * Masks the text React drew, in place, and keeps the original of every node it changed.
 *
 * React writes a text node only when its string changes, and the observer masks that new value
 * at once, so what React believes it drew and what the page shows stay consistent: turning the
 * masker off writes every original back.
 */

// Editable surfaces keep their real text: masking a draft would corrupt what the user types.
const SKIP_SELECTOR =
  'script,style,textarea,input,[contenteditable]:not([contenteditable="false"])';
const MASKED_ATTRIBUTES = ["title", "aria-label"] as const;
const ATTRIBUTE_SELECTOR = MASKED_ATTRIBUTES.map((name) => `[${name}]`).join(",");

interface TextEntry {
  readonly original: string;
  readonly masked: string;
  readonly spans: ReadonlyArray<MaskSpan>;
}
interface AttributeEntry {
  readonly original: string;
  readonly masked: string;
}

const textEntries = new WeakMap<Text, TextEntry>();
const attributeEntries = new WeakMap<Element, Map<string, AttributeEntry>>();

function isSkipped(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  // A direct child of a shadow root has no parent element and sits outside any editable surface.
  return element !== null && element.closest(SKIP_SELECTOR) !== null;
}

function maskTextNode(node: Text, masker: TextMasker): void {
  if (isSkipped(node)) {
    restoreTextNode(node);
    return;
  }
  const entry = textEntries.get(node);
  // Our own write, or a re-render that left the masked value in place.
  if (entry !== undefined && node.data === entry.masked) return;
  const original = node.data;
  const spans = masker.spans(original);
  if (spans.length === 0) {
    textEntries.delete(node);
    return;
  }
  const masked = applyMaskSpans(original, spans);
  textEntries.set(node, { original, masked, spans });
  node.data = masked;
}

function restoreTextNode(node: Text): void {
  const entry = textEntries.get(node);
  if (entry === undefined) return;
  textEntries.delete(node);
  if (node.data === entry.masked) node.data = entry.original;
}

function maskAttribute(element: Element, name: string, masker: TextMasker): void {
  const value = element.getAttribute(name);
  if (value === null || isSkipped(element)) return;
  const entries = attributeEntries.get(element);
  const entry = entries?.get(name);
  if (entry !== undefined && value === entry.masked) return;
  const spans = masker.spans(value);
  if (spans.length === 0) {
    entries?.delete(name);
    return;
  }
  const masked = applyMaskSpans(value, spans);
  const next = entries ?? new Map<string, AttributeEntry>();
  next.set(name, { original: value, masked });
  attributeEntries.set(element, next);
  element.setAttribute(name, masked);
}

function restoreAttributes(element: Element): void {
  const entries = attributeEntries.get(element);
  if (entries === undefined) return;
  attributeEntries.delete(element);
  for (const [name, entry] of entries) {
    if (element.getAttribute(name) === entry.masked) element.setAttribute(name, entry.original);
  }
}

function eachTextNode(root: Node, visit: (node: Text) => void): void {
  if (root.nodeType === Node.TEXT_NODE) {
    visit(root as Text);
    return;
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    visit(node as Text);
  }
}

function eachAttributeHolder(root: Node, visit: (element: Element) => void): void {
  if (root instanceof Element && root.matches(ATTRIBUTE_SELECTOR)) visit(root);
  if (!("querySelectorAll" in root)) return;
  for (const element of (root as ParentNode).querySelectorAll(ATTRIBUTE_SELECTOR)) visit(element);
}

function maskTree(root: Node, masker: TextMasker): void {
  eachTextNode(root, (node) => maskTextNode(node, masker));
  eachAttributeHolder(root, (element) => {
    for (const name of MASKED_ATTRIBUTES) maskAttribute(element, name, masker);
  });
}

function restoreTree(root: Node): void {
  eachTextNode(root, restoreTextNode);
  eachAttributeHolder(root, restoreAttributes);
}

function eachShadowRoot(root: Node, visit: (shadowRoot: ShadowRoot) => void): void {
  if (root instanceof Element && root.shadowRoot !== null) visit(root.shadowRoot);
  if (!("querySelectorAll" in root)) return;
  for (const element of (root as ParentNode).querySelectorAll("*")) {
    if (element.shadowRoot !== null) visit(element.shadowRoot);
  }
}

// Diff, file and tree viewers draw inside open shadow roots, which an observer on the document
// cannot see into. While any masker runs, a root attached later is handed to each of them.
const shadowRootAdopters = new Set<(shadowRoot: ShadowRoot) => void>();
let originalAttachShadow: Element["attachShadow"] | null = null;

function trackShadowRoots(adopt: (shadowRoot: ShadowRoot) => void): () => void {
  if (shadowRootAdopters.size === 0) {
    const original = Element.prototype.attachShadow;
    originalAttachShadow = original;
    Element.prototype.attachShadow = function attachShadow(this: Element, init: ShadowRootInit) {
      const shadowRoot = original.call(this, init);
      if (init.mode === "open") for (const adopter of shadowRootAdopters) adopter(shadowRoot);
      return shadowRoot;
    };
  }
  shadowRootAdopters.add(adopt);
  return () => {
    shadowRootAdopters.delete(adopt);
    if (shadowRootAdopters.size === 0 && originalAttachShadow !== null) {
      Element.prototype.attachShadow = originalAttachShadow;
      originalAttachShadow = null;
    }
  };
}

export interface DomMasker {
  /** Writes every original back and stops observing. */
  readonly stop: () => void;
}

/**
 * Masks each root and every open shadow root inside them now, and keeps masking what React adds
 * or changes until `stop()`.
 */
export function startDomMasker(roots: ReadonlyArray<Node>, masker: TextMasker): DomMasker {
  const stops = new Map<Node, () => void>();

  const observe = (node: Node): void => {
    if (stops.has(node)) return;
    maskTree(node, masker);
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "characterData") {
          if (record.target.nodeType === Node.TEXT_NODE) {
            maskTextNode(record.target as Text, masker);
          }
        } else if (record.type === "attributes") {
          if (record.target instanceof Element && record.attributeName !== null) {
            maskAttribute(record.target, record.attributeName, masker);
          }
        } else {
          for (const added of record.addedNodes) {
            maskTree(added, masker);
            eachShadowRoot(added, observe);
          }
        }
      }
    });
    observer.observe(node, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...MASKED_ATTRIBUTES],
    });
    stops.set(node, () => {
      observer.disconnect();
      restoreTree(node);
    });
    eachShadowRoot(node, observe);
  };

  for (const root of roots) observe(root);
  const untrack = trackShadowRoots(observe);
  return {
    stop: () => {
      untrack();
      for (const stop of stops.values()) stop();
      stops.clear();
    },
  };
}

interface SelectionEdit {
  /** The masked text as the selection reads it. */
  readonly shown: string;
  readonly original: string;
}

/**
 * The current selection with the original values in place of the markers, so a manual copy
 * matches what the copy buttons produce. Null when the selection holds no masked text, or when
 * the selected text cannot be matched back to its nodes (the caller then leaves the copy alone).
 */
export function selectionTextWithOriginals(
  selection: Selection,
): { readonly text: string; readonly html: string } | null {
  if (selection.rangeCount === 0 || selection.isCollapsed) return null;
  const edits: SelectionEdit[] = [];
  const htmls: string[] = [];
  for (let index = 0; index < selection.rangeCount; index++) {
    const part = rangeOriginals(selection.getRangeAt(index));
    if (part === null) return null;
    edits.push(...part.edits);
    htmls.push(part.html);
  }
  if (edits.length === 0) return null;

  // The browser decides how blocks and spaces read in the selection's text, so the originals go
  // into that text where each masked node's text sits, in order.
  const shown = selection.toString();
  let cursor = 0;
  let text = "";
  for (const edit of edits) {
    const at = shown.indexOf(edit.shown, cursor);
    if (at < 0) return null;
    text += shown.slice(cursor, at) + edit.original;
    cursor = at + edit.shown.length;
  }
  return { text: text + shown.slice(cursor), html: htmls.join("") };
}

function rangeOriginals(range: Range): { edits: SelectionEdit[]; html: string } | null {
  const fragment = range.cloneContents();
  const clones: Text[] = [];
  eachTextNode(fragment, (node) => clones.push(node));
  const nodes: Text[] = [];
  eachTextNode(range.commonAncestorContainer, (node) => {
    if (range.intersectsNode(node)) nodes.push(node);
  });
  if (clones.length !== nodes.length) return null;

  const edits: SelectionEdit[] = [];
  nodes.forEach((node, position) => {
    const entry = textEntries.get(node);
    if (entry === undefined) return;
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.data.length;
    const original = entry.original.slice(
      originalOffset(entry.spans, from, "start"),
      originalOffset(entry.spans, to, "end"),
    );
    clones[position]!.data = original;
    edits.push({ shown: node.data.slice(from, to), original });
  });
  const holder = document.createElement("div");
  holder.append(fragment);
  return { edits, html: holder.innerHTML };
}
