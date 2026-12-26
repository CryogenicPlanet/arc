// The arcmod command of this repository, on Bun. Start it with tools/arcmod.sh. ArcMod has the same command as a program
// of its own (tools/arcmod-native/main.ts).
import { dlopen, FFIType, ptr } from "bun:ffi";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { acquireLease } from "./agent-lease";
import { sessionIdentity } from "./agent-session";
import { agentToolsEnabled } from "./agent-tools-setting";
import { main } from "./arcmod";
import { createPages } from "./arcmod-pages";
import { createPages as createStandIn } from "./arcmod-stand-in";
import { isolated } from "./playwright-arcmod";
import { readPlaywrightParts } from "./playwright-parts";

const repo = join(import.meta.dir, "..");
const { symbols: libSystem } = dlopen("/usr/lib/libSystem.B.dylib", {
  getsockname: { args: [FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  getsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  setsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
});
// Like arcmod_new_peers in tools/arcmod-native/system.c, which says why it marks them.
const listener: { descriptor?: number } = {};
const newPeers = (socket: string): readonly number[] => {
  const callers: number[] = [];
  for (let descriptor = 3; descriptor < 1024; descriptor += 1) {
    if (descriptor === listener.descriptor) continue;
    const name = Buffer.alloc(106);
    const [nameSize, size, markSize] = [new Uint32Array([name.length]), new Uint32Array([4]), new Uint32Array([16])];
    const [caller, mark, seen] = [new Int32Array(1), new BigInt64Array(2), new BigInt64Array([7211n, 0n])];
    if (libSystem.getsockname(descriptor, ptr(name), ptr(nameSize)) !== 0 || name[1] !== 1 || name.subarray(2).toString("latin1").split("\0")[0] !== socket) continue;
    if (listener.descriptor === undefined) { listener.descriptor = descriptor; return []; }
    // SOL_SOCKET and SO_SNDTIMEO, then SOL_LOCAL and LOCAL_PEERPID, in sys/un.h.
    if (libSystem.getsockopt(descriptor, 0xffff, 0x1005, ptr(mark), ptr(markSize)) === 0 && mark[0] === seen[0]) continue;
    const isKnown = libSystem.getsockopt(descriptor, 0, 2, ptr(caller), ptr(size)) === 0 && libSystem.setsockopt(descriptor, 0xffff, 0x1005, ptr(seen), 16) === 0;
    callers.push(isKnown ? caller[0] ?? 0 : 0);
  }
  return callers;
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  // tools/isolated.sh puts --project before the command, and tests add --validation and --stand-in.
  const first = args.findIndex((argument) => !/^--(?:project=|validation$|stand-in$)/.test(argument));
  const [settings, words] = first < 0 ? [args, []] : [args.slice(0, first), args.slice(first)];
  if (process.cwd() !== repo || homedir() === "" || isolated.some((flag) => !process.execArgv.includes(flag))) {
    process.stderr.write(`Start this with ${join(import.meta.dir, "arcmod.sh")}, so that files in the current folder can't change what runs.\n`);
    process.exit(1);
  }
  const testing = settings.includes("--validation");
  await main({
    newPeers, words, toolsEnabled: agentToolsEnabled, identity: sessionIdentity(testing), version: String(statSync(join(import.meta.dir, "arcmod-operations.ts")).mtimeMs),
    lock: (file) => { try { acquireLease(basename(file, ".lock"), dirname(file)); return true; } catch { return false; } },
    createPages: testing && settings.includes("--stand-in") ? createStandIn : (options) => createPages(options, { ...readPlaywrightParts(), kit: readFileSync(join(import.meta.dir, "page-kit.js"), "utf8") }),
    again: { command: [process.execPath, ...isolated, import.meta.path, ...settings], folder: repo },
  });
}
