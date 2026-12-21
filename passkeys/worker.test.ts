import { expect, test } from "bun:test";

// A stand-in for the parts of the extension API the worker uses.
type Listener = (value: unknown) => void;
const listeners = (): { readonly add: (listener: Listener) => void; readonly fire: (value?: unknown) => void } => {
  const all: Listener[] = [];
  return { add: (listener) => { all.push(listener); }, fire: (value) => { for (const listener of all) listener(value); } };
};
const action = { badge: "", title: "" };
const nativeMessages = listeners();
const nativeDisconnect = listeners();
const connections = listeners();
const runtime = { id: "worker-test", lastError: undefined as { message: string } | undefined, onConnect: { addListener: connections.add },
  connectNative: () => ({ postMessage: () => undefined, disconnect: () => undefined, onMessage: { addListener: nativeMessages.add }, onDisconnect: { addListener: nativeDisconnect.add } }) };
Object.assign(globalThis, { chrome: {
  runtime,
  action: { setBadgeText: async ({ text }: { text: string }) => { action.badge = text; }, setTitle: async ({ title }: { title: string }) => { action.title = title; }, onClicked: { addListener: () => undefined } },
  tabs: { sendMessage: async () => undefined },
} });
await import("./arcmod/worker");

const ask = (id: string): unknown[] => {
  const answers: unknown[] = [];
  const page = listeners();
  connections.fire({ sender: { id: "worker-test", origin: "https://example.com", url: "https://example.com/sign-in" }, postMessage: (message: unknown) => { answers.push(message); },
    disconnect: () => undefined, onMessage: { addListener: page.add }, onDisconnect: { addListener: () => undefined } });
  page.fire({ type: "request", id, kind: "get", options: "{}", anchor: null });
  return answers;
};

test("the toolbar button says why Chrome couldn't answer, until it can again", () => {
  runtime.lastError = { message: "Specified native messaging host not found." };
  const first = ask("one");
  nativeDisconnect.fire();
  expect(first).toEqual([{ type: "result", id: "one", outcome: { tag: "unavailable", reason: "Specified native messaging host not found." } }]);
  expect(action.badge).toBe("!");
  expect(action.title).toContain("Specified native messaging host not found.");

  runtime.lastError = undefined;
  ask("two");
  nativeMessages.fire({ type: "result", id: "two", outcome: { tag: "credential", json: "{}" } });
  expect(action.badge).toBe("");
  expect(action.title).toBe("Use a passkey from Chrome on this page");
});
