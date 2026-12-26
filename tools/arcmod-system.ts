// What the arcmod command needs from outside its own code. Two programs supply it: the one inside ArcMod
// (tools/arcmod-native/main.ts) and this repository's, on Bun (tools/arcmod-bun.ts).
import type { SessionIdentity } from "./agent-session";
import type { Pages, PagesOptions } from "./arcmod-pages";

export interface System {
  // The processes at the other end of a Unix socket's connections, by macOS: those that weren't returned before.
  readonly newPeers: (socket: string) => readonly number[];
  // Holds a lock file until this process ends. False if another process has it.
  readonly lock: (file: string) => boolean;
  // Settings → ArcMod → Agent browser tools.
  readonly toolsEnabled: (bundleId: string) => boolean;
  // Which ArcMod to use: the person's, or the test build. Whoever calls the installed command can't choose it.
  readonly identity: SessionIdentity;
  readonly createPages: (options: PagesOptions) => Pages;
  // Another one after an update of ArcMod, while a holder can still run the program from before.
  readonly version: string;
  // The words after the command's name.
  readonly words: readonly string[];
  // What starts this program again, with other words after it, and in which folder.
  readonly again: { readonly command: readonly string[]; readonly folder: string };
}
