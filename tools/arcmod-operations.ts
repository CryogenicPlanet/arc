// What the arcmod command can do. The command line and the MCP server are both made from this list, so they can't differ.
import { durationOf } from "./arcmod-watch";
import { isRecord, type Json } from "./tab-proxy";

export type Operation =
  | { readonly name: "open"; readonly url: string; readonly read: boolean; readonly incognito: boolean; readonly headless: boolean; readonly profile: string | undefined; readonly window: string | undefined }
  | { readonly name: "read"; readonly tab: string | undefined; readonly text: boolean; readonly find: string | undefined; readonly within: string | undefined; readonly max: number }
  | { readonly name: "do"; readonly tab: string | undefined; readonly steps: readonly string[] }
  | { readonly name: "script"; readonly tab: string | undefined; readonly code: string }
  | { readonly name: "wait"; readonly tab: string | undefined; readonly text: string | undefined; readonly gone: string | undefined; readonly url: string | undefined; readonly closed: boolean; readonly event: string | undefined; readonly for: string | undefined }
  | { readonly name: "events"; readonly tab: string | undefined; readonly all: boolean; readonly since: number | undefined; readonly for: string | undefined; readonly json: boolean }
  | { readonly name: "tabs"; readonly all: boolean }
  | { readonly name: "here" }
  | { readonly name: "windows" }
  | { readonly name: "action"; readonly action: string | undefined; readonly arguments: Json }
  | { readonly name: "close"; readonly tabs: readonly string[] }
  | { readonly name: "shot"; readonly tab: string | undefined; readonly full: boolean; readonly on: string | undefined };

type Field = { readonly type: "string" | "boolean" | "integer" | "strings" | "object"; readonly about: string; readonly required?: true };
interface Description {
  readonly usage: string;
  readonly about: string;
  readonly readOnly: boolean;
  // What's different over MCP, or false if it's only a command.
  readonly mcp?: string | false;
  readonly fields: Readonly<Record<string, Field>>;
}
const tab: Field = { type: "string", about: "The tab, such as t1. Not needed when only one is open, or when a reference says which. One of the user's, such as u1, always has to be named" };
export const longest = 12_000;
// Codex gives up on a tool after a minute.
export const mostOverMcp = "50s";

export const stepHelp = `  click a7                    also: doubleclick, hover, check, uncheck
  fill a5 some text           replaces what's in a field. type a5 some text sends it key by key
  press Enter
  select a9 Blue              an option by its label or value
  upload a4 report.pdf        a file from the folder the agent was started in
  goto https://example.com    also: back, forward, reload
  scroll down                 also: scroll up, scroll a40
  wait Saved                  until the text shows. wait-gone Loading, wait 2s
In place of a reference: button "Save", link "Next", textbox "Email" (a role and its name), or text "Read more".`;

export const operations: Readonly<Record<Operation["name"], Description>> = {
  open: {
    usage: "open <address> [--read] [--profile <name>] [--window <name>] [--incognito] [--headless]", readOnly: false,
    about: "Open a web page in a new background tab and get the tab's name. With read, get the page too, as read gives it. With incognito, the tab goes to an incognito window that ArcMod opens for this session, behind what the user is doing. They can watch it and sign in there, and it shares the logins of the incognito windows they have open. Add headless for a private session of your own instead: always signed out, without a window, and gone when its last tab closes. With incognito and a window, the tab goes to that incognito window of the user's. Only do that if they asked for it. Without a profile or a window, the tab goes to the window the user used last",
    fields: { url: { type: "string", about: "The address", required: true }, read: { type: "boolean", about: "Also read the page" }, incognito: { type: "boolean", about: "Open it in an incognito window, without the profile's logins" }, headless: { type: "boolean", about: "With incognito: no window, and a private session of your own" }, profile: { type: "string", about: "In this profile, with its logins. windows lists them" }, window: { type: "string", about: "In this window, such as w2. windows lists them. One marked incognito also needs incognito" } },
  },
  read: {
    usage: "read [tab] [--find <text>] [--within <reference>] [--text] [--max <characters>]", readOnly: true,
    about: "Read a page as an outline. [a7] after an element is its reference for do and shot. A reference stays with its element and never moves to another; after a page load there are new ones",
    fields: {
      tab, find: { type: "string", about: "Only lines with this text, and what they're in" }, within: { type: "string", about: "Only this element, by its reference" },
      text: { type: "boolean", about: "The plain text in place of the outline. Good for articles" }, max: { type: "integer", about: `The most characters to return. ${longest} if left out` },
    },
  },
  do: {
    usage: "do [tab] '<step>' ['<step>' …]", readOnly: false,
    about: `Act on a page: one or more steps in order, stopping at the first that fails. Returns what changed on the page. Steps:\n${stepHelp}`,
    fields: { tab, steps: { type: "strings", about: "The steps, one string each, such as \"fill a5 Ada\" and \"click a7\"", required: true } },
  },
  script: {
    usage: "script [tab] '<JavaScript>'", readOnly: false,
    about: "Run JavaScript in the page and get what it returns, as JSON. An expression, or statements with return; await works. Best for pulling data out of a page in one call",
    fields: { tab, code: { type: "string", about: "The JavaScript", required: true } },
  },
  wait: {
    usage: "wait [tab] ['<text>'] [--gone '<text>'] [--url '<address with *>'] [--closed] [--event <name>] [--for 10m]", readOnly: true,
    about: "Wait until something is so in a tab: a text shows, a text is gone, the address fits or the tab is closed. What's already so ends it at once, and the first of several does. It goes on through page loads and other sites, so use it while the user signs in. Other commands on the tab work meanwhile. If the user closes the tab, it fails, unless closed was asked for. It waits 1m, or as long as for says, up to 24h. When the time is up, it says what the tab shows now (exit code 3). With event, wait for something in ArcMod itself instead, such as space.shown. action lists the events. With a tab, only one about that tab counts, such as tab.shown once the user looks at it",
    mcp: `Over MCP it waits ${mostOverMcp} at most. For longer, run the command arcmod wait in the background, if you have a shell`,
    fields: {
      tab, text: { type: "string", about: "This text shows, anywhere on the page" }, gone: { type: "string", about: "This text doesn't show any more" },
      url: { type: "string", about: "The whole address fits this. * stands for anything: https://example.com/orders*" }, closed: { type: "boolean", about: "The tab is closed" },
      event: { type: "string", about: "ArcMod tells of this event from now on, such as tab.shown. What's so already doesn't count, but what you did just before can. Goes with nothing but a tab and for" },
      for: { type: "string", about: "How long at most, such as 30s" },
    },
  },
  events: {
    usage: "events [tab] [--all] [--since <number>] [--for 10m] [--json]", readOnly: true, mcp: false,
    about: "Print what happens to this session's tabs, one line each as it happens: opened, address, loaded, dialog, closed. Each has a number. With since, print what happened after that number and stop, or go on for a time with for. Without it, print from now on until it's stopped. The last 500 are kept. With all, also what happens to the user's tabs that you use, and in ArcMod itself: windows, Spaces, the sidebar, and which tab is on screen. ArcMod only tells of those once you've asked with all",
    fields: {
      tab, all: { type: "boolean", about: "Also the user's tabs, and ArcMod itself" }, since: { type: "integer", about: "Those after this number. 0 for all" }, for: { type: "string", about: "How long, such as 10m" }, json: { type: "boolean", about: "One JSON object for each line" },
    },
  },
  tabs: {
    usage: "tabs [--all]", readOnly: true,
    about: "List this session's tabs. With all, also those the user has open, by window. Their names start with u, and the other commands take them. They stay the user's: use one if the user means it, and leave it as it was apart from what they asked for",
    fields: { all: { type: "boolean", about: "Also the user's tabs" } },
  },
  here: { usage: "here", about: "Name the tab the user is looking at, such as u1, for when they say this page or this tab", readOnly: true, fields: {} },
  windows: { usage: "windows", about: "List the ArcMod windows and profiles a new tab can go to, for open. What's in the windows isn't shown", readOnly: true, fields: {} },
  action: {
    usage: "action [<name> [tab] [--<argument> <text> …] | <name> '<JSON object>']", readOnly: false,
    about: "Use ArcMod itself: Spaces, the sidebar, split views, and pinning, moving, showing or loading tabs. Without a name, list what this ArcMod can do and with which arguments. The user sees most of these happen, so do only what they asked for. If ArcMod says that something has to be done first, do that only if it's part of it, and otherwise tell them. Tabs are called t1 or u1 and windows w1, as in the other commands. A tab that isn't loaded gets a name too, and can be read once it's loaded",
    fields: { action: { type: "string", about: "The action's name, such as tab.list. Leave it out for the list" }, arguments: { type: "object", about: 'Its arguments by name, such as {"tab": "u1"}' } },
  },
  close: {
    usage: "close <tab> [<tab> …] | close all", readOnly: false, about: "Close tabs of this session",
    fields: { tabs: { type: "strings", about: "Their names, or all", required: true } },
  },
  shot: {
    usage: "shot [tab] [--on <reference>] [--full]", readOnly: true, about: "Take a picture of what a tab shows. Use read first: it's shorter, and it has the references",
    fields: { tab, on: { type: "string", about: "Only this element, by its reference. Not in a tab of the user's" }, full: { type: "boolean", about: "The whole page, not only the visible part. Not in a tab of the user's" } },
  },
};
export const isOperation = (name: unknown): name is Operation["name"] => typeof name === "string" && Object.hasOwn(operations, name);

// Checks what came in from outside. Returns the operation, or what's wrong with it.
export const decode = (name: unknown, given: unknown): Operation | string => {
  if (!isOperation(name)) return `There is no command ${typeof name === "string" ? name : ""}. There are: ${Object.keys(operations).join(", ")}.`;
  const { fields } = operations[name];
  const input = given === undefined ? {} : given;
  if (!isRecord(input)) return `${name} takes named arguments.`;
  for (const [key, value] of Object.entries(input)) {
    const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (field === undefined) return `${name} has no ${key}. It takes: ${Object.keys(fields).join(", ") || "nothing"}.`;
    const fits = field.type === "strings" ? Array.isArray(value) && value.every((item) => typeof item === "string") : field.type === "object" ? isRecord(value) : field.type === "integer" ? Number.isInteger(value) : typeof value === field.type;
    if (!fits) return `${key} should be ${{ string: "text", boolean: "true or false", integer: "a whole number", strings: "a list of texts", object: "an object with the arguments" }[field.type]}.`;
  }
  const string = (key: string): string | undefined => { const value = input[key]; return typeof value === "string" && value.trim() !== "" ? value : undefined; };
  const strings = (key: string): readonly string[] => { const value = input[key]; return Array.isArray(value) ? value.map(String).filter((item) => item.trim() !== "") : []; };
  const missing = Object.entries(fields).find(([key, field]) => field.required === true && (field.type === "strings" ? strings(key).length === 0 : string(key) === undefined));
  if (missing !== undefined) return `${name} needs ${missing[0]}. Usage: arcmod ${operations[name].usage}`;
  switch (name) {
    case "open": {
      const [profile, window, incognito] = [string("profile"), string("window"), input.incognito === true];
      if (incognito && profile !== undefined) return "An incognito tab has none of a profile's logins, so it can't go to a profile.";
      const headless = input.headless === true;
      if (headless && !incognito) return "headless only goes with incognito. An ordinary tab stays in the background already.";
      if (headless && window !== undefined) return "A headless tab has no window, so it can't go to one.";
      return { name, url: string("url") ?? "", read: input.read === true, incognito, headless, profile, window };
    }
    case "read": return { name, tab: string("tab"), text: input.text === true, find: string("find"), within: string("within"), max: typeof input.max === "number" && input.max > 0 ? input.max : longest };
    case "do": return { name, tab: string("tab"), steps: strings("steps") };
    case "script": return { name, tab: string("tab"), code: string("code") ?? "" };
    case "wait":
    case "events": {
      const [tab, limit] = [string("tab"), string("for")];
      if (limit !== undefined && durationOf(limit) === undefined) return `for should be a time up to 24h, such as 90s, 10m or 2h. It's ${limit}.`;
      if (name === "events") {
        const since = typeof input.since === "number" ? input.since : undefined;
        return since !== undefined && since < 0 ? "since should be the number of an event, or 0." : { name, tab, all: input.all === true, since, for: limit, json: input.json === true };
      }
      const wait = { name, tab, text: string("text"), gone: string("gone"), url: string("url"), closed: input.closed === true, event: string("event"), for: limit };
      const isForPage = wait.text !== undefined || wait.gone !== undefined || wait.url !== undefined || wait.closed;
      if (wait.event !== undefined && isForPage) return "event is about ArcMod itself, so it can't go with a text, gone, url or closed. Use two waits.";
      if (wait.event === undefined && !isForPage) return `Say what to wait for: a text, gone, url, closed or event. Usage: arcmod ${operations.wait.usage}`;
      return wait;
    }
    case "tabs": return { name, all: input.all === true };
    case "here":
    case "windows": return { name };
    case "action": {
      const [action, given] = [string("action"), isRecord(input.arguments) ? input.arguments : {}];
      return action === undefined && Object.keys(given).length > 0 ? `Say which action. Usage: arcmod ${operations.action.usage}` : { name, action, arguments: given };
    }
    case "close": return { name, tabs: strings("tabs") };
    case "shot": return { name, tab: string("tab"), full: input.full === true, on: string("on") };
  }
};

export type Target = { readonly by: "reference"; readonly reference: string } | { readonly by: "role"; readonly role: string; readonly name: string } | { readonly by: "text"; readonly text: string };
export type Step =
  | { readonly verb: "click" | "doubleclick" | "hover" | "check" | "uncheck"; readonly target: Target }
  | { readonly verb: "fill" | "type" | "select" | "upload"; readonly target: Target; readonly text: string }
  | { readonly verb: "press"; readonly key: string }
  | { readonly verb: "goto"; readonly url: string }
  | { readonly verb: "back" | "forward" | "reload" }
  | { readonly verb: "wait" | "wait-gone"; readonly text: string }
  | { readonly verb: "pause"; readonly ms: number }
  | { readonly verb: "scroll"; readonly to: Target | "up" | "down" };

// a7 in the page itself, f2a7 in a frame. The letters stand for one loaded page of one tab.
export const referencePattern = /^([a-su-z]{1,3})(\d+)$/;
const quoted = /^"(?:[^"\\]|\\.)*"/;
const unquote = (text: string): string => {
  if (quoted.exec(text)?.[0] !== text) return text;
  try { return String(JSON.parse(text)); } catch { return text.slice(1, -1); }
};
// A target at the start of the text, and what comes after it.
const takeTarget = (text: string): { readonly target: Target; readonly rest: string } | undefined => {
  const [word = ""] = /^\S+/.exec(text) ?? [];
  const after = text.slice(word.length).trimStart();
  if (referencePattern.test(word)) return { target: { by: "reference", reference: word }, rest: after };
  const [name] = quoted.exec(after) ?? [];
  if (!/^[a-z]+$/.test(word) || name === undefined) return undefined;
  const rest = after.slice(name.length).trimStart();
  return { target: word === "text" ? { by: "text", text: unquote(name) } : { by: "role", role: word, name: unquote(name) }, rest };
};
const onTarget = ["click", "doubleclick", "hover", "check", "uncheck"] as const;
const withText = ["fill", "type", "select", "upload"] as const;
const alone = ["back", "forward", "reload"] as const;
export const verbs: readonly string[] = [...onTarget, ...withText, ...alone, "press", "goto", "wait", "wait-gone", "scroll"];

// Reads one step, or says what's wrong with it.
export const parseStep = (line: string): Step | string => {
  const step = line.trim();
  const [verb = ""] = /^\S+/.exec(step) ?? [];
  const rest = step.slice(verb.length).trim();
  const wrong = (needs: string): string => `Can't read the step "${step}": ${needs}`;
  const example = `Name an element by its reference (${verb} a7) or by role and name (${verb} button "Save").`;
  const plain = alone.find((name) => name === verb);
  if (plain !== undefined) return rest === "" ? { verb: plain } : wrong(`${verb} stands alone.`);
  const taken = takeTarget(rest);
  const act = onTarget.find((name) => name === verb);
  if (act !== undefined) return taken === undefined ? wrong(example) : taken.rest === "" ? { verb: act, target: taken.target } : wrong(`nothing goes after the element. Put the next step in a string of its own.`);
  const write = withText.find((name) => name === verb);
  // An empty text only makes sense for a field: it clears it.
  if (write !== undefined) return taken === undefined ? wrong(example) : taken.rest === "" && write !== "fill" ? wrong(`${verb} needs an element and then a text.`) : { verb: write, target: taken.target, text: unquote(taken.rest) };
  switch (verb) {
    case "press": return rest === "" ? wrong("name a key, such as Enter or Shift+Tab.") : { verb, key: rest };
    case "goto": return rest === "" ? wrong("name an address.") : { verb, url: rest };
    case "scroll": return rest === "up" || rest === "down" ? { verb, to: rest } : taken === undefined || taken.rest !== "" ? wrong("say down, up or an element.") : { verb, to: taken.target };
    case "wait":
    case "wait-gone": {
      const seconds = verb === "wait" ? Number(/^(\d+(?:\.\d+)?)s$/.exec(rest)?.[1] ?? Number.NaN) : Number.NaN;
      if (!Number.isNaN(seconds)) return seconds <= 30 ? { verb: "pause", ms: seconds * 1000 } : wrong("30s is the longest wait.");
      return rest === "" ? wrong("name a text to wait for, or a time such as 2s.") : { verb, text: unquote(rest) };
    }
    default: return wrong(`there is no ${verb || "empty step"}. There are: ${verbs.join(", ")}.`);
  }
};

// The command line's words as an operation. `input` is what came in through a pipe, for steps and scripts.
export const fromCommandLine = (words: readonly string[], input: () => Promise<string>): Promise<Operation | string> => readWords(words, input);
const readWords = async ([name = "", ...words]: readonly string[], input: () => Promise<string>): Promise<Operation | string> => {
  if (verbs.includes(name) && !isOperation(name)) return `${name} is a step of do. Write: arcmod do '${[name, ...words].join(" ")}'`;
  if (!isOperation(name)) return decode(name, {});
  const { fields, usage } = operations[name];
  const options: Record<string, unknown> = {};
  const plain: string[] = [];
  const queue = [...words];
  while (queue.length > 0) {
    const word = queue.shift() ?? "";
    // After --, and in a step or a script, two dashes are only text.
    if (word === "--") { plain.push(...queue.splice(0)); break; }
    const [, key, inline] = /^--([a-zA-Z]+)(?:=(.*))?$/s.exec(word) ?? [];
    if (key === undefined) { plain.push(word); continue; }
    // Only ArcMod knows what an action takes.
    const field: Field | undefined = name === "action" ? { type: "string", about: "" } : Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (field === undefined) return `${name} has no --${key}. Usage: arcmod ${usage}`;
    if (field.type === "boolean") { options[key] = true; continue; }
    const value = inline ?? queue.shift();
    if (value === undefined) return `--${key} needs a value. Usage: arcmod ${usage}`;
    options[key] = field.type === "integer" ? Number(value) : value;
  }
  if (name === "tabs" || name === "windows") return plain.length === 0 ? decode(name, options) : `${name} takes nothing else.`;
  if (name === "close") return decode(name, { tabs: plain });
  if (name === "open") return plain.length > 1 ? `open takes one address. Usage: arcmod ${usage}` : decode(name, { ...options, ...(plain[0] === undefined ? {} : { url: plain[0] }) });
  if (name === "action") {
    const action = plain.shift();
    const given = plain[0] ?? "";
    const isTab = /^[tu]\d+$/.test(given) && options.tab === undefined;
    const isJson = given.startsWith("{") && Object.keys(options).length === 0;
    if (isTab || isJson) plain.shift();
    if (plain.length > 0) return `action doesn't take "${plain[0] ?? ""}" there. Usage: arcmod ${usage}`;
    if (isTab) options.tab = given;
    if (!isJson) return decode(name, { ...(action === undefined ? {} : { action }), arguments: options });
    try { return decode(name, { action, arguments: JSON.parse(given) }); } catch { return `This isn't JSON: ${given}`; }
  }
  if (/^[tu]\d+$/.test(plain[0] ?? "")) options.tab ??= plain.shift();
  if (name === "wait") {
    const [text, another] = plain;
    if (another !== undefined) return `wait takes one text. Put it in quotes: arcmod wait '${plain.join(" ")}'`;
    if (text !== undefined && durationOf(text) !== undefined) return `To wait for a time, use a step of do: arcmod do 'wait ${text}'. To wait at most that long for something, use --for ${text}.`;
    return decode(name, { ...options, ...(text === undefined ? {} : { text }) });
  }
  if (name === "do" || name === "script") {
    const given = plain.length === 0 || (plain.length === 1 && plain[0] === "-") ? [await input()] : plain;
    return decode(name, { ...options, ...(name === "do" ? { steps: given.flatMap((step) => step.split("\n")).filter((step) => step.trim() !== "") } : { code: given.join(" ") }) });
  }
  return plain.length > 0 ? `${name} doesn't take "${plain[0] ?? ""}". Usage: arcmod ${usage}` : decode(name, options);
};

// For MCP.
export const toolDefinitions = Object.entries(operations).filter(([, { mcp }]) => mcp !== false).map(([name, { about, readOnly, fields, mcp }]) => ({
  name, description: `${about}.${mcp === undefined ? "" : ` ${String(mcp)}.`}`,
  inputSchema: {
    type: "object", additionalProperties: false, required: Object.entries(fields).filter(([, field]) => field.required === true).map(([key]) => key),
    properties: Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, { ...(field.type === "strings" ? { type: "array", items: { type: "string" } } : { type: field.type }), description: field.about }])),
  },
  annotations: { readOnlyHint: readOnly, openWorldHint: true },
}));
