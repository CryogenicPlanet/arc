// Exceptions cover one exact check that could not run. Never excuse a failure or an entire group.
export type Exception = { readonly group: string; readonly name: string; readonly reason: string };
export const exceptions: readonly Exception[] = [];
