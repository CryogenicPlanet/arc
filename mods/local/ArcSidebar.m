#import "ArcSidebar.h"
#import <objc/message.h>
#include <dlfcn.h>
#include <mach-o/dyld.h>

NSWindow *ArcModWindowOf(id<ArcModArcWindow> window) {
	Ivar shown = class_getInstanceVariable(object_getClass(window), "browserWindow");
	return shown ? object_getIvar(window, shown) : nil;
}

#pragma mark - From a sidebar item to its page

// Only Arc knows which page an item has. Its AppleScript command `execute javascript` finds it and hands the page the script, all in the same
// call (measured, notes/agent-actions.md). So: give that command a script nobody else could send, and catch it at the page before it runs.
typedef void (*ExecuteIMP)(id, SEL, id);
typedef void (*RunIMP)(id, SEL, NSString *, NSString *, id);
static ExecuteIMP gExecute;
static RunIMP gRun;
static NSString *gLookedFor;
static id gFound;

@interface ArcModLookup : NSScriptCommand
@property (nonatomic, strong) id receiver;
@end
@implementation ArcModLookup
- (id)evaluatedReceivers { return self.receiver; }
- (NSDictionary *)evaluatedArguments { return @{@"javascript": gLookedFor}; }
- (void)suspendExecution {}
- (void)resumeExecutionWithResult:(__unused id)result {}
@end

static void RunScript(id page, SEL command, NSString *script, NSString *reason, id completion) {
	if (!gLookedFor || ![script containsString:gLookedFor]) return gRun(page, command, script, reason, completion);
	gFound = page;
	if (completion) ((void (^)(NSString *, BOOL))completion)(@"null", YES);
}

BOOL ArcModFindPages(void) {
	if (gExecute) return YES;
	Method execute = class_getInstanceMethod(NSClassFromString(@"Arc.AppleScriptTabWrapper"), NSSelectorFromString(@"executeJavascript:"));
	Method run = class_getInstanceMethod(NSClassFromString(@"ArcWebContents"), NSSelectorFromString(@"executeJavascript:reason:completion:"));
	if (!execute || !run || strcmp(method_getTypeEncoding(execute), "v24@0:8@16") != 0 || strcmp(method_getTypeEncoding(run), "v40@0:8@16@24@?32") != 0) return NO;
	gExecute = (ExecuteIMP)method_getImplementation(execute);
	gRun = (RunIMP)method_setImplementation(run, (IMP)RunScript);
	return YES;
}

id ArcModPageOf(id<ArcModArcTab> tab) {
	if (!gExecute || !tab || gLookedFor) return nil;
	// Would do nothing if it ever did reach a page.
	gLookedFor = [NSString stringWithFormat:@"/*arcmod %@*/0", NSUUID.UUID.UUIDString];
	ArcModLookup *command = [ArcModLookup new];
	command.receiver = tab;
	gFound = nil;
	@try {
		gExecute(tab, NSSelectorFromString(@"executeJavascript:"), command);
	} @finally {
		gLookedFor = nil;
	}
	id found = gFound;
	gFound = nil;
	return found;
}

BOOL ArcModPageIsShown(id page, NSWindow *window) {
	SEL native = NSSelectorFromString(@"nativeView");
	NSView *view = [page respondsToSelector:native] ? ((id (*)(id, SEL))objc_msgSend)(page, native) : nil;
	return window && view.window == window && !view.hiddenOrHasHiddenAncestor;
}

ArcModShown ArcModPagePlays(id page) {
	if (!page) return ArcModShownNo;
	SEL ask = NSSelectorFromString(@"mediaSession"), list = NSSelectorFromString(@"getMediaContentTypes:"), where = NSSelectorFromString(@"position"), rate = NSSelectorFromString(@"playbackRate");
	id session = [page respondsToSelector:ask] ? ((id (*)(id, SEL))objc_msgSend)(page, ask) : nil;
	Method types = class_getInstanceMethod([session class], list);
	if (!types || strcmp(method_getTypeEncoding(types), "@24@0:8^@16") != 0) return ArcModShownUnknown;
	// Every player that can make sound, also a paused one. Nil, with an error, for a page that never had any.
	if (![((NSIndexSet *(*)(id, SEL, NSError **))objc_msgSend)(session, list, NULL) count]) return ArcModShownNo;
	SEL playing = NSSelectorFromString(@"arcmodMediaIsPlaying");
	Method says = class_getInstanceMethod([page class], playing);
	NSNumber *plays = says && strcmp(method_getTypeEncoding(says), "@16@0:8") == 0 ? ((id (*)(id, SEL))objc_msgSend)(page, playing) : nil;
	if (plays) return plays.boolValue ? ArcModShownYes : ArcModShownNo;
	// An older engine only has a position, whose rate is also 0 while a player waits for data. It has none for a live stream or several players.
	// Without one, take it as playing.
	id position = [session respondsToSelector:where] ? ((id (*)(id, SEL))objc_msgSend)(session, where) : nil;
	return [position respondsToSelector:rate] && ((double (*)(id, SEL))objc_msgSend)(position, rate) == 0 ? ArcModShownNo : ArcModShownYes;
}

#pragma mark - What Arc's model says

typedef struct { uint64_t low, high; } SwiftText;
typedef __attribute__((swiftcall)) void *(*ToObjC)(uint64_t, uint64_t);

static const void *Relative(const void *at) {
	int32_t distance = *(const int32_t *)at;
	return distance ? (const uint8_t *)at + distance : NULL;
}
// Where a Swift struct keeps a field, from the type's own description, or -1.
static ptrdiff_t FieldOffset(const char *type, const char *field) {
	const uintptr_t *(*named)(const char *, size_t, const void *, const void *) = (const uintptr_t *(*)(const char *, size_t, const void *, const void *))dlsym(RTLD_DEFAULT, "swift_getTypeByMangledNameInContext");
	const uintptr_t *metadata = named ? named(type, strlen(type), NULL, NULL) : NULL;
	if (!metadata || metadata[0] != 0x200) return -1; // a struct
	const uint32_t *description = (const uint32_t *)metadata[1];
	const uint8_t *fields = Relative(description + 4);
	const int32_t *offsets = (const int32_t *)(metadata + description[6]);
	for (uint32_t i = 0; fields && i < description[5]; i++) {
		const char *name = Relative(fields + 16 + 12 * i + 8);
		if (name && !strcmp(name, field)) return offsets[i];
	}
	return -1;
}
// The text such a field of an object's struct starts with. Empty if the field has none, nil if this Arc keeps it some other way.
static NSString *FieldText(id object, const char *variable, const char *type, const char *field) {
	Ivar kept = object ? class_getInstanceVariable(object_getClass(object), variable) : NULL;
	ptrdiff_t offset = kept ? FieldOffset(type, field) : -1;
	ToObjC bridge = (ToObjC)dlsym(RTLD_DEFAULT, "$sSS10FoundationE19_bridgeToObjectiveCSo8NSStringCyF");
	if (offset < 0 || !bridge) return nil;
	const SwiftText *text = (const SwiftText *)((const uint8_t *)(__bridge const void *)object + ivar_getOffset(kept) + offset);
	return text->high ? (__bridge_transfer NSString *)bridge(text->low, text->high) : @"";
}

NSString *ArcModProfileOf(id<ArcModArcSpace> space) { return FieldText(space, "space", "10BaseModels10SpaceModelV", "profile"); }
NSString *ArcModParentOf(id<ArcModArcTab> tab) { return FieldText(tab, "tab", "10BaseModels11SidebarItemV", "parentID"); }

#pragma mark - The sidebar's views

static NSView *ViewNamed(NSView *view, NSString *name) {
	if ([NSStringFromClass(view.class) isEqualToString:name]) return view;
	for (NSView *child in view.subviews) {
		NSView *found = ViewNamed(child, name);
		if (found) return found;
	}
	return nil;
}

// A hidden sidebar waits beside the window, in a floating panel that comes in with the pointer.
ArcModShown ArcModSidebarShown(NSWindow *window) {
	NSView *sidebar = ViewNamed(window.contentView, @"Arc.SidebarView");
	if (!sidebar) return ArcModShownUnknown;
	return [NSStringFromClass(sidebar.superview.class) isEqualToString:@"Arc.FloatingSidebarBackgroundView"] ? ArcModShownNo : ArcModShownYes;
}

// A window always has the bar's view, hidden while the bar is closed (measured).
ArcModShown ArcModCommandBarShown(NSWindow *window) {
	NSView *bar = ViewNamed(window.contentView, @"CommandBar.CommandBarView");
	if (!bar) return ArcModShownUnknown;
	return bar.hiddenOrHasHiddenAncestor ? ArcModShownNo : ArcModShownYes;
}

NSString *ArcModCommandBarText(NSWindow *window) {
	NSView *bar = ViewNamed(window.contentView, @"CommandBar.CommandBarView");
	NSTextField *field = (NSTextField *)ViewNamed(bar, @"CommandBar.CommandBarTextField");
	if (![field isKindOfClass:NSTextField.class]) return nil;
	// The search of one site, chosen with Tab, shows as a pill beside the text.
	NSView *site = ViewNamed(bar, @"CommandBar.CommandBarInputScopedSearchPillView");
	if (site && !site.hiddenOrHasHiddenAncestor) return @"a site";
	// The editor first: asking the field for its text would end the composing.
	NSText *editor = field.currentEditor;
	return editor ? editor.string : field.stringValue;
}

static void Tables(NSView *view, NSMutableArray<NSTableView *> *found) {
	if ([NSStringFromClass(view.class) isEqualToString:@"Arc.TablistOutlineView"]) [found addObject:(NSTableView *)view];
	for (NSView *child in view.subviews) Tables(child, found);
}
NSUInteger ArcModSelectedItems(NSWindow *window) {
	NSMutableArray<NSTableView *> *tables = [NSMutableArray new];
	Tables(ViewNamed(window.contentView, @"Arc.SidebarView"), tables);
	if (!tables.count) return NSNotFound;
	// One table for each Space.
	NSUInteger most = 0;
	for (NSTableView *table in tables) most = MAX(most, table.selectedRowIndexes.count);
	return most;
}

#pragma mark - Arc's own menu for an item

// SidebarView keeps what makes its menus in `menuProvider`, a Swift protocol value: an object and its table of functions, of which the
// second is `menu(for: String)`. Arc 1.168.0's addresses; with any other there is no menu.
enum : uintptr_t { kMenuTable = 0x104172180, kMenuFunction = 0x1001835bc };
typedef __attribute__((swiftcall)) void *(*MenuFunction)(uint64_t, uint64_t, void *type, void *table, __attribute__((swift_context)) void *provider);
typedef __attribute__((swiftcall)) SwiftText (*ToSwift)(void *text, __attribute__((swift_context)) void *type);

static uintptr_t InArc(uintptr_t address) {
	for (uint32_t i = 0; i < _dyld_image_count(); i++)
		if (_dyld_get_image_header(i)->filetype == MH_EXECUTE) return address + (uintptr_t)_dyld_get_image_vmaddr_slide(i);
	return 0;
}

NSMenu *ArcModMenuFor(NSWindow *window, NSString *item) {
	NSView *sidebar = ViewNamed(window.contentView, @"Arc.SidebarView");
	Ivar ivar = sidebar ? class_getInstanceVariable(sidebar.class, "menuProvider") : NULL;
	ToSwift toSwift = (ToSwift)dlsym(RTLD_DEFAULT, "$sSS10FoundationE36_unconditionallyBridgeFromObjectiveCySSSo8NSStringCSgFZ");
	void (*release)(uint64_t) = (void (*)(uint64_t))dlsym(RTLD_DEFAULT, "swift_bridgeObjectRelease");
	if (!ivar || !toSwift || !release || !item.length) return nil;
	void **provider = (void **)((uint8_t *)(__bridge void *)sidebar + ivar_getOffset(ivar));
	uintptr_t *table = (uintptr_t *)provider[1];
	if (!provider[0] || (uintptr_t)table != InArc(kMenuTable) || table[1] != InArc(kMenuFunction)) return nil;
	SwiftText text = toSwift((__bridge void *)item, NULL);
	NSMenu *menu = (__bridge_transfer NSMenu *)((MenuFunction)table[1])(text.low, text.high, NULL, table, provider[0]);
	release(text.high);
	return menu;
}
