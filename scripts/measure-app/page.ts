/**
 * The code each gate runs inside the renderer, kept as source so it needs no DOM types here.
 * A paint is stamped by a message posted from an animation frame, which runs right after it.
 */

const afterPaint = `(done) => requestAnimationFrame(() => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => done(performance.now());
  channel.port2.postMessage(0);
})`;

/** Records every keydown: Event Timing's duration, and the time until the frame after it. */
export const keyRecorder = `(() => {
  const state = { eventTiming: [], keyToPaint: [] };
  window.__perfKeys = state;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.name === "keydown") state.eventTiming.push(entry.duration);
    }
  });
  observer.observe({ type: "event", durationThreshold: 16 });
  const onKey = (event) => {
    const start = event.timeStamp;
    (${afterPaint})((at) => state.keyToPaint.push(at - start));
  };
  document.addEventListener("keydown", onKey, { capture: true });
  state.stop = () => {
    observer.takeRecords().forEach((entry) => {
      if (entry.name === "keydown") state.eventTiming.push(entry.duration);
    });
    observer.disconnect();
    document.removeEventListener("keydown", onKey, { capture: true });
    return { eventTiming: state.eventTiming, keyToPaint: state.keyToPaint };
  };
})()`;

/** True while one of these messages is on screen; a thread kept mounted but hidden does not count. */
export const anyMessageShown = (messageIds: ReadonlyArray<string>) => `(() => {
  const ids = new Set(${JSON.stringify(messageIds)});
  return [...document.querySelectorAll("[data-message-id]")].some(
    (element) =>
      ids.has(element.getAttribute("data-message-id")) &&
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
  );
})()`;

/** Times the next press until one of the thread's messages is visible on a painted frame. */
export const openRecorder = (messageIds: ReadonlyArray<string>) => `(() => {
  window.__perfOpen = undefined;
  document.addEventListener("pointerdown", (event) => {
    const start = event.timeStamp;
    const look = () => {
      if (!${anyMessageShown(messageIds)}) return void requestAnimationFrame(look);
      const channel = new MessageChannel();
      channel.port1.onmessage = () => { window.__perfOpen = performance.now() - start; };
      channel.port2.postMessage(0);
    };
    requestAnimationFrame(look);
  }, { capture: true, once: true });
})()`;

/** Empties the renderer's saved thread snapshots, so the next open asks the server again. */
export const clearThreadCache = `new Promise((resolve, reject) => {
  const request = indexedDB.open("houston:connection-runtime");
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const database = request.result;
    const transaction = database.transaction("thread", "readwrite");
    transaction.objectStore("thread").clear();
    transaction.oncomplete = () => { database.close(); resolve(true); };
    transaction.onerror = () => reject(transaction.error);
  };
})`;

/**
 * The nodes and elements of the document and its open shadow roots. Walking them forces no
 * layout, so a reading leaves hidden chats as they were.
 */
export const documentCounts = `(() => {
  let nodes = 0;
  let elements = 0;
  const walk = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL);
    for (let node = walker.currentNode; node; node = walker.nextNode()) {
      nodes += 1;
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      elements += 1;
      if (node.shadowRoot) walk(node.shadowRoot);
    }
  };
  walk(document);
  return { nodes, elements };
})()`;

/** How many chats are drawn, messages and all, in a tab nobody can see: a hidden body is inert. */
export const hiddenChatsDrawn = `document.querySelectorAll(
  "[data-layout-pane-body][inert] [data-layout-chat-tab]:has([data-message-id])",
).length`;
