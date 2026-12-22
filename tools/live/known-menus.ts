// What the engine offers that Arc's own code doesn't list: a page's right-click menus and the built-in pages.
export const menuKinds = ["link", "image", "video", "selection", "input", "page"] as const;
// The menus Arc's own engine shows (recorded 2026-12-16, Arc 1.168.0). Something missing is a lost feature; something
// extra is usually a Chrome feature that needs Chrome's toolbar or side panel and does nothing here.
export const arcMenus: Readonly<Record<(typeof menuKinds)[number], readonly string[]>> = {
  link: ["Open Link in New Tab", "Open Link in New Window", "Open Link in Split View", "Open Link in Little Arc", "Open Link in Incognito Window", "Save Link As…", "Copy Link Address", "Copy", "Copy Link to Highlight", "Search Google for “a test link”", "Print…", "Inspect"],
  image: ["Load Image", "Open Image in New Tab", "Save Image As…", "Copy Image", "Copy Image Address", "Inspect"],
  video: ["Loop", "Show All Controls", "Open Video in New Tab", "Save Video Frame As…", "Save Video As…", "Copy Video Frame", "Copy Video Address", "Picture in Picture", "Cast…", "Inspect"],
  selection: ["Look Up “selected words”", "Search Google for “selected words”", "Copy", "Copy Link to Highlight", "Print…", "Inspect"],
  input: ["Look Up “typed wrods”", "Search Google for “typed wrods”", "Emoji & Symbols", "Import Passwords", "Undo", "Redo", "Cut", "Copy", "Paste", "Paste and Match Style", "Select All", "Print…", "Language Settings", "Writing Direction > Default", "Writing Direction > Left to Right", "Writing Direction > Right to Left", "Inspect"],
  page: ["Back", "Forward", "Reload", "Save As…", "Print…", "Cast…", "Translate to English", "View Page Source", "Inspect"],
};
export const builtInPages = ["settings", "settings/autofill", "settings/passwords", "settings/privacy", "settings/clearBrowserData", "settings/content", "settings/content/all", "settings/appearance", "settings/search", "settings/searchEngines",
  "settings/performance", "settings/languages", "settings/downloads", "settings/accessibility", "settings/system", "settings/reset", "settings/help", "extensions", "extensions/shortcuts", "downloads", "history", "bookmarks", "flags", "version", "gpu",
  "inspect", "net-internals", "net-export", "password-manager/passwords", "password-manager/settings", "print", "policy", "management", "media-internals", "webrtc-internals", "apps", "app-settings", "newtab", "new-tab-page", "side-panel-customize-chrome",
  "components", "crashes", "credits", "discards", "dino", "histograms", "indexeddb-internals", "interstitials", "local-state", "process-internals", "profile-internals", "safe-browsing", "serviceworker-internals", "signin-internals", "site-engagement", "sync-internals", "system",
  "tab-search.top-chrome", "translate-internals", "usb-internals", "web-app-internals", "whats-new", "welcome", "profile-picker", "bookmarks-side-panel.top-chrome", "read-later.top-chrome", "customize-chrome-side-panel.top-chrome"];
