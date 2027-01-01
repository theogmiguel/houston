/** Every address an element has carried since this was called, however briefly. */
export function watchAddresses() {
  const seen: string[] = [];
  const read = (node: Node) => {
    if (!(node instanceof Element)) return;
    for (const element of [node, ...node.querySelectorAll("*")]) {
      for (const name of ["src", "srcset", "poster", "style"]) {
        const value = element.getAttribute(name);
        if (value !== null) seen.push(value);
      }
    }
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") read(record.target);
      record.addedNodes.forEach(read);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true });
  return {
    carried: (url: string) => {
      for (const record of observer.takeRecords()) record.addedNodes.forEach(read);
      const bare = url.replace(/^https?:/, "");
      return seen.some((value) => value.includes(bare));
    },
    [Symbol.dispose]: () => observer.disconnect(),
  };
}

/**
 * Waits for a later request to the test server to be answered, so that one the page had already
 * made is over before a test asserts that it never happened.
 */
export async function laterRequestAnswered() {
  const image = new Image();
  image.src = `${window.location.origin}/icon-192.png?later=${uniqueQuery()}`;
  await image.decode();
}

/** A query no earlier run has used, so the browser cannot answer the address from its cache. */
export const uniqueQuery = () => crypto.getRandomValues(new Uint32Array(2)).join("-");
