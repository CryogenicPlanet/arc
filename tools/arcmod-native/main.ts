// The arcmod command as a program of its own, inside ArcMod: Contents/Helpers/arcmod. tools/build-arcmod.ts compiles it
// with scriptc, without a JavaScript engine in it, so nothing it reads can become code of its own.
import { realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { identityOf } from "../agent-session";
import { main } from "../arcmod";
import { createPages, testing } from "./pages";

// tools/arcmod-native/system.c
declare function arcmodCloseInherited(): number;
declare function arcmodFolder(which: number, out: Uint8Array): number;
declare function arcmodBundle(app: string, out: Uint8Array): number;
declare function arcmodLock(file: string): number;
declare function arcmodNewPeers(socket: string, out: Uint8Array): number;
declare function arcmodToolsEnabled(bundleId: string): number;
declare function arcmodReaderGone(): number;

// Before anything else is open: a connection that whoever started this left open must not look like one of its own.
arcmodCloseInherited();

const textFrom = (out: Buffer, length: number): string => length > 0 ? out.subarray(0, length).toString("utf8") : "";
const [home, temporary] = [0, 1].map((which) => { const out = Buffer.alloc(1024); return textFrom(out, arcmodFolder(which, out)); });
// Only what it works with, and the folders from the account. The rest of the environment is whoever's started it.
const conversation = process.env.CODEX_THREAD_ID ?? "";
const testHome = testing ? process.env.ARCMOD_TEST_HOME : undefined;
for (const name of Object.keys(process.env)) delete process.env[name];
process.env.HOME = testHome ?? home ?? "";
process.env.TMPDIR = temporary ?? "";
// The holder that this starts has to find the same folder.
if (testHome !== undefined) process.env.ARCMOD_TEST_HOME = testHome;
process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
process.env.CODEX_THREAD_ID = conversation;

const program = realpathSync(process.execPath);
// The ArcMod that this is in is the one it uses.
const app = join(dirname(program), "../..");
const bundleId = ((): string => { const out = Buffer.alloc(256); return textFrom(out, arcmodBundle(app, out)); })();
const file = statSync(program);
const identity = identityOf(bundleId);
if (identity === undefined || process.env.HOME === "" || process.env.TMPDIR === "") {
  process.stderr.write("arcmod only works from inside ArcMod.app. Install the command from Settings → ArcMod.\n");
  process.exit(1);
}
await main({
  identity, createPages, version: `${file.ino} ${file.mtimeMs} ${file.size}`, words: process.argv.slice(2),
  lock: (file) => arcmodLock(file) === 1,
  toolsEnabled: (bundle) => arcmodToolsEnabled(bundle) === 1,
  readerGone: () => arcmodReaderGone() === 1,
  newPeers: (socket) => {
    const out = new Uint8Array(4096);
    const count = arcmodNewPeers(socket, out);
    const numbers = new DataView(out.buffer);
    // More at once than fit: none of them can be told from the others.
    return count < 0 ? [0] : Array.from({ length: count }, (_, index) => numbers.getInt32(index * 4, true));
  },
  again: { command: [program], folder: "/" },
});
