// What an agent reads of ArcMod's own actions, for arcmod action: Spaces, the sidebar, split views and the like. ArcMod
// says itself what there is (actions.list), so no list of them is here.
import { isRecord, type Json } from "./tab-proxy";

const recordsIn = (value: unknown): readonly Json[] => Array.isArray(value) ? value.filter(isRecord) : [];
const text = (value: unknown): string => typeof value === "string" ? value : "";
export const eventNames = (list: Json): readonly string[] => recordsIn(list.events).map(({ name }) => text(name));

// The arguments with a name of the command's own in place of an ID of Arc's.
export const tabArguments: readonly string[] = ["tab", "with"];
const isNamed = (key: string): boolean => tabArguments.includes(key) || key === "window";

const argumentsOf = ({ arguments: schema }: Json): readonly { readonly key: string; readonly about: string; readonly isRequired: boolean }[] => {
  if (!isRecord(schema) || !isRecord(schema.properties)) return [];
  const required: readonly unknown[] = Array.isArray(schema.required) ? schema.required : [];
  return Object.entries(schema.properties).map(([key, about]) => ({ key, about: isRecord(about) ? text(about.description) : "", isRequired: required.includes(key) }));
};
const usageOf = (action: Json): string => {
  const all = argumentsOf(action);
  const first = all.filter(({ key }) => key === "tab");
  const rest = all.filter(({ key }) => key !== "tab");
  return [text(action.name), ...[...first, ...rest.filter(({ isRequired }) => isRequired), ...rest.filter(({ isRequired }) => !isRequired)].map(({ key, isRequired }) => {
    const usage = key === "tab" ? "<tab>" : `--${key} <${tabArguments.includes(key) ? "tab" : key}>`;
    return isRequired ? usage : `[${usage}]`;
  })].join(" ");
};
// All of this is ArcMod's own text.
export const describeActions = (list: Json): string => {
  const actions = recordsIn(list.actions).filter(({ name }) => name !== "actions.list");
  const others = new Map(actions.flatMap(argumentsOf).filter(({ key }) => !isNamed(key)).map(({ key, about }): readonly [string, string] => [key, about]));
  const events = eventNames(list);
  return [
    "What this ArcMod can do, with arcmod action:",
    ...actions.map((action) => `  ${usageOf(action)}\n      ${text(action.help)}`),
    "A <tab> is a name such as t1 or u1, and a <window> one such as w1. tab.list and window.list tell them.",
    ...[...others].map(([key, about]) => `<${key}>: ${about}`),
    ...(events.length === 0 ? [] : [`Events, for wait --event and events --all: ${events.join(", ")}`]),
  ].join("\n");
};

// One line for each thing in a list, so that a long one can be cut or searched.
export const resultLines = (result: Json): string => Object.entries(result).flatMap(([key, value]) =>
  Array.isArray(value) ? [`${key}:`, ...value.map((item: unknown) => JSON.stringify(item))] : [`${key}: ${JSON.stringify(value)}`]).join("\n");
