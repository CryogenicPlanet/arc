import { dlopen } from "bun:ffi";

// Settings → ArcMod → Agent browser tools (on unless turned off): whether tools/agent-mcp.ts may open sessions. Asks
// macOS directly, because a connected session looks twice a second.
export const agentToolsEnabled = (bundleId = "company.thebrowser.Browser.mod"): boolean => {
  const { symbols: preferences, close } = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
    CFStringCreateWithCString: { args: ["ptr", "ptr", "u32"], returns: "ptr" },
    CFPreferencesAppSynchronize: { args: ["ptr"], returns: "bool" },
    CFPreferencesGetAppBooleanValue: { args: ["ptr", "ptr", "ptr"], returns: "bool" },
    CFRelease: { args: ["ptr"], returns: "void" },
  });
  const utf8 = 0x0800_0100;
  const [app, key] = [bundleId, "ArcModAgentToolsEnabled"].map((name) => preferences.CFStringCreateWithCString(null, Buffer.from(`${name}\0`), utf8));
  const found = new Uint8Array(1);
  try {
    if (app === undefined || key === undefined || app === null || key === null) throw new Error("macOS didn't give its settings");
    preferences.CFPreferencesAppSynchronize(app);
    const value = preferences.CFPreferencesGetAppBooleanValue(key, app, found);
    return found[0] === 0 || value;
  } finally {
    for (const name of [app, key]) if (name !== undefined && name !== null) preferences.CFRelease(name);
    close();
  }
};
