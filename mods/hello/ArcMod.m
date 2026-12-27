// ArcMod's required in-process local-mode module. Account/session data stays unchanged.
// It disables service preferences, filters native service requests, permits local browser
// commands, adds the requested sidebar marker, badges the app icon and retains one Little Arc window.

#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>
#import <Security/SecBase.h>
#import <dlfcn.h>
#import <mach-o/dyld.h>
#import <mach-o/loader.h>
#import <sys/xattr.h>
#import <libproc.h>
#import <pwd.h>
#import <objc/runtime.h>
#import <objc/message.h>
#import "../local/CommandLinks.h"
#import "../local/Launch.h"
#import "../local/ServicePolicy.h"
#import "../local/ShortcutPolicy.h"
#import "../local/TidyTabs.h"
#import "../local/ArcSidebar.h"
#import "../local/BrowserActions.h"
#import "../local/SafariStreaming.h"

static NSString *ArcModLogPath(void) {
	NSString *session = [NSBundle.mainBundle objectForInfoDictionaryKey:@"ArcModAgentSession"];
	NSString *name = session.length ? [NSString stringWithFormat:@"arcmod-agent-%@.log", session] : @"arcmod.log";
	return [NSTemporaryDirectory() stringByAppendingPathComponent:name];
}

static NSString *ArcModAgentSession(void) {
	id session = [NSBundle.mainBundle objectForInfoDictionaryKey:@"ArcModAgentSession"];
	return [session isKindOfClass:NSString.class] ? session : nil;
}

static void ArcModLog(NSString *format, ...) NS_FORMAT_FUNCTION(1, 2);
static void ArcModLog(NSString *format, ...) {
	va_list args;
	va_start(args, format);
	NSString *msg = [[NSString alloc] initWithFormat:format arguments:args];
	va_end(args);
	NSString *line = [NSString stringWithFormat:@"%@ [ArcMod pid %d] %@\n", [NSDate date], getpid(), msg];
	fputs(line.UTF8String, stderr);
	NSFileHandle *fh = [NSFileHandle fileHandleForWritingAtPath:ArcModLogPath()];
	if (!fh) {
		[[NSFileManager defaultManager] createFileAtPath:ArcModLogPath() contents:nil attributes:nil];
		fh = [NSFileHandle fileHandleForWritingAtPath:ArcModLogPath()];
	}
	[fh seekToEndOfFile];
	[fh writeData:[line dataUsingEncoding:NSUTF8StringEncoding]];
	[fh closeFile];
}

#pragma mark - Local menu validation

typedef BOOL (*ValidateMenuIMP)(id, SEL, NSMenuItem *);
static NSMutableDictionary<NSString *, NSValue *> *gOriginalMenuValidators;
typedef BOOL (*SendActionIMP)(id, SEL, SEL, id, id);
static SendActionIMP gOriginalSendAction;
static BOOL gShortcutDiagnostics;
static BOOL ArcModSendAction(id self, SEL command, SEL action, id target, id sender) {
	if (ArcModAgentSession().length && action == NSSelectorFromString(@"newLittleBrowserWindow:")) {
		// Keep explicit menu/shortcut requests on the same scriptable window kind
		// as external links. Native target resolution chooses the new-window owner.
		action = NSSelectorFromString(@"newWindow:");
		target = nil;
	}
	if (gShortcutDiagnostics) {
		id receiver = [NSApp targetForAction:action to:target from:sender];
		ArcModLog(@"shortcut action %@ -> %@", NSStringFromSelector(action), NSStringFromClass([receiver class]));
	}
	return gOriginalSendAction(self, command, action, target, sender);
}

static BOOL ArcModLocalMenuAction(NSMenuItem *item) {
	SEL action = item.action;
	if (!action) return NO;
	// Arc's Dock menu (applicationDockMenu:) has its own two names for a new window.
	// copyAction: is Edit > Copy. Browser windows and Settings answer it themselves; in any other window (Developer Tools
	// in its own window, a question with a text field) it's the app's, and refusing it also kills Command-C there.
	static const char *const names[] = {"newWindow:", "newIncognitoWindow:", "createNewWindow", "createNewIncognitoWindow", "newWindowForTab:",
		"newLittleBrowserWindow:", "blankWindow:", "showPreferences:", "toggleOpenOmnibox:", "closeCurrentItem:", "closeWindow:", "copyAction:"};
	static SEL localActions[sizeof(names) / sizeof(names[0])];
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		for (NSUInteger i = 0; i < sizeof(names) / sizeof(names[0]); i++) localActions[i] = sel_registerName(names[i]);
	});
	for (NSUInteger i = 0; i < sizeof(localActions) / sizeof(localActions[0]); i++) if (action == localActions[i]) return YES;
	return NO;
}

// Arc decides these only for a signed-in user. Returns NO for any other item.
static BOOL ArcModValidateAccountFreeItem(NSMenuItem *item, BOOL *enabled) {
	if (item.action == NSSelectorFromString(@"setAsDefaultBrowser:")) {
		NSURL *handler = [NSWorkspace.sharedWorkspace URLForApplicationToOpenURL:[NSURL URLWithString:@"https://example.com"]];
		BOOL isDefault = [[NSBundle bundleWithURL:handler].bundleIdentifier isEqualToString:NSBundle.mainBundle.bundleIdentifier];
		item.state = isDefault ? NSControlStateValueOn : NSControlStateValueOff;
		*enabled = !isDefault;
		return YES;
	}
	if (item.action == NSSelectorFromString(@"showAllLittleArcWindows") || item.action == NSSelectorFromString(@"closeAllLittleArcWindows")) {
		*enabled = NO;
		for (NSWindow *window in NSApp.windows)
			if ((window.isVisible || window.isMiniaturized) && [NSStringFromClass(window.class) isEqualToString:@"Arc.LittleBrowserWindow"]) *enabled = YES;
		return YES;
	}
	return NO;
}

static BOOL ArcModValidateMenuItem(id self, SEL command, NSMenuItem *item) {
	for (Class cls = [self class]; cls; cls = class_getSuperclass(cls)) {
		NSString *name = NSStringFromClass(cls);
		NSValue *original = gOriginalMenuValidators[name];
		if (original) {
			BOOL nativeResult = ((ValidateMenuIMP)original.pointerValue)(self, command, item);
			// The fingerprinted native bridge now permits only local actions before
			// this controller's full state validation. Never override its result.
			if ([name isEqualToString:@"Arc.MainWindowController"]) return nativeResult;
			BOOL enabled = NO;
			if ([name isEqualToString:@"Arc.AppDelegate"] && ArcModValidateAccountFreeItem(item, &enabled)) return enabled;
			return nativeResult || ArcModLocalMenuAction(item);
		}
	}
	return NO;
}

static void ArcModInstallHooks(void) {
	gShortcutDiagnostics = [NSProcessInfo.processInfo.arguments containsObject:@"--arcmod-shortcut-diagnostics"];
	if (gShortcutDiagnostics || ArcModAgentSession().length) {
		Class appClass = NSClassFromString(@"Arc.BrowserApp");
		Method action = appClass ? class_getInstanceMethod(appClass, @selector(sendAction:to:from:)) : NULL;
		if (action) {
			gOriginalSendAction = (SendActionIMP)method_getImplementation(action);
			if (!class_addMethod(appClass, @selector(sendAction:to:from:), (IMP)ArcModSendAction, method_getTypeEncoding(action)))
				method_setImplementation(action, (IMP)ArcModSendAction);
		}
	}
	gOriginalMenuValidators = [NSMutableDictionary new];
	for (NSString *name in @[@"Arc.AppDelegate", @"Arc.MainWindowController", @"Arc.BrowserWindow", @"Arc.LittleBrowserWindow"]) {
		Class owner = NSClassFromString(name);
		Method validator = owner ? class_getInstanceMethod(owner, @selector(validateMenuItem:)) : NULL;
		if (!validator) continue;
		IMP original = method_getImplementation(validator);
		gOriginalMenuValidators[name] = [NSValue valueWithPointer:(const void *)original];
		// Add an override if the method is inherited, rather than mutating a superclass.
		if (!class_addMethod(owner, @selector(validateMenuItem:), (IMP)ArcModValidateMenuItem, method_getTypeEncoding(validator)))
			method_setImplementation(validator, (IMP)ArcModValidateMenuItem);
		ArcModLog(@"local browser command validation installed on %@", name);
	}
}

#pragma mark - Preferences (ArcMod menu)

static NSString *const ArcModHideSidebarMarkerKey = @"ArcModHideSidebarMarker";
static NSString *const ArcModHideIconBadgeKey = @"ArcModHideIconBadge";
static NSString *const ArcModAppNameKey = @"ArcModAppName";
static NSString *const ArcModLittleArcPerLinkKey = @"ArcModLittleArcPerLink";
static NSString *const ArcModAgentToolsKey = @"ArcModAgentToolsEnabled";
static NSString *const ArcModCommandKey = @"ArcModCommand";
static NSString *const ArcModShellFoldersKey = @"ArcModShellFolders"; // where the shell looks for commands, when last asked
static NSString *const ArcModAppleScriptJavaScriptKey = @"ArcModAppleScriptJavaScript";

// Off unless someone turns it on in Settings: it looked out of place in a fresh install. Agent tools find an agent
// build's windows by its marker, so agent builds always show it.
static BOOL ArcModSidebarMarkerShown(void) {
	id hidden = [NSUserDefaults.standardUserDefaults objectForKey:ArcModHideSidebarMarkerKey];
	return ArcModAgentSession().length || (hidden != nil && ![hidden boolValue]);
}

static BOOL ArcModIconBadgeShown(void) {
	return ![NSUserDefaults.standardUserDefaults boolForKey:ArcModHideIconBadgeKey];
}

// ArcMod's own icon is the default. Someone who had already picked one of Arc's icons keeps it until they switch.
static NSString *const ArcModOwnIconKey = @"ArcModOwnIcon";
static BOOL ArcModOwnIconShown(void) {
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	if ([defaults objectForKey:ArcModOwnIconKey]) return [defaults boolForKey:ArcModOwnIconKey];
	NSString *chosen = [defaults stringForKey:@"currentAppIconName"];
	return !chosen.length || [chosen isEqualToString:@"arc.original"];
}

static NSString *const ArcModAutomaticUpdateCheckKey = @"ArcModCheckForUpdates";
static NSString *const ArcModLastUpdateCheckKey = @"ArcModLastUpdateCheck";

// The normal ArcMod checks for releases; agent, test and preview builds come from the same checkout and don't. Their
// update would replace the normal one.
static BOOL ArcModChecksForUpdates(void) {
	return !ArcModAgentSession().length && ![NSBundle.mainBundle.bundleIdentifier hasSuffix:@".validation"] && !ArcModIsPreviewBuild();
}

static BOOL ArcModAutomaticUpdateChecks(void) {
	id value = [NSUserDefaults.standardUserDefaults objectForKey:ArcModAutomaticUpdateCheckKey];
	return ArcModChecksForUpdates() && (!value || [value boolValue]);
}

static void ArcModInstallWindowBadges(void);
static void ArcModRemoveWindowBadges(void);
static void ArcModCheckForUpdates(BOOL userInitiated);
static void ArcModInstallUpdate(void);
static void ArcModImportFromArc(void);
static void ArcModImportOfferDone(void);
static NSString *gAvailableUpdate;
static void ArcModRefreshAppIcon(BOOL rewriteBundle);

// The everyday ArcMod (not a test or agent build): it alone can be renamed (tools/build-mod.ts re-applies the
// name to that build) and holds the agent tools setting that tools/agent-session.ts reads.
static BOOL ArcModIsEverydayBuild(void) {
	return [NSBundle.mainBundle.bundleIdentifier isEqualToString:@"company.thebrowser.Browser.mod"];
}

// The builds that may hold real sessions.
static BOOL ArcModUsesKeychain(void) {
	return ArcModIsEverydayBuild() || ArcModIsPreviewBuild();
}

// The name the menu bar, Dock and Finder show is the localized CFBundleName. Arc names its data folder after
// the unlocalized one, so renaming never moves ArcMod's data. tools/build-mod.ts writes the same files.
// Returns NO if a file couldn't be written.
static BOOL ArcModApplyAppName(void) {
	if (!ArcModIsEverydayBuild()) return YES;
	NSString *name = [NSUserDefaults.standardUserDefaults stringForKey:ArcModAppNameKey];
	NSString *resources = NSBundle.mainBundle.resourcePath;
	NSFileManager *files = NSFileManager.defaultManager;
	NSMutableSet<NSString *> *folders = [NSMutableSet setWithObject:@"en.lproj"];
	for (NSString *item in [files contentsOfDirectoryAtPath:resources error:NULL])
		if ([item hasSuffix:@".lproj"]) [folders addObject:item];
	NSDictionary *wanted = name.length ? @{@"CFBundleName": name, @"CFBundleDisplayName": name} : nil;
	BOOL changed = NO, failed = NO;
	for (NSString *folder in folders) {
		NSString *path = [[resources stringByAppendingPathComponent:folder] stringByAppendingPathComponent:@"InfoPlist.strings"];
		NSDictionary *current = [NSDictionary dictionaryWithContentsOfFile:path];
		if (wanted && ![current isEqualToDictionary:wanted]) {
			[files createDirectoryAtPath:path.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:nil error:NULL];
			BOOL written = [wanted writeToFile:path atomically:YES];
			changed = changed || written;
			failed = failed || !written;
		} else if (!wanted && current) {
			BOOL removed = [files removeItemAtPath:path error:NULL];
			changed = changed || removed;
			failed = failed || !removed;
		}
	}
	if (changed) {
		LSRegisterURL((__bridge CFURLRef)NSBundle.mainBundle.bundleURL, true);
		ArcModLog(@"app name: %@ from the next launch", name.length ? name : @"ArcMod");
	}
	if (failed) ArcModLog(@"app name: couldn't write every InfoPlist.strings in %@", resources);
	return !failed;
}

// One Little Arc (the default): a link replaces the page in Little Arc. Off: Arc's own behavior, a Little Arc for each
// link. Agent builds have their own windows and never close an agent's page, so they keep Arc's too.
static BOOL ArcModOneLittleArc(void) {
	return ![NSUserDefaults.standardUserDefaults boolForKey:ArcModLittleArcPerLinkKey];
}

// Called from Arc's patched code (tools/little-arc-bridge.ts), on the main thread, for each open Little Arc when a link
// or New Little Arc needs one: 0 = not this window, 1 = this window, 2 = decide as Arc does.
//
// Links and files opened together must not replace each other: Arc handles them one after another, so a Little Arc that
// opened since the first of them is left alone. A link belongs with the one before it if it comes within a second.
__attribute__((visibility("default"), used)) long ArcModLittleArcForRequest(const void *sessionType, const uint8_t *windowEntryPoint,
	const void *entryPointType, const void *requestEntryPoint);
__attribute__((visibility("default"), used)) long ArcModLittleArcReplaces(void);
__attribute__((visibility("default"), used)) void ArcModLittleArcCloses(int64_t *effects, uint8_t *elements, size_t stride, const uint64_t *windowID);
__attribute__((visibility("default"), used)) NSRect ArcModLittleArcFrame(NSWindow *window, NSRect frame);
static BOOL gLittleArcReplaces, gLittleArcCloses;
static CFAbsoluteTime gLittleArcAsked; // when the Little Arc that said yes was opened
static CFAbsoluteTime gLastLittleArcLink, gFirstLittleArcLink;
static NSMutableSet<NSNumber *> *gReplacedLittleArcs; // when each was opened
static NSMapTable<NSNumber *, NSWindow *> *gLittleArcWindows; // by when it was opened, once known
// For the Little Arcs that the last links open: when Arc last asked, and whose place the first of them takes. Of links
// that come together Arc asks about each before it places any.
static CFAbsoluteTime gLittleArcPlacing;
static NSWindow *__weak gLittleArcReplaced;
static NSRect gLittleArcReplacedFrame;
static NSMapTable<NSWindow *, NSValue *> *gLittleArcPlaces; // where each goes, for one that isn't there yet
static BOOL ArcModLittleArcHasSomethingToLose(NSWindow *window);

// Which case of LittleBrowserEntryPoint this is, or -1 if Swift can't be asked.
static int ArcModLittleArcEntryPoint(const void *entryPoint, const void *type) {
	static unsigned (*enumCase)(const void *, const void *);
	static dispatch_once_t once;
	dispatch_once(&once, ^{ enumCase = (unsigned (*)(const void *, const void *))dlsym(RTLD_DEFAULT, "swift_getEnumCaseMultiPayload"); });
	return enumCase ? (int)enumCase(entryPoint, type) : -1;
}

long ArcModLittleArcForRequest(const void *sessionType, const uint8_t *windowEntryPoint, const void *entryPointType, const void *requestEntryPoint) {
	gLittleArcReplaces = NO;
	int entryPoint = ArcModLittleArcEntryPoint(requestEntryPoint, entryPointType);
	if (entryPoint > 2) gLittleArcPlacing = 0;
	if (entryPoint < 0 || ArcModAgentSession().length || !ArcModOneLittleArc()) return 2;
	// LittleBrowserEntryPoint: 0-2 carry a link (from a page, another app, a floating window); 3-6 are New Little Arc
	// (menu, menu bar, shortcut, sidebar), 7 a site's popup, 8 a dragged tab. Only a link takes a place, and only from a
	// link: a Little Arc that someone opened to type in is left to them.
	if (entryPoint > 2) return 2;
	CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
	gLittleArcPlacing = now;
	// Arc asks each window in turn, so these are of the same link.
	if (now - gLastLittleArcLink > 1) gFirstLittleArcLink = now - 1;
	gLastLittleArcLink = now;
	int openedBy = ArcModLittleArcEntryPoint(windowEntryPoint, entryPointType);
	if (openedBy < 0 || openedBy > 2) return 0;
	// A link on the page in Little Arc must not close the page it's on.
	if (entryPoint == 0 && [NSStringFromClass(NSApp.keyWindow.class) isEqualToString:@"Arc.LittleBrowserWindow"]) return 0;
	// LittleBrowserSession's field offsets are in its type's metadata: entryPoint at 0x14, startTime (a Date) at 0x1c.
	const uint8_t *session = windowEntryPoint - *(const int32_t *)((const uint8_t *)sessionType + 0x14);
	CFAbsoluteTime opened = *(const double *)(session + *(const int32_t *)((const uint8_t *)sessionType + 0x1c));
	// One that a link already took the place of: still closing, or kept because the person chose to stay on its page.
	if (opened >= gFirstLittleArcLink || [gReplacedLittleArcs containsObject:@(opened)]) return 0;
	// Its window isn't known before the first yes, so ArcModLittleArcCloses looks again. After that, a page that has
	// something to lose doesn't stand in the way of another Little Arc whose place can be taken.
	NSWindow *window = [gLittleArcWindows objectForKey:@(opened)];
	if (window && ArcModLittleArcHasSomethingToLose(window)) return 0;
	gLittleArcAsked = opened;
	return gLittleArcReplaces = YES;
}

// Asked right after a window said yes: 1 = open a Little Arc for the link and close this one, 0 = add the link to it.
long ArcModLittleArcReplaces(void) {
	gLittleArcCloses = gLittleArcReplaces;
	gLittleArcReplaces = NO;
	return gLittleArcCloses;
}

// The Little Arc with this ID, a Swift String that is also the NSWindow's identifier. Only the layout of a string of
// Swift's own is read here; Arc's IDs are that.
static NSWindow *ArcModLittleArcWindow(const uint64_t *windowID) {
	uint64_t length = windowID[0] & 0xffffffffffff, object = windowID[1];
	if (object >> 60 & 7 || length == 0 || length > 200) return nil;
	const void *text = (const uint8_t *)(object & 0x0fffffffffffffff) + 32;
	NSString *identifier = [[NSString alloc] initWithBytes:text length:length encoding:NSUTF8StringEncoding];
	for (NSWindow *window in NSApp.windows)
		if ([NSStringFromClass(window.class) isEqualToString:@"Arc.LittleBrowserWindow"] && [window.identifier isEqualToString:identifier]) return window;
	return nil;
}

// Whether closing this window can lose something: text typed on a page, a call, a shared screen, a running download. Only
// the engine knows (notes/local-mode.md says what the method returns). Without an answer, yes. It can't see into
// Safari's engine, which plays over some pages, so such a page stays. So does a window with a question open on it.
static BOOL ArcModLittleArcHasSomethingToLose(NSWindow *window) {
	if (window.attachedSheet || ArcModPlaysInSafarisEngine(window)) return YES;
	Class contents = NSClassFromString(@"ArcWebContents");
	SEL reasons = NSSelectorFromString(@"arcmodReasonsToKeepPagesInWindow:");
	if (!window || ![contents respondsToSelector:reasons]) return YES;
	NSNumber *found = ((NSNumber *(*)(id, SEL, NSWindow *))objc_msgSend)(contents, reasons, window);
	return ![found isKindOfClass:NSNumber.class] || found.unsignedLongValue != 0;
}

// While a Little Arc opens, its window covers the screen. Then this is where it will go.
static NSRect ArcModLittleArcPlace(NSWindow *window) {
	NSValue *place = NSEqualRects(window.frame, window.screen.frame) ? [gLittleArcPlaces objectForKey:window] : nil;
	return place ? place.rectValue : window.frame;
}

static NSScreen *ArcModScreenOf(NSRect frame) {
	for (NSScreen *screen in NSScreen.screens) if (NSPointInRect(NSMakePoint(NSMidX(frame), NSMidY(frame)), screen.frame)) return screen;
	return nil;
}

// Arc is about to do two things: close the old Little Arc, and open the new one. If the old one's page could lose
// something, only the second stays. `effects` is Arc's own new array of the two; Arc destroys both elements afterwards,
// so the first goes to the end, past the count.
void ArcModLittleArcCloses(int64_t *effects, uint8_t *elements, size_t stride, const uint64_t *windowID) {
	if (!gLittleArcCloses) return; // Arc's own, for a link in another profile
	gLittleArcCloses = NO;
	NSWindow *window = ArcModLittleArcWindow(windowID);
	NSNumber *opened = @(gLittleArcAsked);
	if (window) [gLittleArcWindows = gLittleArcWindows ?: [NSMapTable strongToWeakObjectsMapTable] setObject:window forKey:opened];
	if (ArcModLittleArcHasSomethingToLose(window) && effects[2] == 2) {
		NSMutableData *first = [NSMutableData dataWithBytes:elements length:stride];
		memcpy(elements, elements + stride, stride);
		memcpy(elements + stride, first.bytes, stride);
		effects[2] = 1;
		return;
	}
	[gReplacedLittleArcs = gReplacedLittleArcs ?: [NSMutableSet set] addObject:opened];
	if (window.styleMask & NSWindowStyleMaskFullScreen) return;
	gLittleArcReplaced = window;
	gLittleArcReplacedFrame = window ? ArcModLittleArcPlace(window) : NSZeroRect;
}

// Where a new Little Arc goes. `frame` is Arc's answer: around the pointer, or 30 points right and down from another one.
// A link that takes a page's place gets that window's place, unless its page is still there and asking to stay. Links
// that come together need help: Arc gives each window its place later, so when it asks for the next one, the one before
// is still as big as the screen, and they would end up on top of each other. All of it stays on the screen Arc chose,
// because the window already covers that one.
NSRect ArcModLittleArcFrame(NSWindow *window, NSRect frame) {
	if (!gLittleArcPlaces) gLittleArcPlaces = [NSMapTable weakToStrongObjectsMapTable];
	// Only for a link, and only right after Arc asked for its window: pop-ups and New Little Arc go where Arc puts them.
	BOOL forLink = CFAbsoluteTimeGetCurrent() - gLittleArcPlacing < 3 && !ArcModAgentSession().length && ArcModOneLittleArc();
	NSWindow *replaced = gLittleArcReplaced;
	NSRect place = gLittleArcReplacedFrame;
	gLittleArcReplaced = nil;
	gLittleArcReplacedFrame = NSZeroRect;
	NSScreen *screen = ArcModScreenOf(frame);
	NSMutableArray<NSValue *> *places = [NSMutableArray array];
	for (NSWindow *one in forLink ? NSApp.windows : @[]) {
		if (one == window || !one.isVisible || ![NSStringFromClass(one.class) isEqualToString:@"Arc.LittleBrowserWindow"]) continue;
		NSRect there = ArcModLittleArcPlace(one);
		if (screen && [ArcModScreenOf(there) isEqual:screen]) [places addObject:[NSValue valueWithRect:there]];
	}
	if (forLink && screen && !NSIsEmptyRect(place) && [ArcModScreenOf(place) isEqual:screen] && !(replaced.isVisible && replaced.attachedSheet)) frame = place;
	else if (places.count) {
		NSRect next = places.lastObject.rectValue, area = NSInsetRect(screen.visibleFrame, 20, 20); // the margin Arc keeps
		for (NSUInteger tries = 0; tries < 40; tries++) {
			next = NSOffsetRect(next, 30, -30);
			if (NSMaxX(next) > NSMaxX(area)) next.origin.x = NSMinX(area);
			if (NSMinY(next) < NSMinY(area)) next.origin.y = NSMaxY(area) - next.size.height;
			BOOL taken = NO;
			for (NSValue *one in places) if (fabs(NSMinX(one.rectValue) - NSMinX(next)) < 15 && fabs(NSMaxY(one.rectValue) - NSMaxY(next)) < 15) taken = YES;
			if (!taken) break;
		}
		frame = next;
	}
	[gLittleArcPlaces setObject:[NSValue valueWithRect:frame] forKey:window];
	return frame;
}

// Read by tools/agent-mcp.ts (through tools/agent-session.ts) before it opens an agent browser.
static BOOL ArcModAgentToolsOn(void) {
	id value = [NSUserDefaults.standardUserDefaults objectForKey:ArcModAgentToolsKey];
	return !value || [value boolValue];
}

static void ArcModSetAgentToolsOn(BOOL on) {
	[NSUserDefaults.standardUserDefaults setBool:on forKey:ArcModAgentToolsKey];
}

// The arcmod command as a link in a folder of commands (mods/local/CommandLinks.m). On until someone turns it off.
static BOOL ArcModCommandOn(void) {
	id value = [NSUserDefaults.standardUserDefaults objectForKey:ArcModCommandKey];
	return !value || [value boolValue];
}
static NSString *ArcModCommandProgram(void) { return [NSBundle.mainBundle.bundlePath stringByAppendingPathComponent:@"Contents/Helpers/arcmod"]; }
// The program needs macOS 14; ArcMod itself runs on 13.
static BOOL ArcModCommandRuns(void) { if (@available(macOS 14, *)) return YES; return NO; }
// Only the everyday ArcMod links its command and skill. A test build does the same in a folder that the test gives it.
static NSString *ArcModLinksHome(void) {
	if (ArcModIsEverydayBuild()) return NSHomeDirectory();
	if (![NSBundle.mainBundle.bundleIdentifier isEqualToString:@"company.thebrowser.Browser.mod.validation"]) return nil;
	NSString *home = [NSUserDefaults.standardUserDefaults stringForKey:@"ArcModTestLinksHome"];
	return home.isAbsolutePath && ![home.stringByStandardizingPath isEqualToString:NSHomeDirectory()] ? home : nil;
}
// Why this ArcMod puts no links anywhere, for Settings, or nil. Only one that stays where it is does: not on the disk
// image, in the Trash, or in the place of macOS's choosing that a download can run from.
static NSString *ArcModWhyNoLinks(void) {
	NSString *path = NSBundle.mainBundle.bundlePath;
	NSNumber *readOnly = nil;
	[NSBundle.mainBundle.bundleURL getResourceValue:&readOnly forKey:NSURLVolumeIsReadOnlyKey error:NULL];
	if (!ArcModCommandRuns()) return @"Needs macOS 14.";
	if (!ArcModLinksHome()) return @"Only the everyday ArcMod puts this in place.";
	BOOL stays = !readOnly.boolValue && ![path hasPrefix:@"/Volumes/"] && ![path containsString:@"/AppTranslocation/"] && ![path containsString:@"/.Trash/"];
	return stays ? nil : @"Move ArcMod to Applications first.";
}

// The coding agents that get the skill, if they're on this Mac: one of the folders in `signs` says so. The skill goes to `place`, and `before`
// is where people had put it. Codex shows its model only a skill's name and place, so the place says "direct browser use".
// Other agents read that folder too.
static NSArray<NSDictionary<NSString *, id> *> *ArcModSkillAgents(void) {
	return @[@{@"key": @"ArcModSkillClaude", @"name": @"Claude Code", @"signs": @[@".claude"], @"place": @".claude/skills/arcmod"},
		@{@"key": @"ArcModSkillCodex", @"name": @"Codex", @"signs": @[@".codex", @".agents"], @"place": @".agents/skills/direct-browser-use", @"before": @".codex/skills/arcmod", @"others": @"pi, Gemini CLI, Copilot"}];
}
static NSArray<NSString *> *ArcModSkillSigns(NSDictionary<NSString *, id> *agent, NSString *home) { return [home stringsByAppendingPaths:agent[@"signs"]]; }
static BOOL ArcModSkillOn(NSString *key) {
	id value = [NSUserDefaults.standardUserDefaults objectForKey:key];
	return !value || [value boolValue];
}

static void ArcModRefreshSettingsPane(void);
// For the settings pane, on the main thread.
static ArcModCommandLinks gCommandLinks;
static BOOL gCommandFailed;
static NSDictionary<NSString *, NSNumber *> *gSkills = nil;

static dispatch_queue_t ArcModLinksQueue(void) {
	static dispatch_queue_t queue;
	static dispatch_once_t once;
	dispatch_once(&once, ^{ queue = dispatch_queue_create("arcmod.command", DISPATCH_QUEUE_SERIAL_WITH_AUTORELEASE_POOL); });
	return queue;
}
// On that queue: the command as it was last found, and what's then done with the skill. Without the command, the skill
// would name one that doesn't exist. `switchedOff` is the key of a switch that was just turned off. What was off before
// is left alone: the person can have put something of their own there since. A link that they made by hand only goes with
// the skill's own switch.
static ArcModCommandLinks gFoundLinks;
static BOOL gFoundFailed;
static void ArcModUpdateSkills(NSString *home, NSString *switchedOff) {
	ArcModCommandLinks links = gFoundLinks;
	BOOL failed = gFoundFailed;
	NSMutableArray<NSString *> *current = [NSMutableArray new];
	for (NSDictionary<NSString *, id> *agent in ArcModSkillAgents()) [current addObject:[home stringByAppendingPathComponent:agent[@"place"]]];
	NSString *skill = [NSBundle.mainBundle.bundlePath stringByAppendingPathComponent:@"Contents/Resources/skills/arcmod"];
	NSMutableDictionary<NSString *, NSNumber *> *skills = [NSMutableDictionary new];
	for (NSDictionary<NSString *, id> *agent in ArcModSkillAgents()) {
		NSArray<NSString *> *signs = ArcModSkillSigns(agent, home);
		NSArray<NSString *> *old = agent[@"before"] ? ArcModOldPlaces(@[[home stringByAppendingPathComponent:agent[@"before"]]], current) : @[];
		NSArray<NSString *> *places = [@[[home stringByAppendingPathComponent:agent[@"place"]]] arrayByAddingObjectsFromArray:old];
		BOOL isOn = ArcModSkillOn(agent[@"key"]), isClicked = [switchedOff isEqualToString:agent[@"key"]];
		if (isOn && ArcModCommandWorks(links)) {
			skills[agent[@"key"]] = @(ArcModLinkSkill(skill, signs, places));
			continue;
		}
		if (isClicked || (isOn && (ArcModCommandOn() || [switchedOff isEqualToString:ArcModCommandKey]))) ArcModUnlinkSkill(places, isClicked);
		skills[agent[@"key"]] = @(ArcModRemovedSkill(skill, signs, places));
	}
	ArcModLog(@"arcmod command: %ld %@, skill: %@ %@", (long)links.state, links.place ?: @"", skills[@"ArcModSkillClaude"], skills[@"ArcModSkillCodex"]);
	dispatch_async(dispatch_get_main_queue(), ^{
		gCommandLinks = links;
		gCommandFailed = failed;
		gSkills = skills;
		ArcModRefreshSettingsPane();
	});
}
// Makes or removes the links, off the main thread: a shell's start files can take a while. `isClick`: not at a launch,
// which leaves alone what's switched off. `ask` puts up macOS's own question for a password if there's no other way.
static void ArcModUpdateCommand(BOOL isClick, BOOL ask) {
	if (ArcModWhyNoLinks()) return;
	NSString *home = ArcModLinksHome();
	dispatch_async(ArcModLinksQueue(), ^{
		struct passwd *account = getpwuid(getuid());
		NSString *shell = account && account->pw_shell && account->pw_shell[0] ? @(account->pw_shell) : @"/bin/zsh";
		NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
		NSString *program = ArcModCommandProgram();
		NSArray<NSString *> *folders = ArcModIsEverydayBuild() ? ArcModCommandFolders() : @[[home stringByAppendingPathComponent:@".local/bin"]];
		BOOL on = ArcModCommandOn();
		__block BOOL asked = NO;
		ArcModCommandLinks (^update)(void) = ^{
			return ArcModUpdateLinks(on, isClick, program, folders, [defaults stringArrayForKey:ArcModShellFoldersKey], ^{
				if (!asked) [defaults setObject:ArcModShellFolders(shell, home) forKey:ArcModShellFoldersKey];
				asked = YES;
				return [defaults stringArrayForKey:ArcModShellFoldersKey];
			});
		};
		ArcModCommandLinks links = update();
		NSString *script = ask && links.state == ArcModCommandNeedsPassword ? ArcModCommandScript(on, program, folders, [defaults stringArrayForKey:ArcModShellFoldersKey]) : nil;
		NSString *error = nil;
		if (script) {
			error = ArcModAdministratorError(@"/usr/bin/osascript", ArcModAdministratorArguments(script,
				on ? [NSString stringWithFormat:@"ArcMod wants to put the arcmod command in %@.", links.place] : @"ArcMod wants to remove the arcmod command."));
			if (error) ArcModLog(@"arcmod command: the password didn't help: %@", error);
			links = update();
		}
		gFoundLinks = links;
		gFoundFailed = error != nil;
		ArcModUpdateSkills(home, isClick && !on ? ArcModCommandKey : nil);
	});
}

// AppleScript's execute javascript reads and changes your signed-in pages, so, as in Chrome, it's off until you turn it
// on. Agent builds, which hold no real sessions, have it on.
static BOOL ArcModAppleScriptJavaScriptOn(void) {
	id value = [NSUserDefaults.standardUserDefaults objectForKey:ArcModAppleScriptJavaScriptKey];
	return value ? [value boolValue] : ArcModAgentSession().length > 0;
}

static void ArcModSetOneLittleArc(BOOL one) {
	[NSUserDefaults.standardUserDefaults setBool:!one forKey:ArcModLittleArcPerLinkKey];
}

// Setters shared by the ArcMod menu and Settings → ArcMod.
static void ArcModSetSidebarMarkerShown(BOOL shown) {
	[NSUserDefaults.standardUserDefaults setBool:!shown forKey:ArcModHideSidebarMarkerKey];
	if (ArcModSidebarMarkerShown()) ArcModInstallWindowBadges();
	else ArcModRemoveWindowBadges();
}

static void ArcModSetIconBadgeShown(BOOL shown) {
	[NSUserDefaults.standardUserDefaults setBool:!shown forKey:ArcModHideIconBadgeKey];
	ArcModRefreshAppIcon(YES);
}

static void ArcModSetOwnIconShown(BOOL shown) {
	[NSUserDefaults.standardUserDefaults setBool:shown forKey:ArcModOwnIconKey];
	ArcModRefreshAppIcon(YES);
}

static void ArcModSetAutomaticUpdateChecks(BOOL on) {
	[NSUserDefaults.standardUserDefaults setBool:on forKey:ArcModAutomaticUpdateCheckKey];
}

static NSString *ArcModAppName(void) {
	return [NSUserDefaults.standardUserDefaults stringForKey:ArcModAppNameKey] ?: @"ArcMod";
}

// Saves and applies a new shown name (empty or "ArcMod" resets it); alerts if it couldn't be written.
static void ArcModRename(NSString *name) {
	name = [name stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
	if (name.length > 40) name = [name substringWithRange:[name rangeOfComposedCharacterSequencesForRange:NSMakeRange(0, 40)]];
	if (!name.length || [name isEqualToString:@"ArcMod"]) [NSUserDefaults.standardUserDefaults removeObjectForKey:ArcModAppNameKey];
	else [NSUserDefaults.standardUserDefaults setObject:name forKey:ArcModAppNameKey];
	if (ArcModApplyAppName()) return;
	NSAlert *failure = [NSAlert new];
	failure.messageText = @"Couldn't rename ArcMod";
	failure.informativeText = [NSString stringWithFormat:@"ArcMod couldn't write its name into %@. Rebuild ArcMod to apply it.", NSBundle.mainBundle.bundlePath];
	[failure runModal];
}

static void ArcModOpenSettingsPane(void);

#pragma mark - UI proof

@interface ArcModMenuTarget : NSObject
@end

@implementation ArcModMenuTarget
- (void)showInfo:(id)sender {
	NSAlert *alert = [NSAlert new];
	alert.messageText = @"ArcMod is running inside Arc";
	alert.informativeText = [NSString stringWithFormat:@"pid %d\nNSApp class: %@\nlog: %@", getpid(),
		NSStringFromClass([NSApp class]), ArcModLogPath()];
	[alert runModal];
}

- (void)showSettings:(id)sender {
	ArcModOpenSettingsPane();
}

- (void)toggleSidebarMarker:(id)sender {
	ArcModSetSidebarMarkerShown(!ArcModSidebarMarkerShown());
	ArcModRefreshSettingsPane();
}

- (void)toggleOwnIcon:(id)sender {
	ArcModSetOwnIconShown(!ArcModOwnIconShown());
	ArcModRefreshSettingsPane();
}

- (void)toggleIconBadge:(id)sender {
	ArcModSetIconBadgeShown(!ArcModIconBadgeShown());
	ArcModRefreshSettingsPane();
}

- (void)importFromArc:(id)sender {
	ArcModImportFromArc();
}

- (void)update:(id)sender {
	if (gAvailableUpdate) ArcModInstallUpdate();
	else ArcModCheckForUpdates(YES);
}

- (void)toggleAutomaticUpdateChecks:(id)sender {
	ArcModSetAutomaticUpdateChecks(!ArcModAutomaticUpdateChecks());
	ArcModRefreshSettingsPane();
}

- (void)renameApp:(id)sender {
	NSAlert *alert = [NSAlert new];
	alert.messageText = @"Rename ArcMod";
	alert.informativeText = @"The menu bar, Dock and Finder show the new name from the next launch. ArcMod's data stays where it is.";
	NSTextField *field = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 260, 24)];
	field.stringValue = ArcModAppName();
	field.placeholderString = @"ArcMod";
	alert.accessoryView = field;
	[alert addButtonWithTitle:@"Rename"];
	[alert addButtonWithTitle:@"Cancel"];
	alert.window.initialFirstResponder = field;
	if ([alert runModal] == NSAlertFirstButtonReturn) ArcModRename(field.stringValue);
}

- (BOOL)validateMenuItem:(NSMenuItem *)item {
	if (item.action == @selector(renameApp:)) return ArcModIsEverydayBuild();
	// Test and agent builds keep data under Chromium's fixed test key; real sessions only go into the everyday one.
	if (item.action == @selector(importFromArc:)) return ArcModIsEverydayBuild();
	if (item.action == @selector(update:)) {
		item.title = gAvailableUpdate ? [NSString stringWithFormat:@"Update to %@…", gAvailableUpdate] : @"Check for Updates…";
		return ArcModChecksForUpdates();
	}
	if (item.action == @selector(toggleAutomaticUpdateChecks:)) {
		item.state = ArcModAutomaticUpdateChecks() ? NSControlStateValueOn : NSControlStateValueOff;
		return ArcModChecksForUpdates();
	}
	if (item.action == @selector(toggleSidebarMarker:)) {
		item.state = ArcModSidebarMarkerShown() ? NSControlStateValueOn : NSControlStateValueOff;
		return !ArcModAgentSession().length;
	}
	if (item.action == @selector(toggleOwnIcon:)) item.state = ArcModOwnIconShown() ? NSControlStateValueOn : NSControlStateValueOff;
	if (item.action == @selector(toggleIconBadge:)) {
		item.state = ArcModIconBadgeShown() ? NSControlStateValueOn : NSControlStateValueOff;
		return !ArcModOwnIconShown();
	}
	return YES;
}
@end

static ArcModMenuTarget *gMenuTarget;

@interface ArcModBadgeView : NSView
@end
@implementation ArcModBadgeView
- (NSView *)hitTest:(NSPoint)point { return nil; }
@end

static NSView *ArcModFindSidebar(NSView *view) {
	if ([NSStringFromClass(view.class) isEqualToString:@"Arc.SidebarView"]) return view;
	for (NSView *child in view.subviews) {
		NSView *sidebar = ArcModFindSidebar(child);
		if (sidebar) return sidebar;
	}
	return nil;
}

static void ArcModInstallWindowBadge(NSWindow *window) {
	// Only main browser windows have sidebars. Cache the view weakly so a rebuilt
	// sidebar installs a new badge, without rescanning web views on every focus change.
	if (![NSStringFromClass(window.class) isEqualToString:@"Arc.BrowserWindow"] || !ArcModSidebarMarkerShown()) return;
	static NSMapTable<NSWindow *, NSView *> *badges;
	static dispatch_once_t once;
	dispatch_once(&once, ^{ badges = [NSMapTable weakToWeakObjectsMapTable]; });
	if ([badges objectForKey:window].window == window) return;
		NSView *sidebar = ArcModFindSidebar(window.contentView);
		if (!sidebar) return;
		for (NSView *child in sidebar.subviews) if ([child.identifier isEqualToString:@"ArcModBadge"]) {
			[badges setObject:child forKey:window];
			return;
		}
		ArcModBadgeView *badge = [ArcModBadgeView new];
		badge.identifier = @"ArcModBadge";
		badge.accessibilityIdentifier = @"ArcModBadge";
		badge.accessibilityElement = YES;
		badge.accessibilityRole = NSAccessibilityGroupRole;
		badge.translatesAutoresizingMaskIntoConstraints = NO;
		badge.wantsLayer = YES;
		badge.layer.cornerRadius = 5;
		badge.layer.backgroundColor = [NSColor colorWithWhite:0 alpha:0.35].CGColor;
		badge.layer.borderColor = [NSColor colorWithSRGBRed:0.4 green:0.85 blue:1 alpha:0.45].CGColor;
		badge.layer.borderWidth = 1;
		NSString *session = ArcModAgentSession();
		NSString *badgeText = session.length ? [NSString stringWithFormat:@"ARC MOD · %@", session] : @"ARC MOD";
		badge.accessibilityLabel = badgeText;
		NSTextField *label = [NSTextField labelWithString:badgeText];
		label.font = [NSFont monospacedSystemFontOfSize:11 weight:NSFontWeightBold];
		label.textColor = [NSColor colorWithSRGBRed:0.65 green:0.9 blue:1 alpha:1];
		label.alignment = NSTextAlignmentCenter;
		label.lineBreakMode = NSLineBreakByTruncatingTail;
		label.toolTip = badgeText;
		label.accessibilityIdentifier = @"ArcModSessionLabel";
		label.translatesAutoresizingMaskIntoConstraints = NO;
		[badge addSubview:label];
		[sidebar addSubview:badge positioned:NSWindowAbove relativeTo:nil];
		[badges setObject:badge forKey:window];
		[NSLayoutConstraint activateConstraints:@[
			[badge.centerXAnchor constraintEqualToAnchor:sidebar.centerXAnchor],
			[badge.bottomAnchor constraintEqualToAnchor:sidebar.bottomAnchor constant:-16],
			[badge.widthAnchor constraintEqualToAnchor:label.widthAnchor constant:18], [badge.heightAnchor constraintEqualToConstant:22],
			[badge.widthAnchor constraintLessThanOrEqualToAnchor:sidebar.widthAnchor constant:-24],
			[label.centerXAnchor constraintEqualToAnchor:badge.centerXAnchor], [label.centerYAnchor constraintEqualToAnchor:badge.centerYAnchor],
		]];
		ArcModLog(@"ARC MOD sidebar badge installed");
		if (session.length) {
			// A Chromium listener alone can precede Arc's native window setup.
			// Publish a PID-bound readiness record only after the sidebar exists.
			NSURL *support = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
			NSURL *directory = [support URLByAppendingPathComponent:[NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleName"] isDirectory:YES];
			NSURL *ready = [directory URLByAppendingPathComponent:@"ArcModAgentReady.json"];
			NSData *data = [NSJSONSerialization dataWithJSONObject:@{@"pid": @(getpid()), @"agent": session, @"ready": @YES} options:0 error:NULL];
			if ([data writeToURL:ready options:NSDataWritingAtomic error:NULL])
				[NSFileManager.defaultManager setAttributes:@{NSFilePosixPermissions: @0600} ofItemAtPath:ready.path error:NULL];
		}
}

static void ArcModInstallWindowBadges(void) {
	for (NSWindow *window in NSApp.windows) ArcModInstallWindowBadge(window);
}

static void ArcModRemoveWindowBadges(void) {
	for (NSWindow *window in NSApp.windows)
		for (NSView *child in [ArcModFindSidebar(window.contentView).subviews copy])
			if ([child.identifier isEqualToString:@"ArcModBadge"]) [child removeFromSuperview];
}

// Arc keeps a closed window around, hidden. Launch counts any window, since a restored one may not be on screen yet. It
// also asks twice, when Arc is ready and by the clock, so a window asked for just before gets time to appear.
static CFAbsoluteTime gWindowAskedAt;
static void ArcModEnsureLocalWindow(BOOL onScreen) {
	const CFAbsoluteTime since = CFAbsoluteTimeGetCurrent() - gWindowAskedAt;
	if (!onScreen && since >= 0 && since < 2) {
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ ArcModEnsureLocalWindow(NO); });
		return;
	}
	BOOL hasBrowserWindow = NO;
	for (NSWindow *window in NSApp.windows) {
		if (onScreen && !window.isVisible && !window.isMiniaturized) continue;
		NSString *name = NSStringFromClass(window.class);
		if ([name isEqualToString:@"Arc.BrowserWindow"] || [name isEqualToString:@"Arc.LittleBrowserWindow"]) hasBrowserWindow = YES;
	}
	SEL action = NSSelectorFromString(@"createNewWindow");
	if (!hasBrowserWindow && [NSApp.delegate respondsToSelector:action]) {
		ArcModLog(@"creating local browser window (no account session)");
		gWindowAskedAt = CFAbsoluteTimeGetCurrent();
		((void (*)(id, SEL))objc_msgSend)(NSApp.delegate, action);
	}
}

// Clicking the Dock icon with no window open: Arc leaves this to account state that ArcMod doesn't have, so nothing
// opened. Let Arc handle it first, then open a window if there still isn't one.
typedef BOOL (*HandleReopenIMP)(id, SEL, NSApplication *, BOOL);
static HandleReopenIMP gOriginalHandleReopen;
static BOOL gLaunchWindowChecked; // until then, launch makes sure there's a window

static BOOL ArcModHandleReopen(id self, SEL command, NSApplication *application, BOOL hasVisibleWindows) {
	BOOL handled = gOriginalHandleReopen(self, command, application, hasVisibleWindows);
	if (!hasVisibleWindows && gLaunchWindowChecked)
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC / 10), dispatch_get_main_queue(), ^{ ArcModEnsureLocalWindow(YES); });
	return handled;
}

static void ArcModInstallReopenHook(void) {
	Method method = class_getInstanceMethod([NSApp.delegate class], @selector(applicationShouldHandleReopen:hasVisibleWindows:));
	if (method && !gOriginalHandleReopen) gOriginalHandleReopen = (HandleReopenIMP)method_setImplementation(method, (IMP)ArcModHandleReopen);
}

// The engine's FairPlay player lives in a bare window far off the screen, and AppKit counts it like any other: the Dock
// icon then neither opens a window nor brings a minimized one back, and the app never looks like its last window closed.
// AppKit has a flag for windows that don't count, which covers all of these. Any level but the normal one also keeps the
// window out of the lists of windows to share.
typedef void (*OrderFrontRegardlessIMP)(id, SEL);
static OrderFrontRegardlessIMP gOriginalOrderFrontRegardless;
static void ArcModOrderFrontRegardless(NSWindow *self, SEL command) {
	gOriginalOrderFrontRegardless(self, command);
	if (self.class != NSWindow.class || self.styleMask != NSWindowStyleMaskBorderless || !self.ignoresMouseEvents ||
		!self.excludedFromWindowsMenu || self.frame.origin.x > -10000) return;
	self.level = NSNormalWindowLevel - 1;
	SEL exclude = NSSelectorFromString(@"_setExcludedFromVisibleWindowList:");
	if ([self respondsToSelector:exclude]) ((void (*)(id, SEL, BOOL))objc_msgSend)(self, exclude, YES);
	else ArcModLog(@"this macOS counts the FairPlay player's window as one of the app's");
}

static void ArcModInstallPlayerWindowFix(void) {
	Method method = class_getInstanceMethod(NSWindow.class, @selector(orderFrontRegardless));
	if (method && !gOriginalOrderFrontRegardless) gOriginalOrderFrontRegardless = (OrderFrontRegardlessIMP)method_setImplementation(method, (IMP)ArcModOrderFrontRegardless);
}

// A launch with nothing to restore gets its window as soon as Arc could open one. Arc is ready when the engine calls
// didConnectToNetworkProcess, which is also when Arc opens the windows it restores.
static ArcModLaunchState gLaunch;
static BOOL gLaunchWindowOpened;
static CFAbsoluteTime gLaunchedAt;
static void ArcModLaunchChanged(void) {
	if (gLaunchWindowOpened || !ArcModLaunchNeedsWindowNow(gLaunch)) return;
	gLaunchWindowOpened = YES;
	// After Arc's own handling of the event that brought us here.
	dispatch_async(dispatch_get_main_queue(), ^{
		ArcModLog(@"launch: nothing to restore, ready %.0f ms after launching", (CFAbsoluteTimeGetCurrent() - gLaunchedAt) * 1000);
		ArcModEnsureLocalWindow(NO);
	});
}

typedef void (*ConnectedIMP)(id, SEL);
static ConnectedIMP gOriginalConnected;
static void ArcModConnected(id self, SEL command) {
	gOriginalConnected(self, command);
	gLaunch.connected = YES;
	ArcModLaunchChanged();
}

static void ArcModWatchLaunch(void) {
	Class application = NSClassFromString(@"_TtC3ADK14ADKApplication");
	Method connected = application ? class_getInstanceMethod(application, NSSelectorFromString(@"didConnectToNetworkProcess")) : NULL;
	if (!connected || strcmp(method_getTypeEncoding(connected), "v16@0:8") != 0) {
		ArcModLog(@"launch: Arc's ready event not found; the first window waits for the clock");
		return;
	}
	gOriginalConnected = (ConnectedIMP)method_setImplementation(connected, (IMP)ArcModConnected);
	[NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidFinishRestoringWindowsNotification object:nil queue:nil usingBlock:^(__unused NSNotification *note) {
		gLaunch.restored = YES;
		ArcModLaunchChanged();
	}];
}

static void ArcModInstallMenu(void) {
	NSMenu *main = NSApp.mainMenu;
	if (!main || [main itemWithTitle:@"ArcMod"]) return;
	gMenuTarget = [ArcModMenuTarget new];
	NSMenuItem *root = [[NSMenuItem alloc] initWithTitle:@"ArcMod" action:nil keyEquivalent:@""];
	NSMenu *sub = [[NSMenu alloc] initWithTitle:@"ArcMod"];
	NSMenuItem *settings = [[NSMenuItem alloc] initWithTitle:@"ArcMod Settings…" action:@selector(showSettings:) keyEquivalent:@""];
	settings.target = gMenuTarget;
	[sub addItem:settings];
	NSMenuItem *info = [[NSMenuItem alloc] initWithTitle:@"About this mod…" action:@selector(showInfo:) keyEquivalent:@""];
	info.target = gMenuTarget;
	[sub addItem:info];
	NSMenuItem *import = [[NSMenuItem alloc] initWithTitle:@"Import from Arc…" action:@selector(importFromArc:) keyEquivalent:@""];
	import.target = gMenuTarget;
	[sub addItem:import];
	[sub addItem:NSMenuItem.separatorItem];
	NSMenuItem *marker = [[NSMenuItem alloc] initWithTitle:@"Show ARC MOD in Sidebar" action:@selector(toggleSidebarMarker:) keyEquivalent:@""];
	marker.target = gMenuTarget;
	[sub addItem:marker];
	NSMenuItem *own = [[NSMenuItem alloc] initWithTitle:@"Use ArcMod's App Icon" action:@selector(toggleOwnIcon:) keyEquivalent:@""];
	own.target = gMenuTarget;
	[sub addItem:own];
	NSMenuItem *badge = [[NSMenuItem alloc] initWithTitle:@"Show MOD Badge on Arc's Icons" action:@selector(toggleIconBadge:) keyEquivalent:@""];
	badge.target = gMenuTarget;
	[sub addItem:badge];
	NSMenuItem *rename = [[NSMenuItem alloc] initWithTitle:@"Rename App…" action:@selector(renameApp:) keyEquivalent:@""];
	rename.target = gMenuTarget;
	[sub addItem:rename];
	[sub addItem:NSMenuItem.separatorItem];
	NSMenuItem *update = [[NSMenuItem alloc] initWithTitle:@"Check for Updates…" action:@selector(update:) keyEquivalent:@""];
	update.target = gMenuTarget;
	[sub addItem:update];
	NSMenuItem *automatic = [[NSMenuItem alloc] initWithTitle:@"Check for Updates Automatically" action:@selector(toggleAutomaticUpdateChecks:) keyEquivalent:@""];
	automatic.target = gMenuTarget;
	[sub addItem:automatic];
	root.submenu = sub;
	[main addItem:root];
	ArcModLog(@"menu installed");
}

#pragma mark - App icon

// Arc's Settings → Icon applies a choice three ways: the Dock tile's content view, a distributed notification
// to its Dock tile plug-in, and a custom Finder icon on the bundle. ArcMod badges the icon it shows in the
// first and last, and drops the notification: the plug-in matches it by name only, so the real Arc's Dock
// tile would follow ArcMod's choice. The build removes ArcMod's own plug-in.
static NSString *const ArcModDockTilePlugInNotification = @"company.thebrowser.arc.toDockTilePlugIn";
static const void *ArcModIconSourceKey = &ArcModIconSourceKey;

// A drawn copy of an icon, with or without the MOD badge. NSWorkspace can't write an asset catalog image as
// a Finder icon, so the plain icon is redrawn too. A copy remembers its source, so the badge can come off.
static NSImage *ArcModRenderedIcon(NSImage *icon, BOOL badge) {
	NSImage *source = icon ? objc_getAssociatedObject(icon, ArcModIconSourceKey) ?: icon : nil;
	if (!source) return nil;
	NSImage *rendered = [NSImage imageWithSize:source.size flipped:NO drawingHandler:^BOOL(NSRect rect) {
		[source drawInRect:rect];
		if (!badge) return YES;
		CGFloat side = MIN(rect.size.width, rect.size.height);
		NSRect pill = NSMakeRect(NSMinX(rect) + side * 0.46, NSMinY(rect) + side * 0.09, side * 0.46, side * 0.2);
		NSBezierPath *path = [NSBezierPath bezierPathWithRoundedRect:pill xRadius:pill.size.height / 2 yRadius:pill.size.height / 2];
		[[NSColor colorWithWhite:0.08 alpha:0.92] setFill];
		[path fill];
		path.lineWidth = MAX(1, side * 0.012);
		[[NSColor colorWithSRGBRed:0.4 green:0.85 blue:1 alpha:0.9] setStroke];
		[path stroke];
		NSAttributedString *text = [[NSAttributedString alloc] initWithString:@"MOD" attributes:@{
			NSFontAttributeName: [NSFont systemFontOfSize:side * 0.12 weight:NSFontWeightHeavy],
			NSForegroundColorAttributeName: NSColor.whiteColor,
			NSKernAttributeName: @(side * 0.008),
		}];
		NSSize size = text.size;
		[text drawAtPoint:NSMakePoint(NSMidX(pill) - size.width / 2, NSMidY(pill) - size.height / 2)];
		return YES;
	}];
	objc_setAssociatedObject(rendered, ArcModIconSourceKey, source, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	return rendered;
}

// ArcMod's own icon (resources/ArcModIcon.png). It already says "mod", so it never gets the badge.
static NSImage *ArcModOwnIcon(void) {
	static NSImage *icon;
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		icon = [[NSImage alloc] initWithContentsOfFile:[NSBundle.mainBundle pathForResource:@"ArcModIcon" ofType:@"icns"] ?: @""];
		icon.size = NSMakeSize(512, 512);
	});
	return icon;
}

static NSImage *ArcModDisplayedIcon(NSImage *icon) {
	NSImage *own = ArcModOwnIconShown() ? ArcModOwnIcon() : nil;
	return own ?: ArcModRenderedIcon(icon, ArcModIconBadgeShown());
}

static void ArcModShowDockIcon(NSImage *icon) {
	if (!icon) return;
	NSApp.applicationIconImage = icon;
	if ([NSApp.dockTile.contentView isKindOfClass:NSImageView.class]) {
		((NSImageView *)NSApp.dockTile.contentView).image = icon;
		[NSApp.dockTile display];
	}
}

// The stored choice is "arc.<icon>" in standard defaults; its art is AppIcon<Icon> in Arc's base assets.
static NSImage *ArcModStoredAppIcon(void) {
	NSString *stored = [NSUserDefaults.standardUserDefaults stringForKey:@"currentAppIconName"];
	NSString *raw = [stored hasPrefix:@"arc."] && stored.length > 4 ? [stored substringFromIndex:4] : @"original";
	NSString *name = [NSString stringWithFormat:@"AppIcon%@%@", [raw substringToIndex:1].uppercaseString, [raw substringFromIndex:1]];
	NSBundle *assets = [NSBundle bundleWithPath:[NSBundle.mainBundle pathForResource:@"ARCClients_BaseAssets" ofType:@"bundle"]];
	return [assets imageForResource:name] ?: [assets imageForResource:@"AppIconOriginal"];
}

static BOOL ArcModIsMainBundlePath(NSString *path) {
	return [path.stringByStandardizingPath isEqualToString:NSBundle.mainBundle.bundlePath.stringByStandardizingPath];
}

static NSString *const ArcModBundleIconStampKey = @"ArcModBundleIconStamp";

// Rasterize a drawn NSImage into a CGImage-backed copy on the caller thread so the expensive PNG/icns
// encoding inside -[NSWorkspace setIcon:forFile:options:] can safely run off the main thread.
static NSImage *ArcModRasterizedIcon(NSImage *image) {
	if (!image) return nil;
	NSSize size = image.size;
	if (size.width <= 0 || size.height <= 0) size = NSMakeSize(512, 512);
	NSRect rect = NSMakeRect(0, 0, size.width, size.height);
	CGImageRef cg = [image CGImageForProposedRect:&rect context:nil hints:nil];
	if (!cg) return image;
	return [[NSImage alloc] initWithCGImage:cg size:size];
}

typedef BOOL (*SetIconIMP)(id, SEL, NSImage *, NSString *, NSWorkspaceIconCreationOptions);
static SetIconIMP gOriginalSetIcon;
static BOOL gRefreshingAppIcon;   // ArcMod is setting the icon, not Arc
// Arc writes the bundle's icon on every launch and whenever an icon is chosen, and NSWorkspace encodes every icon
// size each time (~200 ms of CPU). Skip the write when the bundle already has this icon, and do it off the main
// thread otherwise. Arc saves a newly chosen icon's name after this call, so read it once that has happened;
// only the latest call counts.
static BOOL ArcModSetIcon(id self, SEL command, NSImage *image, NSString *path, NSWorkspaceIconCreationOptions options) {
	if (!ArcModIsMainBundlePath(path)) return gOriginalSetIcon(self, command, image, path, options);
	static dispatch_queue_t queue;
	static dispatch_once_t once;
	dispatch_once(&once, ^{ queue = dispatch_queue_create("company.thebrowser.Browser.mod.icon", DISPATCH_QUEUE_SERIAL); });
	static NSUInteger latest;
	NSUInteger request = ++latest;
	// Arc also sets its icon while launching; after that, it's a choice in Settings → Icon.
	BOOL chosen = !gRefreshingAppIcon && gLaunchWindowChecked;
	NSString *bundle = [path copy];
	dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 2), dispatch_get_main_queue(), ^{
		if (request != latest) return;
		NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
		NSString *name = [defaults stringForKey:@"currentAppIconName"];
		if (chosen) {
			[defaults setBool:NO forKey:ArcModOwnIconKey];
			ArcModShowDockIcon(ArcModDisplayedIcon(image ?: ArcModStoredAppIcon()));
			ArcModRefreshSettingsPane();
		}
		NSString *stored = ArcModOwnIconShown() ? @"arcmod" : name ?: @"default";
		NSString *stamp = [NSString stringWithFormat:@"%@|%d", stored, ArcModIconBadgeShown()];
		if ([[defaults stringForKey:ArcModBundleIconStampKey] isEqualToString:stamp] &&
			[NSFileManager.defaultManager fileExistsAtPath:[bundle stringByAppendingPathComponent:@"Icon\r"]]) return;
		NSImage *rendered = ArcModRasterizedIcon(ArcModDisplayedIcon(image ?: ArcModStoredAppIcon()));
		if (!rendered) return;
		ArcModLog(@"app icon: bundle icon %@, badge %@", stored, ArcModIconBadgeShown() ? @"on" : @"off");
		// No stamp until the write is done, so one that's interrupted is redone.
		[defaults removeObjectForKey:ArcModBundleIconStampKey];
		dispatch_async(queue, ^{
			BOOL written = gOriginalSetIcon(self, command, rendered, bundle, options);
			dispatch_async(dispatch_get_main_queue(), ^{
				if (written && request == latest) [defaults setObject:stamp forKey:ArcModBundleIconStampKey];
			});
		});
	});
	return YES;
}

typedef void (*SetContentViewIMP)(id, SEL, NSView *);
static SetContentViewIMP gOriginalSetDockContentView;
static void ArcModSetDockContentView(id self, SEL command, NSView *view) {
	if (self == NSApp.dockTile && [view isKindOfClass:NSImageView.class]) {
		NSImageView *imageView = (NSImageView *)view;
		imageView.image = ArcModDisplayedIcon(imageView.image);
	}
	gOriginalSetDockContentView(self, command, view);
}

typedef void (*PostDistributedIMP)(id, SEL, NSNotificationName, NSString *, NSDictionary *, NSDistributedNotificationOptions);
static PostDistributedIMP gOriginalPostDistributed;
static void ArcModPostDistributed(id self, SEL command, NSNotificationName name, NSString *object, NSDictionary *userInfo, NSDistributedNotificationOptions options) {
	if ([name isEqualToString:ArcModDockTilePlugInNotification]) {
		ArcModLog(@"app icon: kept %@ local", name);
		return;
	}
	gOriginalPostDistributed(self, command, name, object, userInfo, options);
}

// Arc also listens for its plug-in's replies by name, which the real Arc's plug-in sends too.
static NSString *const ArcModDockTilePlugInReplyNotification = @"company.thebrowser.arc.fromDockTilePlugIn";
typedef id (*AddObserverBlockIMP)(id, SEL, NSNotificationName, id, NSOperationQueue *, void (^)(NSNotification *));
static AddObserverBlockIMP gOriginalAddDistributedObserver;
static id ArcModAddDistributedObserver(id self, SEL command, NSNotificationName name, id object, NSOperationQueue *queue, void (^block)(NSNotification *)) {
	if ([name isEqualToString:ArcModDockTilePlugInReplyNotification]) {
		ArcModLog(@"app icon: not listening for %@", name);
		return [NSObject new];
	}
	return gOriginalAddDistributedObserver(self, command, name, object, queue, block);
}

typedef void (*PostDistributedImmediatelyIMP)(id, SEL, NSNotificationName, NSString *, NSDictionary *, BOOL);
static PostDistributedImmediatelyIMP gOriginalPostDistributedImmediately;
static void ArcModPostDistributedImmediately(id self, SEL command, NSNotificationName name, NSString *object, NSDictionary *userInfo, BOOL deliver) {
	if ([name isEqualToString:ArcModDockTilePlugInNotification]) {
		ArcModLog(@"app icon: kept %@ local", name);
		return;
	}
	gOriginalPostDistributedImmediately(self, command, name, object, userInfo, deliver);
}

static IMP ArcModReplaceMethod(Class owner, SEL selector, IMP replacement) {
	Method method = class_getInstanceMethod(owner, selector);
	if (!method) {
		ArcModLog(@"app icon: %@ has no %@", NSStringFromClass(owner), NSStringFromSelector(selector));
		return NULL;
	}
	if (class_addMethod(owner, selector, replacement, method_getTypeEncoding(method))) return method_getImplementation(method);
	return method_setImplementation(method, replacement);
}

static void ArcModInstallAppIconHooks(void) {
	gOriginalSetIcon = (SetIconIMP)ArcModReplaceMethod(NSWorkspace.class, @selector(setIcon:forFile:options:), (IMP)ArcModSetIcon);
	gOriginalSetDockContentView = (SetContentViewIMP)ArcModReplaceMethod(NSDockTile.class, @selector(setContentView:), (IMP)ArcModSetDockContentView);
	gOriginalPostDistributed = (PostDistributedIMP)ArcModReplaceMethod(NSDistributedNotificationCenter.class,
		@selector(postNotificationName:object:userInfo:options:), (IMP)ArcModPostDistributed);
	gOriginalPostDistributedImmediately = (PostDistributedImmediatelyIMP)ArcModReplaceMethod(NSDistributedNotificationCenter.class,
		@selector(postNotificationName:object:userInfo:deliverImmediately:), (IMP)ArcModPostDistributedImmediately);
	gOriginalAddDistributedObserver = (AddObserverBlockIMP)ArcModReplaceMethod(NSDistributedNotificationCenter.class,
		@selector(addObserverForName:object:queue:usingBlock:), (IMP)ArcModAddDistributedObserver);
}

// Arc writes the chosen icon into the bundle only when the choice changes, and a rebuild replaces the bundle.
// Show the chosen icon (ArcMod's own by default) in the Dock, and write it to the bundle when it has none yet
// or the badge setting changed.
static void ArcModRefreshAppIcon(BOOL rewriteBundle) {
	NSImage *icon = ArcModDisplayedIcon(ArcModStoredAppIcon());
	if (!icon) return;
	ArcModShowDockIcon(icon);
	NSString *bundle = NSBundle.mainBundle.bundlePath;
	if (rewriteBundle) [NSUserDefaults.standardUserDefaults removeObjectForKey:ArcModBundleIconStampKey];
	if (rewriteBundle || ![NSFileManager.defaultManager fileExistsAtPath:[bundle stringByAppendingPathComponent:@"Icon\r"]]) {
		gRefreshingAppIcon = YES;
		[NSWorkspace.sharedWorkspace setIcon:icon forFile:bundle options:0];
		gRefreshingAppIcon = NO;
	}
}

#pragma mark - Updates

// Releases are GitHub tags vX.Y.Z (master; this dylib only ships on master). ArcModVersion is the build's
// `git describe`, such as v0.1.0, v0.1.0-3-g1a2b3c4 or v0.1.0-dirty; an untagged build counts as 0.0.0.
static NSURL *gAvailableUpdateURL;

static NSArray<NSNumber *> *ArcModReleaseVersion(NSString *version, BOOL exact) {
	NSString *pattern = exact ? @"^v(\\d+)\\.(\\d+)\\.(\\d+)$" : @"^v(\\d+)\\.(\\d+)\\.(\\d+)(?:-\\d+-g[0-9a-f]+)?(?:-dirty)?$";
	NSRegularExpression *expression = [NSRegularExpression regularExpressionWithPattern:pattern options:0 error:NULL];
	NSTextCheckingResult *match = [version isKindOfClass:NSString.class] ? [expression firstMatchInString:version options:0 range:NSMakeRange(0, version.length)] : nil;
	if (!match) return exact ? nil : @[@0, @0, @0];
	return @[@([version substringWithRange:[match rangeAtIndex:1]].integerValue), @([version substringWithRange:[match rangeAtIndex:2]].integerValue),
		@([version substringWithRange:[match rangeAtIndex:3]].integerValue)];
}

static NSComparisonResult ArcModCompareVersions(NSArray<NSNumber *> *a, NSArray<NSNumber *> *b) {
	for (NSUInteger i = 0; i < 3; i++) {
		NSComparisonResult order = [a[i] compare:b[i]];
		if (order != NSOrderedSame) return order;
	}
	return NSOrderedSame;
}

// Runs something that may show an alert, from the run loop. An alert that runs inside a block of the main queue holds up
// that whole queue until it's answered, and Arc gets no page titles. In the default mode, so it waits for an open menu or
// another alert of the whole app.
static void ArcModAsk(dispatch_block_t ask) {
	CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopDefaultMode, ask);
	CFRunLoopWakeUp(CFRunLoopGetMain());
}

// AppKit refuses to quit while an alert is open, unless its window says otherwise. This lets the Dock's Quit, logging out
// and an update quit ArcMod. With an alert of the whole app, the Quit menu item stays greyed out, as in other apps.
static NSAlert *ArcModNewAlert(NSString *message, NSString *information) {
	NSAlert *alert = [NSAlert new];
	alert.messageText = message;
	alert.informativeText = information ?: @"";
	alert.window.preventsApplicationTerminationWhenModal = NO;
	return alert;
}

static void ArcModAlert(NSString *message, NSString *information) {
	[ArcModNewAlert(message, information) runModal];
}

static void ArcModCheckForUpdates(BOOL userInitiated) {
	if (!ArcModChecksForUpdates()) return;
	NSString *installed = [NSBundle.mainBundle objectForInfoDictionaryKey:@"ArcModVersion"];
	NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:@"https://api.github.com/repos/CryogenicPlanet/arc/releases?per_page=50"]];
	[request setValue:@"application/vnd.github+json" forHTTPHeaderField:@"Accept"];
	[[NSURLSession.sharedSession dataTaskWithRequest:request completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
		id releases = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
		BOOL ok = !error && [(NSHTTPURLResponse *)response statusCode] == 200 && [releases isKindOfClass:NSArray.class];
		NSString *best;
		NSURL *bestURL;
		NSArray<NSNumber *> *bestVersion;
		for (NSDictionary *release in ok ? releases : @[]) {
			if (![release isKindOfClass:NSDictionary.class] || [release[@"draft"] boolValue] || [release[@"prerelease"] boolValue]) continue;
			NSArray<NSNumber *> *version = ArcModReleaseVersion(release[@"tag_name"], YES);
			if (!version || (bestVersion && ArcModCompareVersions(version, bestVersion) != NSOrderedDescending)) continue;
			best = release[@"tag_name"];
			bestVersion = version;
			bestURL = [release[@"html_url"] isKindOfClass:NSString.class] ? [NSURL URLWithString:release[@"html_url"]] : nil;
		}
		dispatch_async(dispatch_get_main_queue(), ^{
			if (ok) [NSUserDefaults.standardUserDefaults setObject:NSDate.date forKey:ArcModLastUpdateCheckKey];
			BOOL newer = bestVersion && ArcModCompareVersions(bestVersion, ArcModReleaseVersion(installed, NO)) == NSOrderedDescending;
			gAvailableUpdate = newer ? best : nil;
			gAvailableUpdateURL = newer ? bestURL : nil;
			ArcModLog(@"update check: %@", !ok ? error.localizedDescription ?: @"failed" : newer ? [NSString stringWithFormat:@"%@ available", best] : @"up to date");
			ArcModRefreshSettingsPane();
			if (!userInitiated) return;
			ArcModAsk(^{
				if (!ok) ArcModAlert(@"Couldn't check for updates", error.localizedDescription ?: @"GitHub didn't return the release list.");
				else if (newer) ArcModInstallUpdate();
				else ArcModAlert(@"ArcMod is up to date", [NSString stringWithFormat:@"You have %@.", installed ?: @"an unreleased build"]);
			});
		});
	}] resume];
}

static NSString *ArcModShellQuoted(NSString *value) {
	return [NSString stringWithFormat:@"'%@'", [value stringByReplacingOccurrencesOfString:@"'" withString:@"'\\''"]];
}

// The source checkout this build came from, if it's configured and still there.
static NSString *ArcModRepositoryPath(void) {
	NSString *repository = [NSBundle.mainBundle objectForInfoDictionaryKey:@"ArcModRepository"];
	BOOL found = [repository isKindOfClass:NSString.class] && repository.isAbsolutePath &&
		[NSFileManager.defaultManager fileExistsAtPath:[repository stringByAppendingPathComponent:@"tools/build-mod.ts"]];
	return found ? repository : nil;
}

// Runs `command` in the source checkout in a new Terminal window. ArcMod keeps running: the command does its
// checks and work first, then asks ArcMod to quit when it needs to, and reopens it at the end.
// Returns NO if Terminal didn't get the script. Usable before the app has started (no alerts).
static BOOL ArcModOpenInTerminal(NSString *repository, NSString *command, NSString *name, NSError **error) {
	NSString *script = [NSTemporaryDirectory() stringByAppendingPathComponent:[name stringByAppendingPathExtension:@"command"]];
	NSString *body = [NSString stringWithFormat:@"#!/bin/zsh -l\ncd %@ || exit 1\n%@\n", ArcModShellQuoted(repository), command];
	BOOL written = [body writeToFile:script atomically:YES encoding:NSUTF8StringEncoding error:error] &&
		[NSFileManager.defaultManager setAttributes:@{NSFilePosixPermissions: @0700} ofItemAtPath:script error:error];
	// Arc's Info.plist turns on file quarantine, which would make Gatekeeper refuse a script ArcMod wrote.
	if (written) removexattr(script.fileSystemRepresentation, "com.apple.quarantine", 0);
	return written && [NSWorkspace.sharedWorkspace openURL:[NSURL fileURLWithPath:script]];
}

static void ArcModRunInTerminal(NSString *repository, NSString *command, NSString *name) {
	NSError *error;
	if (!ArcModOpenInTerminal(repository, command, name, &error))
		ArcModAlert(@"Couldn't open Terminal", error.localizedDescription ?: @"Terminal didn't open the script.");
}

// The update runs from the source checkout when present; DMG installs open the download page instead.
// While the installer downloads and checks the update, a small window says so and can cancel it. ArcMod quits once the
// installer is ready; if it fails, the installer explains in its own alert.
@interface ArcModUpdate : NSObject
@property (nonatomic, strong) NSPanel *panel;
@property (nonatomic, strong) NSTextField *label;
@property (nonatomic, strong) NSProgressIndicator *bar;
@property (nonatomic, strong) NSButton *cancelButton;
@property (nonatomic, copy) NSString *log;
@property (nonatomic) pid_t installer;
@property (nonatomic) BOOL askedToQuit;
@property (nonatomic) BOOL cancelled;
@end

static ArcModUpdate *gUpdate; // the update that's running, if any

@implementation ArcModUpdate
- (void)show {
	self.panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0, 0, 320, 120) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
	self.panel.title = @"Updating ArcMod";
	self.panel.releasedWhenClosed = NO;
	self.label = [NSTextField labelWithString:@"Downloading the update…"];
	self.bar = [NSProgressIndicator new];
	self.bar.indeterminate = YES;
	self.bar.style = NSProgressIndicatorStyleBar;
	[self.bar startAnimation:nil];
	self.cancelButton = [NSButton buttonWithTitle:@"Cancel" target:self action:@selector(cancel:)];
	self.cancelButton.keyEquivalent = @"\e";
	NSStackView *stack = [NSStackView stackViewWithViews:@[self.label, self.bar, self.cancelButton]];
	stack.orientation = NSUserInterfaceLayoutOrientationVertical;
	stack.alignment = NSLayoutAttributeLeading;
	stack.edgeInsets = NSEdgeInsetsMake(16, 20, 16, 20);
	self.panel.contentView = stack;
	[NSLayoutConstraint activateConstraints:@[
		[self.bar.widthAnchor constraintEqualToConstant:280],
		[self.cancelButton.trailingAnchor constraintEqualToAnchor:self.bar.trailingAnchor],
	]];
	[self.panel center];
	[self.panel makeKeyAndOrderFront:nil];
	[NSTimer scheduledTimerWithTimeInterval:0.5 target:self selector:@selector(check:) userInfo:nil repeats:YES];
}

// The installer stops what it's doing, removes what it downloaded and ends. The installed ArcMod isn't touched before
// ArcMod has quit. The panel stays until the installer is gone, so a cancelled update can't still be running.
- (void)cancel:(__unused id)sender {
	self.cancelled = YES;
	self.cancelButton.enabled = NO;
	self.label.stringValue = @"Cancelling…";
	kill(self.installer, SIGTERM);
}

// The installer reports failures itself (an alert), and gives up if ArcMod stays open for 10 minutes. If quitting is
// cancelled (Arc asks about downloads in progress), the panel says what's left, and the installer still waits.
- (void)check:(NSTimer *)timer {
	NSString *text = [NSString stringWithContentsOfFile:self.log encoding:NSUTF8StringEncoding error:nil] ?: @"";
	BOOL ended = kill(self.installer, 0) != 0 && errno == ESRCH;
	// Its alert keeps a failed installer running until it's closed, so don't wait for that.
	if (ended || [text containsString:@"ARCMOD-UPDATE-FAILED"]) {
		ArcModLog(@"update: the installer %@%@", ended ? @"ended" : @"failed", self.cancelled ? @" after Cancel" : @"");
		[timer invalidate];
		[self.panel close];
		gUpdate = nil;
		return;
	}
	if (self.cancelled || self.askedToQuit) return;
	if (![text containsString:@"ARCMOD-UPDATE-READY"]) return;
	self.askedToQuit = YES;
	self.label.stringValue = @"Quit ArcMod to finish the update.";
	[self.bar stopAnimation:nil];
	self.bar.hidden = YES;
	[NSApp terminate:nil];
}
@end

static void ArcModInstallUpdate(void) {
	NSString *version = gAvailableUpdate;
	NSURL *updateURL = gAvailableUpdateURL;
	if (!version) return;
	NSString *repository = ArcModRepositoryPath();
	if (!repository) {
		// The installer in the app downloads the release and checks its SHA-256 while ArcMod stays open, then waits for
		// ArcMod to quit, swaps the app (the old one goes to the Trash) and opens the new one. Windows and tabs come back.
		if (gUpdate) return;
		NSString *installer = [NSBundle.mainBundle pathForResource:@"arcmod-install" ofType:@"sh"];
		NSAlert *alert = ArcModNewAlert([NSString stringWithFormat:@"Update ArcMod to %@?", version], installer
			? @"ArcMod downloads the update, then closes and opens again with it. Your windows and tabs come back.\n\n"
				@"macOS then asks again to let ArcMod use \"Arc Safe Storage\": choose Always Allow."
			: @"Download the latest ArcMod DMG and replace ArcMod in Applications.");
		[alert addButtonWithTitle:installer ? @"Update" : @"Download"];
		[alert addButtonWithTitle:@"Release Notes"];
		[alert addButtonWithTitle:@"Later"];
		NSModalResponse choice = [alert runModal];
		if (choice == NSAlertSecondButtonReturn || (choice == NSAlertFirstButtonReturn && !installer))
			[NSWorkspace.sharedWorkspace openURL:updateURL ?: [NSURL URLWithString:@"https://github.com/CryogenicPlanet/arc/releases/latest"]];
		if (choice != NSAlertFirstButtonReturn || !installer) return;
		NSString *log = [NSTemporaryDirectory() stringByAppendingPathComponent:[NSString stringWithFormat:@"arcmod-update-%@.log", NSUUID.UUID.UUIDString]];
		NSTask *task = [NSTask new];
		task.executableURL = [NSURL fileURLWithPath:@"/bin/bash"];
		// Detached, so it outlives ArcMod. The shell answers with the installer's process ID, which Cancel needs.
		task.arguments = @[@"-c", @"nohup /bin/bash \"$0\" > \"$1\" 2>&1 & echo $!", installer, log];
		NSPipe *started = [NSPipe pipe];
		task.standardOutput = started;
		NSMutableDictionary *environment = [NSProcessInfo.processInfo.environment mutableCopy];
		environment[@"ARCMOD_UPDATE_PID"] = [NSString stringWithFormat:@"%d", getpid()];
		environment[@"ARCMOD_TAG"] = version;
		environment[@"ARCMOD_APP"] = NSBundle.mainBundle.bundlePath;
		[environment removeObjectForKey:@"DYLD_INSERT_LIBRARIES"];
		task.environment = environment;
		NSError *error = nil;
		if (![task launchAndReturnError:&error]) {
			ArcModAlert(@"Couldn't start the update", error.localizedDescription);
			return;
		}
		NSData *answer = [started.fileHandleForReading readDataToEndOfFile];
		pid_t installerID = [[NSString alloc] initWithData:answer encoding:NSUTF8StringEncoding].intValue;
		if (installerID <= 1) { // kill() takes 0 and negative numbers for whole groups of processes
			ArcModAlert(@"Couldn't start the update", @"The installer didn't start.");
			return;
		}
		// Quits once the download is checked: the installer waits for this process to end.
		gUpdate = [ArcModUpdate new];
		gUpdate.installer = installerID;
		gUpdate.log = log;
		[gUpdate show];
		return;
	}
	NSAlert *alert = ArcModNewAlert([NSString stringWithFormat:@"Update ArcMod to %@?", version],
		[NSString stringWithFormat:@"Terminal updates the source in %@ and builds the new ArcMod while you keep browsing. "
			@"Then it asks ArcMod to quit and reopens it. It takes about a minute.", repository]);
	[alert addButtonWithTitle:@"Update"];
	[alert addButtonWithTitle:@"Release Notes"];
	[alert addButtonWithTitle:@"Later"];
	NSModalResponse choice = [alert runModal];
	if (choice == NSAlertSecondButtonReturn && updateURL) [NSWorkspace.sharedWorkspace openURL:updateURL];
	if (choice != NSAlertFirstButtonReturn) return;
	NSString *command = [NSString stringWithFormat:@"bun tools/update.ts --quit-arcmod --relaunch --app %@", ArcModShellQuoted(NSBundle.mainBundle.bundlePath)];
	ArcModRunInTerminal(repository, command, @"arcmod-update");
}

// The import replaces ArcMod's profile while ArcMod and Arc are closed, so its window is a small app of its own
// (mods/import/ImportWindow.swift) that asks both to quit and opens ArcMod again at the end.
static void ArcModImportFromArc(void) {
	// Asking for the import answers the first-launch offer too, so it can't come up while ArcMod closes for it.
	ArcModImportOfferDone();
	if (!ArcModIsEverydayBuild()) return;
	NSURL *window = [NSBundle.mainBundle.bundleURL URLByAppendingPathComponent:@"Contents/Helpers/ArcMod Import.app"];
	[NSWorkspace.sharedWorkspace openApplicationAtURL:window configuration:[NSWorkspaceOpenConfiguration configuration]
		completionHandler:^(__unused NSRunningApplication *app, NSError *error) {
			if (error) ArcModAsk(^{ ArcModAlert(@"Couldn't open the import window", error.localizedDescription); });
		}];
}

// On the first launch of a new install, offer the import once: a fresh ArcMod is empty, and the menu item is easy to
// miss. "New" is decided before anything creates ArcMod's data folder (ArcModInit) and kept as ArcModImportPending
// until the offer is answered, so quitting before that only moves it to the next launch. Test builds can't import (they use
// Chromium's test key), so they show the offer only when a live test asks with ArcModOfferImportInTests, and its
// Import button does nothing there.
static NSString *const ArcModImportOfferedKey = @"ArcModImportOffered";
static NSString *const ArcModImportPendingKey = @"ArcModImportPending";
static BOOL gOfferImport;
static BOOL gQuitting;
static NSAlert *gSheet; // ArcModShowSheet's, while it's open

static void ArcModWithdrawSheet(void) {
	NSWindow *sheet = gSheet.window;
	[sheet.sheetParent endSheet:sheet returnCode:NSModalResponseAbort];
}

static void ArcModImportOfferDone(void) {
	gOfferImport = NO;
	ArcModWithdrawSheet(); // Import from Arc… was chosen in the menu
	[NSUserDefaults.standardUserDefaults setBool:YES forKey:ArcModImportOfferedKey];
	[NSUserDefaults.standardUserDefaults removeObjectForKey:ArcModImportPendingKey];
}

static void ArcModNoteNewInstall(void) {
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	BOOL test = [defaults boolForKey:@"ArcModOfferImportInTests"];
	if ((!ArcModIsEverydayBuild() && !test) || ArcModAgentSession().length || [defaults boolForKey:ArcModImportOfferedKey]) return;
	if ([defaults boolForKey:ArcModImportPendingKey]) { gOfferImport = YES; return; }
	NSFileManager *files = NSFileManager.defaultManager;
	NSString *support = NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject;
	NSString *mine = [support stringByAppendingPathComponent:NSBundle.mainBundle.infoDictionary[@"CFBundleName"]];
	BOOL fresh = ![files fileExistsAtPath:[mine stringByAppendingPathComponent:@"User Data"]] &&
		![files fileExistsAtPath:[mine stringByAppendingPathComponent:@"StorableSidebar.json"]];
	BOOL arc = test || [files fileExistsAtPath:[support stringByAppendingPathComponent:@"Arc/User Data/Default"]];
	// Anyone who already has data, or no Arc, is never asked.
	if (fresh && arc) [defaults setBool:YES forKey:ArcModImportPendingKey];
	else [defaults setBool:YES forKey:ArcModImportOfferedKey];
	gOfferImport = fresh && arc;
}

// Arc answers "later" to quitting while downloads run and while its engine shuts down, and may still call it off. Known
// before the app ends, so no sheet of ArcMod's flashes up on the way out.
typedef NSApplicationTerminateReply (*ShouldTerminateIMP)(id, SEL, NSApplication *);
typedef void (*ReplyToTerminateIMP)(id, SEL, BOOL);
static ShouldTerminateIMP gOriginalShouldTerminate;
static ReplyToTerminateIMP gOriginalReplyToTerminate;

static NSApplicationTerminateReply ArcModShouldTerminate(id self, SEL command, NSApplication *app) {
	gQuitting = YES;
	NSApplicationTerminateReply reply = gOriginalShouldTerminate(self, command, app);
	if (reply == NSTerminateCancel) gQuitting = NO;
	return reply;
}

static void ArcModReplyToTerminate(id self, SEL command, BOOL quit) {
	gQuitting = quit;
	gOriginalReplyToTerminate(self, command, quit);
}

static void ArcModWatchQuitting(void) {
	if (gOriginalShouldTerminate) return;
	gOriginalShouldTerminate = (ShouldTerminateIMP)ArcModReplaceMethod([(id)NSApp.delegate class], @selector(applicationShouldTerminate:), (IMP)ArcModShouldTerminate);
	gOriginalReplyToTerminate = (ReplyToTerminateIMP)ArcModReplaceMethod(NSApp.class, @selector(replyToApplicationShouldTerminate:), (IMP)ArcModReplyToTerminate);
}

// An open or save panel that waits behind another sheet isn't in the window's list of sheets, so ArcMod's sheet has to
// make way before the panel opens.
typedef void (*BeginPanelIMP)(id, SEL, NSWindow *, id);
static BeginPanelIMP gOriginalBeginSavePanel, gOriginalBeginOpenPanel;

static void ArcModMakeWayForPanel(NSWindow *window) {
	if (gSheet && window.attachedSheet == gSheet.window) ArcModWithdrawSheet();
}

static void ArcModBeginSavePanel(id self, SEL command, NSWindow *window, id handler) {
	ArcModMakeWayForPanel(window);
	gOriginalBeginSavePanel(self, command, window, handler);
}

static void ArcModBeginOpenPanel(id self, SEL command, NSWindow *window, id handler) {
	ArcModMakeWayForPanel(window);
	gOriginalBeginOpenPanel(self, command, window, handler);
}

static void ArcModWatchPanels(void) {
	if (gOriginalBeginSavePanel) return;
	SEL begin = @selector(beginSheetModalForWindow:completionHandler:);
	// First the open panel, a subclass that may or may not have a method of its own.
	gOriginalBeginOpenPanel = (BeginPanelIMP)ArcModReplaceMethod(NSOpenPanel.class, begin, (IMP)ArcModBeginOpenPanel);
	gOriginalBeginSavePanel = (BeginPanelIMP)ArcModReplaceMethod(NSSavePanel.class, begin, (IMP)ArcModBeginSavePanel);
}

// The front window that isn't incognito, as Arc tells AppleScript. One that Arc doesn't list counts as incognito.
static NSWindow *ArcModWindowForSheet(void) {
	SEL list = NSSelectorFromString(@"appleScriptWindows"), incognito = NSSelectorFromString(@"isIncognito");
	Ivar shown = class_getInstanceVariable(NSClassFromString(@"AppleScriptWindowWrapper"), "browserWindow");
	if (!shown || ![NSApp.delegate respondsToSelector:list]) return nil;
	NSMutableArray<NSWindow *> *ordinary = [NSMutableArray new];
	for (id item in ((NSArray *(*)(id, SEL))objc_msgSend)(NSApp.delegate, list)) {
		NSWindow *window = object_getIvar(item, shown);
		if (window && !((BOOL (*)(id, SEL))objc_msgSend)(item, incognito)) [ordinary addObject:window];
	}
	for (NSWindow *window in NSApp.orderedWindows)
		if (window.visible && [NSStringFromClass(window.class) isEqualToString:@"Arc.BrowserWindow"] && [ordinary containsObject:window]) return window;
	return nil;
}

// Shows ArcMod's own alert on a browser window without another sheet, so the rest of ArcMod goes on, Quit included. NO when
// there's no such window now, or ArcMod is quitting. The handler gets NSModalResponseAbort when the alert had to make way.
static BOOL ArcModShowSheet(NSAlert *(^make)(void), void (^answered)(NSModalResponse)) {
	ArcModWatchQuitting();
	NSWindow *window = gQuitting || gSheet || NSApp.modalWindow ? nil : ArcModWindowForSheet();
	if (!window || window.attachedSheet) return NO;
	NSAlert *alert = make();
	gSheet = alert;
	ArcModWatchPanels();
	// A window shows its sheets one after another, so Arc's question about quitting would wait out of sight behind this one,
	// and Quit would seem to do nothing. ArcMod's makes way for any other sheet. There are several ways to open one, but
	// apart from the panels above they're all in the window's list while they wait. In the common modes, since AppKit waits
	// in a mode of its own when Arc answers "later" to quitting.
	NSTimer *others = [NSTimer timerWithTimeInterval:0.25 repeats:YES block:^(__unused NSTimer *timer) {
		if (window.sheets.count > 1) ArcModWithdrawSheet();
	}];
	[NSRunLoop.mainRunLoop addTimer:others forMode:NSRunLoopCommonModes];
	// If the window closes, AppKit doesn't call the handler below: that's no answer. The timer has to end here then, or it
	// would go on and keep the closed window.
	id closing = [NSNotificationCenter.defaultCenter addObserverForName:NSWindowWillCloseNotification object:window queue:nil
		usingBlock:^(__unused NSNotification *note) { [others invalidate]; if (gSheet == alert) gSheet = nil; }];
	[alert beginSheetModalForWindow:window completionHandler:^(NSModalResponse answer) {
		[others invalidate];
		[NSNotificationCenter.defaultCenter removeObserver:closing];
		gSheet = nil;
		answered(answer);
	}];
	return YES;
}

// The importer needs the data ArcMod writes on its first launch (its sidebar), so wait for that, up to a minute, and
// for a window. After that minute the offer waits for the next launch, also when it had made way for a sheet that stays
// open longer.
static void ArcModOfferImport(int triesLeft) {
	if (!gOfferImport) return;
	ArcModWatchQuitting(); // before Arc has written the sidebar, so the offer knows if ArcMod quits meanwhile
	NSString *support = NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject;
	NSString *sidebar = [[support stringByAppendingPathComponent:NSBundle.mainBundle.infoDictionary[@"CFBundleName"]] stringByAppendingPathComponent:@"StorableSidebar.json"];
	if ([NSFileManager.defaultManager fileExistsAtPath:sidebar] && ArcModShowSheet(^{
		NSAlert *alert = ArcModNewAlert(@"Bring your Arc over?", @"ArcMod can import your spaces, tabs, logins, history and extensions from Arc. "
			@"It closes while it copies and opens again when it's done. Arc isn't changed.\n\n"
			@"You can also do this later with ArcMod → Import from Arc….");
		[alert addButtonWithTitle:@"Import…"];
		[alert addButtonWithTitle:@"Not Now"];
		return alert;
	}, ^(NSModalResponse answer) {
		// Anything else is no answer: another sheet came, or ArcMod is quitting.
		if (answer != NSAlertFirstButtonReturn && answer != NSAlertSecondButtonReturn) {
			dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ ArcModOfferImport(60); });
			return;
		}
		ArcModImportOfferDone();
		if (answer == NSAlertFirstButtonReturn) ArcModImportFromArc();
	})) return;
	if (triesLeft > 0)
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{ ArcModOfferImport(triesLeft - 1); });
}

#pragma mark - Without the Keychain's key

// Arc's app has an alert for an engine that can't decrypt, but it only lets people quit, and those who always refuse the key
// go on without their logins. So the engine still tells Arc that encryption is there, and ArcMod shows its own alert.
static void ArcModTellAboutLogins(NSString *message, NSString *information) {
	if (ArcModShowSheet(^{
		NSAlert *alert = ArcModNewAlert(message, information);
		alert.alertStyle = NSAlertStyleCritical; // as Arc's
		[alert addButtonWithTitle:@"Quit ArcMod"].keyEquivalent = @""; // it comes down by itself, maybe while someone types an address
		NSButton *goOn = [alert addButtonWithTitle:@"Continue"];
		goOn.keyEquivalent = @"\e";
		alert.window.initialFirstResponder = goOn; // with macOS's keyboard navigation on, Space presses the button in focus
		return alert;
	}, ^(NSModalResponse answer) {
		if (answer == NSAlertFirstButtonReturn) [NSApp terminate:nil];
		else if (answer != NSAlertSecondButtonReturn) // another sheet came
			dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ ArcModTellAboutLogins(message, information); });
	})) return;
	// Only a Little Arc or an incognito window may be open for a long time.
	dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{ ArcModTellAboutLogins(message, information); });
}

// The engine says on the main thread when it didn't get its key. One that deletes the logins then never says so.
static void ArcModWatchKey(void) {
	__block BOOL told = NO; // the engine may ask for its key more than once
	[NSNotificationCenter.defaultCenter addObserverForName:@"ArcModKeyUnavailable" object:nil queue:nil usingBlock:^(NSNotification *note) {
		if (told) return;
		told = YES;
		int error = [note.userInfo[@"error"] intValue]; // 0: there was no key, and a new one couldn't be saved
		BOOL locked = [note.userInfo[@"locked"] boolValue];
		BOOL refused = error == errSecAuthFailed || error == errSecUserCanceled;
		ArcModLog(@"started without its Keychain key: %@ (%d)", !error ? @"no key saved" : locked ? @"the Keychain is locked" : refused ? @"not allowed" : @"the Keychain has a problem", error);
		if (!(ArcModUsesKeychain() && !ArcModAgentSession().length) && ![NSUserDefaults.standardUserDefaults boolForKey:@"ArcModTellAboutLoginsInTests"]) return;
		if (!error) ArcModTellAboutLogins(@"ArcMod couldn't save its key in your Keychain", @"Without it, logins from this session won't be kept after you quit. Quit ArcMod, open it again, and enter your Mac's password if macOS asks.");
		else ArcModTellAboutLogins(@"ArcMod couldn't load your saved logins", locked
			? @"They're still there, but your Keychain is locked, so you're signed out for now. Quit ArcMod, open it again, and enter your Mac's password when macOS asks."
			: refused ? @"They're still there, but ArcMod wasn't allowed to read them, so you're signed out for now. Quit ArcMod, open it again, and choose Always Allow when macOS asks about \"Arc Safe Storage\"."
			: @"ArcMod couldn't get its key from your Keychain, so you're signed out for now. Quit ArcMod and open it again."); // maybe the key is gone, and the logins with it
	}];
}

#pragma mark - Settings → ArcMod

// Arc's Settings window is the open-source Settings package (sindresorhus/Settings) built into Arc. ArcMod adds
// a last toolbar item, "arcmod". Choosing it shows Arc's General pane through General's own toolbar action (so
// the package's state stays consistent), hides General's view and lays ArcMod's pane over it at the same size.
// Choosing any Arc pane, or Arc opening Settings on a specific pane, removes ArcMod's pane and shows General's
// view again. Arc's toolbar item builder traps on an identifier it doesn't know, so "arcmod" never reaches it.
static NSString *const ArcModSettingsItem = @"arcmod";
static NSView *gSettingsPane;                    // ArcMod's pane while it's shown
static NSMutableArray<NSView *> *gSettingsHidden; // Arc's views hidden under it

static void ArcModHideSettingsPane(void) {
	[gSettingsPane removeFromSuperview];
	gSettingsPane = nil;
	for (NSView *view in gSettingsHidden) view.hidden = NO; // always, even if the package detached them meanwhile
	gSettingsHidden = nil;
}

@interface ArcModFlippedView : NSView
@end
@implementation ArcModFlippedView
- (BOOL)isFlipped { return YES; }
@end

@interface ArcModSettingsTarget : NSObject
@property (nonatomic, weak) NSTextField *nameField;
- (void)showPane:(id)sender;
@end

static ArcModSettingsTarget *gSettingsTarget;

static NSTextField *ArcModSettingsLabel(NSString *text, CGFloat size, NSFontWeight weight, NSColor *color) {
	NSTextField *label = [NSTextField wrappingLabelWithString:text];
	label.font = [NSFont systemFontOfSize:size weight:weight];
	label.textColor = color;
	label.selectable = NO;
	return label;
}

// A row like Arc's own panes: a title (and an optional detail) on the left, its control on the right.
static NSView *ArcModSettingsRow(NSString *title, NSString *detail, NSView *control) {
	NSStackView *text = [NSStackView stackViewWithViews:@[ArcModSettingsLabel(title, 13, NSFontWeightRegular, NSColor.labelColor)]];
	text.orientation = NSUserInterfaceLayoutOrientationVertical;
	text.alignment = NSLayoutAttributeLeading;
	text.spacing = 2;
	if (detail) [text addArrangedSubview:ArcModSettingsLabel(detail, 11, NSFontWeightRegular, NSColor.secondaryLabelColor)];
	NSStackView *row = [NSStackView stackViewWithViews:@[text, control]];
	row.orientation = NSUserInterfaceLayoutOrientationHorizontal;
	row.alignment = NSLayoutAttributeCenterY;
	row.distribution = NSStackViewDistributionFill; // the text takes the free width, the control sits at the right edge
	row.spacing = 16;
	row.edgeInsets = NSEdgeInsetsMake(10, 14, 10, 14);
	[text setContentHuggingPriority:NSLayoutPriorityDefaultLow forOrientation:NSLayoutConstraintOrientationHorizontal];
	[text setContentCompressionResistancePriority:NSLayoutPriorityDefaultLow forOrientation:NSLayoutConstraintOrientationHorizontal];
	[control setContentHuggingPriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
	[control setContentCompressionResistancePriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
	return row;
}

// Rows in a rounded group with separators, like Arc's grouped settings.
static NSView *ArcModSettingsGroup(NSArray<NSView *> *rows) {
	NSStackView *stack = [NSStackView new];
	stack.orientation = NSUserInterfaceLayoutOrientationVertical;
	stack.spacing = 0;
	for (NSView *row in rows) {
		if (stack.arrangedSubviews.count) {
			NSBox *line = [NSBox new];
			line.boxType = NSBoxSeparator;
			[stack addArrangedSubview:line];
			[line.widthAnchor constraintEqualToAnchor:stack.widthAnchor constant:-28].active = YES;
		}
		[stack addArrangedSubview:row];
		[row.widthAnchor constraintEqualToAnchor:stack.widthAnchor].active = YES;
	}
	NSBox *box = [NSBox new];
	box.boxType = NSBoxCustom;
	box.titlePosition = NSNoTitle;
	box.cornerRadius = 8;
	box.borderColor = NSColor.separatorColor;
	box.fillColor = [NSColor colorWithName:nil dynamicProvider:^NSColor *(NSAppearance *appearance) {
		BOOL dark = [appearance bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]] == NSAppearanceNameDarkAqua;
		return dark ? [NSColor colorWithWhite:1 alpha:0.04] : [NSColor colorWithWhite:0 alpha:0.03];
	}];
	box.contentViewMargins = NSZeroSize;
	box.contentView = stack;
	return box;
}

static NSSwitch *ArcModSettingsSwitch(BOOL on, SEL action, BOOL enabled) {
	NSSwitch *control = [NSSwitch new];
	control.state = on ? NSControlStateValueOn : NSControlStateValueOff;
	control.target = gSettingsTarget;
	control.action = action;
	control.enabled = enabled;
	return control;
}

static NSButton *ArcModSettingsButton(NSString *title, SEL action, BOOL enabled) {
	NSButton *button = [NSButton buttonWithTitle:title target:gSettingsTarget action:action];
	button.enabled = enabled;
	return button;
}

// How a service plays: automatic, or one way picked by hand.
static NSView *ArcModServiceRow(NSString *service) {
	BOOL listed = [ArcModFairPlayServices() containsObject:service];
	ArcModServiceState *state = [ArcModLayers() stateOf:service fairPlay:listed safari:ArcModSafariStreamingOn()];
	NSString *way = state.layer == ArcModLayerFairPlay ? @"in the normal tab, as Safari" : state.layer == ArcModLayerSafari ? @"in Safari's engine, with its own sign-in" : @"in the normal tab";
	NSPopUpButton *menu = [[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:NO];
	menu.menu.autoenablesItems = NO;
	void (^add)(ArcModLayer, BOOL) = ^(ArcModLayer layer, BOOL enabled) {
		[menu addItemWithTitle:ArcModLayerTitle(layer)];
		menu.lastItem.tag = layer;
		menu.lastItem.enabled = enabled;
	};
	add(ArcModLayerNone, YES);
	add(ArcModLayerTab, YES);
	if (listed) add(ArcModLayerFairPlay, YES);
	add(ArcModLayerSafari, ArcModSafariStreamingOn());
	[menu selectItemWithTag:state.why == ArcModLayerPicked ? state.layer : ArcModLayerNone];
	menu.identifier = service;
	menu.target = gSettingsTarget;
	menu.action = @selector(pickLayer:);
	menu.enabled = ArcModSafariStreamingAvailable();
	menu.accessibilityLabel = ArcModServiceTitle(service);
	return ArcModSettingsRow(ArcModServiceTitle(service), [NSString stringWithFormat:@"Plays %@.%@", way, state.why == ArcModLayerRefused ? @" It didn't start playing in the normal tab." : @""], menu);
}

static NSView *ArcModStreamingRows(void) {
	NSMutableArray<NSView *> *rows = [NSMutableArray arrayWithArray:@[
		ArcModSettingsRow(@"Use Safari's engine for protected video and music", !ArcModSafariStreamingAvailable()
			? @"Only for Arc Engine. Arc's own engine plays them itself."
			: @"Netflix, Spotify and some others may only play in browsers Google has signed. Safari's engine plays them with Apple's protection, inside the tab. It has its own sign-in, and your extensions don't run there.",
			ArcModSettingsSwitch(ArcModSafariStreamingOn(), @selector(setSafariStreaming:), ArcModSafariStreamingAvailable())),
		ArcModSettingsRow(@"Play Netflix and Spotify in the tab itself (beta)", !ArcModFairPlayAvailable()
			? @"Needs macOS 14 and Arc Engine."
			: @"Apple's protection plays inside the normal tab, with your extensions. Both sites see Safari there, so they may ask you to sign in again. Takes effect when you reopen ArcMod.",
			ArcModSettingsSwitch(ArcModFairPlayOn() && ArcModFairPlayAvailable(), @selector(setFairPlay:), ArcModFairPlayAvailable())),
	]];
	for (NSString *service in ArcModLayers().services) [rows addObject:ArcModServiceRow(service)];
	NSStackView *buttons = [NSStackView stackViewWithViews:@[ArcModSettingsButton(@"Add a Site…", @selector(addStreamingSite:), ArcModSafariStreamingAvailable()),
		ArcModSettingsButton(@"Reset", @selector(resetStreamingSites:), ArcModSafariStreamingAvailable())]];
	buttons.spacing = 6;
	[rows addObject:ArcModSettingsRow(@"Other sites", @"They start in the normal tab. If one doesn't start playing, ArcMod asks before it uses Safari's engine; only a few known video and music services move by themselves. Open tabs follow when you reload them. Reset removes the choices you made here.", buttons)];
	return ArcModSettingsGroup(rows);
}

static NSView *ArcModCommandRow(void) {
	NSString *place = gCommandLinks.place.stringByAbbreviatingWithTildeInPath;
	NSString *detail = @"Lets Claude, Codex and you use this browser from Terminal, as arcmod or arc.";
	NSString *whyNot = ArcModWhyNoLinks();
	BOOL isOn = ArcModCommandOn() && !whyNot, needsPassword = gCommandLinks.state == ArcModCommandNeedsPassword;
	if (whyNot) detail = whyNot;
	else if (gCommandFailed && needsPassword) detail = [NSString stringWithFormat:@"That didn't work. The reason is in %@.", ArcModLogPath()];
	else if (gCommandLinks.state == ArcModCommandLinked) detail = [NSString stringWithFormat:@"Lets Claude, Codex and you use this browser from Terminal, as arcmod or arc. It's in %@.", place];
	else if (gCommandLinks.state == ArcModCommandLinkedOnce) detail = place ? [NSString stringWithFormat:@"Lets Claude, Codex and you use this browser from Terminal, as arcmod. The short name arc is taken by %@.", place] : @"Lets Claude, Codex and you use this browser from Terminal, as arcmod.";
	else if (gCommandLinks.state == ArcModCommandHidden) detail = [NSString stringWithFormat:@"It's in %@, but Terminal may not find it there. If so, add that folder to your shell's PATH and check again.", place];
	else if (gCommandLinks.state == ArcModCommandOther) detail = [NSString stringWithFormat:@"It opens the ArcMod at %@, which was here first.", place];
	else if (gCommandLinks.state == ArcModCommandTaken) detail = [NSString stringWithFormat:@"Another program at %@ has this name already. ArcMod left it alone.", place];
	else if (gCommandLinks.state == ArcModCommandStuck) detail = [NSString stringWithFormat:isOn ? @"%@ leads to something else, and ArcMod can't change that folder. Remove it there yourself." : @"It's still at %@, a folder that ArcMod can't change. Remove it there yourself.", place];
	else if (needsPassword) detail = isOn ? [NSString stringWithFormat:@"ArcMod needs your password to put it in %@.", place] : @"ArcMod needs your password to remove it.";
	NSSwitch *toggle = ArcModSettingsSwitch(isOn, @selector(setCommand:), !whyNot);
	toggle.accessibilityLabel = @"arcmod command";
	NSString *button = needsPassword ? (isOn ? @"Install…" : @"Remove…") : gCommandLinks.state == ArcModCommandHidden ? @"Check Again" : nil;
	if (!button) return ArcModSettingsRow(@"arcmod command", detail, toggle);
	NSStackView *controls = [NSStackView stackViewWithViews:@[ArcModSettingsButton(button, @selector(changeCommand:), YES), toggle]];
	controls.spacing = 6;
	return ArcModSettingsRow(@"arcmod command", detail, controls);
}

// One for each agent that's on this Mac.
static NSArray<NSView *> *ArcModSkillRows(void) {
	NSMutableArray<NSView *> *rows = [NSMutableArray new];
	for (NSDictionary<NSString *, id> *agent in ArcModSkillAgents()) {
		if (!ArcModHasAgent(ArcModSkillSigns(agent, ArcModLinksHome() ?: NSHomeDirectory()))) continue;
		NSString *key = agent[@"key"], *others = agent[@"others"], *place = [@"~" stringByAppendingPathComponent:agent[@"place"]], *skills = place.stringByDeletingLastPathComponent;
		NSInteger state = gSkills[key].integerValue; // 0: not looked at yet
		NSString *whyNot = ArcModWhyNoLinks();
		BOOL works = !whyNot && (!state || ArcModCommandWorks(gCommandLinks));
		NSString *detail = [NSString stringWithFormat:@"Tells %@ when and how to use this browser with arcmod.", agent[@"name"]];
		if (whyNot) detail = whyNot;
		else if (state == ArcModSkillFailed) detail = [NSString stringWithFormat:@"ArcMod can't change %@.", skills];
		else if (!works) detail = ArcModCommandOn() ? @"Needs the arcmod command, which isn't installed. The row above says why." : @"Needs the arcmod command, which is switched off.";
		else if (state == ArcModSkillTaken) detail = [NSString stringWithFormat:@"Something else is at %@ already. ArcMod left it alone.", place];
		else if (state == ArcModSkillLinked) detail = [NSString stringWithFormat:@"%@ It's in %@%@.", detail, skills, others ? [NSString stringWithFormat:@", which %@ and others read too", others] : @""];
		NSString *title = [NSString stringWithFormat:@"Skill for %@%@", agent[@"name"], others ? @" and others" : @""];
		NSSwitch *toggle = ArcModSettingsSwitch(works && ArcModSkillOn(key), @selector(setSkill:), works);
		toggle.identifier = key;
		toggle.accessibilityLabel = title;
		[rows addObject:ArcModSettingsRow(title, detail, toggle)];
	}
	return rows;
}

// The apps chosen with Always Allow in "Allow remote debugging?". The engine keeps the list, and only that question adds to it.
static NSView *ArcModAgentRows(void) {
	NSMutableArray<NSView *> *rows = [NSMutableArray arrayWithObject:
		ArcModSettingsRow(@"Agent browser tools", @"Lets coding agents such as Claude work here after you choose Allow, or in a separate ArcMod in the background. One that you allow can see and use all your open tabs, signed in as you. Turning this off closes the tabs it opened, not yours.",
			ArcModSettingsSwitch(ArcModAgentToolsOn(), @selector(setAgentTools:), ArcModIsEverydayBuild()))];
	[rows addObject:ArcModCommandRow()];
	[rows addObjectsFromArray:ArcModSkillRows()];
	Class engine = NSClassFromString(@"ArcWebContents");
	SEL allowed = NSSelectorFromString(@"arcmodAllowedAgents");
	NSArray<NSDictionary<NSString *, NSString *> *> *agents = [engine respondsToSelector:allowed] ? ((id (*)(id, SEL))objc_msgSend)(engine, allowed) : @[];
	for (NSDictionary<NSString *, NSString *> *agent in agents) {
		NSButton *remove = ArcModSettingsButton(@"Remove", @selector(removeAgent:), YES);
		remove.identifier = agent[@"id"];
		// Its cell is what VoiceOver reads.
		remove.cell.accessibilityLabel = [NSString stringWithFormat:@"Remove %@", agent[@"name"]];
		// The words of the engine's question. Without agent tools arcmod does nothing, whoever is allowed.
		NSString *detail = [agent[@"id"] isEqual:@"arcmod"]
			? @"This is for every program on this Mac that uses arcmod, until you remove it here. They can use everything you're signed in to, without asking. Removing it disconnects them."
			: [NSString stringWithFormat:@"Every %@ session, and every program it runs, can control this whole browser with your logins, without asking. Also while the switch above is off. Only arcmod has a permission of its own. Removing it disconnects them.", agent[@"name"]];
		[rows addObject:ArcModSettingsRow([NSString stringWithFormat:@"%@ is always allowed", agent[@"name"]], detail, remove)];
	}
	[rows addObject:ArcModSettingsRow(@"Let apps run JavaScript in tabs", @"AppleScript's execute javascript, for apps you've let control ArcMod. It can read and change any page you're signed in to.",
		ArcModSettingsSwitch(ArcModAppleScriptJavaScriptOn(), @selector(setAppleScriptJavaScript:), YES))];
	return ArcModSettingsGroup(rows);
}

static NSView *ArcModBuildSettingsPane(void) {
	BOOL agent = ArcModAgentSession().length > 0;
	NSTextField *name = [NSTextField textFieldWithString:ArcModAppName()];
	name.placeholderString = @"ArcMod";
	name.target = gSettingsTarget;
	name.action = @selector(rename:);
	name.enabled = ArcModIsEverydayBuild();
	[name.widthAnchor constraintEqualToConstant:150].active = YES;
	gSettingsTarget.nameField = name;
	NSStackView *nameControl = [NSStackView stackViewWithViews:@[name, ArcModSettingsButton(@"Rename", @selector(rename:), ArcModIsEverydayBuild())]];
	nameControl.spacing = 6;
	NSString *version = [NSBundle.mainBundle objectForInfoDictionaryKey:@"ArcModVersion"];
	NSString *updateTitle = gAvailableUpdate ? [NSString stringWithFormat:@"Update to %@…", gAvailableUpdate] : @"Check for Updates…";
	NSString *tidyProvider = ArcModTidyTabsProvider();

	NSStackView *content = [NSStackView stackViewWithViews:@[
		ArcModSettingsLabel(@"Appearance", 13, NSFontWeightSemibold, NSColor.labelColor),
		ArcModSettingsGroup(@[
			ArcModSettingsRow(@"Show ARC MOD in the sidebar", nil, ArcModSettingsSwitch(ArcModSidebarMarkerShown(), @selector(setSidebarMarker:), !agent)),
			ArcModSettingsRow(@"Use ArcMod's app icon", @"Off: the icon chosen in Settings → Icon. Choosing a different one there turns this off.",
				ArcModSettingsSwitch(ArcModOwnIconShown(), @selector(setOwnIcon:), YES)),
			ArcModSettingsRow(@"Show the MOD badge on Arc's icons", nil, ArcModSettingsSwitch(ArcModIconBadgeShown(), @selector(setIconBadge:), !ArcModOwnIconShown())),
			ArcModSettingsRow(@"App name", @"Shown in the menu bar, Dock and Finder from the next launch. Your data stays where it is.", nameControl),
		]),
		ArcModSettingsLabel(@"Little Arc", 13, NSFontWeightSemibold, NSColor.labelColor),
		ArcModSettingsGroup(@[
			ArcModSettingsRow(@"One Little Arc", @"A link replaces the page in Little Arc, unless you could lose something there. Links opened together each get their own. Off: Arc's behavior, a Little Arc for each link.",
				ArcModSettingsSwitch(ArcModOneLittleArc(), @selector(setOneLittleArc:), !agent)),
		]),
		ArcModSettingsLabel(@"Tidy Tabs", 13, NSFontWeightSemibold, NSColor.labelColor),
		ArcModSettingsGroup(@[
			ArcModSettingsRow(@"Group Today tabs with AI", !ArcModTidyTabsAvailable() ? @"Doesn't work with this engine version." : tidyProvider
				? [NSString stringWithFormat:@"With 6 or more Today tabs, point at the line above them and click Tidy. Sends those tabs' titles and sites to %@, using your own sign-in.", tidyProvider]
				: @"Needs Codex or Claude Code, installed and signed in on this Mac.",
				ArcModSettingsSwitch(ArcModTidyTabsOn(), @selector(setTidyTabs:), (ArcModTidyTabsAvailable() && tidyProvider) || ArcModTidyTabsOn())),
			ArcModSettingsRow(@"Shorten titles when you pin a tab", @"Sends that tab's title and site the same way. A name you typed yourself stays.",
				ArcModSettingsSwitch(ArcModTidyTitlesOn(), @selector(setTidyTitles:), (ArcModTidyTabsAvailable() && tidyProvider) || ArcModTidyTitlesOn())),
		]),
		ArcModSettingsLabel(@"Video and music", 13, NSFontWeightSemibold, NSColor.labelColor),
		ArcModStreamingRows(),
		ArcModSettingsLabel(@"Agents", 13, NSFontWeightSemibold, NSColor.labelColor),
		ArcModAgentRows(),
		ArcModSettingsLabel(@"Your data", 13, NSFontWeightSemibold, NSColor.labelColor),
		ArcModSettingsGroup(@[
			ArcModSettingsRow(@"Import from Arc", @"Brings over your logins, spaces, folders, tabs, history, extensions and settings. Arc isn't changed.",
				ArcModSettingsButton(@"Import…", @selector(importFromArc:), ArcModIsEverydayBuild())),
		]),
		ArcModSettingsLabel(@"Updates", 13, NSFontWeightSemibold, NSColor.labelColor),
		ArcModSettingsGroup(@[
			ArcModSettingsRow(@"Check for updates automatically", @"Checks this repo's GitHub releases once a day.",
				ArcModSettingsSwitch(ArcModAutomaticUpdateChecks(), @selector(setAutomaticUpdates:), ArcModChecksForUpdates())),
			ArcModSettingsRow(@"Version", [version isKindOfClass:NSString.class] ? version : @"Unknown",
				ArcModSettingsButton(updateTitle, @selector(update:), ArcModChecksForUpdates())),
		]),
	]];
	content.orientation = NSUserInterfaceLayoutOrientationVertical;
	content.alignment = NSLayoutAttributeLeading;
	content.spacing = 8;
	content.edgeInsets = NSEdgeInsetsMake(20, 30, 24, 30);
	content.translatesAutoresizingMaskIntoConstraints = NO;
	for (NSView *view in content.arrangedSubviews) {
		if ([view isKindOfClass:NSBox.class]) {
			[view.widthAnchor constraintEqualToAnchor:content.widthAnchor constant:-60].active = YES;
			[content setCustomSpacing:20 afterView:view];
		}
	}

	// A scroll view takes whatever size General's pane gives the window, without size constraints of its own.
	ArcModFlippedView *document = [ArcModFlippedView new];
	document.translatesAutoresizingMaskIntoConstraints = NO;
	[document addSubview:content];
	NSScrollView *scroll = [NSScrollView new];
	scroll.drawsBackground = YES;
	scroll.backgroundColor = NSColor.windowBackgroundColor;
	scroll.hasVerticalScroller = YES;
	scroll.autohidesScrollers = YES;
	scroll.documentView = document;
	[NSLayoutConstraint activateConstraints:@[
		[content.topAnchor constraintEqualToAnchor:document.topAnchor],
		[content.leadingAnchor constraintEqualToAnchor:document.leadingAnchor],
		[content.trailingAnchor constraintEqualToAnchor:document.trailingAnchor],
		[content.bottomAnchor constraintEqualToAnchor:document.bottomAnchor],
		[document.topAnchor constraintEqualToAnchor:scroll.contentView.topAnchor],
		[document.leadingAnchor constraintEqualToAnchor:scroll.contentView.leadingAnchor],
		[document.widthAnchor constraintEqualToAnchor:scroll.contentView.widthAnchor],
	]];
	return scroll;
}

static void ArcModShowSettingsPaneIn(NSToolbar *toolbar) {
	NSViewController *tabs = [toolbar.delegate isKindOfClass:NSViewController.class] ? (NSViewController *)toolbar.delegate : nil;
	if (!tabs.view.window || !tabs.view.subviews.count) {
		ArcModLog(@"settings: no Arc pane to show ArcMod's over");
		return;
	}
	// Every Arc view goes under the pane (General, and an outgoing pane if a crossfade is still running).
	gSettingsHidden = [NSMutableArray new];
	for (NSView *view in tabs.view.subviews)
		if (view != gSettingsPane && !view.hidden) {
			view.hidden = YES;
			[gSettingsHidden addObject:view];
		}
	NSView *pane = ArcModBuildSettingsPane();
	pane.translatesAutoresizingMaskIntoConstraints = NO;
	[tabs.view addSubview:pane];
	[NSLayoutConstraint activateConstraints:@[
		[pane.topAnchor constraintEqualToAnchor:tabs.view.topAnchor],
		[pane.bottomAnchor constraintEqualToAnchor:tabs.view.bottomAnchor],
		[pane.leadingAnchor constraintEqualToAnchor:tabs.view.leadingAnchor],
		[pane.trailingAnchor constraintEqualToAnchor:tabs.view.trailingAnchor],
	]];
	gSettingsPane = pane;
	toolbar.selectedItemIdentifier = ArcModSettingsItem;
	tabs.view.window.title = @"ArcMod";
}

@implementation ArcModSettingsTarget
- (void)showPane:(id)sender {
	// From the toolbar, or from its overflow menu when the window is narrow (the sender is then a menu item).
	NSToolbar *toolbar = [sender isKindOfClass:NSToolbarItem.class] ? ((NSToolbarItem *)sender).toolbar : NSApp.keyWindow.toolbar;
	if (!toolbar) return;
	if (gSettingsPane.window && gSettingsPane.window == ((NSViewController *)toolbar.delegate).view.window) {
		// Already showing: rebuild it so it shows the current settings.
		ArcModHideSettingsPane();
		ArcModShowSettingsPaneIn(toolbar);
		return;
	}
	ArcModHideSettingsPane();
	// Arc's General pane through its own action, so the package's active tab, view and constraints stay its own.
	for (NSToolbarItem *general in toolbar.items)
		if ([general.itemIdentifier isEqualToString:@"general"]) [NSApp sendAction:general.action to:general.target from:general];
	// The tab transition can finish on the next turn of the run loop.
	dispatch_async(dispatch_get_main_queue(), ^{ ArcModShowSettingsPaneIn(toolbar); });
}
- (void)setSidebarMarker:(NSSwitch *)sender { ArcModSetSidebarMarkerShown(sender.state == NSControlStateValueOn); }
- (void)setOwnIcon:(NSSwitch *)sender {
	ArcModSetOwnIconShown(sender.state == NSControlStateValueOn);
	dispatch_async(dispatch_get_main_queue(), ^{ ArcModRefreshSettingsPane(); }); // the badge switch follows this one
}
- (void)setIconBadge:(NSSwitch *)sender { ArcModSetIconBadgeShown(sender.state == NSControlStateValueOn); }
- (void)setOneLittleArc:(NSSwitch *)sender { ArcModSetOneLittleArc(sender.state == NSControlStateValueOn); }
- (void)setTidyTabs:(NSSwitch *)sender { ArcModSetTidyTabsOn(sender.state == NSControlStateValueOn); }
- (void)setFairPlay:(NSSwitch *)sender { [NSUserDefaults.standardUserDefaults setBool:sender.state == NSControlStateValueOn forKey:ArcModFairPlayKey]; }
- (void)setSafariStreaming:(NSSwitch *)sender {
	ArcModSetSafariStreamingOn(sender.state == NSControlStateValueOn);
	dispatch_async(dispatch_get_main_queue(), ^{ ArcModRefreshSettingsPane(); }); // the services' menus follow this
}
- (void)pickLayer:(NSPopUpButton *)sender {
	ArcModPickLayer(sender.selectedTag, sender.identifier);
	dispatch_async(dispatch_get_main_queue(), ^{ ArcModRefreshSettingsPane(); });
}
- (void)resetStreamingSites:(id)sender {
	(void)sender;
	ArcModResetStreaming();
	ArcModRefreshSettingsPane();
}
- (void)addStreamingSite:(id)sender {
	(void)sender;
	NSAlert *alert = [NSAlert new];
	alert.messageText = @"Play a site in Safari's engine";
	alert.informativeText = @"A site like disneyplus.com. Its subdomains count too.";
	NSTextField *field = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 260, 24)];
	field.placeholderString = @"example.com";
	alert.accessoryView = field;
	[alert addButtonWithTitle:@"Add"];
	[alert addButtonWithTitle:@"Cancel"];
	alert.window.initialFirstResponder = field;
	if ([alert runModal] != NSAlertFirstButtonReturn) return;
	NSString *site = ArcModStreamingSiteFrom(field.stringValue);
	if (site) ArcModPickLayer(ArcModLayerSafari, site);
	else ArcModAlert(@"That isn't a site", @"A site looks like disneyplus.com.");
	ArcModRefreshSettingsPane();
}
- (void)setTidyTitles:(NSSwitch *)sender { ArcModSetTidyTitlesOn(sender.state == NSControlStateValueOn); }
- (void)setAgentTools:(NSSwitch *)sender { ArcModSetAgentToolsOn(sender.state == NSControlStateValueOn); }
- (void)setCommand:(NSSwitch *)sender {
	[NSUserDefaults.standardUserDefaults setBool:sender.state == NSControlStateValueOn forKey:ArcModCommandKey];
	ArcModUpdateCommand(YES, NO);
}
// Check Again never asks for the password. If it's needed, the button becomes Install….
- (void)changeCommand:(id)sender { ArcModUpdateCommand(YES, gCommandLinks.state == ArcModCommandNeedsPassword); }
- (void)setSkill:(NSSwitch *)sender {
	[NSUserDefaults.standardUserDefaults setBool:sender.state == NSControlStateValueOn forKey:sender.identifier];
	if (ArcModWhyNoLinks()) return;
	NSString *home = ArcModLinksHome(), *switchedOff = sender.state == NSControlStateValueOn ? nil : sender.identifier;
	dispatch_async(ArcModLinksQueue(), ^{ ArcModUpdateSkills(home, switchedOff); });
}
- (void)removeAgent:(NSButton *)sender {
	Class engine = NSClassFromString(@"ArcWebContents");
	SEL remove = NSSelectorFromString(@"arcmodRemoveAllowedAgent:");
	if ([engine respondsToSelector:remove]) ((void (*)(id, SEL, NSString *))objc_msgSend)(engine, remove, sender.identifier);
}
- (void)setAppleScriptJavaScript:(NSSwitch *)sender {
	[NSUserDefaults.standardUserDefaults setBool:sender.state == NSControlStateValueOn forKey:ArcModAppleScriptJavaScriptKey];
}
- (void)setAutomaticUpdates:(NSSwitch *)sender { ArcModSetAutomaticUpdateChecks(sender.state == NSControlStateValueOn); }
- (void)rename:(id)sender { if (self.nameField) ArcModRename(self.nameField.stringValue); }
- (void)importFromArc:(id)sender { ArcModImportFromArc(); }
- (void)update:(id)sender {
	if (gAvailableUpdate) ArcModInstallUpdate();
	else ArcModCheckForUpdates(YES);
}
@end

// After a setting changes elsewhere (the ArcMod menu, an update check), show its new state in the pane.
static void ArcModRefreshSettingsPane(void) {
	NSToolbar *toolbar = gSettingsPane.window.toolbar;
	if (!toolbar) return;
	ArcModHideSettingsPane();
	ArcModShowSettingsPaneIn(toolbar);
}

typedef NSArray *(*ToolbarIdentifiersIMP)(id, SEL, NSToolbar *);
static ToolbarIdentifiersIMP gOriginalAllowedIdentifiers, gOriginalDefaultIdentifiers, gOriginalSelectableIdentifiers;
static NSArray *ArcModWithSettingsItem(NSArray *identifiers) {
	return [identifiers containsObject:ArcModSettingsItem] ? identifiers : [identifiers arrayByAddingObject:ArcModSettingsItem];
}
static NSArray *ArcModAllowedIdentifiers(id self, SEL command, NSToolbar *toolbar) {
	return ArcModWithSettingsItem(gOriginalAllowedIdentifiers(self, command, toolbar));
}
static NSArray *ArcModDefaultIdentifiers(id self, SEL command, NSToolbar *toolbar) {
	return ArcModWithSettingsItem(gOriginalDefaultIdentifiers(self, command, toolbar));
}
static NSArray *ArcModSelectableIdentifiers(id self, SEL command, NSToolbar *toolbar) {
	return ArcModWithSettingsItem(gOriginalSelectableIdentifiers(self, command, toolbar));
}

typedef NSToolbarItem *(*ToolbarItemIMP)(id, SEL, NSToolbar *, NSToolbarItemIdentifier, BOOL);
static ToolbarItemIMP gOriginalToolbarItem;
static NSToolbarItem *ArcModToolbarItem(id self, SEL command, NSToolbar *toolbar, NSToolbarItemIdentifier identifier, BOOL inserted) {
	if (![identifier isEqualToString:ArcModSettingsItem]) return gOriginalToolbarItem(self, command, toolbar, identifier, inserted);
	// A new item every time, like the package's own; same symbol recipe as Arc's General item.
	NSToolbarItem *item = [[NSToolbarItem alloc] initWithItemIdentifier:ArcModSettingsItem];
	item.label = @"ArcMod";
	item.paletteLabel = @"ArcMod";
	item.toolTip = @"ArcMod's own settings";
	NSImage *symbol = [NSImage imageWithSystemSymbolName:@"puzzlepiece.extension" accessibilityDescription:@"ArcMod"];
	item.image = [symbol imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:18 weight:NSFontWeightMedium]];
	item.target = gSettingsTarget;
	item.action = @selector(showPane:);
	return item;
}

typedef void (*ItemSelectedIMP)(id, SEL, id);
static ItemSelectedIMP gOriginalItemSelected;
static void ArcModItemSelected(id self, SEL command, id item) {
	ArcModHideSettingsPane();
	gOriginalItemSelected(self, command, item);
}

typedef void (*ShowWindowIMP)(id, SEL, id);
static ShowWindowIMP gOriginalSettingsShowWindow;
static void ArcModSettingsShowWindow(id self, SEL command, id sender) {
	NSWindow *window = [self isKindOfClass:NSWindowController.class] ? ((NSWindowController *)self).window : nil;
	if (![window.toolbar.selectedItemIdentifier isEqualToString:ArcModSettingsItem]) ArcModHideSettingsPane();
	gOriginalSettingsShowWindow(self, command, sender);
}

// How far macOS moved the app itself in memory. It isn't always the first image: the live tests load their probe before it,
// and with the probe's own place this found no method where it should be, so the pane was never there to test.
static intptr_t ArcModAppSlide(void) {
	for (uint32_t i = 0; i < _dyld_image_count(); i++) {
		const struct mach_header *header = _dyld_get_image_header(i);
		if (header && header->filetype == MH_EXECUTE) return _dyld_get_image_vmaddr_slide(i);
	}
	return 0;
}

// Arc 1.168.0's implementations of the methods wrapped here (Ghidra addresses); anything else skips the pane.
static BOOL ArcModMethodAt(Class owner, SEL selector, uint64_t address) {
	Method method = owner ? class_getInstanceMethod(owner, selector) : NULL;
	return method && (uint64_t)method_getImplementation(method) - (uint64_t)ArcModAppSlide() == address;
}

static void ArcModInstallSettingsPane(void) {
	Class tabs = NSClassFromString(@"_TtC8Settings25SettingsTabViewController");
	Class style = NSClassFromString(@"_TtC8Settings30ToolbarItemStyleViewController");
	Class controller = NSClassFromString(@"_TtC8Settings24SettingsWindowController");
	SEL itemFor = @selector(toolbar:itemForItemIdentifier:willBeInsertedIntoToolbar:);
	SEL selected = NSSelectorFromString(@"toolbarItemSelected:");
	if (!controller || !ArcModMethodAt(tabs, @selector(toolbarAllowedItemIdentifiers:), 0x101f428dc) ||
		!ArcModMethodAt(tabs, @selector(toolbarDefaultItemIdentifiers:), 0x101f428d8) ||
		!ArcModMethodAt(tabs, @selector(toolbarSelectableItemIdentifiers:), 0x101f42544) ||
		!ArcModMethodAt(tabs, itemFor, 0x101f425bc) || !ArcModMethodAt(style, selected, 0x101f44440)) {
		ArcModLog(@"settings: Arc's Settings window isn't the expected build; no ArcMod pane");
		return;
	}
	gSettingsTarget = [ArcModSettingsTarget new];
	gOriginalAllowedIdentifiers = (ToolbarIdentifiersIMP)ArcModReplaceMethod(tabs, @selector(toolbarAllowedItemIdentifiers:), (IMP)ArcModAllowedIdentifiers);
	gOriginalDefaultIdentifiers = (ToolbarIdentifiersIMP)ArcModReplaceMethod(tabs, @selector(toolbarDefaultItemIdentifiers:), (IMP)ArcModDefaultIdentifiers);
	gOriginalSelectableIdentifiers = (ToolbarIdentifiersIMP)ArcModReplaceMethod(tabs, @selector(toolbarSelectableItemIdentifiers:), (IMP)ArcModSelectableIdentifiers);
	gOriginalToolbarItem = (ToolbarItemIMP)ArcModReplaceMethod(tabs, itemFor, (IMP)ArcModToolbarItem);
	gOriginalItemSelected = (ItemSelectedIMP)ArcModReplaceMethod(style, selected, (IMP)ArcModItemSelected);
	gOriginalSettingsShowWindow = (ShowWindowIMP)ArcModReplaceMethod(controller, @selector(showWindow:), (IMP)ArcModSettingsShowWindow);
	// From the engine, also after Remove. The pane is rebuilt after the click that caused it has ended.
	[NSNotificationCenter.defaultCenter addObserverForName:@"ArcModAllowedAgentsChanged" object:nil queue:nil usingBlock:^(__unused NSNotification *note) { dispatch_async(dispatch_get_main_queue(), ^{ ArcModRefreshSettingsPane(); }); }];
	// The answer to a question about a service is one of the pane's choices.
	[NSNotificationCenter.defaultCenter addObserverForName:ArcModStreamingAnswerSavedNotification object:nil queue:nil usingBlock:^(__unused NSNotification *note) { ArcModRefreshSettingsPane(); }];
	ArcModLog(@"settings: ArcMod pane installed");
}

// ArcMod menu → ArcMod Settings…: open Settings, then pick the ArcMod item once the window is up.
static void ArcModSelectSettingsPane(int attempts) {
	for (NSWindow *window in NSApp.windows) {
		if (!window.isVisible) continue;
		for (NSToolbarItem *item in window.toolbar.items)
			if ([item.itemIdentifier isEqualToString:ArcModSettingsItem]) {
				[gSettingsTarget showPane:item];
				return;
			}
	}
	if (attempts > 0)
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 10), dispatch_get_main_queue(), ^{ ArcModSelectSettingsPane(attempts - 1); });
}

static void ArcModOpenSettingsPane(void) {
	if (!gSettingsTarget) return;
	[NSApp sendAction:NSSelectorFromString(@"showPreferences:") to:nil from:nil];
	ArcModSelectSettingsPane(30);
}

static BOOL ArcModSettingsPaneShown(void) { return gSettingsPane.window.isVisible; }

// Chromium switches ArcMod needs from the first moment: Arc's hosts resolve to nowhere, and no sync or
// background networking. The everyday ArcMod keeps cookies and passwords under Arc's own Keychain item
// ("Arc Safe Storage"), like Arc, and never runs with --use-mock-keychain: that key is Chromium's fixed test
// key, readable by anything that can read the data folder. A preview build (--preview) does the same, in its own
// data folder. Test and agent builds hold only disposable data
// and use it, so they never ask for the Keychain.
// Arc's app hands Chromium its arguments through ArcBrowserApplicationConfiguration (the same initializer in
// Arc's engine and in Arc Engine), so they're added there; that lets ArcMod open like any app (Finder, Dock,
// Spotlight). tools/run-mod.sh passes the same ones, and a switch that's already there isn't added twice.
// Chromium drops the spaces around an argument before it reads it, so " --use-mock-keychain" counts too.
static NSString *ArcModTrimmed(NSString *argument) {
	return [argument stringByTrimmingCharactersInSet:[NSCharacterSet characterSetWithCharactersInString:@" \t\n\v\f\r"]];
}

// Literally, as Chromium looks for it: otherwise "=" and a combining character after it count as another character.
static NSRange ArcModEquals(NSString *argument) {
	return [argument rangeOfString:@"=" options:NSLiteralSearch];
}

// The switch's name, with Chromium's one- or two-dash forms treated alike.
static NSString *ArcModSwitchName(NSString *argument) {
	NSString *name = ArcModTrimmed(argument);
	NSRange equals = ArcModEquals(name);
	if (equals.location != NSNotFound) name = [name substringToIndex:equals.location];
	while ([name hasPrefix:@"-"]) name = [name substringFromIndex:1];
	return name;
}

// Inserted right after the program name (Chromium stops reading switches at a bare "--"). A host-resolver-rules
// switch that's already there is merged with ArcMod's rules rather than replacing them.
static NSArray<NSString *> *ArcModWithLaunchSwitches(NSArray<NSString *> *argv) {
	NSString *rules = [NSBundle.mainBundle objectForInfoDictionaryKey:@"ArcModHostResolverRules"];
	if (![rules isKindOfClass:NSString.class]) rules = @"";
	NSMutableArray<NSString *> *result = [NSMutableArray new];
	NSMutableSet<NSString *> *present = [NSMutableSet new];
	const BOOL keychain = ArcModUsesKeychain();
	BOOL switches = YES;
	for (id given in argv) {
		if (![given isKindOfClass:NSString.class]) continue;
		NSString *argument = result.count ? ArcModTrimmed(given) : given;
		if ([argument isEqualToString:@"--"]) switches = NO;
		if (switches && result.count && [argument hasPrefix:@"-"]) {
			NSString *name = ArcModSwitchName(argument);
			if (keychain && [name isEqualToString:@"use-mock-keychain"]) continue;
			[present addObject:name];
			NSRange equals = ArcModEquals(argument);
			NSString *value = equals.location == NSNotFound ? @"" : [argument substringFromIndex:NSMaxRange(equals)];
			if ([name isEqualToString:@"host-resolver-rules"] && rules.length && ![[value stringByAppendingString:@","] hasPrefix:[rules stringByAppendingString:@","]]) {
				[result addObject:[NSString stringWithFormat:@"--host-resolver-rules=%@%@%@", rules, value.length ? @", " : @"", value]];
				continue;
			}
			if ([name isEqualToString:@"enable-features"] && ArcModFairPlayOn() && ![value containsString:@"ArcFairPlay"]) {
				[result addObject:[NSString stringWithFormat:@"--enable-features=%@%@ArcFairPlay", value, value.length ? @"," : @""]];
				continue;
			}
		}
		[result addObject:argument];
	}
	if (!result.count) [result addObject:NSProcessInfo.processInfo.arguments.firstObject ?: @"Arc"];
	NSMutableArray<NSString *> *wanted = [@[@"--no-default-browser-check", @"--disable-sync"] mutableCopy];
	// Only for agents' quiet test runs: it also stops extension updates and Safe Browsing's lists.
	if (ArcModAgentSession().length) [wanted addObject:@"--disable-background-networking"];
	if (!keychain) [wanted insertObject:@"--use-mock-keychain" atIndex:0];
	if (ArcModFairPlayOn()) [wanted addObject:@"--enable-features=ArcFairPlay"];
	if (rules.length) [wanted addObject:[@"--host-resolver-rules=" stringByAppendingString:rules]];
	NSUInteger insertAt = 1;
	for (NSString *argument in wanted)
		if (![present containsObject:ArcModSwitchName(argument)]) [result insertObject:argument atIndex:insertAt++];
	return result;
}

// An init method: it consumes self and returns a retained object.
typedef id (*ConfigurationInitIMP)(__attribute__((ns_consumed)) id, SEL, int, NSArray *, NSString *, NSUInteger, BOOL, NSUInteger,
	BOOL, BOOL, NSString *) __attribute__((ns_returns_retained));
static ConfigurationInitIMP gOriginalConfigurationInit;
static id ArcModConfigurationInit(__attribute__((ns_consumed)) id self, SEL command, __unused int argc, NSArray *argv, NSString *profilePath,
		NSUInteger applicationID, BOOL isProduction, NSUInteger restorationPolicy, BOOL loadAllProfiles, BOOL quitRunLoop,
		NSString *suiteName) __attribute__((ns_returns_retained)) {
	NSArray<NSString *> *extended = ArcModWithLaunchSwitches(argv);
	if (![extended isEqualToArray:argv]) ArcModLog(@"launch switches: added %lu", (unsigned long)(extended.count - argv.count));
	return gOriginalConfigurationInit(self, command, (int)extended.count, extended, profilePath, applicationID, isProduction,
		restorationPolicy, loadAllProfiles, quitRunLoop, suiteName);
}

static void ArcModAddLaunchSwitches(void) {
	Class configuration = NSClassFromString(@"ArcBrowserApplicationConfiguration");
	SEL init = NSSelectorFromString(@"init:argv:profilePath:applicationID:isProduction:sessionRestorationPolicy:"
		@"shouldLoadAllProfilesAtStartup:quitRunLoopOnTermination:userDefaultsSuiteName:");
	Method method = configuration ? class_getInstanceMethod(configuration, init) : NULL;
	if (method && strcmp(method_getTypeEncoding(method), "@72@0:8i16@20@28Q36B44Q48B56B60@64") == 0) {
		gOriginalConfigurationInit = (ConfigurationInitIMP)method_setImplementation(method, (IMP)ArcModConfigurationInit);
		return;
	}
	// Fail closed: without these switches Chromium would reach Arc's hosts, the everyday ArcMod could run on the
	// test key, and a test build could ask for the Keychain. If the engine's initializer isn't the expected one,
	// restart this process with them.
	NSArray<NSString *> *arguments = NSProcessInfo.processInfo.arguments;
	NSMutableSet<NSString *> *present = [NSMutableSet new];
	for (NSString *argument in arguments) [present addObject:ArcModSwitchName(argument)];
	NSMutableSet<NSString *> *required = [NSMutableSet setWithArray:@[@"no-default-browser-check", @"disable-sync",
		@"host-resolver-rules"]];
	const BOOL keychain = ArcModUsesKeychain();
	if (!keychain) [required addObject:@"use-mock-keychain"];
	if ([required isSubsetOfSet:present] && !(keychain && [present containsObject:@"use-mock-keychain"])) return;
	NSArray<NSString *> *extended = ArcModWithLaunchSwitches(arguments);
	if (getenv("ARCMOD_RELAUNCHED_WITH_SWITCHES")) {
		fputs("ArcMod: couldn't add its launch switches; refusing to start without them\n", stderr);
		exit(1);
	}
	ArcModLog(@"launch switches: engine initializer not found; restarting with the switches");
	setenv("ARCMOD_RELAUNCHED_WITH_SWITCHES", "1", 1);
	char **argv = calloc(extended.count + 1, sizeof(char *));
	if (!argv) exit(1);
	for (NSUInteger i = 0; i < extended.count; i++) argv[i] = strdup(extended[i].UTF8String);
	execv(NSBundle.mainBundle.executablePath.fileSystemRepresentation, argv);
	exit(1);
}

// One ArcMod per bundle ID: two copies (say an installed one and a --debug build) share one data folder, and
// Finder, the Dock and Spotlight don't stop a second launch. Hand over to the running copy instead.
static void ArcModEnsureSingleInstance(void) {
	pid_t me = getpid();
	for (NSRunningApplication *other in [NSRunningApplication runningApplicationsWithBundleIdentifier:NSBundle.mainBundle.bundleIdentifier]) {
		if (other.processIdentifier == me) continue;
		// A copy that's still quitting (Chromium can take a few seconds) gets time to finish first.
		for (int i = 0; i < 50 && kill(other.processIdentifier, 0) == 0; i++) usleep(100000);
		if (kill(other.processIdentifier, 0) != 0) continue;
		ArcModLog(@"another copy is running (pid %d, %@); switching to it", other.processIdentifier, other.bundleURL.path);
		[other activateWithOptions:NSApplicationActivateAllWindows];
		exit(0);
	}
}

// The everyday ArcMod keeps cookies and passwords under the Keychain's "Arc Safe Storage" key. A data folder from
// before that is under Chromium's test key, and Chromium deletes saved passwords it can't decrypt, so Chromium
// must not open it until tools/keychain-profile.ts has moved it over with ArcMod closed. The tool leaves a
// marker in User Data; a new data folder starts on the Keychain and gets the marker right away. While the tool
// runs (its lock names a live pid) or has a backup, the data folder isn't touched here.
static void ArcModEnsureKeychainProfile(void) {
	if (!ArcModIsEverydayBuild()) return;
	NSFileManager *files = NSFileManager.defaultManager;
	NSString *support = NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject;
	// The unlocalized name: Rename App only changes the localized one, and Arc names the data folder after this.
	NSString *folder = [support stringByAppendingPathComponent:NSBundle.mainBundle.infoDictionary[@"CFBundleName"]];
	NSString *userData = [folder stringByAppendingPathComponent:@"User Data"];
	if ([files fileExistsAtPath:[userData stringByAppendingPathComponent:@".arcmod-keychain"]]) return;
	NSString *lock = [NSString stringWithContentsOfFile:[folder stringByAppendingPathComponent:@"keychain-move.lock"] encoding:NSUTF8StringEncoding error:nil];
	char holder[64] = {0};
	if (lock.intValue > 0 && proc_name(lock.intValue, holder, sizeof holder) > 0 && strcmp(holder, "bun") == 0) exit(0);
	BOOL leftovers = NO;
	for (NSString *suffix in @[@".keychain-backup", @".keychain-backup.partial", @".keychain-aside"])
		leftovers |= [files fileExistsAtPath:[userData stringByAppendingString:suffix]];
	if (!leftovers && ![files fileExistsAtPath:userData] &&
		[files createDirectoryAtPath:userData withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions: @0700} error:nil] &&
		[@"new data folder\n" writeToFile:[userData stringByAppendingPathComponent:@".arcmod-keychain"] atomically:YES
			encoding:NSUTF8StringEncoding error:nil])
		return;
	ArcModLog(@"keychain: %@ is still under Chromium's test key; moving it to the Keychain in Terminal", userData);
	NSString *repository = NSBundle.mainBundle.infoDictionary[@"ArcModRepository"];
	NSString *command = [NSString stringWithFormat:@"bun tools/keychain-profile.ts --relaunch --app %@", ArcModShellQuoted(NSBundle.mainBundle.bundlePath)];
	BOOL tool = [repository isKindOfClass:NSString.class] &&
		[files fileExistsAtPath:[repository stringByAppendingPathComponent:@"tools/keychain-profile.ts"]];
	if (!tool || !ArcModOpenInTerminal(repository, command, @"arcmod-keychain", NULL)) {
		// No app yet: CFUserNotification shows an alert without NSApplication.
		NSString *message = [NSString stringWithFormat:@"ArcMod's saved cookies and passwords still use Chromium's test key and need to move "
			@"to the Keychain before ArcMod opens. In ArcMod's source folder, run:\n\nbun tools/keychain-profile.ts\n\n"
			@"or, to delete them and sign in again:\n\nbun tools/keychain-profile.ts --discard"];
		CFUserNotificationDisplayAlert(0, kCFUserNotificationStopAlertLevel, NULL, NULL, NULL, CFSTR("ArcMod can't open yet"),
			(__bridge CFStringRef)message, NULL, NULL, NULL, NULL);
	}
	exit(0);
}

// AppleScript's "execute javascript". Arc answers the command (with no result) before it pauses it, so the script
// waited for an answer that had already gone. ArcMod keeps that early answer until Arc has paused the command, then
// gives it, with an error instead of a hang. When the engine runs the script (Arc Engine since its errorStatus is nil
// for a live page), Arc answers later with the result. It runs only while "Let apps run JavaScript in tabs" is on.
typedef void (*ExecuteJavascriptIMP)(id, SEL, NSScriptCommand *);
typedef void (*ResumeCommandIMP)(id, SEL, id);
static ExecuteJavascriptIMP gOriginalExecuteJavascript;
static ResumeCommandIMP gOriginalResumeCommand;
// Main thread only: AppleScript commands and their handlers run there.
static NSScriptCommand *gJavaScriptCommand;
// Set on an execute javascript command that's waiting for its answer, then to YES once it has it.
static const void *const ArcModJavaScriptAnsweredKey = &ArcModJavaScriptAnsweredKey;
static BOOL gJavaScriptAnsweredEarly;
static id gJavaScriptEarlyResult;

static void ArcModResumeCommand(NSScriptCommand *self, SEL command, id result) {
	if (self != nil && self == gJavaScriptCommand) {
		gJavaScriptAnsweredEarly = YES;
		gJavaScriptEarlyResult = result;
		return;
	}
	if (self && objc_getAssociatedObject(self, ArcModJavaScriptAnsweredKey))
		objc_setAssociatedObject(self, ArcModJavaScriptAnsweredKey, @YES, OBJC_ASSOCIATION_RETAIN);
	gOriginalResumeCommand(self, command, result);
}

static void ArcModFailJavaScript(NSScriptCommand *script) {
	script.scriptErrorNumber = -10004; // errAEPrivilegeError
	script.scriptErrorString = @"ArcMod couldn't run JavaScript in this tab. It may not be loaded yet: select it, then try again.";
}

static void ArcModExecuteJavascript(id self, SEL command, NSScriptCommand *script) {
	if (!ArcModAppleScriptJavaScriptOn()) {
		script.scriptErrorNumber = -10004; // errAEPrivilegeError
		script.scriptErrorString = @"Running JavaScript from AppleScript is off. Turn on \"Let apps run JavaScript in tabs\" "
			@"in ArcMod's Settings → ArcMod.";
		return;
	}
	// Saved and put back, in case Arc runs another script command inside this one.
	NSScriptCommand *outerCommand = gJavaScriptCommand;
	BOOL outerAnswered = gJavaScriptAnsweredEarly;
	id outerResult = gJavaScriptEarlyResult;
	gJavaScriptCommand = script;
	gJavaScriptAnsweredEarly = NO;
	gJavaScriptEarlyResult = nil;
	gOriginalExecuteJavascript(self, command, script);
	const BOOL answered = gJavaScriptAnsweredEarly;
	id result = gJavaScriptEarlyResult;
	gJavaScriptCommand = outerCommand;
	gJavaScriptAnsweredEarly = outerAnswered;
	gJavaScriptEarlyResult = outerResult;
	if (!answered) {
		// Arc has a path that pauses the command and never answers. This ends one that is still waiting after 20 s.
		objc_setAssociatedObject(script, ArcModJavaScriptAnsweredKey, @NO, OBJC_ASSOCIATION_RETAIN);
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
			if ([objc_getAssociatedObject(script, ArcModJavaScriptAnsweredKey) boolValue]) return;
			ArcModFailJavaScript(script);
			[script resumeExecutionWithResult:nil];
		});
		return;
	}
	if (!result) ArcModFailJavaScript(script);
	ArcModLog(@"applescript: answered execute javascript after Arc paused it (%@)", result ? @"result" : @"no result");
	// Sent, not called directly, so anything else watching commands sees the answer too.
	dispatch_async(dispatch_get_main_queue(), ^{ [script resumeExecutionWithResult:result]; });
}

// "set URL of tab to "javascript:…"" runs the script in the page too, so it's held to the same setting. Chrome checks
// its "Allow JavaScript from Apple Events" there as well.
typedef void (*SetURLIMP)(id, SEL, NSString *);
static SetURLIMP gOriginalSetURL;

static void ArcModSetTabURL(id self, SEL command, NSString *url) {
	NSString *trimmed = [url isKindOfClass:NSString.class]
		? [url stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] : nil;
	if (trimmed && [trimmed.lowercaseString hasPrefix:@"javascript:"] && !ArcModAppleScriptJavaScriptOn()) {
		NSScriptCommand *script = NSScriptCommand.currentCommand;
		script.scriptErrorNumber = -10004; // errAEPrivilegeError
		script.scriptErrorString = @"Running JavaScript from AppleScript is off. Turn on \"Let apps run JavaScript in tabs\" "
			@"in ArcMod's Settings → ArcMod.";
		return;
	}
	gOriginalSetURL(self, command, url);
}

// Quit did nothing while a "Save password?" (or address, card or extension) offer was open: Arc shows these as sheets
// of its own class, and AppKit cancels Quit while a sheet whose window "prevents application termination when modal",
// the default, is open. Arc never turns that off, so Quit only beeps, on Arc's own engine too. ArcMod turns it off for
// that class: Quit reaches Arc's usual path ("Warn before quitting", downloads in progress), and an offer left
// unanswered is dropped, like "Not now".
static BOOL ArcModSheetDoesntBlockQuit(__unused id self, __unused SEL command) { return NO; }

static void ArcModInstallSheetQuitFix(void) {
	Class sheet = NSClassFromString(@"_TtC7DialogsP33_D3E23F5C4A9395F588C0F2B6C5FBC04C11SheetWindow");
	SEL prevents = NSSelectorFromString(@"preventsApplicationTerminationWhenModal");
	if (!sheet || ![sheet isSubclassOfClass:NSWindow.class] || ![NSWindow instancesRespondToSelector:prevents]) {
		ArcModLog(@"sheets: Arc's sheet class or AppKit's property not found; Quit still waits for open offers");
		return;
	}
	// Only a method of its own: one inherited from NSWindow is replaced for this class, not for every window.
	if (!class_addMethod(sheet, prevents, (IMP)ArcModSheetDoesntBlockQuit, "B16@0:8"))
		ArcModLog(@"sheets: Arc's sheet class already decides this; left as is");
}

static void ArcModInstallAppleScriptFix(void) {
	Class tab = NSClassFromString(@"Arc.AppleScriptTabWrapper");
	Method execute = tab ? class_getInstanceMethod(tab, NSSelectorFromString(@"executeJavascript:")) : NULL;
	Method resume = class_getInstanceMethod(NSScriptCommand.class, @selector(resumeExecutionWithResult:));
	if (!execute || !resume || strcmp(method_getTypeEncoding(execute), "v24@0:8@16") != 0) {
		ArcModLog(@"applescript: execute javascript not found; left as is");
		return;
	}
	if (gOriginalExecuteJavascript) return;
	gOriginalResumeCommand = (ResumeCommandIMP)method_setImplementation(resume, (IMP)ArcModResumeCommand);
	gOriginalExecuteJavascript = (ExecuteJavascriptIMP)method_setImplementation(execute, (IMP)ArcModExecuteJavascript);
	Method setURL = class_getInstanceMethod(tab, @selector(setURL:));
	if (setURL && strcmp(method_getTypeEncoding(setURL), "v24@0:8@16") == 0)
		gOriginalSetURL = (SetURLIMP)method_setImplementation(setURL, (IMP)ArcModSetTabURL);
	else
		ArcModLog(@"applescript: a tab's set URL not found; javascript: addresses aren't held to the setting");
}

__attribute__((constructor)) static void ArcModInit(void) {
	ArcModEnsureSingleInstance();
	ArcModNoteNewInstall();
	ArcModWatchKey();
	ArcModEnsureKeychainProfile();
	ArcModSettleFairPlay();
	ArcModAddLaunchSwitches();
	ArcModInstallSettingsPane();
	ArcModInstallTidyTabs();
	ArcModInstallSafariStreaming();
	ArcModInstallServicePolicy();
	ArcModInstallAppIconHooks();
	ArcModWatchLaunch();
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	ArcModApplyFlagOverrides(defaults);
	[defaults setBool:NO forKey:@"composableArchitectureTracingInChromiumEnabled"];
	for (NSString *key in @[@"cloudKitSyncEnabled", @"firebaseSyncEnabled", @"shouldShareUsageData", @"arcMaxAutoOptInEnabled",
		@"instantLinksEnabled", @"askOnPageEnabled", @"hoverCardsEnabled",
		@"renameDownloadsEnabled", @"gptSiteSearchEnabled", @"calendarPreviewEnabled", @"gmailPreviewEnabled",
		@"outlookCalendarPreviewEnabled", @"outlookEmailPreviewEnabled", @"notionCalendarPreviewEnabled"])
		[defaults setBool:NO forKey:key];
	[defaults setBool:YES forKey:@"hasTurnedOffGithubLiveFolder"];
	// Arc reopens your windows only when its "restore windows from previous session" setting is on. On first
	// launch Arc copies that from macOS's "Close windows when quitting an application", which is on by default,
	// so it starts off. Turn it on once (Arc's Settings can turn it off), with the per-app AppKit preference Arc
	// sets alongside it. Agent builds keep Arc's default; their tests expect fresh windows.
	if (!ArcModAgentSession().length && ![defaults boolForKey:@"ArcModRestoreWindowsDefaulted"]) {
		[defaults setBool:YES forKey:@"arc_quitAlwaysKeepsWindows"];
		[defaults setBool:YES forKey:@"NSQuitAlwaysKeepsWindows"];
		[defaults setBool:YES forKey:@"ArcModRestoreWindowsDefaulted"];
	}
	[defaults setBool:YES forKey:@"shouldSkipUnboxingVideo"];
	// Little Arc can become key/main but is absent from Arc's AppleScript window
	// inventory. Route external links through ordinary windows for agent sessions.
	// Otherwise on by default, once: Arc's Settings can turn it off.
	if (ArcModAgentSession().length) [defaults setBool:NO forKey:@"openExternalLinksInLittleBrowserEnabled"];
	else if (![defaults boolForKey:@"ArcModLittleArcLinksDefaulted"]) {
		[defaults setBool:YES forKey:@"openExternalLinksInLittleBrowserEnabled"];
		[defaults setBool:YES forKey:@"ArcModLittleArcLinksDefaulted"];
	}
	[defaults setDouble:0 forKey:@"datadogTracesSamplingRate"];
	ArcModLog(@"loaded into %@ (main image slide 0x%lx)", NSBundle.mainBundle.executablePath, (unsigned long)ArcModAppSlide());
	[[NSNotificationCenter defaultCenter] addObserverForName:NSApplicationDidFinishLaunchingNotification object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
		ArcModLog(@"didFinishLaunching, NSApp class = %@", NSStringFromClass([NSApp class]));
		ArcModInstallHooks();
		ArcModInstallReopenHook();
		ArcModInstallPlayerWindowFix();
		// Before the AppleScript switch, which holds other apps to a setting and mustn't decide about ArcMod.
		NSString *noActions = ArcModInstallBrowserActions(ArcModOpenSettingsPane, ArcModSettingsPaneShown);
		if (noActions) ArcModLog(@"actions: left out, %@", noActions);
		ArcModInstallAppleScriptFix();
		ArcModInstallSheetQuitFix();
		ArcModRefreshAppIcon(NO);
		ArcModApplyAppName();
		ArcModUpdateCommand(NO, NO);
		// At most one release check a day: 15 s after launch, then whenever the hourly timer finds the last one stale.
		void (^checkIfDue)(void) = ^{
			NSDate *checked = [NSUserDefaults.standardUserDefaults objectForKey:ArcModLastUpdateCheckKey];
			if (ArcModAutomaticUpdateChecks() && (![checked isKindOfClass:NSDate.class] || -checked.timeIntervalSinceNow > 20 * 60 * 60))
				ArcModCheckForUpdates(NO);
		};
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC), dispatch_get_main_queue(), checkIfDue);
		[NSTimer scheduledTimerWithTimeInterval:60 * 60 repeats:YES block:^(__unused NSTimer *timer) { checkIfDue(); }];
		gLaunchedAt = CFAbsoluteTimeGetCurrent();
		gLaunch.launched = YES;
		gLaunch.plain = [note.userInfo[NSApplicationLaunchIsDefaultLaunchKey] boolValue];
		ArcModLaunchChanged();
		// Every other launch: a link or a restored window opens its own window, and may still be loading. With "restore
		// windows" on, give Arc more time first, so a slow launch doesn't get an extra window.
		int64_t fallback = [NSUserDefaults.standardUserDefaults boolForKey:@"arc_quitAlwaysKeepsWindows"] ? 3 : 1;
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, fallback * (int64_t)NSEC_PER_SEC), dispatch_get_main_queue(), ^{
			if (!gLaunchWindowOpened) ArcModLog(@"launch: still waiting (%@, %@, %@)", gLaunch.plain ? @"a plain launch" : @"not a plain launch",
				gLaunch.restored ? @"done restoring" : @"not done restoring", gLaunch.connected ? @"engine ready" : @"engine not ready");
			ArcModEnsureLocalWindow(NO);
			gLaunchWindowChecked = YES;
		});
		// Arc rebuilds its main menu after launch; install once it has settled, and again later as a fallback.
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ ArcModInstallMenu(); ArcModInstallWindowBadges(); });
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ ArcModInstallMenu(); ArcModInstallWindowBadges(); });
		// After the window is up and the menu has its Import item.
		[[NSNotificationCenter defaultCenter] addObserverForName:NSApplicationWillTerminateNotification object:nil queue:nil usingBlock:^(__unused NSNotification *quit) { gQuitting = YES; }];
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ ArcModOfferImport(60); });
		[[NSNotificationCenter defaultCenter] addObserverForName:NSWindowDidBecomeKeyNotification object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *event) {
			ArcModInstallWindowBadge(event.object);
		}];
	}];
}
