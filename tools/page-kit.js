// Runs in the page, in a script world of our own that the page can't reach. Playwright's injected script does the work
// (tools/playwright-parts.ts); these are the questions that tools/page-driver.ts asks it. One kit for each loaded page
// of each frame, also when the page goes away and comes back as it was: `seq` is in all its references.
// oxlint-disable-next-line no-unused-vars -- tools/page-driver.ts puts this file in a page and calls it there
const createKit = (InjectedScript, renderOutline, seq) => {
  const injected = new InjectedScript(globalThis, {
    isUnderTest: false, sdkLanguage: "javascript", frameSeq: seq, testIdAttributeName: "data-testid", stableRafCount: 1,
    browserName: "chromium", shouldPrependErrorPrefix: false, isUtilityWorld: true, customEngines: [],
  });
  const matches = (selector) => injected.querySelectorAll(injected.parseSelector(selector), document);
  const mouseEvents = ["pointermove", "mousemove", "pointerdown", "mousedown", "pointerup", "mouseup", "click"];
  let interception;
  return {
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
    shows(selector) { return matches(selector).some((element) => injected.utils.isElementVisible(element)); },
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
      interception = { stop: result.stop, arrived: false, saw(event) { if (event.isTrusted) interception.arrived = true; } };
      for (const type of mouseEvents) addEventListener(type, interception.saw, { capture: true, passive: true });
      return undefined;
    },
    release() {
      const { stop, arrived, saw } = interception;
      interception = undefined;
      for (const type of mouseEvents) removeEventListener(type, saw, { capture: true });
      const result = stop();
      return { arrived, cover: result === "done" ? undefined : result.hitTargetDescription };
    },
    async drawn() { await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }); },
    async fill(element, value, frameVisible) { return await injected.checkElementStates(element, ["visible", "enabled", "editable", "non-inert"], frameVisible) ?? injected.fill(element, value); },
    async choose(element, option, frameVisible) { return await injected.checkElementStates(element, ["visible", "enabled", "non-inert"], frameVisible) ?? injected.selectOptions(element, [{ valueOrLabel: option }]); },
    restore() { globalThis.__pwCleanupScreenshot?.(); },
    focus(element) { return injected.focusNode(element, true); },
    isFileField(element) { return element.nodeName === "INPUT" && element.type === "file"; },
  };
};
