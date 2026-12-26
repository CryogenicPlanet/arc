// Whether a browser has a data folder open, and which run of it that is.
import { spawnSync } from "node:child_process";
import { readlinkSync } from "node:fs";
import { join } from "node:path";

// Chromium links SingletonLock to "<host>-<pid>" while a browser has a data folder open, wherever the app is and
// whatever it's called.
export const isOpen = (data: string): boolean => {
  try {
    const pid = Number(/-(\d+)$/.exec(readlinkSync(join(data, "User Data/SingletonLock")))?.[1]);
    return pid > 0 && spawnSync("/bin/ps", ["-o", "comm=", "-p", String(pid)]).stdout.toString().trim().endsWith("/Contents/MacOS/Arc");
  } catch {
    return false; // no lock
  }
};

// Another run doesn't have the same tabs, and its profiles have other ids.
export const runningBrowser = (data: string): string => { try { return readlinkSync(join(data, "User Data/SingletonLock")); } catch { return ""; } };
