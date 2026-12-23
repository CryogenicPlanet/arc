#!/usr/bin/env bun
// For each way into Arc (resources/entry-points.json): does an account check stand in front of it, which live check
// starts it by that route, and what shows that it worked. entry-points.test.ts fails for a way in that has none of
// `check`, `reason` and `gap`, so a new one can't be forgotten.
//   bun tools/live/entry-coverage.ts          counts, and every gap
//   bun tools/live/entry-coverage.ts --table  one line for each way in
import policy from "../../resources/local-shortcut-policy.json";
import routing from "../../resources/shortcut-menu-routing.json";
import { features, keyOnly, panes } from "./entries";
import { findEntryPoints, type EntryPoint } from "./entry-points";
import { arcMenus } from "./known-menus";

// "no": nothing asks for an account. "ArcMod allows it": Arc refuses it without one, and ArcMod lets it through.
// "needs Arc's servers": it can't work without an account. "not read": nobody has looked.
export type Account = "no" | "ArcMod allows it" | "needs Arc's servers" | "not read";
// `reason`: why no check is needed. `gap`: one is needed and there is none yet.
export type Cover = { readonly account: Account; readonly check?: string; readonly proof?: string; readonly reason?: string; readonly gap?: string };
type Rule = readonly [match: RegExp, cover: Cover];

const server = (what: string): Cover => ({ account: "needs Arc's servers", reason: what });
const covered = (account: Account, check: string, proof: string): Cover => ({ account, check, proof });
const none = (account: Account, reason: string): Cover => ({ account, reason });
const gap = (account: Account, what: string): Cover => ({ account, gap: what });

const everyMenuCheck = "menu bar and Dock menu with a normal tab selected: nothing is greyed out without a reason";
const everyClickCheck = "right-clicking everything with a normal tab selected: nothing is greyed out without a reason";
const enabled = "the item isn't greyed out; what it does is only checked where another line says so";
const pressed = "the item runs and no dialog, stray window or crash follows";
// Arc asks for the flag each time it looks at the item (0x10031312c). Seen off with both engines on 2026-12-23.
const cycleTab = none("ArcMod allows it", "hidden, without a key and off, because Arc's remote flag linear-tab-switcher-enabled is off without an account");
const internal = "Arc's own message between two parts of the app after the press, not a second way in";

// Routes of "same result by every route" name their way in themselves.
const byRoute = new Map(features.flatMap((feature) => feature.routes.map((route) => [route.entry, `${feature.name} by ${route.entry}`] as const)));
const local = new Set(policy.selectors);
const servers = new Set([...routing.serviceOrIntegration, "newNote:", "newEasel:", "newNoteInSplitView:", "peekEmail:", "joinLiveMeeting:", "openResources:"]);
// "menu bar" presses none of these. The ones after Full Screen are in the Help menu, which it leaves alone.
const skipped = /Quit Arc|Hide|Default Browser|Force Refresh|Record Trace|Speaking|Full Screen|Copy Arc Info|Essential Keyboard Shortcuts|Getting Started|Open Task Manager|Restore Data|Reveal Arc Data/;
// What Arc calls an item while it runs, where its menu file has another name.
const shownAs: Readonly<Record<string, string>> = {
  "Clear Unpinned Tabs": "Clear Today", "Collapse Pinned Section": "Collapse Pinned Tabs", "Toggle Developer Mode": "Turn off Developer Mode for this site",
  "View Archive": "View Archive…", "View Downloads": "View Downloads…", "View Library": "Open Library…", "View Media": "View Media…",
};

// In the running app the check's name has the menu it is in: "menu bar: File > New Window".
const menuBar = (item: EntryPoint): Cover => {
  const title = item.id.replace(/^menu bar: /, "");
  if (servers.has(item.route)) return server("a service of The Browser Company, off in ArcMod");
  const account: Account = local.has(item.route) ? "ArcMod allows it" : "no";
  if (title === "Quit Arc") return covered("no", "Quit asks first", "the question shows");
  if (title === "Set as Default Browser") return covered("ArcMod allows it", "Set as Default Browser can be chosen", "the item isn't greyed out; choosing it would change the Mac");
  if (title.endsWith("Trace")) return none("needs Arc's servers", "records a trace for Arc's developers; its state only exists for a signed-in user");
  if (/^cycleTab(Forward|Backward):$/.test(item.route)) return cycleTab;
  if (item.route === "resetTab:") return covered(account, `only by key: ${title}`, "the pinned tab is back on its page");
  if (keyOnly.some(([, command]) => command === item.route)) return covered(account, `only by key: ${title}`, pressed);
  if (item.route === "expandPinnedSection:") return covered(account, "Expand Pinned Tabs brings them back", "the menu offers to collapse them again");
  if (item.route === "openInCurrentSpace:") return covered(account, "Little Arc, then move the page to the sidebar", "the page is in the main window");
  return skipped.test(title) ? covered(account, everyMenuCheck, enabled) : covered(account, `menu bar: … ${shownAs[title] ?? title}`, pressed);
};

// First match wins. Keep the patterns as narrow as the sentence next to them.
const rules: readonly Rule[] = [
  [/^Dock menu: (showAll|closeAll)LittleArcWindows$/, none("ArcMod allows it", "Arc leaves them out of the Dock menu while a remote flag is off, which it is without an account")],
  // Shortcuts. No check presses keys: a test that types could type into another app.
  [/^shortcut: .* (item[1-9]|space<N>|pane[1-4])$/, gap("ArcMod allows it", "switching by number: the command could be sent without keys")],
  [/^shortcut: .* Cycle Tab (Forward|Backward)$|^app command: MainWindowController cycleTab(Forward|Backward):$/, cycleTab],
  [/^shortcut: /, covered("ArcMod allows it", "shortcuts: every one Arc ships is on its menu item", "the running menu has the same keys; what the item does is under the menu bar")],
  // Commands of the app and its windows, whoever's menu they are in.
  [/^app command: AppDelegate (showAll|closeAll)LittleArcWindows$/, none("ArcMod allows it", "only in the Dock menu, which leaves them out while a remote flag is off")],
  [/^app command: AppDelegate /, covered("ArcMod allows it", "no other command is greyed out for want of an account", "Arc is asked about every command the app has")],
  [/^app command: CallbackMenuItem /, none("no", "a menu item's own setters and callback; the items it stands for are under context menu")],
  [/^app command: BrowserWindow (switchTo|nextTab|previousTab|nextSpace|previousSpace|openInCurrentSpace)/, gap("no", "moving between tabs, spaces and panes by command")],
  [/^app command: (BrowserWindow|LittleBrowserWindow) close$/, covered("no", "New window by menu bar: New Window", "the extra window closes again")],
  [/^app command: LittleBrowserWindow openInCurrentSpace:$/, covered("ArcMod allows it", "Little Arc, then move the page to the sidebar", "the page is in the main window")],
  [/^app command: (BrowserWindow|LittleBrowserWindow) /, gap("no", "a window's own command that no menu item we press has")],
  [/^app command: MainWindowController (editBoost|exportArcNotes|joinLiveMeeting|newBoost|newEasel|newNote|newNoteInSplitView|peekEmail|sendCurrentTabToDia|viewBoosts|viewEaselsAndNotes|openResources):$/, server("notes, easels, boosts, calendar and mail need Arc's servers")],
  [/^app command: MainWindowController /, covered("ArcMod allows it", everyMenuCheck, "its menu item isn't greyed out")],
  // What macOS tells the app.
  [/^app event: applicationDockMenu:$/, covered("no", everyMenuCheck, "the menu has its items")],
  [/^app event: applicationShouldHandleReopen/, covered("ArcMod allows it", "close the last window, then click the Dock icon", "one window opens")],
  [/^app event: application:openFiles:$/, covered("no", "a file from Finder: html", "the file is a page that a window owns")],
  [/^app event: application:continueUserActivity/, covered("no", "a page handed over from another device", "the page opens in a window")],
  [/^app event: applicationShouldTerminate:$/, covered("no", "Quit asks first", "the question shows")],
  [/^app event: application(Will|Did)(Finish|Become|Resign)|^app event: applicationWillTerminate:$/, covered("no", "the open tab comes back after a restart, and reloads", "the app starts, is used and quits")],
  [/^app event: application:didReceiveRemoteNotification:$/, server("a push message from Arc's servers")],
  [/^app event: (computer|screen|screensaver)/, none("no", "the Mac sleeping, locking or its screen saver: a test can't cause them on a shared Mac")],
  [/^app event: alertShowHelp:$/, none("no", "the help button of one of Arc's questions; it opens Arc's help site")],
  // Menus of the sidebar, split views and the address bar.
  [/^context menu: .*createSharedArcObject$/, covered("needs Arc's servers", "a folder's menu has no Share Folder", "ArcMod takes it out of the menu; also checked for several tabs and split views")],
  [/^context menu: .*onWantsToShareSpace$/, covered("needs Arc's servers", "a space's menu has no Share Space", "ArcMod takes it out of the menu")],
  [/^context menu: ContentPanelSplitViewMenuItemType\.copyLink/, covered("needs Arc's servers", "the menu of a split view's pane has no Share Split View", "ArcMod takes it out of the menu")],
  [/^button: .*onTapShareSplitView$/, covered("needs Arc's servers", "the address bar has no Share Split View button", "ArcMod takes it out")],
  [/^button: .*onDidClickShareFolderListCell$/, none("needs Arc's servers", "a button on a folder's row that this version of Arc has but never shows")],
  [/^context menu: .*([bB]oost|newNote|newEasel|liveCalendar|LiveCalendar|copyGithubPullRequestNumber|LiveFolder|liveFolder|joinLive)/, server("boosts, notes, easels, calendar and GitHub folders are off in ArcMod")],
  [/^context menu: Tab\.(copyIDs|debugWebContentLifecycle|tidyTabTitleFeedback)$/, none("needs Arc's servers", "only The Browser Company's staff see it")],
  [/^context menu: (ContentPanelSplitViewMenuItemType|SplitViewPaneMenuOperation|SplitView)\./, covered("no", "right-clicking everything with a split view: nothing is greyed out without a reason", enabled)],
  [/^context menu: (Folder|SidebarContextMenuItemAction\.createSublist)/, covered("no", "right-clicking everything with a pinned tab in a folder selected: nothing is greyed out without a reason", enabled)],
  [/^context menu: /, covered("no", everyClickCheck, enabled)],
  // Buttons of features ArcMod leaves off or hides.
  [/^button: (AuthFeature|WelcomeToArcFeature|ReferralCode|DeleteAccountFeature|FirebaseSidebarSync|ShareSettings|Capture\.CaptureOverlay|DocumentsFeature|Easel|HomeButton\.(Boosts|Easels|HomeEasels)|SharedAppFeature\.(DeveloperMainMenu|Onboarding|Tracing)|LifetimeTracker|TracingFeature|AdBlocking|ArcRichTextEditor|TextEditor)/i, server("signing in, onboarding, notes, easels, sharing or The Browser Company's own tools")],
  [/^button: .*([bB]oost|Referral|GiftArc|ShareableArcObjects|ShareSplitView|ShareFolder|ShareableLink|WindowsBuddy|VideoSeries|EarlyBird|Max|Sync|SignOut|Password(Button|Prompt)|VerificationTapped|ChangeEmail|NameChange|DeleteAccount|RecoveryCard|InviteCode|ShareCard|GPTSite|InstantLinks|AskInPage|HoverCards|RenameDownloads|TidyTabs)/, server("belongs to an account, Arc's servers or its AI features")],
  [/^button: (AppTray\.LiveItemAction|Previews\.PreviewUIAction)/, server("calendar and mail previews are off in ArcMod")],
  [/^button: Translation\.|^button: .*Translat/, server("Arc's translation service; the engine's own Translate is under page menu")],
  [/^button: (ImportFeature|ImportMenuFeature|ImportMenuProvider)/, none("no", "importing from another browser: ArcMod is for people who come from Arc, and its own import is checked in restarts")],
  [/^button: SidebarBanner\..*(Update|AutoUpdate|ReleaseNotes)/, none("no", "Arc's own updater, which ArcMod replaces")],
  [/^button: .*(DelegateAction|\.Delegate)\./, none("no", internal)],
  [/^button: SiteControlCenter\.SiteControlCenter(ExtensionsView|SettingsView|FooterView|ExtensionButton)\./, none("no", "a part of the site panel; SiteControlCenterFeature.ViewAction has the same press")],
  // Buttons people use.
  [/^button: (BrowserNavigationButtons handle(ForceReload|ClearCookies|MoreOptions|GestureLongWithGr):|BackForwardList|.*didClickMoreMenuButton)/, gap("no", "the menus of the back, forward and reload buttons")],
  [/^button: (BrowserNavigationButtons handleSidebarToggle:|WindowContents\.TopBarPanelAction|ContentPanel|WindowContents\.WindowContentAction|SharedWindowFeature\.WindowAction\.(ContentToolbar|CommandBarPlaceholder)|CommandBarPlaceholder|WindowContents\.ContentToolbarInteractionTracker)/, gap("no", "buttons of the toolbar and address bar, other than Back and Reload")],
  [/^button: SiteControlCenter\./, gap("no", "the panel for a site: extensions, clear cookies and cache, settings")],
  [/^button: (LittleBrowser|LittleBrowserDownloads|LittleBrowserNUX)/, gap("no", "Little Arc's own buttons; only moving the page to the sidebar is checked, by its command")],
  [/^button: PreferencesFeature\./, covered("no", "settings: General opens and has controls", "the pane shows its controls; no switch in it is pressed")],
  [/^button: SharedWindowFeature\.WindowAction\.(TabCell|TabGroup|didClickNewTab|onDidClickSidebar|onDidClickUnsplit|Sidebar|CloseContent|SpaceAction|onDidDouble|onDidTapSelected)/, gap("no", "the sidebar's own buttons and rows: close, mute, reset, New Tab, Clear, spaces")],
  [/^button: (SidebarDock|SidebarPlusButton|SidebarHomeButton|SidebarSectionHeaderView|SpaceControlsView|Arc\.SpaceControls|ListHeaderCellView|SpaceCreation|SpaceStyleEditor|ArcMenu|ContextMenuUtils|CustomInfoPicker)/, gap("no", "the bottom of the sidebar, folders, and making or styling a space")],
  [/^button: .*(accept\w*Drop|onDrop|DragAndDrop|handleSidebarResize|handleDragger|handleContentCapture|MovableWindow)/, gap("no", "dragging: a test can't drag without moving the Mac's pointer")],
  [/^button: (AppTray|BrowserExtensions|_AlternateClickView|_F7F80)/, gap("no", "favorites and extension buttons in the sidebar")],
  [/^button: (MediaControlsFeature|PictureInPicture|DocumentPiP|ADKClient)/, gap("no", "the buttons of the small video player")],
  [/^button: (HomeButton|SharedArchive|HomeBadging|DownloadsUI)/, gap("no", "the Library: archive, downloads and media")],
  [/^button: (WindowContents\.Capture|ContentCaptureView|SharedWindowFeature\.CaptureState)/, gap("no", "taking a picture of a page, after it has started")],
  [/^button: (CommandBar\.|Arc\.CommandBar|URLInputter)/, gap("no", "picking a row in the command bar")],
  [/^button: SidebarBanner\./, gap("no", "banners at the bottom of the sidebar")],
  [/^button: /, gap("not read", "a button nobody has looked at yet")],
  // The command bar runs a menu item by its command, with the state the menu had.
  [/^command bar: menu item (recordTrace|cancelTrace|contactTheTeam|editBoost|exportArcNotes|newBoost|newEasel|newLegacyBoost|newNote|newNoteInSplitView|openBoostGallery|resourcesReleaseNotes|sendCurrentTabToDia|viewBoosts|viewEaselsAndNotes|visitHelpCenter|checkForUpdates)$/, server("a service of The Browser Company, or replaced by ArcMod")],
  [/^command bar: menu item /, covered("no", everyMenuCheck, "the command bar offers and runs the menu item itself; picking it there isn't checked")],
  [/^command bar: (joinNextMeeting|newArcNote)$/, server("calendar and notes need Arc's servers")],
  [/^command bar: /, gap("no", "a command only the command bar has")],
  // AppleScript.
  [/^AppleScript: get and set (index|minimized|visible|zoomed) of window$/, none("no", "Arc lists these as settable but has no code for it, with an account too")],
  [/^AppleScript: (go back|go forward)( tab)?$|^AppleScript: command go (back|forward)$/, covered("no", "AppleScript: go back and go forward", "the page before and after shows")],
  [/^AppleScript: (stop tab|command stop)$/, covered("no", "AppleScript: stop", "no error")],
  [/^AppleScript: (select tab|command select)$/, covered("no", "AppleScript: select", "that tab is in front")],
  [/^AppleScript: (reload tab|command reload)$/, covered("no", "Reload by AppleScript: reload tab", "the page loads again")],
  [/^AppleScript: (execute tab|command execute)$/, covered("no", "execute javascript runs in the tab and answers", "the answer")],
  [/^AppleScript: (close window)$/, covered("no", "AppleScript: close a window", "it's gone")],
  [/^AppleScript: (close tab|command close)$/, covered("no", "Archive tab by AppleScript: close tab", "one tab fewer")],
  [/^AppleScript: quit application$/, covered("no", "Quit again while Arc asks about a running download keeps the one question", "the question stays")],
  [/^AppleScript: get and set URL of tab$/, covered("no", "AppleScript: set URL", "the page opens")],
  [/^AppleScript: get and set location of tab$/, none("no", "Arc lists it as settable but has no code for it, with an account too; reading it is part of every check that looks at tabs")],
  [/^AppleScript: get and set mode of window$/, none("no", "a new window with mode incognito is a normal one in Arc itself, with an account too; incognito:true works and is checked")],
  [/^AppleScript: (focus space|command focus|get (id|title|active)\b.* of (space)|space elements|get active space|tab elements of space)/, covered("no", "AppleScript: read and focus a space", "the space answers")],
  [/^AppleScript: (command make|tab elements of (window|application))$/, covered("no", "AppleScript: make a tab without naming a window", "the page opens")],
  [/^AppleScript: (command count|get .* of tab|get active tab)/, covered("no", "AppleScript: count and read tabs", "the values")],
  [/^AppleScript: (get .* of (window|application)|window elements)/, covered("no", "AppleScript: read windows and the app", "the values")],
  // From outside the app.
  [/^outside: a https?: address that starts Arc$/, covered("ArcMod allows it", "a link starts ArcMod, and macOS brings the window back", "the page is on screen once, its links work, and so does the tab from before")],
  [/^outside: a .* file that starts Arc$/, covered("no", "a file starts ArcMod", "the page is on screen, and the tab from before works")],
  [/^outside: a arcBrowser: address that starts Arc$/, covered("no", "arcBrowser://max-preferences starts ArcMod and opens Settings", "the settings window")],
  [/^outside: a mailto: address that starts Arc$/, none("no", "it would open this Mac's mail app")],
  [/^outside: activity .* that starts Arc$/, gap("no", "a page from another device that starts Arc: the test can only hand one over once the app runs")],
  [/^outside: a https?: address$/, covered("ArcMod allows it", "Little Arc, then move the page to the sidebar", "the page shows in Little Arc")],
  [/^outside: a mailto: address$/, none("no", "it would open this Mac's mail app")],
  [/^outside: a arcBrowser: address$/, covered("no", "arcBrowser://max-preferences opens Settings", "the settings window")],
  [/^outside: a public\.html file$/, covered("no", "a file from Finder: html", "the page has a window")],
  [/^outside: a com\.adobe\.pdf file$/, covered("no", "a file from Finder: pdf", "the page has a window")],
  [/^outside: a public\.xhtml file$/, covered("no", "a file from Finder: xhtml", "the page has a window")],
  [/^outside: activity /, covered("no", "a page handed over from another device", "the page opens in a window")],
  [/^address: arc:\/\/boost\/v2\//, server("the files of a boost")],
  [/^address: arc:\/\/history\/$/, covered("no", "arc://history", "the same page and title as chrome://history")],
  [/^settings: (account|max|staff)$/, server("a pane about the account, Arc Max or The Browser Company's staff")],
];

// "context menus" presses only what is on, and says nothing about the rest. In the full run of 2026-12-23 these were off.
// To do, in this order:
// 1. Compare what is off with Arc's own engine, instead of skipping it. Until then, an item that goes grey by mistake only
//    shows in a complete run, as a check that didn't run; for the ones below nothing would show it.
// 2. Give the test page a picture that works (`png` in checks.ts doesn't decode), and record the image menu on Arc's
//    engine again: "Load Image" is probably only there because of it.
const offInPageMenu: Readonly<Record<string, readonly string[]>> = {
  link: ["Copy Link to Highlight"], image: ["Copy Image", "Save Image As…"], video: ["Copy Video Address", "Loop", "Open Video in New Tab", "Save Video As…"],
  input: ["Paste", "Paste and Match Style", "Redo", "Undo", "Writing Direction > Default"], page: ["Forward"],
};
const paneOf: Readonly<Record<string, (typeof panes)[number]>> = { general: "General", profiles: "Profiles", keyBindings: "Shortcuts", links: "Links", appIcon: "Icon", advanced: "Advanced" };
export const coverOf = (item: EntryPoint, builtIn: ReadonlySet<string>): Cover | undefined => {
  const route = byRoute.get(item.id);
  if (route !== undefined) return covered(item.surface === "menu bar" && local.has(item.route) || item.surface === "Dock menu" ? "ArcMod allows it" : "no", route, "the same change as by every other route, and every open tab still works");
  if (item.surface === "menu bar") return menuBar(item);
  if (item.surface === "page menu") {
    const [kind = "", ...rest] = item.id.replace("page menu: ", "").split(" > ");
    const name = rest.join(" > ");
    if (kind === "selection" && name === "Copy Link to Highlight") return covered("no", "Copy Link to Highlight gives Arc the link that it puts on the clipboard", "the clipboard has the link");
    if (offInPageMenu[kind]?.includes(name) === true) return gap("no", kind === "image" ? "a page menu item that is off because the test page's picture is damaged: repair it, then record the menu on Arc's engine again"
      : "a page menu item that is off on the test page: nothing compares that with Arc's engine");
    return kind in arcMenus ? covered("no", `right click ${kind}: ${name}`, "the page, window, tab or clipboard has what the item promises") : undefined;
  }
  if (item.surface === "address") {
    const path = item.id.replace(/^address: (arc|chrome):\/\//, "").replace(/\/$/, "");
    if (builtIn.has(path)) return item.id.startsWith("address: chrome:") ? covered("no", `chrome://${path}`, "the page loads and its buttons don't crash") : covered("no", `arc://${path}`, "the same page and title as chrome://, and Arc is told an arc:// address");
  }
  if (item.surface === "settings") {
    const pane = paneOf[item.id.replace("settings: ", "")];
    if (pane !== undefined) return covered("no", `settings: ${pane} opens and has controls`, "the pane has controls");
  }
  return rules.find(([match]) => match.test(item.id))?.[1];
};
export const routesNamed: readonly string[] = [...byRoute.keys()];
// The checks the table counts on that a complete run didn't report. "…" stands for the menus an item is in.
export const checksNotRun = (reported: ReadonlySet<string>, builtIn: ReadonlySet<string>): readonly string[] =>
  [...new Set(findEntryPoints().flatMap((item) => coverOf(item, builtIn)?.check ?? []))].filter((check) => {
    const [start = "", end] = check.split("… ");
    return end === undefined ? !reported.has(check) : ![...reported].some((name) => name.startsWith(start) && name.endsWith(` > ${end}`));
  });

if (import.meta.main) {
  const { builtInPages } = await import("./known-menus");
  const known = new Set(builtInPages);
  const all = findEntryPoints().map((item) => ({ item, cover: coverOf(item, known) }));
  const count = (wanted: (cover: Cover | undefined) => boolean): number => all.filter(({ cover }) => wanted(cover)).length;
  if (process.argv.includes("--table")) for (const { item, cover } of all) console.log([item.id, item.route, cover?.account ?? "", cover?.check ?? "", cover?.proof ?? "", cover?.reason ?? "", cover?.gap ?? ""].join("\t"));
  else {
    for (const what of new Set(all.flatMap(({ cover }) => cover?.gap ?? []))) console.log(`gap (${count((cover) => cover?.gap === what)}): ${what}`);
    for (const { item, cover } of all) if (cover === undefined) console.log(`NOTHING: ${item.id}`);
    console.log(`${all.length} ways in: ${count((cover) => cover?.check !== undefined && cover.proof !== enabled)} have a check that uses them, ${count((cover) => cover?.proof === enabled)} are only checked for being greyed out, ${count((cover) => cover?.reason !== undefined)} need none, ${count((cover) => cover?.gap !== undefined)} are gaps, ${count((cover) => cover === undefined)} have nothing written`);
  }
}
