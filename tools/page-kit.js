// Runs in the page, in a script world of our own that the page can't reach. Playwright's injected script does the work
// (tools/playwright-parts.ts); these are the questions that tools/page-driver.ts asks it. One kit for each loaded page
// of each frame, also when the page goes away and comes back as it was: `seq` is in all its references.
// oxlint-disable-next-line no-unused-vars -- tools/page-driver.ts puts this file in a page and calls it there
const createKit = (InjectedScript, renderOutline, seq, isBorrowed) => {
  // In a tab of the person's, everything this adds to the page goes again, also if nobody comes back to say so. These
  // replace the functions in this script world only.
  const added = new AbortController();
  const observers = new Set();
  let alarm;
  const leave = () => {
    clearTimeout(alarm);
    added.abort();
    for (const observer of observers) observer.disconnect();
    globalThis.__pwCleanupScreenshot?.();
    delete globalThis.arcmodKit;
  };
  const stay = () => { clearTimeout(alarm); alarm = setTimeout(leave, 120_000); };
  if (isBorrowed) {
    const { addEventListener: add } = EventTarget.prototype;
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      const given = typeof options === "object" && options !== null ? options : { capture: options === true };
      add.call(this, type, listener, { ...given, signal: given.signal === undefined ? added.signal : AbortSignal.any([given.signal, added.signal]) });
    };
    globalThis.MutationObserver = class extends MutationObserver { constructor(changed) { super(changed); observers.add(this); } disconnect() { super.disconnect(); observers.delete(this); } };
    stay();
  }
  const injected = new InjectedScript(globalThis, {
    isUnderTest: false, sdkLanguage: "javascript", frameSeq: seq, testIdAttributeName: "data-testid", stableRafCount: 1,
    browserName: "chromium", shouldPrependErrorPrefix: false, isUtilityWorld: true, customEngines: [],
  });
  const matches = (selector) => injected.querySelectorAll(injected.parseSelector(selector), document);
  // Whether an event of the browser's own comes, from now until the function that this gives is called. The browser says
  // "done" for a click or key that it drops, such as in a page that isn't drawn.
  const listen = (types) => {
    let arrived = false;
    const saw = (event) => { if (event.isTrusted) arrived = true; };
    for (const type of types) addEventListener(type, saw, { capture: true, passive: true });
    return () => { for (const type of types) removeEventListener(type, saw, { capture: true }); return arrived; };
  };
  const clicks = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"], moves = ["pointermove", "mousemove"], typing = ["keydown", "keyup", "beforeinput", "input"];
  let interception, typed;
  const watches = new Map();
  const kit = {
    seq,
    outline() {
      const root = document.querySelector("body,frameset,:root:not(html)");
      if (root === null) return undefined;
      const { json, baseURI, iframeRefs, iframeDepths } = injected.ariaSnapshotJSON(root, { mode: "ai" });
      return { json, baseURI, frames: iframeRefs.filter((reference) => reference in iframeDepths) };
    },
    // `inside` has the outlines of the frames, by the reference of the element that shows each one.
    render(json, inside) {
      const merge = (nodes) => {
        for (const node of nodes) {
          if (typeof node === "string") continue;
          const found = node.role === "iframe" && Object.hasOwn(inside, node.ref ?? "") ? inside[node.ref] : undefined;
          if (found !== undefined) {
            node.baseURI = found.baseURI;
            if (found.json.length > 0) { delete node.text; node.children = found.json; }
          }
          merge(node.children ?? []);
        }
      };
      merge(json);
      return renderOutline(json);
    },
    referred(reference) {
      const element = injected._lastAriaSnapshotForQuery?.info.get(reference)?.element;
      return element?.isConnected ? element : undefined;
    },
    // The one element that fits, or how many do.
    only(selector) { const found = matches(selector); return found.length === 1 ? found[0] : undefined; },
    fitting(selector) { const found = matches(selector); return { count: found.length, first: found.slice(0, 5).map((element) => injected.previewNode(element)) }; },
    // One that's hidden by the page around it usually has no size. The driver asks that page too.
    shows(selector) { return (parent === self || (innerWidth > 1 && innerHeight > 1)) && matches(selector).some((element) => injected.utils.isElementVisible(element)); },
    isReady() { return document.readyState !== "loading" && document.body !== null; },
    // Ends at the next change on the page. By an observer and not by a clock, which the browser slows down in the background.
    async nextChange(key) {
      watches.get(key)?.();
      await new Promise((resolve) => {
        const end = () => { observer.disconnect(); if (watches.get(key) === end) watches.delete(key); resolve(); };
        const observer = new MutationObserver(end);
        watches.set(key, end);
        // Changes inside a shadow root don't reach the document around it.
        const watch = (root) => {
          observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
          for (const { shadowRoot } of root.querySelectorAll("*")) if (shadowRoot) watch(shadowRoot);
        };
        watch(document);
      });
    },
    forget(key) { watches.get(key)?.(); },
    isVisible(element) { return injected.utils.isElementVisible(element); },
    is(element, selector) { return element.matches(selector); },
    anyFilledIn(selector) { return matches(`css=${selector}`).some(({ value }) => value !== ""); },
    text(element) { return element.innerText ?? element.textContent ?? ""; },
    async state(element, wanted, frameVisible) { return await injected.checkElementStates(element, wanted, frameVisible); },
    isChecked(element) { const { received, isRadio } = injected.elementState(element, "checked"); return { received, isRadio: isRadio === true }; },
    scroll(element, how) { element.scrollIntoView({ ...how, behavior: "instant" }); },
    size() { return { width: innerWidth, height: innerHeight, x: scrollX, y: scrollY }; },
    fullSize() {
      const both = [document.body, document.documentElement].filter((element) => element !== null);
      const most = (...names) => Math.max(...both.flatMap((element) => names.map((name) => element[name])));
      return { width: most("scrollWidth", "offsetWidth", "clientWidth"), height: most("scrollHeight", "offsetHeight", "clientHeight") };
    },
    frameStyle(element) { return injected.describeIFrameStyle(element); },
    // What's at a point in place of the element, if something is.
    cover(element, point) { const hit = injected.expectHitTarget(point, element); return hit === "done" ? undefined : hit.hitTargetDescription; },
    // From here to release(), a click that would arrive at something else in this frame is stopped.
    guard(element, action, point) {
      const result = injected.setupHitTargetInterceptor(element, action, point, false);
      if (typeof result === "string") return result;
      let at = point && document.elementFromPoint(point.x, point.y);
      for (let inner; (inner = at?.shadowRoot?.elementFromPoint(point.x, point.y)) && inner !== at;) at = inner;
      const heard = listen(action === "hover" ? moves : clicks);
      // What's in a frame hears of it, and we don't.
      interception = { stop: result.stop, heard: () => heard() || (["IFRAME", "FRAME", "OBJECT", "EMBED"].includes(at?.tagName) ? undefined : false) };
      return undefined;
    },
    release() {
      const { stop, heard } = interception;
      interception = undefined;
      const [arrived, result] = [heard(), stop()];
      return { arrived, cover: result === "done" ? undefined : result.hitTargetDescription };
    },
    // The same for keys and text, from here to typed(). A page that was loaded since can't say, nor can one where a PDF has
    // the focus.
    listen() { typed?.(); typed = listen(typing); return true; },
    typed() { const heard = typed; typed = undefined; return heard === undefined || heard() || ["EMBED", "OBJECT"].includes(document.activeElement?.tagName); },
    async drawn() { await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }); },
    async fill(element, value, frameVisible) { return await injected.checkElementStates(element, ["visible", "enabled", "editable", "non-inert"], frameVisible) ?? injected.fill(element, value); },
    async choose(element, option, frameVisible) { return await injected.checkElementStates(element, ["visible", "enabled", "non-inert"], frameVisible) ?? injected.selectOptions(element, [{ valueOrLabel: option }]); },
    restore() { globalThis.__pwCleanupScreenshot?.(); },
    focus(element) { return injected.focusNode(element, true); },
    isFileField(element) { return element.nodeName === "INPUT" && element.type === "file"; },
    leave,
  };
  if (!isBorrowed) return kit;
  return Object.fromEntries(Object.entries(kit).map(([name, does]) => [name, typeof does !== "function" || does === leave ? does : (...given) => { stay(); return does(...given); }]));
};
