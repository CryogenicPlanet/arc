// Drives an agent's tabs over the DevTools protocol, through the tab proxy (tools/tab-proxy.ts), for the arcmod command.
// Reading a page and checking that a click would arrive are done by Playwright's injected script, in the page
// (tools/page-kit.js). This part finds the frames, waits, and sends real mouse and key events, the way Playwright does.
import { isRecord, type Client, type Json, type Place, type TabProxy } from "./tab-proxy";

// The texts that run in pages, and tables of keys, from tools/playwright-parts.ts and tools/page-kit.js.
export interface PageParts { readonly injected: string; readonly prepare: string; readonly kit: string; readonly keys: string; readonly commands: string }

// A reason for the agent, in our words, and what the page had to say.
export class Problem extends Error { constructor(message: string, readonly detail?: string) { super(message); this.name = "Problem"; } }
export class NoAnswer extends Problem { constructor(message: string) { super(message); this.name = "NoAnswer"; } }
// A script in the page threw this.
export class PageError extends Error { constructor(message: string, readonly parses: boolean) { super(message); this.name = "PageError"; } }
// How long a frame can keep a wait from its end while it loads.
const frameWithin = 10_000;
// The page was replaced while it was asked.
export class Replaced extends Error { constructor() { super("the page was replaced"); this.name = "Replaced"; } }

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
// How long a page may take to answer a question about itself.
export const answerWithin = 15_000;
// Whatever is asked of the browser ends after this, longer than any command waits for one answer. So nothing hangs
// forever, also where a command sets no limit of its own.
const longestAnswer = 90_000;
// But the next change of a page can take as long as the longest wait.
const longestChange = 24 * 3_600_000;
const unanswered = (): NoAnswer => new NoAnswer("the page doesn't answer. It may be busy, or show the user a dialog. Try again later");
// Stops waiting after a time, or when the command itself was stopped. The page may still be at it.
export const inTime = async <Result>(work: Promise<Result>, limit: number = answerWithin, stop?: AbortSignal): Promise<Result> => {
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => { late.reject(unanswered()); }, limit);
  const stopped = (): void => { late.reject(new Problem("the command was stopped")); };
  if (stop?.aborted === true) stopped();
  stop?.addEventListener("abort", stopped, { once: true });
  try { return await Promise.race([work, late.promise]); } finally { clearTimeout(timer); stop?.removeEventListener("abort", stopped); }
};

interface Kit { readonly object: string; readonly seq: number }
interface Frame {
  readonly id: string;
  parent: string | undefined;
  // The DevTools session that answers for it. A frame of another site has one of its own.
  session: string;
  url: string;
  // How often it has loaded a page.
  loads: number;
  // When it began to show the page that's there now.
  since: number;
  // Script contexts: the page's own, and ours with the kit in it.
  main: number | undefined;
  world: number | undefined;
  kit: Promise<Kit> | undefined;
  // When the kit was last asked. In a tab of the person's it leaves by itself after two minutes.
  asked: number;
}
interface Element { readonly frame: Frame; readonly object: string }
interface Point { readonly x: number; readonly y: number }
interface Area extends Point { readonly width: number; readonly height: number }
interface Request { readonly id: string; readonly type: string; readonly loadsPage: boolean; ended: boolean }

// How to find an element: by its reference in the last outline, or by a selector of Playwright's in the page itself.
export type Find = { readonly by: "reference"; readonly reference: string } | { readonly by: "selector"; readonly selector: string };
export interface Outline {
  readonly text: string;
  // The frames in it that can't be read, by the reference of the element that shows each one.
  readonly missing: readonly string[];
}
export interface PageEvents {
  // `left`: why it can't be used, if it isn't closed.
  readonly closed: (left: string | undefined) => void;
  readonly crashed: () => void;
  // What a script wrote to the console as a warning.
  readonly warned: (text: string) => void;
  readonly askedForFile: () => void;
  // In a tab of the person's: a dialog is on their screen now, and the page waits for them. Or the page wants a new tab.
  // `leaving`: it asks whether to leave the page. The answer is no if they stay.
  readonly asks: (text: string, leaving: boolean) => void;
  readonly answered: (yes: boolean) => void;
  readonly wantsTab: (address: string) => void;
  // It shows another address now, and it has loaded the page there.
  readonly moved: () => void;
  readonly loaded: () => void;
}
export interface Page {
  readonly id: string;
  // The page that opened it, as a pop-up.
  readonly opener: string | undefined;
  events: PageEvents | undefined;
  readonly url: () => string;
  readonly isClosed: () => boolean;
  // Whether the page there is now has said that it has loaded.
  readonly hasLoaded: () => boolean;
  // Runs an expression among the page's own scripts. Its value comes back as JSON's types.
  readonly evaluate: (expression: string, stop?: AbortSignal) => Promise<unknown>;
  readonly loadId: () => Promise<string>;
  // The same for the frame that a reference is in. Undefined if it's gone.
  readonly loadIdOf: (reference: string) => Promise<string | undefined>;
  readonly outline: () => Promise<Outline | undefined>;
  readonly anyFilledIn: (selector: string) => Promise<boolean>;
  readonly matches: (reference: string, selector: string) => Promise<boolean>;
  readonly exists: (reference: string) => Promise<boolean>;
  readonly text: (reference: string) => Promise<string>;
  readonly goto: (address: string) => Promise<void>;
  // One page back (-1) or forward (1) in the tab's history.
  readonly travel: (by: -1 | 1, stop: AbortSignal) => Promise<void>;
  readonly reload: () => Promise<void>;
  // Waits until the page says that it has loaded, up to a time.
  readonly loaded: (limit: number) => Promise<void>;
  readonly click: (find: Find, stop: AbortSignal, times?: number) => Promise<void>;
  readonly hover: (find: Find, stop: AbortSignal) => Promise<void>;
  readonly check: (find: Find, wanted: boolean, stop: AbortSignal) => Promise<void>;
  readonly fill: (find: Find, text: string, stop: AbortSignal) => Promise<void>;
  readonly type: (find: Find, text: string, stop: AbortSignal) => Promise<void>;
  readonly select: (find: Find, option: string, stop: AbortSignal) => Promise<void>;
  readonly upload: (find: Find, file: string, stop: AbortSignal) => Promise<void>;
  readonly press: (keys: string, stop: AbortSignal) => Promise<void>;
  readonly scrollTo: (find: Find, stop: AbortSignal) => Promise<void>;
  // Whether something that fits shows, on the page or in a frame of it. Undefined if a part is just being replaced.
  readonly shows: (selector: string) => Promise<boolean | undefined>;
  readonly isReady: () => Promise<boolean>;
  // Ends at the next change on the page or in a frame, also when one is replaced. A new call with the same key ends the
  // one before.
  readonly nextChange: (key: string) => Promise<void>;
  readonly forget: (key: string) => void;
  // Does something, then waits for what it set off: a page that loads, or data that the page asked for.
  readonly settled: (work: () => Promise<void>, stop: AbortSignal) => Promise<void>;
  // A PNG of what the tab shows, of the whole page or of one element, and how many dots it has for each of the page's
  // pixels. Of a tab of the person's there's only the first.
  readonly picture: (what: "visible" | "full" | Find, stop: AbortSignal) => Promise<{ readonly png: Buffer; readonly dots: number }>;
  // Clicking, typing and pictures need a page that draws and has the focus, also in the background. The agent's own tabs
  // always do. One of the person's only does during this. If the agent acts there, the page may take that for a click.
  readonly acting: (work: () => Promise<void>, clicks: boolean, stop: AbortSignal) => Promise<void>;
  readonly close: () => Promise<void>;
}
export interface Driver {
  readonly newPage: (place: Place) => Promise<Page>;
  // A tab of the person's, by the browser's id for it. giveBack takes out what this put into the page.
  readonly borrow: (target: string) => Promise<Page>;
  readonly giveBack: (page: Page) => Promise<void>;
  readonly others: () => ReturnType<TabProxy["others"]>;
  // The connection is gone.
  readonly lost: () => void;
  readonly leave: () => Promise<void>;
}

const stopIf = (stop: AbortSignal): void => { if (stop.aborted) throw new Problem("the command was stopped"); };
// An element that can't be used yet, because it's disabled or covered, rarely changes after this.
const actWithin = 5000;
const loadWithin = 30_000;
const text = (value: unknown): string => typeof value === "string" ? value : "";
const number = (value: unknown): number => typeof value === "number" ? value : 0;
const record = (value: unknown): Json => isRecord(value) ? value : {};
const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
const isReplaced = (reason: string): boolean => /cannot find context|context was destroyed|navigated or closed|session with given id|no frame (?:for|with) given id|could not find object|promise was collected/i.test(reason);

// Why something can't be done to an element yet.
const missingState: Readonly<Record<string, string>> = { visible: "it isn't visible", enabled: "it's disabled", editable: "it can't be edited", stable: "it keeps moving", "non-inert": "it's behind something else that's open" };
const thrown: readonly (readonly [RegExp, string])[] = [
  [/not an <input>|not editable|not a <select>|Not a checkbox|cannot be filled|Cannot type text into/i, "it isn't that kind of field"],
];

interface Key { readonly key: string; readonly code: string; readonly number: number; readonly text: string; readonly place: number }
// Every name of a key: its place on the keyboard (KeyA), what it writes (a, A), or its own (Enter).
const readKeys = (source: string): { readonly plain: ReadonlyMap<string, Key>; readonly shifted: ReadonlyMap<string, Key> } => {
  const plain = new Map<string, Key>();
  const shifted = new Map<string, Key>();
  const parsed: unknown = JSON.parse(source);
  const others: Readonly<Record<string, readonly string[]>> = { ShiftLeft: ["Shift"], ControlLeft: ["Control"], AltLeft: ["Alt"], MetaLeft: ["Meta", "ControlOrMeta"], Enter: ["\n", "\r"] };
  for (const [code, given] of Object.entries(record(parsed))) {
    const about = record(given);
    const name = text(about.key);
    const place = number(about.location);
    const key: Key = { key: name, code, number: number(about.keyCodeWithoutLocation) || number(about.keyCode), text: text(about.text) || (name.length === 1 ? name : ""), place };
    const names = [code, ...others[code] ?? [], ...(place === 0 && name.length === 1 ? [name] : [])];
    for (const each of names) plain.set(each, key);
    const upper = text(about.shiftKey);
    if (upper === "") continue;
    const above: Key = { key: upper, code, number: number(about.shiftKeyCode) || key.number, text: upper, place };
    for (const each of names) shifted.set(each, above);
    if (place === 0) plain.set(upper, above);
  }
  return { plain, shifted };
};
const modifiers = ["Shift", "Control", "Alt", "Meta"] as const;
const modifierBits: Readonly<Record<string, number>> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

export const createDriver = (proxy: TabProxy, parts: PageParts, opened: (page: Page) => void): Driver => {
  const keys = readKeys(parts.keys);
  const editing: Json = ((): Json => { const parsed: unknown = JSON.parse(parts.commands); return record(parsed); })();
  const waiting = new Map<number, { readonly session: string | undefined; readonly resolve: (result: Json) => void; readonly reject: (error: Error) => void }>();
  const counts = { messages: 0, kits: 0 };
  const state = { gone: false };
  // By DevTools session: what happens there.
  const listeners = new Map<string, (method: string, params: Json, session: string) => void>();
  interface Made { readonly page: Page; readonly ready: Promise<void>; readonly cleanUp: () => Promise<void> }
  const pages = new Map<string, Made>();
  const borrowing = new Set<string>();

  // One message per turn of the event loop, like a WebSocket's, or events overtake answers (tools/patient-websocket.ts).
  const inbox: Json[] = [];
  const deliver = (): void => {
    const next = inbox.shift();
    if (inbox.length > 0) setImmediate(deliver);
    if (next !== undefined) receive(next);
  };
  const client: Client = { send: (message) => { if (inbox.push(message) === 1) setImmediate(deliver); } };
  const receive = (message: Json): void => {
    if (typeof message.id === "number") {
      const work = waiting.get(message.id);
      waiting.delete(message.id);
      if (isRecord(message.error)) { const reason = text(message.error.message); work?.reject(isReplaced(reason) ? new Replaced() : new Error(reason)); }
      else work?.resolve(record(message.result));
      return;
    }
    const method = text(message.method);
    const params = record(message.params);
    const session = text(message.sessionId);
    if (session !== "") { listeners.get(session)?.(method, params, session); return; }
    if (method === "Target.attachedToTarget") {
      const info = record(params.targetInfo);
      const id = text(info.targetId);
      const isBorrowed = borrowing.has(id);
      const made = createPage(id, text(params.sessionId), text(info.openerId) || undefined, isBorrowed);
      pages.set(id, made);
      made.ready.then(() => { if (!made.page.isClosed() && !isBorrowed) opened(made.page); }, () => undefined);
    } else if (method === "Target.detachedFromTarget") listeners.get(text(params.sessionId))?.(method, params, "");
  };
  const send = (method: string, params: Json, session?: string, limit = longestAnswer): Promise<Json> => new Promise((resolve, reject) => {
    if (state.gone) { reject(new Error("the browser is gone")); return; }
    const id = counts.messages += 1;
    const timer = setTimeout(() => { waiting.delete(id); reject(unanswered()); }, limit);
    waiting.set(id, { session, resolve: (result) => { clearTimeout(timer); resolve(result); }, reject: (error) => { clearTimeout(timer); reject(error); } });
    void proxy.fromClient(client, { id, method, params, ...(session === undefined ? {} : { sessionId: session }) });
  });

  const createPage = (id: string, top: string, opener: string | undefined, isBorrowed: boolean): Made => {
    const frames = new Map<string, Frame>();
    const sessions = new Set<string>();
    const status: { closed: boolean; requests: Request[] | undefined; chooser: ((params: Json, session: string) => void) | undefined; moves: number; loaded: boolean; acting: number; clicks: number; left: string | undefined } = { closed: false, left: undefined, clicks: 0, requests: undefined, chooser: undefined, moves: 0, loaded: false, acting: 0 };
    // Who waits for a change of the page.
    const watches = new Map<string, () => void>();
    const stir = (): void => { for (const end of watches.values()) end(); };
    const held = new Set<string>();
    const isGone = (): Problem => new Closed(status.left ?? closedTab);
    const ask = (method: string, params: Json, session: string, limit?: number): Promise<Json> => status.closed ? Promise.reject(isGone()) : send(method, params, session, limit);

    const forgetScripts = (frame: Frame): void => { frame.main = undefined; frame.world = undefined; frame.kit = undefined; };
    const dropChildren = (parent: string): void => { for (const [child, frame] of frames) if (frame.parent === parent) { frames.delete(child); dropChildren(child); } };
    const frameCalled = (name: string, session: string, parent?: string): Frame => {
      const known = frames.get(name);
      if (known !== undefined) {
        if (known.session !== session) { known.session = session; known.since = performance.now(); forgetScripts(known); }
        return known;
      }
      const frame: Frame = { id: name, parent, session, url: "", loads: 0, since: performance.now(), main: undefined, world: undefined, kit: undefined, asked: 0 };
      frames.set(name, frame);
      return frame;
    };
    const mainFrame = (): Frame => frameCalled(id, frames.get(id)?.session ?? top);

    const readTree = (tree: Json, session: string, parent?: string): void => {
      const info = record(tree.frame);
      const frame = frameCalled(text(info.id), session, parent);
      frame.url = `${text(info.url)}${text(info.urlFragment)}`;
      for (const child of list(tree.childFrames)) readTree(record(child), session, frame.id);
    };
    const begin = async (session: string): Promise<void> => {
      sessions.add(session);
      listeners.set(session, onEvent);
      // The order matters: first the frames, then the script contexts in them.
      const isTop = session === top;
      const readFrames = async (): Promise<void> => {
        const { frameTree } = await ask("Page.getFrameTree", {}, session);
        readTree(record(frameTree), session, frames.get(text(record(record(frameTree).frame).id))?.parent);
      };
      if (isBorrowed) {
        const steps: readonly Promise<unknown>[] = [
          ask("Page.enable", {}, session), readFrames(),
          ask("Runtime.enable", {}, session),
          ask("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, session),
        ];
        await Promise.all([...steps, ...(status.acting > 0 ? switchActing(session, true) : [])]);
        return;
      }
      const steps = [
        ask("Page.enable", {}, session),
        readFrames(),
        ask("Runtime.enable", {}, session),
        ask("Network.enable", {}, session),
        // Frames of other sites wait until this has asked for their events.
        ask("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, session),
        // Keeps the Mac's own window for choosing files from opening.
        ask("Page.setInterceptFileChooserDialog", { enabled: true }, session),
        // The page thinks it has the focus, or it wouldn't draw or take keys in the background.
        ...(isTop ? [ask("Emulation.setFocusEmulationEnabled", { enabled: true }, session), ask("Inspector.enable", {}, session)] : []),
        ask("Runtime.runIfWaitingForDebugger", {}, session),
      ];
      await Promise.all(steps);
    };
    const switchActing = (session: string, on: boolean): readonly Promise<unknown>[] => [
      ask(on ? "Network.enable" : "Network.disable", {}, session),
      ask("Page.setInterceptFileChooserDialog", { enabled: on }, session),
      ...(session === top ? [ask("Emulation.setFocusEmulationEnabled", { enabled: on }, session)] : []),
    ];
    const acting = async (work: () => Promise<void>, clicks: boolean, stop: AbortSignal): Promise<void> => {
      if (!isBorrowed) {
        // Another agent that was allowed can have used this tab, and switched it off for everyone. A page that's busy
        // doesn't answer, and loading another one is the way out of it.
        void ask("Emulation.setFocusEmulationEnabled", { enabled: true }, top).catch(() => undefined);
        await work();
        return;
      }
      status.acting += 1;
      if (clicks) status.clicks += 1;
      try {
        if (status.acting === 1) await inTime(Promise.all([...sessions].flatMap((session) => switchActing(session, true).map((one) => one.catch((error: unknown) => { if (session === top) throw error; })))), answerWithin, stop);
        stopIf(stop);
        await work();
      } finally {
        status.acting -= 1;
        if (clicks) status.clicks -= 1;
        if (status.acting === 0 && !status.closed) await Promise.all([...sessions].flatMap((session) => switchActing(session, false).map((one) => inTime(one, 2000).catch(() => undefined))));
      }
    };
    const drop = (which: (session: string) => boolean, why: () => Error): void => {
      for (const [number, { session, reject }] of waiting) if (session !== undefined && which(session)) { waiting.delete(number); reject(why()); }
    };
    const end = (): void => {
      if (status.closed) return;
      status.closed = true;
      for (const session of sessions) listeners.delete(session);
      // What was asked in it gets no answer any more.
      drop((asked) => sessions.has(asked), () => isGone());
      pages.delete(id);
      page.events?.closed(status.left);
    };

    const onEvent = (method: string, params: Json, session: string): void => {
      switch (method) {
        case "Target.attachedToTarget": {
          const info = record(params.targetInfo);
          const child = text(params.sessionId);
          if (info.type === "iframe") {
            const name = text(info.targetId);
            dropChildren(name);
            frameCalled(name, child, frames.get(name)?.parent ?? (text(info.parentFrameId) || undefined));
            begin(child).catch(() => undefined);
          } else ask("Runtime.runIfWaitingForDebugger", {}, child).catch(() => undefined);
          return;
        }
        case "Target.detachedFromTarget": {
          const gone = text(params.sessionId);
          if (gone === top) { status.left = params.stays === "page" ? leftTab : params.stays === "connection" ? detachedTab : undefined; end(); return; }
          sessions.delete(gone);
          listeners.delete(gone);
          drop((asked) => asked === gone, () => new Replaced());
          // Its frame was removed. If it's only back in the process of the page around it, that page names it again.
          for (const frame of frames.values()) if (frame.session === gone) { dropChildren(frame.id); frames.delete(frame.id); }
          stir();
          return;
        }
        case "Page.frameAttached": {
          frameCalled(text(params.frameId), session, text(params.parentFrameId));
          return;
        }
        case "Page.frameDetached": {
          const name = text(params.frameId);
          const frame = frames.get(name);
          // It moved to a session of its own.
          if (frame === undefined || frame.session !== session) return;
          dropChildren(name);
          if (params.reason !== "swap") frames.delete(name); else frame.since = performance.now();
          return;
        }
        case "Page.frameNavigated": {
          const info = record(params.frame);
          const name = text(info.id);
          const frame = frameCalled(name, session, text(info.parentId) || undefined);
          frame.url = `${text(info.url)}${text(info.urlFragment)}`;
          frame.loads += 1;
          frame.since = performance.now();
          dropChildren(name);
          if (name === id) { status.moves += 1; status.loaded = false; page.events?.moved(); }
          stir();
          return;
        }
        case "Page.navigatedWithinDocument": {
          const frame = frames.get(text(params.frameId));
          if (frame !== undefined) frame.url = text(params.url);
          if (frame?.id === id) { status.moves += 1; page.events?.moved(); }
          return;
        }
        case "Page.loadEventFired":
          if (session === top) { status.loaded = true; page.events?.loaded(); }
          return;
        case "Runtime.executionContextCreated": {
          const context = record(params.context);
          const about = record(context.auxData);
          const frame = frames.get(text(about.frameId));
          if (about.isDefault === true && frame?.session === session && typeof context.id === "number") frame.main = context.id;
          return;
        }
        case "Runtime.executionContextDestroyed":
          for (const frame of frames.values()) {
            if (frame.session !== session) continue;
            if (frame.main === params.executionContextId) frame.main = undefined;
            if (frame.world === params.executionContextId) { frame.world = undefined; frame.kit = undefined; }
          }
          return;
        case "Runtime.executionContextsCleared":
          for (const frame of frames.values()) if (frame.session === session) forgetScripts(frame);
          return;
        case "Runtime.consoleAPICalled":
          if (params.type === "warning") page.events?.warned(text(record(list(params.args)[0]).value));
          return;
        case "Page.fileChooserOpened":
          if (status.chooser === undefined) page.events?.askedForFile(); else status.chooser(params, session);
          return;
        case "Page.javascriptDialogOpening": if (isBorrowed) page.events?.asks(text(params.message), params.type === "beforeunload"); return;
        case "Page.javascriptDialogClosed": if (isBorrowed) page.events?.answered(params.result === true); return;
        case "Page.windowOpen": if (isBorrowed) page.events?.wantsTab(text(params.url)); return;
        case "Inspector.targetCrashed": page.events?.crashed(); return;
        case "Network.requestWillBeSent": {
          const request = text(params.requestId);
          const loadsPage = params.type === "Document" && params.frameId === id && params.loaderId === params.requestId;
          if (status.requests?.some((known) => known.id === request) === false) status.requests.push({ id: request, type: text(params.type), loadsPage, ended: false });
          return;
        }
        case "Network.loadingFinished":
        case "Network.loadingFailed": {
          const request = status.requests?.find((known) => known.id === params.requestId);
          if (request !== undefined) request.ended = true;
          return;
        }
      }
    };

    // What a script gave back: its value, or the name of an object that stays in the page.
    const resultOf = (answer: Json): Json => {
      if (isRecord(answer.exceptionDetails)) {
        const { exception, text: said, stackTrace } = answer.exceptionDetails;
        const about = record(exception);
        // One that ran has a stack, or comes as a refused promise. A text that doesn't parse never ran.
        const parses = !(about.className === "SyntaxError" && stackTrace === undefined && text(said) === "Uncaught");
        throw new PageError(text(about.description) || (about.value === undefined ? text(said) : String(about.value)), parses);
      }
      return record(answer.result);
    };
    const kitOf = (frame: Frame): Promise<Kit> => {
      const hasLeft = isBorrowed && performance.now() - frame.asked > 100_000;
      frame.asked = performance.now();
      if (frame.kit !== undefined && !hasLeft) return frame.kit;
      const making = (async (): Promise<Kit> => {
        const { session } = frame;
        const { executionContextId } = await ask("Page.createIsolatedWorld", { frameId: frame.id, worldName: "arcmod" }, session);
        if (typeof executionContextId !== "number") throw new Replaced();
        if (frame.session === session) frame.world = executionContextId;
        // A page that comes back as it was still has its kit.
        const source = `(() => { if (globalThis.arcmodKit) return globalThis.arcmodKit; const module = {}; ${parts.injected}\n;${parts.kit}\n;${parts.prepare}\n;return globalThis.arcmodKit = Object.assign(createKit(module.exports.InjectedScript(), renderAriaSnapshotAsYaml, ${counts.kits += 1}, ${String(isBorrowed)}), { prepare: () => inPagePrepareForScreenshots(undefined, true, true, false) }); })()`;
        const { objectId } = resultOf(await ask("Runtime.evaluate", { expression: source, contextId: executionContextId }, session));
        const { value } = resultOf(await ask("Runtime.callFunctionOn", { functionDeclaration: "function() { return this.seq; }", objectId, returnByValue: true }, session));
        return { object: text(objectId), seq: number(value) };
      })();
      frame.kit = making;
      making.catch(() => { if (frame.kit === making) frame.kit = undefined; });
      return making;
    };
    type Given = { readonly value: unknown } | { readonly element: Element };
    const callKit = async (frame: Frame, question: string, given: readonly Given[], byValue: boolean): Promise<Json> => {
      const { object } = await kitOf(frame);
      return resultOf(await ask("Runtime.callFunctionOn", {
        functionDeclaration: `function(...given) { return this[${JSON.stringify(question)}](...given); }`, objectId: object,
        arguments: given.map((one) => "element" in one ? { objectId: one.element.object } : { value: one.value }),
        // It counts as a click of the person's. A page that's only read shouldn't get one.
        returnByValue: byValue, awaitPromise: true, userGesture: !isBorrowed || status.clicks > 0,
      }, frame.session, question === "nextChange" ? longestChange : undefined));
    };
    const kit = async (frame: Frame, question: string, ...values: readonly unknown[]): Promise<unknown> => (await callKit(frame, question, values.map((value) => ({ value })), true)).value;
    const about = async (element: Element, question: string, ...values: readonly unknown[]): Promise<unknown> => (await callKit(element.frame, question, [{ element }, ...values.map((value) => ({ value }))], true)).value;
    // Undefined if there's no such element.
    const elementFrom = async (frame: Frame, question: string, ...values: readonly unknown[]): Promise<Element | undefined> => {
      const { objectId } = await callKit(frame, question, values.map((value) => ({ value })), false);
      if (typeof objectId !== "string") return undefined;
      held.add(`${frame.session} ${objectId}`);
      return { frame, object: objectId };
    };
    const letGo = (from = held): void => {
      for (const one of from) { const [session = "", object = ""] = one.split(" "); ask("Runtime.releaseObject", { objectId: object }, session).catch(() => undefined); }
      from.clear();
    };

    const frameOf = async (reference: string): Promise<Frame | undefined> => {
      const seq = Number(/^f(\d+)e/.exec(reference)?.[1] ?? 0);
      for (const frame of frames.values()) if (frame.kit !== undefined && (await frame.kit.catch(() => undefined))?.seq === seq) return frame;
      return undefined;
    };
    const referred = async (reference: string): Promise<Element | undefined> => {
      const frame = await frameOf(reference);
      return frame === undefined ? undefined : await elementFrom(frame, "referred", reference);
    };
    // The frame that an element shows.
    const shownIn = async (element: Element): Promise<Frame | undefined> => {
      const { node } = await ask("DOM.describeNode", { objectId: element.object }, element.frame.session);
      return frames.get(text(record(node).frameId));
    };
    // The element that shows a frame, in the page around it.
    const ownerOf = async (frame: Frame, holding = held): Promise<Element | undefined> => {
      const parent = frames.get(frame.parent ?? "");
      if (parent === undefined) return undefined;
      const { backendNodeId } = await ask("DOM.getFrameOwner", { frameId: frame.id }, parent.session);
      await kitOf(parent);
      const { object } = await ask("DOM.resolveNode", { backendNodeId, executionContextId: parent.world }, parent.session);
      const name = text(record(object).objectId);
      holding.add(`${parent.session} ${name}`);
      return { frame: parent, object: name };
    };
    const isShown = async (frame: Frame, holding = held): Promise<boolean> => {
      if (frame.id === id) return true;
      const owner = await ownerOf(frame, holding);
      return owner !== undefined && await about(owner, "isVisible") === true && await isShown(owner.frame, holding);
    };

    const locate = async (find: Find): Promise<Element> => {
      if (find.by === "reference") {
        const element = await referred(find.reference);
        if (element === undefined) throw new Problem("the element is gone from the page. Read it again");
        return element;
      }
      const element = await elementFrom(mainFrame(), "only", find.selector);
      if (element !== undefined) return element;
      const { count, first } = record(await kit(mainFrame(), "fitting", find.selector));
      if (number(count) > 1) throw new Problem("several elements fit. Use a reference from read", [`${number(count)} elements:`, ...list(first).map(String)].join("\n"));
      throw new Later("nothing on the page fits");
    };
    // Tries until it works. Something that isn't there yet, moves or is covered may be fine a moment later.
    const pauses = [0, 20, 100, 100, 500];
    const trying = async (find: Find, stop: AbortSignal, attempt: (element: Element, turn: number, left: () => number) => Promise<Later | undefined>): Promise<void> => {
      const until = performance.now() + actWithin;
      const left = (): number => Math.max(1, until - performance.now());
      const reason: { last: Later } = { last: new Later("it took too long") };
      try {
        for (let turn = 0; turn === 0 || performance.now() < until; turn += 1) {
          if (turn > 0) await sleep(Math.min(pauses[Math.min(turn, pauses.length - 1)] ?? 500, left()));
          stopIf(stop);
          if (status.closed) throw isGone();
          try {
            const element = await locate(find);
            // A command that was stopped while the page took its time must not do anything later.
            stopIf(stop);
            const problem = await attempt(element, turn, left);
            if (problem === undefined) return;
            reason.last = problem;
          } catch (error) {
            if (error instanceof Later) reason.last = error;
            // Only its time was up. What was wrong before says more.
            else if (error instanceof NoAnswer) { if (turn === 0) throw error; }
            else if (error instanceof Replaced) reason.last = new Later(find.by === "reference" ? "the page was loaded anew" : "the page keeps loading anew");
            else if (error instanceof PageError) { const [, why = "it didn't work"] = thrown.find(([pattern]) => pattern.test(error.message)) ?? []; throw new Problem(why, error.message); }
            else throw error;
          }
        }
        throw new Problem(reason.last.message, reason.last.detail);
      } finally { letGo(); }
    };
    // What the kit says when an element isn't ready.
    const notReady = (answer: unknown): Later | undefined => {
      if (answer === "error:notconnected") return new Later("the element is gone from the page. Read it again");
      if (answer === "error:optionsnotfound") return new Later("it has no such option");
      if (answer === "error:optionnotenabled") return new Later("that option is disabled");
      const missing = text(record(answer).missingState);
      return missing === "" ? undefined : new Later(missingState[missing] ?? `it isn't ${missing}`);
    };

    const cornersOf = (quad: unknown, place: (point: Point) => Point): readonly Point[] => { const all = list(quad).map(number); return [0, 2, 4, 6].map((at) => place({ x: all[at] ?? 0, y: all[at + 1] ?? 0 })); };
    const boxModel = async (element: Element): Promise<Json | undefined> => record((await ask("DOM.getBoxModel", { objectId: element.object }, element.frame.session).catch(() => undefined))?.model);
    // From a frame's own points to the tab's. A frame of another site counts from its own corner, and can be scaled.
    const placeIn = async (frame: Frame): Promise<(point: Point) => Point> => {
      let root = frame;
      for (let parent = frames.get(root.parent ?? ""); parent !== undefined && parent.session === root.session; parent = frames.get(root.parent ?? "")) root = parent;
      const owner = root.id === id ? undefined : await ownerOf(root);
      if (owner === undefined) return (point) => point;
      const [size, model, place] = [record(await kit(root, "size")), await boxModel(owner), await placeIn(owner.frame)];
      const [corner = { x: 0, y: 0 }, right = corner, , down = corner] = cornersOf(model?.content, place);
      const [width, height] = [number(size.width) || 1, number(size.height) || 1];
      return ({ x, y }) => ({ x: corner.x + x / width * (right.x - corner.x) + y / height * (down.x - corner.x), y: corner.y + x / width * (right.y - corner.y) + y / height * (down.y - corner.y) });
    };
    const around = (points: readonly Point[]): Area => {
      const [across, down] = [points.map(({ x }) => x), points.map(({ y }) => y)];
      const [x, y] = [Math.min(...across), Math.min(...down)];
      return { x, y, width: Math.max(...across) - x, height: Math.max(...down) - y };
    };
    const boxOf = async (element: Element): Promise<Area | undefined> => {
      const model = await boxModel(element);
      return model?.border === undefined ? undefined : around(cornersOf(model.border, await placeIn(element.frame)));
    };
    const sizeOf = (points: readonly Point[]): number => Math.abs(points.reduce((sum, point, index) => { const next = points[(index + 1) % points.length] ?? point; return sum + (point.x * next.y - next.x * point.y) / 2; }, 0));
    // The part of a shape that's in the window.
    const inWindow = (shape: readonly Point[], { width, height }: { readonly width: number; readonly height: number }): readonly Point[] => {
      const edges: readonly { readonly across: boolean; readonly at: number; readonly side: number }[] = [{ across: true, at: 0, side: 1 }, { across: true, at: width, side: -1 }, { across: false, at: 0, side: 1 }, { across: false, at: height, side: -1 }];
      return edges.reduce((points: readonly Point[], { across, at, side }) => points.flatMap((from, index): readonly Point[] => {
        const to = points[(index + 1) % points.length] ?? from;
        const [start, stop] = across ? [from.x, to.x] : [from.y, to.y];
        const [startsIn, stopsIn] = [side * (start - at) >= 0, side * (stop - at) >= 0];
        const share = (at - start) / (stop - start);
        const crossing: readonly Point[] = startsIn === stopsIn ? [] : [across ? { x: at, y: from.y + share * (to.y - from.y) } : { x: from.x + share * (to.x - from.x), y: at }];
        return stopsIn ? [...crossing, to] : crossing;
      }), shape);
    };
    const middle = (shape: readonly Point[]): Point => {
      const sums = shape.reduce((sum: { readonly area: number; readonly x: number; readonly y: number }, point, index) => {
        const next = shape[(index + 1) % shape.length] ?? point;
        const cross = point.x * next.y - next.x * point.y;
        return { area: sum.area + cross / 2, x: sum.x + (point.x + next.x) * cross, y: sum.y + (point.y + next.y) * cross };
      }, { area: 0, x: 0, y: 0 });
      const cents = (value: number): number => Math.round(value * 100) / 100;
      return { x: cents(sums.x / (6 * sums.area)), y: cents(sums.y / (6 * sums.area)) };
    };
    const scrollNear = async (element: Element, turn: number): Promise<Later | undefined> => {
      // A header that stays on screen can cover it, so each try brings it somewhere else.
      const places = [undefined, "end", "center", "start"];
      const place = places[turn % places.length];
      if (place !== undefined) { await about(element, "scroll", { block: place, inline: place }); return undefined; }
      try { await ask("DOM.scrollIntoViewIfNeeded", { objectId: element.object }, element.frame.session); return undefined; } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        if (reason.includes("does not have a layout object")) return new Later("it isn't visible");
        if (reason.includes("detached from document")) return notReady("error:notconnected");
        throw error;
      }
    };
    const clickablePoint = async (element: Element): Promise<Point | Later> => {
      const found = await ask("DOM.getContentQuads", { objectId: element.object }, element.frame.session).catch(() => undefined);
      const place = await placeIn(element.frame);
      const shapes = list(found?.quads).map((quad) => cornersOf(quad, place)).filter((shape) => sizeOf(shape) > 0);
      if (shapes.length === 0) return new Later("it isn't visible");
      const size = record(await kit(mainFrame(), "size"));
      const [shape] = shapes.map((one) => inWindow(one, { width: number(size.width), height: number(size.height) })).filter((one) => sizeOf(one) > 0.99);
      return shape === undefined ? new Later("it can't be scrolled into view") : middle(shape);
    };
    // The same point as the element's own frame counts it, once every frame around it is where the point is. Undefined
    // if a frame is turned or scaled: then only the event itself tells whether it arrives.
    const pointInFrame = async (element: Element, point: Point): Promise<{ readonly point: Point | undefined } | Later> => {
      const chain: { readonly owner: Element; readonly inside: Point }[] = [];
      for (let frame = element.frame; frame.id !== id;) {
        const owner = await ownerOf(frame);
        const box = owner === undefined ? undefined : await boxOf(owner);
        const style = owner === undefined ? "error:notconnected" : await about(owner, "frameStyle");
        if (owner === undefined || box === undefined || style === "error:notconnected") return new Later("the element is gone from the page. Read it again");
        if (style === "transformed") return { point: undefined };
        chain.push({ owner, inside: { x: point.x - box.x - number(record(style).left), y: point.y - box.y - number(record(style).top) } });
        frame = owner.frame;
      }
      for (const [index, { owner }] of [...chain.entries()].toReversed()) {
        const cover = await about(owner, "cover", chain[index + 1]?.inside ?? point);
        if (typeof cover === "string") return covered(cover);
      }
      return { point: chain[0]?.inside ?? point };
    };
    const covered = (by: string): Later => new Later("something else covers it", `${by} intercepts pointer events`);
    // A page can stop an event before we see it, so this isn't certain. Trying again could do it a second time.
    const unheard = (what: string): Problem => new Problem(`the page gave no sign of the ${what}, so it may not have arrived. Read the page before you try again`);
    // For keys and text, which go to the frame that has the focus by then. It's only an error if every frame says that nothing
    // came. One that's gone or busy can't say, and an agent that sends a form again because of that is worse.
    const arrives = async (what: string, stop: AbortSignal, perform: () => Promise<void>): Promise<void> => {
      const among = [...frames.values()];
      const listening = await Promise.all(among.map((frame) => inTime(kit(frame, "listen"), 1000).then(() => true, () => false)));
      const hear = async (): Promise<boolean> => (await Promise.all(among.map(async (frame, index) => {
        // Also one that didn't answer, or it would go on listening once it does.
        const typed = inTime(kit(frame, "typed"), 2000).then((heard) => heard === true, () => true);
        return listening[index] !== true || await typed;
      }))).includes(true);
      try { stopIf(stop); await perform(); } catch (error) { await hear(); throw error; }
      if (!await hear()) throw unheard(what);
    };
    const pointer = async (find: Find, stop: AbortSignal, action: "mouse" | "hover", perform: (point: Point) => Promise<void>): Promise<void> => {
      await trying(find, stop, async (element, turn, left) => {
        // One in a frame can only be seen to stand still once the frame is on screen.
        if (element.frame.id !== id) await scrollNear(element, turn).catch(() => undefined);
        const states = action === "mouse" ? ["visible", "enabled", "stable", "non-inert"] : ["visible", "stable"];
        const waited = notReady(await inTime(about(element, "state", states, true), left()));
        stopIf(stop);
        if (waited !== undefined) return waited;
        const unscrolled = await scrollNear(element, turn);
        if (unscrolled !== undefined) return unscrolled;
        // The browser finds the frame under the mouse by what it last drew.
        if (element.frame.id !== id) for (const frame of [mainFrame(), element.frame]) await inTime(kit(frame, "drawn"), 1000).catch(() => undefined);
        const point = await clickablePoint(element);
        if (point instanceof Later) return point;
        const own = await pointInFrame(element, point);
        if (own instanceof Later) return own;
        const cover = await about(element, "guard", action, own.point);
        if (typeof cover === "string") return cover === "error:notconnected" ? notReady(cover) : covered(cover);
        // A page that's replaced by the click has nothing to say about it any more.
        const release = async (): Promise<Json> => record(await inTime(kit(element.frame, "release"), 2000).catch(() => undefined));
        // A stopped command must not click later.
        if (stop.aborted) { await release(); throw new Problem("the command was stopped"); }
        try { await perform(point); } catch (error) { await release(); throw error; }
        const { cover: missed, arrived } = await release();
        if (typeof missed === "string") return covered(missed);
        if (arrived === false) throw unheard(action === "hover" ? "mouse" : "click");
        return undefined;
      });
    };
    const mouse = async (type: string, { x, y }: Point, button: string, count: number): Promise<void> => {
      await ask("Input.dispatchMouseEvent", { type, x, y, button, buttons: type === "mousePressed" ? 1 : 0, clickCount: count, modifiers: 0, force: type === "mousePressed" ? 0.5 : 0 }, top);
    };
    const click = (find: Find, stop: AbortSignal, times = 1): Promise<void> => pointer(find, stop, "mouse", async (point) => {
      const sent = [mouse("mouseMoved", point, "none", 0)];
      for (let count = 1; count <= times; count += 1) sent.push(mouse("mousePressed", point, "left", count), mouse("mouseReleased", point, "left", count));
      await Promise.all(sent).catch((error: unknown) => { if (!status.closed && !(error instanceof Replaced)) throw error; });
    });

    const pressed = new Set<string>();
    const sendKey = async (name: string, down: boolean): Promise<void> => {
      const found = (pressed.has("Shift") ? keys.shifted.get(name) : undefined) ?? keys.plain.get(name);
      if (found === undefined) throw new Problem(`there is no key "${name}"`);
      const isModifier = modifiers.some((modifier) => modifier === found.key);
      if (isModifier) { if (down) pressed.add(found.key); else pressed.delete(found.key); }
      const writes = down && (pressed.size === 0 || (pressed.size === 1 && pressed.has("Shift"))) ? found.text : "";
      const shortcut = [...modifiers.filter((modifier) => pressed.has(modifier)), found.code].join("+");
      const does = editing[shortcut];
      const commands = (typeof does === "string" ? [does] : list(does)).map(String).filter((command) => !command.startsWith("insert")).map((command) => command.slice(0, -1));
      await ask("Input.dispatchKeyEvent", {
        type: !down ? "keyUp" : writes === "" ? "rawKeyDown" : "keyDown", modifiers: [...pressed].reduce((bits, modifier) => bits | (modifierBits[modifier] ?? 0), 0),
        windowsVirtualKeyCode: found.number, code: found.code, key: found.key, location: found.place, isKeypad: found.place === 3, ...(down ? { commands, text: writes, unmodifiedText: writes, autoRepeat: false } : {}),
      }, top);
    };
    const press = async (combination: string, stop: AbortSignal): Promise<void> => {
      // "Control++" is Control and the plus key.
      const names = combination === "+" ? ["+"] : combination.split(/(?<=[^+])\+/);
      for (const name of names) if (!keys.plain.has(name)) throw new Problem(`there is no key "${name}"`);
      const down: string[] = [];
      try { for (const name of names) { stopIf(stop); down.push(name); await sendKey(name, true); } } finally {
        for (const name of down.toReversed()) await sendKey(name, false).catch((error: unknown) => { pressed.clear(); if (!status.closed && !(error instanceof Replaced)) throw error; });
      }
    };
    const write = async (words: string): Promise<void> => { await ask("Input.insertText", { text: words }, top); };

    const evaluateIn = async (frame: Frame, expression: string, stop?: AbortSignal): Promise<unknown> => {
      // Right after a load, the browser may not have said yet where the page's scripts run.
      for (let turn = 0; turn < 100 && frame.main === undefined && !status.closed; turn += 1) await sleep(20);
      if (status.closed) throw isGone();
      if (frame.main === undefined) throw new Replaced();
      if (stop !== undefined) stopIf(stop);
      return resultOf(await ask("Runtime.evaluate", { expression, contextId: frame.main, returnByValue: true, awaitPromise: true, userGesture: !isBorrowed || status.clicks > 0 }, frame.session)).value;
    };
    const loadIn = async (frame: Frame): Promise<string> => String(await evaluateIn(frame, "performance.timeOrigin"));

    // Asks the page itself: one that ArcMod brought back as it was never says that it has loaded. By the clock, because a
    // tab in the background draws no frames.
    const reaches = async (states: readonly string[], limit: number): Promise<boolean> => {
      const until = performance.now() + limit;
      while (performance.now() < until && !status.closed) {
        const now = await inTime(evaluateIn(mainFrame(), "document.readyState"), Math.max(1, until - performance.now())).catch(() => undefined);
        if (states.includes(text(now))) return true;
        await sleep(100);
      }
      return false;
    };
    const parsed = ["interactive", "complete"];
    // Waits for the page to be another one, or another place in the same one, then until it can be read.
    const movedOn = async (before: number, until: number): Promise<void> => {
      while (status.moves === before) {
        if (status.closed) throw isGone();
        if (performance.now() > until) throw new Problem("it took too long");
        await sleep(20);
      }
    };
    const goto = async (address: string): Promise<void> => {
      const until = performance.now() + loadWithin;
      const before = status.moves;
      if (isBorrowed) proxy.allowOnce(client, id, "Page.navigate");
      const { errorText, isDownload } = await Promise.race([ask("Page.navigate", { url: address, frameId: id }, top), sleep(loadWithin).then(() => { throw new Problem("it took too long"); })]);
      const [, network] = /^net::(ERR_[A-Z_]{1,40})$/.exec(text(errorText)) ?? [];
      if (isDownload === true) throw new Problem("the address is a download, not a page");
      if (errorText !== undefined) throw new Problem(`the page didn't load${network === undefined ? "" : ` (${network})`}`);
      await movedOn(before, until);
      if (!await reaches(parsed, until - performance.now())) throw status.closed ? isGone() : new Problem("it took too long");
    };

    const attachFile = async (session: string, object: string, file: string): Promise<void> => { await ask("DOM.setFileInputFiles", { objectId: object, files: [file] }, session); };
    const upload = async (find: Find, file: string, stop: AbortSignal): Promise<void> => {
      const direct = { done: false };
      await trying(find, stop, async (element) => {
        if (await about(element, "isFileField") !== true) return undefined;
        stopIf(stop);
        await attachFile(element.frame.session, element.object, file);
        direct.done = true;
        return undefined;
      });
      if (direct.done) return;
      const asked = Promise.withResolvers<{ readonly params: Json; readonly session: string }>();
      const hear = (params: Json, session: string): void => { asked.resolve({ params, session }); };
      status.chooser = hear;
      try {
        await click(find, stop);
        const answer = await Promise.race([asked.promise, sleep(actWithin).then(() => undefined)]);
        const frame = frames.get(text(answer?.params.frameId));
        if (answer === undefined || frame === undefined) throw new Problem("clicking it didn't make the page ask for a file");
        await kitOf(frame);
        const { object } = await ask("DOM.resolveNode", { backendNodeId: answer.params.backendNodeId, executionContextId: frame.world }, answer.session);
        stopIf(stop);
        await attachFile(answer.session, text(record(object).objectId), file);
      } finally {
        // One that was stopped still waits for its own, and by then the next can be there.
        if (status.chooser === hear) status.chooser = undefined;
      }
    };

    const settled = async (work: () => Promise<void>, stop: AbortSignal): Promise<void> => {
      const requests: Request[] = [];
      status.requests = requests;
      try {
        await work();
        if (stop.aborted) return;
        await sleep(300);
        if (status.closed || stop.aborted) return;
        if (requests.some(({ loadsPage }) => loadsPage)) await reaches(["complete"], 10_000);
        const data = requests.filter(({ type }) => type === "XHR" || type === "Fetch" || type === "Script");
        if (data.length === 0) return;
        for (const until = performance.now() + 4000; performance.now() < until && !data.every(({ ended }) => ended) && !status.closed && !stop.aborted;) await sleep(50);
        await sleep(200);
      } finally { if (status.requests === requests) status.requests = undefined; }
    };

    const picture = async (what: "visible" | "full" | Find, stop: AbortSignal): Promise<{ readonly png: Buffer; readonly dots: number }> => {
      if (isBorrowed) {
        // With a part to cut out, the browser gives the tab another size for a moment, in front of the person.
        const { data } = await ask("Page.captureScreenshot", { format: "png" }, top);
        if (text(data) === "") throw new Problem("the browser gave no picture");
        const png = Buffer.from(text(data), "base64");
        return { png, dots: Math.round(100 * png.readUInt32BE(16) / number(record(await kit(mainFrame(), "size")).width)) / 100 };
      }
      // This stops the page's animations, and tells the page that they've ended.
      const all = [...frames.values()];
      await Promise.all(all.map(async (frame) => { await inTime(kit(frame, "prepare"), 3000).catch(() => undefined); }));
      try {
        const area: { box?: Area } = {};
        if (typeof what !== "string") await trying(what, stop, async (element, _, left) => {
          const waited = notReady(await inTime(about(element, "state", ["visible", "stable"], true), left())) ?? await scrollNear(element, 0);
          const box = waited === undefined ? await boxOf(element) : undefined;
          if (box === undefined || box.width === 0 || box.height === 0) return waited ?? new Later("it isn't visible");
          area.box = box;
          return undefined;
        });
        const size = record(await kit(mainFrame(), "size"));
        const window: Area = { x: number(size.x), y: number(size.y), width: number(size.width), height: number(size.height) };
        const full = what === "full" ? record(await kit(mainFrame(), "fullSize")) : {};
        const { box } = area;
        const [left, up] = [Math.floor((box?.x ?? 0) + window.x + 1e-3), Math.floor((box?.y ?? 0) + window.y + 1e-3)];
        const wanted: Area = what === "full" ? { x: 0, y: 0, width: number(full.width), height: number(full.height) } : box === undefined ? window
          : { x: left, y: up, width: Math.ceil(box.x + window.x + box.width - 1e-3) - left, height: Math.ceil(box.y + window.y + box.height - 1e-3) - up };
        // One dot for each of the page's pixels, also on a Retina display.
        const { contentSize, cssContentSize } = await ask("Page.getLayoutMetrics", {}, top);
        const dots = number(record(contentSize).width) / number(record(cssContentSize).width) || 1;
        const { data } = await ask("Page.captureScreenshot", { format: "png", clip: { ...wanted, scale: 1 / dots }, captureBeyondViewport: wanted.width > window.width || wanted.height > window.height }, top);
        if (text(data) === "") throw new Problem("the browser gave no picture");
        return { png: Buffer.from(text(data), "base64"), dots: 1 };
      } finally {
        await Promise.all(all.map(async (frame) => { await inTime(kit(frame, "restore"), 3000).catch(() => undefined); }));
      }
    };

    const outline = async (): Promise<Outline | undefined> => {
      const inside: Record<string, unknown> = {};
      const missing: string[] = [];
      const read = async (frame: Frame): Promise<Json | undefined> => {
        const found = await inTime(kit(frame, "outline"));
        if (!isRecord(found)) return undefined;
        await Promise.all(list(found.frames).map(String).map(async (reference) => {
          const element = await elementFrom(frame, "referred", reference);
          const child = element === undefined ? undefined : await shownIn(element);
          if (element !== undefined && child === undefined) missing.push(reference);
          // One that doesn't answer is left empty.
          const part = child === undefined ? undefined : await read(child).catch(() => undefined);
          if (part !== undefined) inside[reference] = { json: part.json, baseURI: part.baseURI };
        }));
        return found;
      };
      try {
        const whole = await read(mainFrame());
        return whole === undefined ? undefined : { text: text(await kit(mainFrame(), "render", whole.json, inside)), missing };
      } finally { letGo(); }
    };

    const withReferred = async <Result>(reference: string, use: (element: Element) => Promise<Result>): Promise<Result | undefined> => {
      try { const element = await referred(reference); return element === undefined ? undefined : await use(element); } finally { letGo(); }
    };
    const page: Page = {
      id, opener, events: undefined,
      url: () => mainFrame().url,
      isClosed: () => status.closed,
      hasLoaded: () => status.loaded,
      evaluate: (expression, stop) => evaluateIn(mainFrame(), expression, stop),
      loadId: () => loadIn(mainFrame()),
      loadIdOf: async (reference) => { const frame = await frameOf(reference); return frame === undefined ? undefined : await loadIn(frame); },
      outline,
      anyFilledIn: async (selector) => (await Promise.all([...frames.values()].map((frame) => inTime(kit(frame, "anyFilledIn", selector)).catch(() => true)))).some((filled) => filled !== false),
      matches: async (reference, selector) => await withReferred(reference, (element) => about(element, "is", selector)) !== false,
      exists: async (reference) => await withReferred(reference, () => Promise.resolve(true)) === true,
      text: async (reference) => text(await withReferred(reference, (element) => about(element, "text"))),
      goto,
      travel: async (by, stop) => {
        const { currentIndex, entries } = await ask("Page.getNavigationHistory", {}, top);
        const entry = record(list(entries)[number(currentIndex) + by]);
        if (typeof entry.id !== "number") throw new Problem(`there is no page to go ${by < 0 ? "back" : "forward"} to`);
        const before = status.moves;
        stopIf(stop);
        if (isBorrowed) proxy.allowOnce(client, id, "Page.navigateToHistoryEntry");
        await ask("Page.navigateToHistoryEntry", { entryId: entry.id }, top);
        // ArcMod can bring back a page as it was. That's no load, so waiting for one would never end.
        await movedOn(before, performance.now() + loadWithin);
      },
      reload: async () => {
        const [before, until] = [status.moves, performance.now() + loadWithin];
        if (isBorrowed) proxy.allowOnce(client, id, "Page.reload");
        await ask("Page.reload", {}, top);
        await movedOn(before, until);
        if (!await reaches(parsed, until - performance.now())) throw new Problem("it took too long");
      },
      loaded: async (limit) => { await reaches(["complete"], limit); },
      click,
      hover: (find, stop) => pointer(find, stop, "hover", (point) => mouse("mouseMoved", point, "none", 0)),
      check: async (find, wanted, stop) => {
        const now = { checked: false, isRadio: false };
        const look = (): Promise<void> => trying(find, stop, async (element) => {
          const { received, isRadio } = record(await about(element, "isChecked"));
          now.checked = received === "checked";
          now.isRadio = isRadio === true;
          return undefined;
        });
        await look();
        if (now.checked === wanted) return;
        if (!wanted && now.isRadio) throw new Problem("a radio button can't be unchecked. Choose another one in its group");
        await click(find, stop);
        await look();
        if (now.checked !== wanted) throw new Problem("clicking it didn't change it");
      },
      fill: (find, value, stop) => trying(find, stop, async (element) => {
        const shown = await isShown(element.frame);
        stopIf(stop);
        const answer = await about(element, "fill", value, shown);
        if (answer !== "needsinput") return notReady(answer);
        stopIf(stop);
        await arrives("text", stop, () => value === "" ? press("Delete", stop) : write(value));
        return undefined;
      }),
      type: async (find, value, stop) => {
        await trying(find, stop, async (element) => notReady(await about(element, "focus")));
        if (value !== "") await arrives("text", stop, async () => {
          for (const letter of value) {
            stopIf(stop);
            if (keys.plain.has(letter)) await press(letter, stop); else await write(letter);
          }
        });
      },
      select: (find, option, stop) => trying(find, stop, async (element) => {
        const shown = await isShown(element.frame);
        stopIf(stop);
        return notReady(await about(element, "choose", option, shown));
      }),
      upload,
      press: (key, stop) => arrives("key", stop, () => press(key, stop)),
      scrollTo: (find, stop) => trying(find, stop, async (element, _, left) => {
        const waited = notReady(await inTime(about(element, "state", ["stable"], true), left()));
        stopIf(stop);
        return waited ?? await scrollNear(element, 0);
      }),
      shows: async (selector) => {
        // A wait goes on next to other commands, whose elements aren't its to release.
        const own = new Set<string>();
        const found = await Promise.all([...frames.values()].map(async (frame) => {
          const isMain = frame.id === id;
          // A frame that doesn't answer shows nothing. What's wrong with the page itself is for the caller.
          return await inTime((async () => await kit(frame, "shows", selector) === true && await isShown(frame, own))(), isMain ? answerWithin : 2000).catch((error: unknown) => {
            // Nobody says so when a frame has gone to a page that agents may not see, such as an extension's.
            if (error instanceof Replaced && (isMain || performance.now() - frame.since < frameWithin)) return undefined;
            if (isMain) throw error;
            return false;
          });
        })).finally(() => { letGo(own); });
        return found.includes(true) ? true : found.includes(undefined) ? undefined : false;
      },
      // One frame that never finishes doesn't count for long.
      isReady: async () => (await Promise.all([...frames.values()].map(async (frame) => {
        if (frame.id === id) return await inTime(kit(frame, "isReady")) === true;
        return await inTime(kit(frame, "isReady"), 2000).then((ready) => ready === true, (error: unknown) => !(error instanceof Replaced)) || performance.now() - frame.since > frameWithin;
      }))).every((ready) => ready),
      nextChange: (key) => new Promise((resolve) => {
        const end = (): void => { if (watches.get(key) === end) watches.delete(key); resolve(); };
        watches.get(key)?.();
        watches.set(key, end);
        for (const frame of frames.values()) kit(frame, "nextChange", key).then(end, () => undefined);
      }),
      forget: (key) => {
        watches.get(key)?.();
        for (const frame of frames.values()) if (frame.kit !== undefined && !status.closed) kit(frame, "forget", key).catch(() => undefined);
      },
      settled,
      picture,
      acting,
      close: async () => {
        // This one asks the person first if the page wants to, as when they close it themselves.
        if (isBorrowed) { proxy.allowOnce(client, id, "Page.close"); await ask("Page.close", {}, top).catch((error: unknown) => { if (!status.closed) throw error; }); } else await send("Target.closeTarget", { targetId: id });
        for (let turn = 0; turn < 100 && !status.closed; turn += 1) await sleep(20);
      },
    };
    const cleanUp = async (): Promise<void> => {
      if (!isBorrowed) return;
      await Promise.all([...frames.values()].filter((frame) => frame.kit !== undefined).map(async (frame) => { await inTime(kit(frame, "leave"), 2000).catch(() => undefined); }));
    };
    // Known before the browser says where its scripts run, whatever is answered first. A frame of another site is made when
    // it gets its session, and one of the same site when its page answers, which does that in the order it was asked.
    mainFrame();
    return { page, ready: begin(top), cleanUp };
  };

  return {
    newPage: async (place) => {
      // The proxy takes the place for the message right after it.
      proxy.placeNext(client, place);
      const { targetId } = await send("Target.createTarget", { url: "about:blank" });
      const made = pages.get(text(targetId));
      if (made === undefined) throw new Closed();
      await made.ready;
      return made.page;
    },
    borrow: async (target) => {
      borrowing.add(target);
      try {
        await inTime(proxy.borrow(client, target));
        // The browser says so before it answers, but the messages come one at a time.
        for (let turn = 0; turn < 250 && !pages.has(target); turn += 1) await sleep(20);
        const made = pages.get(target);
        if (made === undefined) throw new Problem("the tab can't be used");
        await inTime(made.ready);
        return made.page;
      } catch (error) {
        proxy.giveBack(client, target);
        throw error;
      } finally { borrowing.delete(target); }
    },
    giveBack: async (page) => {
      await pages.get(page.id)?.cleanUp();
      proxy.giveBack(client, page.id);
      // The next use has to find it gone.
      for (let turn = 0; turn < 100 && !page.isClosed(); turn += 1) await sleep(20);
    },
    others: async () => await inTime(proxy.others(client)),
    lost: () => {
      state.gone = true;
      for (const { reject } of waiting.values()) reject(new Error("the browser is gone"));
      waiting.clear();
    },
    leave: async () => {
      await Promise.all([...pages.values()].map(async ({ cleanUp }) => { await cleanUp(); }));
      await proxy.leave(client);
    },
  };
};
// It may work a moment later.
class Later extends Error { constructor(message: string, readonly detail?: string) { super(message); this.name = "Later"; } }
export const closedTab = "the tab was closed, maybe by the user";
export const leftTab = "the tab shows a page of ArcMod's or of an extension now, which can't be used";
export const detachedTab = "ArcMod ended the connection to the tab, which is still open. Try again";
class Closed extends Problem { constructor(message = closedTab) { super(message); this.name = "Closed"; } }
