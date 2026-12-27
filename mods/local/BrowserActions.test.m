// Calls the actions the way the engine does, with stand-ins for the engine's five methods and for Arc's scripting objects.
// Built and run by tools/test-browser-actions.ts.
#define kPatience ((NSTimeInterval)0.4)
#import "BrowserActions.m"

static void Check(BOOL ok, NSString *what) {
	printf("%s %s\n", ok ? "ok  " : "FAIL", what.UTF8String);
	if (!ok) exit(1);
}
static NSString *gRaises; // where Arc raises an exception
static BOOL gThrowsText, gRaisesOnce;
static void Raise(NSString *where) {
	if (![gRaises isEqualToString:where]) return;
	if (gRaisesOnce) gRaises = nil;
	if (gThrowsText) @throw @"no NSException";
	[NSException raise:NSInternalInconsistencyException format:@"the test's"];
}
static void Run(NSTimeInterval seconds) { [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]]; }

#pragma mark - Stand-in for the engine

static void (^gHandler)(NSString *, NSDictionary *, ArcModReply, ArcModWanted), (^gWanted)(BOOL);
static NSMutableArray<NSDictionary *> *gSent;
static NSMutableDictionary<NSString *, id> *gPages;
@interface ArcWebContents : NSObject
@property (nonatomic, copy) NSString *arcmodTargetID, *url;
@end
@implementation ArcWebContents
+ (void)arcmodSetCallHandler:(void (^)(NSString *, NSDictionary *, ArcModReply, ArcModWanted))handler { gHandler = handler; }
+ (void)arcmodSetEventsWantedHandler:(void (^)(BOOL))handler { gWanted = handler; }
+ (void)arcmodSendEvent:(NSString *)name data:(NSDictionary *)data {
	NSCAssert([NSJSONSerialization isValidJSONObject:data], @"events are JSON");
	BOOL listed = NO;
	for (size_t i = 0; i < kEventCount; i++) listed = listed || [kEvents[i].name isEqualToString:name];
	Check(listed, [NSString stringWithFormat:@"%@ is in the list of events", name]);
	[gSent addObject:@{@"name": name, @"data": data}];
}
+ (id)arcmodPageWithTargetID:(NSString *)targetID { return gPages[targetID]; }
@end

#pragma mark - Stand-in for Arc

@class FakeWindow;
@interface FakeTab : NSObject
@property (nonatomic, copy) NSString *id, *title, *URL, *location;
@property (nonatomic, weak) FakeWindow *window;
@property (nonatomic, strong) ArcWebContents *page;
@property (nonatomic) BOOL stubborn, pageless;
@property (nonatomic, copy) NSString *split; // the split view it's a pane of
- (void)load;
@end
@interface FakeSpace : NSObject
@property (nonatomic, copy) NSString *id, *title;
@property (nonatomic, weak) FakeWindow *window;
@property (nonatomic, strong) NSMutableArray<FakeTab *> *appleScriptTabs;
@property (nonatomic, copy) NSString *profile;
@property (nonatomic) BOOL stubborn, unreadable;
@end
@interface FakeWindow : NSObject
@property (nonatomic, copy) NSString *id;
@property (nonatomic) BOOL isIncognito, sidebar;
@property (nonatomic) int toggles;
@property (nonatomic, strong) NSMutableArray<NSString *> *selections;
@property (nonatomic, strong) NSWindow *shown;
@property (nonatomic, strong) FakeTab *activeTab;
@property (nonatomic, strong) FakeSpace *activeSpace;
@property (nonatomic, strong) NSMutableArray<FakeSpace *> *appleScriptSpaces;
@property (nonatomic, strong) NSMutableArray<FakeTab *> *appleScriptTabs;
@end
static NSString *gLater; // what goes wrong once Arc has separated a pane
static BOOL gWrongPane; // Arc separates another one than it says
@implementation FakeTab
- (void)select:(NSScriptCommand *)command {
	Check([[command.evaluatedReceivers id] isEqual:self.id], @"a tab is asked for with itself as the receiver");
	if (self.stubborn) return;
	self.window.activeTab = self;
	Raise(@"selecting");
	[self.window.selections addObject:self.id];
	// The window goes to the tab's Space. A favorite is in none.
	for (FakeSpace *space in self.window.appleScriptSpaces) if ([space.appleScriptTabs containsObject:self]) self.window.activeSpace = space;
	// Arc makes the page in a later turn.
	dispatch_async(dispatch_get_main_queue(), ^{ [self load]; });
}
- (void)load {
	if (self.page || self.pageless) return;
	self.page = [ArcWebContents new];
	self.page.arcmodTargetID = [@"T-" stringByAppendingString:self.id];
	self.page.url = self.URL;
	gPages[self.page.arcmodTargetID] = self.page;
}
// Arc takes out pinned tabs and favorites too.
- (void)close:(NSScriptCommand *)command {
	Check([[command.evaluatedReceivers id] isEqual:self.id], @"a tab is closed with itself as the receiver");
	if (self.stubborn) return;
	[self.window.appleScriptTabs removeObject:self];
	for (FakeSpace *space in self.window.appleScriptSpaces) [space.appleScriptTabs removeObject:self];
}
@end
@implementation FakeSpace
- (void)focus:(NSScriptCommand *)command {
	Check([[command.evaluatedReceivers id] isEqual:self.id], @"a Space is asked for with itself as the receiver");
	if (!self.stubborn) self.window.activeSpace = self;
}
@end
@implementation FakeWindow
@end

@interface FakeController : NSWindowController
@property (nonatomic, weak) FakeWindow *fake;
@end
@implementation FakeController
- (void)toggleArcSidebar:(__unused id)sender { self.fake.sidebar = !self.fake.sidebar; self.fake.toggles++; }
- (void)toggleSelectedItemsPinned:(__unused id)sender {
	Raise(@"pinning");
	FakeTab *tab = self.fake.activeTab;
	if (!tab.stubborn) tab.location = [tab.location isEqualToString:@"pinned"] ? @"unpinned" : @"pinned";
}
@end

static BOOL gSidebarKnown = YES;
NSWindow *ArcModWindowOf(id<ArcModArcWindow> window) { return ((FakeWindow *)window).shown; }
static NSUInteger gLookups, gThisTurn, gMost;
static NSTimeInterval gLookupTakes;
id ArcModPageOf(id<ArcModArcTab> tab) {
	Raise(@"finding a page");
	gLookups++;
	if (!gThisTurn++) dispatch_async(dispatch_get_main_queue(), ^{ gThisTurn = 0; });
	gMost = MAX(gMost, gThisTurn);
	if (gLookupTakes) [NSThread sleepForTimeInterval:gLookupTakes];
	return ((FakeTab *)tab).page;
}
static id gPlaying;
static BOOL gPlaysKnown = YES;
ArcModShown ArcModPagePlays(id page) { return !gPlaysKnown ? ArcModShownUnknown : page && page == gPlaying ? ArcModShownYes : ArcModShownNo; }
static BOOL gFindsPages;
BOOL ArcModFindPages(void) { return gFindsPages; }
NSString *ArcModProfileOf(id<ArcModArcSpace> space) { return ((FakeSpace *)space).unreadable ? nil : Text(((FakeSpace *)space).profile); }
static BOOL gHoldersKnown = YES;
NSString *ArcModParentOf(id<ArcModArcTab> tab) { return !gHoldersKnown ? nil : ((FakeTab *)tab).split ?: @"list"; }
static ArcModShown gBar = ArcModShownNo;
static NSWindow *gBarOnlyIn; // or in every window
static NSString *gTyped;
NSString *ArcModCommandBarText(__unused NSWindow *window) { return gTyped; }
ArcModShown ArcModCommandBarShown(NSWindow *window) { return gBarOnlyIn && window != gBarOnlyIn ? ArcModShownNo : gBar; }
static NSMutableArray<FakeWindow *> *gWindows;
ArcModShown ArcModSidebarShown(NSWindow *window) {
	Raise(@"looking for changes");
	for (FakeWindow *one in gWindows) if (gSidebarKnown && one.shown == window) return one.sidebar ? ArcModShownYes : ArcModShownNo;
	return ArcModShownUnknown;
}

static BOOL Pane(FakeWindow *window, id page) {
	for (FakeTab *tab in window.appleScriptTabs) if (tab.page == page && tab.split && [tab.split isEqualToString:window.activeTab.split]) return YES;
	return NO;
}
BOOL ArcModPageIsShown(id page, NSWindow *window) {
	for (FakeWindow *one in gWindows) if (page && one.shown == window) return one.activeTab.page == page || Pane(one, page);
	return NO;
}
static NSUInteger gSelected = 1;
NSUInteger ArcModSelectedItems(__unused NSWindow *window) { return gSelected; }

static BOOL gSplits = YES;
@interface FakeMenuTarget : NSObject
@property (nonatomic, strong) FakeTab *tab;
@end
@implementation FakeMenuTarget
- (void)move:(NSMenuItem *)item {
	FakeSpace *to = item.representedObject;
	for (FakeSpace *space in self.tab.window.appleScriptSpaces) [space.appleScriptTabs removeObject:self.tab];
	[to.appleScriptTabs addObject:self.tab];
}
- (void)split:(__unused NSMenuItem *)item {
	Raise(@"splitting");
	[self.tab load];
	FakeTab *with = self.tab.window.activeTab;
	if (gSplits) self.tab.split = with.split = with.split ?: @"split";
	if ([gRaises isEqualToString:@"finding a page after the split"]) gRaises = @"finding a page";
}
@end
@interface FakeSeparateTarget : NSObject
@end
@implementation FakeSeparateTarget
- (void)separate:(NSMenuItem *)item {
	FakeTab *tab = item.representedObject;
	NSString *split = tab.split;
	NSMutableArray<FakeTab *> *panes = [NSMutableArray new];
	for (FakeTab *one in tab.window.appleScriptTabs) if ([one.split isEqualToString:split]) [panes addObject:one];
	if (gWrongPane) for (FakeTab *one in panes) if (one != item.representedObject) tab = one;
	tab.split = nil;
	if (panes.count == 2) for (FakeTab *one in panes) one.split = nil;
	if ([gLater isEqualToString:@"no holder"]) gHoldersKnown = NO;
}
@end
static BOOL gMenus = YES, gOffers = YES;
// How Arc's menus differ from what ArcMod knows of the sidebar: another title or one item more, in a split view's menu or in "Move to".
static NSString *gOdd;
static BOOL Odd(NSString *how) { return [gOdd isEqualToString:how]; }
NSMenu *ArcModMenuFor(NSWindow *window, NSString *item) {
	NSMenu *menu = [NSMenu new];
	if (!gMenus) return nil;
	// The item that holds tabs: a split view or a list.
	if ([item isEqualToString:@"list"]) [menu addItemWithTitle:@"Archive Item" action:nil keyEquivalent:@""];
	for (FakeWindow *one in gWindows) for (FakeTab *tab in one.shown == window ? [one.appleScriptSpaces valueForKeyPath:@"@unionOfArrays.appleScriptTabs"] : @[]) {
		if (![tab.split isEqualToString:item]) continue;
		static FakeSeparateTarget *target;
		target = target ?: [FakeSeparateTarget new];
		if (!menu.numberOfItems) [menu addItemWithTitle:@"Separate All Tabs" action:nil keyEquivalent:@""];
		NSMenu *own = [NSMenu new];
		NSMenuItem *separate = [own addItemWithTitle:@"Separate from Split View" action:@selector(separate:) keyEquivalent:@""];
		separate.target = target;
		separate.representedObject = tab;
		NSString *title = tab.title.length > 40 ? [[tab.title substringToIndex:30] stringByAppendingString:@"…"] : tab.title;
		[menu addItemWithTitle:Odd(@"pane's title") ? @"Something else" : title action:nil keyEquivalent:@""].submenu = own;
	}
	if (Odd(@"one more pane") && [menu itemWithTitle:@"Separate All Tabs"]) {
		NSMenu *own = [NSMenu new];
		[own addItemWithTitle:@"Separate from Split View" action:nil keyEquivalent:@""];
		[menu addItemWithTitle:@"One more" action:nil keyEquivalent:@""].submenu = own;
	}
	for (FakeWindow *one in gWindows) for (FakeTab *tab in one.appleScriptTabs) {
		if (one.shown != window || ![tab.id isEqualToString:item]) continue;
		FakeMenuTarget *target = [FakeMenuTarget new];
		target.tab = tab;
		objc_setAssociatedObject(menu, "target", target, OBJC_ASSOCIATION_RETAIN);
		if (gOffers) [menu addItemWithTitle:@"Open in Split View" action:@selector(split:) keyEquivalent:@""].target = target;
		NSMenu *spaces = [NSMenu new];
		int place = 0;
		for (FakeSpace *space in one.appleScriptSpaces) {
			NSMenuItem *to = [spaces addItemWithTitle:space.title.length ? space.title : [NSString stringWithFormat:@"Space %d", place + 1] action:@selector(move:) keyEquivalent:@""];
			to.target = target;
			to.representedObject = space;
			if (Odd(@"Space's title")) to.title = @"Something else";
			if (Odd(@"disabled")) to.enabled = spaces.autoenablesItems = NO;
			place++;
		}
		if (Odd(@"one more Space")) [spaces addItemWithTitle:@"One more" action:nil keyEquivalent:@""];
		[spaces addItem:NSMenuItem.separatorItem];
		[spaces addItemWithTitle:@"New Space…" action:nil keyEquivalent:@""];
		[menu addItemWithTitle:@"Move to" action:nil keyEquivalent:@""].submenu = spaces;
	}
	return menu;
}

static FakeTab *AddTab(FakeWindow *window, FakeSpace *space, NSString *name, NSString *location, BOOL loaded) {
	FakeTab *tab = [FakeTab new];
	tab.id = name;
	tab.title = [name stringByAppendingString:@" title"];
	tab.URL = [NSString stringWithFormat:@"https://example.com/%@", name];
	tab.location = location;
	tab.window = window;
	if (loaded) [tab load];
	[window.appleScriptTabs addObject:tab];
	[space.appleScriptTabs addObject:tab];
	return tab;
}
static FakeSpace *AddSpace(FakeWindow *window, NSString *name, NSString *title) {
	FakeSpace *space = [FakeSpace new];
	space.id = name;
	space.title = title;
	space.window = window;
	space.appleScriptTabs = [NSMutableArray new];
	[window.appleScriptSpaces addObject:space];
	return space;
}
static FakeWindow *AddWindow(NSString *name) {
	FakeWindow *window = [FakeWindow new];
	window.id = name;
	window.sidebar = YES;
	window.selections = [NSMutableArray new];
	window.appleScriptSpaces = [NSMutableArray new];
	window.appleScriptTabs = [NSMutableArray new];
	window.shown = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 10, 10) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:YES];
	window.shown.releasedWhenClosed = NO;
	FakeController *controller = [[FakeController alloc] initWithWindow:window.shown];
	controller.fake = window;
	objc_setAssociatedObject(window, "controller", controller, OBJC_ASSOCIATION_RETAIN);
	[gWindows addObject:window];
	return window;
}

// What Arc hands out: a new object every time, and those for tabs and Spaces don't keep their window's.
@interface Handed : NSProxy
@property (nonatomic, strong) id real;
@property (nonatomic, weak) Handed *owner;
@property (nonatomic) BOOL owned;
@end
static Handed *Hand(id real, Handed *owner) {
	if (!real) return nil;
	Handed *one = [Handed alloc];
	one.real = real;
	one.owner = owner;
	one.owned = owner != nil;
	return one;
}
@implementation Handed
- (NSMethodSignature *)methodSignatureForSelector:(SEL)selector { return [self.real methodSignatureForSelector:selector]; }
- (void)forwardInvocation:(NSInvocation *)invocation {
	if (self.owned && !self.owner) Check(NO, @"a tab or Space is used after its window's object is gone");
	[invocation invokeWithTarget:self.real];
	SEL selector = invocation.selector;
	const BOOL one = selector == @selector(activeTab) || selector == @selector(activeSpace);
	if (!one && selector != @selector(appleScriptTabs) && selector != @selector(appleScriptSpaces)) return;
	__unsafe_unretained id value;
	[invocation getReturnValue:&value];
	Handed *owner = self.owner ?: self;
	id given = one ? Hand(value, owner) : nil;
	if (!one) {
		given = [NSMutableArray new];
		for (id each in (NSArray *)value) [given addObject:Hand(each, owner)];
	}
	// Nothing else holds it when this returns.
	if (given) CFAutorelease(CFBridgingRetain(given));
	__unsafe_unretained id back = given;
	[invocation setReturnValue:&back];
}
@end

// None of the windows is on the screen, so their order is gWindows'.
@interface FakeApp : NSApplication
@end
@implementation FakeApp
- (NSArray<NSWindow *> *)orderedWindows { return [gWindows valueForKey:@"shown"]; }
@end

static int gOpens = 1;
@interface FakeDelegate : NSObject <NSApplicationDelegate>
@end
@implementation FakeDelegate
- (NSArray *)appleScriptWindows {
	NSMutableArray *all = [NSMutableArray new];
	for (FakeWindow *window in gWindows) [all addObject:Hand(window, nil)];
	return all;
}
- (void)newWindow:(__unused id)sender {
	for (int i = 0; i < gOpens; i++) dispatch_async(dispatch_get_main_queue(), ^{ AddWindow([NSString stringWithFormat:@"W-new%d", i]); });
}
@end

#pragma mark - The checks

typedef struct { NSDictionary *result; NSString *error; } Answer;
static Answer Ask(NSString *name, NSDictionary *arguments) {
	__block int answers = 0;
	__block NSDictionary *result;
	__block NSString *error;
	@autoreleasepool { // or every object of Arc's would live until the end
		@try {
			gHandler(name, arguments, ^(NSDictionary *gave, NSString *why) { answers++; result = gave; error = why; }, ^BOOL { return !answers; });
		} @catch (__unused NSException *exception) { // so does the engine
			answers++;
			error = @"ArcMod failed";
		}
	}
	for (int i = 0; i < 100 && !answers; i++) Run(0.02);
	Run(0.06);
	NSCAssert(answers == 1, @"%@ answered %d times", name, answers);
	NSCAssert((result != nil) != (error != nil), @"%@ gave a result or an error", name);
	NSCAssert(!result || [NSJSONSerialization isValidJSONObject:result], @"%@ gave JSON", name);
	return (Answer){result, error};
}
static NSArray<NSString *> *Sent(void) {
	NSArray *names = [gSent valueForKey:@"name"];
	return names;
}
static int gSettingsOpened;
static BOOL gSettingsUp;
static void OpenedSettings(void) { gSettingsOpened++; }
static BOOL SettingsUp(void) { return gSettingsOpened && gSettingsUp; }

int main(void) {
	@autoreleasepool {
		[FakeApp sharedApplication];
		FakeDelegate *delegate = [FakeDelegate new];
		NSApp.delegate = delegate;
		gWindows = [NSMutableArray new];
		gSent = [NSMutableArray new];
		gPages = [NSMutableDictionary new];
		Check(ArcModInstallBrowserActions(OpenedSettings, SettingsUp).length && !gHandler, @"without a way to find pages it says so and takes no calls");
		gFindsPages = YES;
		Check(!ArcModInstallBrowserActions(OpenedSettings, SettingsUp), @"installed");
		Check(gHandler && gWanted, @"both handlers are set");
		Check([Ask(@"tab.list", @{}).error containsString:@"no window"], @"without a window it says so");

		FakeWindow *one = AddWindow(@"W1"), *two = AddWindow(@"W2");
		FakeSpace *home = AddSpace(one, @"S-home", @"Home"), *work = AddSpace(one, @"S-work", @"Work");
		one.activeSpace = home;
		two.activeSpace = AddSpace(two, @"S-home", @"Home");
		FakeTab *favorite = AddTab(one, nil, @"favorite", @"topApp", NO), *pinned = AddTab(one, home, @"pinned", @"pinned", YES);
		FakeTab *today = AddTab(one, home, @"today", @"unpinned", YES), *other = AddTab(one, work, @"other", @"unpinned", NO);
		one.activeTab = today;

		// The list is the contract with the command.
		NSArray<NSDictionary *> *list = Ask(@"actions.list", @{}).result[@"actions"];
		NSSet *kinds = [NSSet setWithArray:@[@"name", @"title", @"help", @"arguments"]];
		BOOL whole = list.count == kActionCount;
		for (NSDictionary *action in list) {
			whole = whole && [[NSSet setWithArray:action.allKeys] isEqual:kinds] && [action[@"help"] hasSuffix:@"."];
			for (NSDictionary *argument in [action[@"arguments"][@"properties"] allValues]) whole = whole && [argument[@"description"] length];
			for (NSString *needed in action[@"arguments"][@"required"]) whole = whole && action[@"arguments"][@"properties"][needed];
		}
		Check(whole && [NSSet setWithArray:[list valueForKey:@"name"]].count == list.count, @"every action has a name of its own, a title, help and a schema");

		Check([Ask(@"actions.list", @{}).result[@"events"] count] == kEventCount, @"and the events are listed");
		Check([Ask(@"space.delete", @{}).error containsString:@"no such action"], @"an unknown action is refused");
		Check([Ask(@"space.show", @{}).error containsString:@"needs"], @"a missing argument is refused");
		Check([Ask(@"window.list", @{@"extra": @"1"}).error containsString:@"doesn't take"], @"an extra argument is refused");
		Check([Ask(@"space.show", @{@"space": @1}).error containsString:@"text"] && [Ask(@"space.show", @{@"space": @""}).error containsString:@"text"], @"a wrong kind of argument is refused");

		NSArray<NSDictionary *> *windows = Ask(@"window.list", @{}).result[@"windows"];
		Check(windows.count == 2 && [windows[0][@"space"] isEqual:@"S-home"] && [windows[0][@"tab"] isEqual:@"today"] && [windows[0][@"sidebar"] isEqual:@YES] && [windows[0][@"targetId"] isEqual:@"T-today"] && !windows[1][@"targetId"], @"windows come with their Space, sidebar, tab and its target ID");
		gSidebarKnown = NO;
		Check(!Ask(@"window.list", @{}).result[@"windows"][0][@"sidebar"] && Ask(@"sidebar.hide", @{}).error && !one.toggles, @"an unknown sidebar is left out, and not touched");
		gSidebarKnown = YES;

		NSArray<NSDictionary *> *tabs = Ask(@"tab.list", @{}).result[@"tabs"];
		NSDictionary *byID = ByID(tabs, @"tab");
		Check(tabs.count == 4 && [byID[@"favorite"][@"place"] isEqual:@"favorite"] && !byID[@"favorite"][@"space"], @"a favorite is in no Space");
		Check(byID[@"pinned"][@"loaded"] == (id)kCFBooleanTrue && byID[@"other"][@"loaded"] == (id)kCFBooleanFalse && windows[0][@"sidebar"] == (id)kCFBooleanTrue && windows[0][@"incognito"] == (id)kCFBooleanFalse, @"yes and no are true and false in JSON, not 1 and 0");
		Check([byID[@"pinned"][@"targetId"] isEqual:@"T-pinned"] && [byID[@"pinned"][@"loaded"] isEqual:@YES] && [byID[@"pinned"][@"space"] isEqual:@"S-home"], @"a loaded tab has its target ID");
		Check([byID[@"other"][@"loaded"] isEqual:@NO] && !byID[@"other"][@"targetId"] && [byID[@"other"][@"space"] isEqual:@"S-work"], @"one that isn't loaded has none");
		Check([Ask(@"tab.list", @{@"space": @"work"}).result[@"tabs"] count] == 1, @"the tabs of one Space");
		two.isIncognito = YES;
		windows = Ask(@"window.list", @{}).result[@"windows"];
		Check(windows[1][@"incognito"] == (id)kCFBooleanTrue && Ask(@"tab.list", @{@"window": @"W2"}).result[@"incognito"] == (id)kCFBooleanTrue, @"tab.list says that a window is incognito, as window.list does");
		Check(windows[0][@"incognito"] == (id)kCFBooleanFalse && Ask(@"tab.list", @{}).result[@"incognito"] == (id)kCFBooleanFalse, @"and that an ordinary one isn't");
		two.isIncognito = NO;
		FakeTab *odd = AddTab(one, work, @"odd", @"unknown", NO), *lost = AddTab(one, nil, @"lost", @"unknown", NO);
		byID = ByID(Ask(@"tab.list", @{}).result[@"tabs"], @"tab");
		Check(byID.count == 5 && [byID[@"odd"][@"place"] isEqual:@"other"] && [byID[@"odd"][@"space"] isEqual:@"S-work"] && !byID[@"lost"], @"a tab in no known place isn't called a favorite");
		Check([Ask(@"tab.close", @{@"tab": @"odd"}).error containsString:@"can't tell"], @"and isn't closed");
		for (FakeTab *each in @[odd, lost]) {
			[one.appleScriptTabs removeObject:each];
			[work.appleScriptTabs removeObject:each];
		}
		Check(Ask(@"tab.list", @{@"space": @"Nope"}).error && Ask(@"tab.list", @{@"window": @"Nope"}).error, @"an unknown Space or window is an error, not an empty list");

		Check([Ask(@"space.show", @{@"space": @"Work"}).result[@"space"] isEqual:@"S-work"] && one.activeSpace == work, @"a Space by name");
		Check(Ask(@"space.show", @{@"space": @"S-home"}).result && one.activeSpace == home, @"a Space by ID");
		work.stubborn = YES;
		Check([Ask(@"space.show", @{@"space": @"Work"}).error containsString:@"didn't"], @"a switch that doesn't happen is an error");
		work.stubborn = NO;
		FakeSpace *again = AddSpace(one, @"S-work2", @"Work");
		Check([Ask(@"space.show", @{@"space": @"Work"}).error containsString:@"Several"], @"a name two Spaces have is an error");
		[one.appleScriptSpaces removeObject:again];

		Check(Ask(@"sidebar.hide", @{}).result && !one.sidebar && Ask(@"sidebar.hide", @{}).result && one.toggles == 1, @"hiding twice toggles once");
		Check(Ask(@"sidebar.show", @{@"window": @"W1"}).result && one.sidebar && two.toggles == 0, @"only the window named");

		Check(Ask(@"tab.show", @{@"tab": @"T-pinned"}).result && one.activeTab == pinned, @"a tab by target ID");
		pinned.page.url = @"https://example.com/elsewhere";
		Check(Ask(@"tab.show", @{@"tab": @"T-pinned"}).result, @"also when the page's address isn't the sidebar's");
		Check(Ask(@"tab.show", @{@"tab": @"other"}).result && one.activeTab == other, @"a tab by Arc's ID");
		Check(Ask(@"tab.show", @{@"tab": @"T-gone"}).error && Ask(@"tab.show", @{@"tab": @"other", @"window": @"W2"}).error, @"no such tab, and not in that window");
		FakeTab *late = AddTab(one, home, @"late", @"unpinned", NO);
		Check([Ask(@"tab.show", @{@"tab": @"late"}).result[@"targetId"] isEqual:@"T-late"], @"a tab that wasn't loaded is shown once its page is there");
		late.pageless = YES;
		late.page = nil;
		one.activeTab = other;
		NSDictionary *bare = Ask(@"tab.show", @{@"tab": @"late"}).result;
		Check([bare[@"tab"] isEqual:@"late"] && !bare[@"targetId"], @"an item without a web page is shown too");
		[one.appleScriptTabs removeObject:late];
		[home.appleScriptTabs removeObject:late];
		favorite.stubborn = YES;
		Check(Ask(@"tab.show", @{@"tab": @"favorite"}).error, @"a tab that isn't shown is an error");

		// Without showing it.
		FakeTab *far = AddTab(one, work, @"far", @"unpinned", NO);
		one.activeTab = today;
		[one.selections removeAllObjects];
		Check([Ask(@"tab.load", @{@"tab": @"far"}).result[@"targetId"] isEqual:@"T-far"] && one.activeTab == today && [one.selections isEqual:(@[@"far", @"today"])], @"a tab loads and the one shown stays");
		[one.selections removeAllObjects];
		Check(Ask(@"tab.load", @{@"tab": @"far"}).result && !one.selections.count, @"a loaded one isn't touched");
		FakeTab *cold = AddTab(one, work, @"cold", @"unpinned", NO);
		one.activeTab = nil;
		Check([Ask(@"tab.load", @{@"tab": @"cold"}).error containsString:@"tab.show"] && !cold.page, @"with no tab shown it says so");
		one.activeTab = today;

		Check(Ask(@"tab.pin", @{@"tab": @"far"}).result && [far.location isEqual:@"pinned"] && [today.location isEqual:@"unpinned"] && one.activeTab == today, @"pins that tab, not the one shown");
		Check(Ask(@"tab.pin", @{@"tab": @"far"}).result && [far.location isEqual:@"pinned"], @"pinning twice leaves it pinned");
		Check(Ask(@"tab.unpin", @{@"tab": @"far"}).result && [far.location isEqual:@"unpinned"], @"unpins it");
		Check(Ask(@"tab.pin", @{@"tab": @"favorite"}).error, @"a favorite isn't pinned");
		gSelected = 2;
		Check([Ask(@"tab.pin", @{@"tab": @"far"}).error containsString:@"Several"] && [Ask(@"tab.move", @{@"tab": @"far", @"space": @"Home"}).error containsString:@"Several"] && [Ask(@"tab.split", @{@"tab": @"far", @"with": @"today"}).error containsString:@"Several"] && [far.location isEqual:@"unpinned"] && !far.split, @"nothing happens to several selected tabs");
		gSelected = NSNotFound;
		Check([Ask(@"tab.pin", @{@"tab": @"far"}).error containsString:@"can't tell"] && [far.location isEqual:@"unpinned"], @"nor to an unknown number of them");
		gSelected = 1;

		// A favorite is in no Space, so selecting it again doesn't bring its window back from the one the other tab is in.
		favorite.stubborn = NO;
		one.activeTab = favorite;
		one.activeSpace = home;
		far.page = nil;
		Check(Ask(@"tab.load", @{@"tab": @"far"}).result && one.activeTab == favorite && one.activeSpace == home, @"loading a tab of another Space leaves the window in its own");
		Check(Ask(@"tab.pin", @{@"tab": @"far"}).result && one.activeTab == favorite && one.activeSpace == home && Ask(@"tab.unpin", @{@"tab": @"far"}).result, @"so does pinning one");
		favorite.stubborn = YES;
		one.activeTab = today;

		// Arc asks the user before a tab goes to another profile.
		FakeSpace *second = AddSpace(one, @"S-second", @"Second");
		second.profile = @"Profile 1";
		Check([Ask(@"tab.move", @{@"tab": @"far", @"space": @"Second"}).error containsString:@"another profile"] && [work.appleScriptTabs containsObject:far] && !second.appleScriptTabs.count, @"a tab doesn't go to another profile");
		second.unreadable = YES;
		Check([Ask(@"tab.move", @{@"tab": @"far", @"space": @"Second"}).error containsString:@"can't tell"] && [work.appleScriptTabs containsObject:far], @"nor to one that can't be read");
		[one.appleScriptSpaces removeObject:second];

		// Arc closes an open command bar before most of these.
		gBar = ArcModShownYes;
		far.page = nil;
		[one.selections removeAllObjects];
		for (NSArray *each in @[@[@"tab.move", @{@"tab": @"far", @"space": @"Home"}], @[@"tab.split", @{@"tab": @"far", @"with": @"today"}], @[@"tab.load", @{@"tab": @"far"}], @[@"tab.pin", @{@"tab": @"far"}], @[@"tab.unsplit", @{@"tab": @"far"}], @[@"tab.show", @{@"tab": @"far"}], @[@"space.show", @{@"space": @"Work"}]])
			Check([Ask(each[0], each[1]).error containsString:@"command bar"], [each[0] stringByAppendingString:@" waits for the command bar"]);
		Check(!one.selections.count && [far.location isEqual:@"unpinned"] && !far.split && [work.appleScriptTabs containsObject:far], @"and nothing changed");
		Check([Ask(@"tab.close", @{@"tab": @"today"}).error containsString:@"command bar"] && [home.appleScriptTabs containsObject:today], @"nor is the tab shown closed under it");
		far.page = [[today.page class] new];
		far.split = today.split = @"pair";
		Check([Ask(@"tab.close", @{@"tab": @"far"}).error containsString:@"command bar"] && [work.appleScriptTabs containsObject:far], @"nor the other pane beside it");
		far.page = nil;
		far.split = today.split = nil;
		// Windows share the sidebar, so a tab that closes goes away in all of them.
		FakeTab *same = AddTab(two, two.activeSpace, @"today", @"unpinned", YES), *next = AddTab(two, two.activeSpace, @"next", @"unpinned", YES);
		gBarOnlyIn = two.shown;
		for (NSString *how in @[@"shown", @"beside the one shown", @"unknown"]) {
			two.activeTab = [how isEqual:@"beside the one shown"] ? next : same;
			same.split = next.split = two.activeTab == next ? @"pair" : nil;
			gBar = [how isEqual:@"unknown"] ? ArcModShownUnknown : ArcModShownYes;
			Check([Ask(@"tab.close", @{@"tab": @"today", @"window": @"W1"}).error containsString:@"command bar"] && [home.appleScriptTabs containsObject:today], [@"nor under the command bar of another window: " stringByAppendingString:how]);
		}
		gBar = ArcModShownYes;
		same.split = next.split = nil;
		two.activeTab = next;
		FakeTab *spare = AddTab(one, home, @"spare", @"unpinned", YES);
		Check(Ask(@"tab.close", @{@"tab": @"spare", @"window": @"W1"}).result && ![home.appleScriptTabs containsObject:spare], @"one that no such window shows is closed");
		two.activeTab = nil;
		[two.appleScriptTabs removeAllObjects];
		[two.activeSpace.appleScriptTabs removeAllObjects];
		gPages[@"T-today"] = today.page;
		gBarOnlyIn = nil;
		Check(Ask(@"tab.load", @{@"tab": @"today"}).result && Ask(@"tab.unpin", @{@"tab": @"far"}).result && Ask(@"tab.show", @{@"tab": @"today"}).result && Ask(@"space.show", @{@"space": @"Home"}).result, @"what is so already needs nothing");
		// Empty over a tab, it was the user who opened it. In a window without one, Arc did.
		gTyped = @"";
		Check([Ask(@"tab.show", @{@"tab": @"far"}).error containsString:@"command bar"] && [Ask(@"space.show", @{@"space": @"Work"}).error containsString:@"command bar"], @"also an empty one over a tab");
		one.activeTab = nil;
		for (NSString *typed in @[@"a", @""]) {
			gTyped = typed.length ? typed : nil;
			NSString *why = typed.length ? @"would close it" : @"can't tell whether something is typed";
			Check([Ask(@"tab.show", @{@"tab": @"far"}).error containsString:why] && [Ask(@"space.show", @{@"space": @"Work"}).error containsString:why] && !one.activeTab && one.activeSpace == home, [@"without a tab, but " stringByAppendingString:why]);
		}
		gTyped = @"";
		for (NSString *name in @[@"tab.pin", @"tab.load"]) Check([Ask(name, @{@"tab": @"far"}).error containsString:@"Use tab.show first"], [name stringByAppendingString:@" says what helps there, since waiting doesn't"]);
		gTyped = @"a";
		Check([Ask(@"tab.pin", @{@"tab": @"far"}).error containsString:@"Try again later"], @"but not while something is typed, since tab.show waits then too");
		gTyped = @"";
		Check(Ask(@"space.show", @{@"space": @"Work"}).result && one.activeSpace == work && Ask(@"tab.show", @{@"tab": @"far"}).result && one.activeTab == far, @"without a tab and with nothing typed, a Space and a tab are shown");
		far.page = nil;
		one.activeTab = today;
		one.activeSpace = home;
		gBar = ArcModShownUnknown;
		Check([Ask(@"tab.load", @{@"tab": @"far"}).error containsString:@"can't tell"], @"an unknown command bar isn't a closed one");
		gBar = ArcModShownNo;
		Check(Ask(@"tab.load", @{@"tab": @"far"}).result, @"and now it loads");

		Check(Ask(@"tab.move", @{@"tab": @"far", @"space": @"Home"}).result && [home.appleScriptTabs containsObject:far] && ![work.appleScriptTabs containsObject:far], @"a tab moves to a Space");
		work.title = nil;
		Check([Ask(@"window.list", @{}).result[@"windows"][0][@"spaces"][1][@"name"] isEqual:@"Space 2"] && Ask(@"tab.move", @{@"tab": @"far", @"space": @"Space 2"}).result && [work.appleScriptTabs containsObject:far], @"a Space without a name goes by its place, as in Arc");
		work.title = @"Work";
		gMenus = NO;
		Check(Ask(@"tab.move", @{@"tab": @"far", @"space": @"Home"}).error && Ask(@"tab.split", @{@"tab": @"far", @"with": @"today"}).error && [work.appleScriptTabs containsObject:far], @"without Arc's menu it says so");
		one.activeTab = today;
		Check([Ask(@"tab.pin", @{@"tab": @"today"}).error containsString:@"can't tell whether that tab is in a split view"] && [today.location isEqual:@"unpinned"], @"nor is the tab shown pinned then, since it may be in a split view");
		gMenus = YES;
		for (NSString *odd in @[@"Space's title", @"one more Space", @"disabled"]) {
			gOdd = odd;
			Check([Ask(@"tab.move", @{@"tab": @"far", @"space": @"Home"}).error containsString:@"doesn't offer"] && [work.appleScriptTabs containsObject:far] && ![home.appleScriptTabs containsObject:far], [@"a tab stays if Arc's list of Spaces isn't as expected: " stringByAppendingString:odd]);
		}
		gOdd = nil;
		Check(Ask(@"tab.move", @{@"tab": @"favorite", @"space": @"Home"}).error, @"a favorite doesn't move");

		one.activeSpace = home;
		one.activeTab = pinned;
		Check([Ask(@"tab.unsplit", @{@"tab": @"far"}).error containsString:@"isn't in a split"] && one.activeTab == pinned && one.activeSpace == home, @"a tab that isn't in a split view, and the window stays as it was");
		Check(Ask(@"tab.split", @{@"tab": @"far", @"with": @"far"}).error && Ask(@"tab.split", @{@"tab": @"far"}).error, @"a split view needs two tabs");
		// Arc would move or copy one of these.
		FakeTab *beside = AddTab(one, home, @"beside", @"unpinned", NO), *third = AddTab(one, home, @"third", @"unpinned", YES);
		// Arc's player would come up for what the user is watching, and stay.
		far.page = nil;
		one.activeTab = today;
		id heard = [[today.page class] new];
		[one.selections removeAllObjects];
		for (NSString *which in @[@"the tab shown", @"the other pane", @"an unknown page"]) {
			BOOL pane = [which isEqual:@"the other pane"];
			beside.page = heard;
			beside.split = today.split = pane ? @"pair" : nil;
			gPlaying = pane ? heard : today.page;
			gPlaysKnown = ![which isEqual:@"an unknown page"];
			NSString *why = gPlaysKnown ? @"playing something, and" : @"can't tell whether the tab on the screen";
			Check([Ask(@"tab.load", @{@"tab": @"far"}).error containsString:why] && [Ask(@"tab.pin", @{@"tab": @"far"}).error containsString:why] && !far.page && [far.location isEqual:@"unpinned"] && !one.selections.count, [@"nothing leaves the screen for a moment while it plays: " stringByAppendingString:which]);
		}
		gPlaysKnown = YES;
		beside.split = today.split = nil;
		gPlaying = beside.page;
		Check(Ask(@"tab.load", @{@"tab": @"far"}).result, @"and now it loads, whatever plays in another tab");
		gPlaying = beside.page = nil;
		one.activeTab = pinned;
		for (NSArray *each in @[@[@"pinned", @"today", @"is pinned"], @[@"today", @"pinned", @"is pinned"], @[@"favorite", @"today", @"a favorite"], @[@"today", @"favorite", @"a favorite"], @[@"far", @"today", @"different Spaces"], @[@"today", @"far", @"different Spaces"]])
			Check([Ask(@"tab.split", @{@"tab": each[0], @"with": each[1]}).error containsString:each[2]] && one.activeTab == pinned && one.activeSpace == home && !today.split, [NSString stringWithFormat:@"%@ isn't put beside %@: %@", each[0], each[1], each[2]]);
		gOffers = NO;
		Check([Ask(@"tab.split", @{@"tab": @"beside", @"with": @"today"}).error containsString:@"doesn't offer"] && one.activeTab == pinned && one.activeSpace == home, @"without Arc's offer the window stays as it was");
		gOffers = YES;
		gSplits = NO;
		Check(Ask(@"tab.split", @{@"tab": @"beside", @"with": @"today"}).error && one.activeTab == pinned && one.activeSpace == home, @"a split view that doesn't open leaves the window as it was");
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 10), dispatch_get_main_queue(), ^{ one.activeTab = third; });
		Check(Ask(@"tab.split", @{@"tab": @"beside", @"with": @"today"}).error && one.activeTab == third, @"unless the user went to another tab meanwhile, who stays there");
		one.activeTab = pinned;
		gSplits = YES;
		Check(Ask(@"tab.split", @{@"tab": @"beside", @"with": @"today"}).result && beside.split && [beside.split isEqual:today.split] && one.activeTab == today, @"two tabs side by side");
		int both = 0;
		for (NSDictionary *tab in Ask(@"tab.list", @{}).result[@"tabs"]) both += [tab[@"shown"] boolValue];
		Check(both == 2, @"and both are shown");
		Check([Ask(@"tab.pin", @{@"tab": @"beside"}).error containsString:@"split view"] && [beside.location isEqual:@"unpinned"], @"a pane isn't pinned, since the others would be too");
		one.activeTab = third;
		Check([Ask(@"tab.split", @{@"tab": @"beside", @"with": @"third"}).error containsString:@"another split view"] && !third.split, @"nor taken into another split view");
		one.activeTab = pinned;
		third.split = beside.split;
		gWrongPane = YES;
		Check([Ask(@"tab.unsplit", @{@"tab": @"beside"}).error containsString:@"didn't"] && beside.split, @"if Arc separates another one, that's an error");
		gWrongPane = NO;
		third.split = today.split = beside.split;
		for (NSString *odd in @[@"pane's title", @"one more pane"]) {
			gOdd = odd;
			Check([Ask(@"tab.unsplit", @{@"tab": @"third"}).error containsString:@"doesn't offer"] && third.split && beside.split && today.split, [@"nothing is separated if the split view's menu isn't as expected: " stringByAppendingString:odd]);
		}
		gOdd = nil;
		gLater = @"no holder";
		Check([Ask(@"tab.unsplit", @{@"tab": @"third"}).error containsString:@"didn't"], @"if ArcMod can't tell where the tab is afterwards, that's no success");
		gLater = nil;
		gHoldersKnown = YES;
		third.split = beside.split;
		third.title = beside.title;
		Check(Ask(@"tab.unsplit", @{@"tab": @"third"}).result && !third.split && beside.split && today.split && one.activeTab == pinned && one.activeSpace == home, @"that one leaves the split view, also with another of its name, and the window stays as it was");
		Check([Ask(@"tab.move", @{@"tab": @"beside", @"space": @"Work"}).error containsString:@"tab.unsplit first"] && beside.split && [home.appleScriptTabs containsObject:beside], @"neither of the last two moves away");
		third.split = beside.split;
		Check(Ask(@"tab.move", @{@"tab": @"third", @"space": @"Work"}).result && [work.appleScriptTabs containsObject:third], @"one of three does");
		third.split = nil;
		[work.appleScriptTabs removeObject:third];
		beside.title = @"A title so long that no menu would show it from one end to the other";
		Check(Ask(@"tab.unsplit", @{@"tab": @"beside"}).result && !beside.split && !today.split, @"and the last two come apart, also with a title too long for the menu");
		for (FakeTab *each in @[beside, third]) {
			[one.appleScriptTabs removeObject:each];
			[home.appleScriptTabs removeObject:each];
		}

		Check(Ask(@"tab.close", @{@"tab": @"T-today"}).result && ![one.appleScriptTabs containsObject:today], @"a tab closes");
		Check(Ask(@"tab.close", @{@"tab": @"pinned"}).error && Ask(@"tab.close", @{@"tab": @"favorite"}).error && [one.appleScriptTabs containsObject:pinned] && [one.appleScriptTabs containsObject:favorite], @"a pinned one and a favorite stay");
		other.stubborn = YES;
		Check([Ask(@"tab.close", @{@"tab": @"other"}).error containsString:@"still open"], @"a page that asks before leaving is an error");

		Check([Ask(@"window.new", @{}).result[@"window"] isEqual:@"W-new0"], @"a new window's ID comes back");
		gOpens = 0;
		Check(Ask(@"window.new", @{}).error, @"no window is an error");
		gOpens = 2;
		[gWindows removeLastObject];
		Check([Ask(@"window.new", @{}).error containsString:@"Several"], @"two at once are an error, since one may be the user's");
		Check([Ask(@"settings.open", @{}).error containsString:@"didn't open"], @"settings that don't come up are an error");
		gSettingsUp = YES;
		Check(Ask(@"settings.open", @{}).result && gSettingsOpened == 2, @"settings open");

		for (int i = 0; i < 60; i++) AddTab(two, two.activeSpace, [NSString stringWithFormat:@"many%d", i], @"unpinned", i % 2);
		NSArray *many = Ask(@"tab.list", @{@"window": @"W2"}).result[@"tabs"];
		Check(many.count == 60 && [NSSet setWithArray:[many valueForKey:@"tab"]].count == 60 && [many[59][@"targetId"] isEqual:@"T-many59"], @"more tabs than fit in one turn");

		// A page lookup takes most of a millisecond, so however many tabs there are, no turn may do many.
		for (int i = 60; i < 300; i++) AddTab(two, two.activeSpace, [NSString stringWithFormat:@"many%d", i], @"unpinned", YES);
		ArcWebContents *little = [ArcWebContents new];
		little.url = @"https://example.com/little";
		gPages[@"T-little"] = little;
		gMost = gLookups = 0;
		Check([Ask(@"tab.show", @{@"tab": @"T-little"}).error containsString:@"Little Arc"] && gLookups >= 300 && gMost <= kTabsATurn, @"a page that is no tab is looked for a few tabs at a time");
		FakeTab *left = two.appleScriptTabs[1], *right = two.appleScriptTabs[299];
		two.activeTab = left;
		Check(Ask(@"tab.split", @{@"tab": right.id, @"with": left.id}).result && right.split, @"a split view among 300 tabs");
		gLookups = 0;
		Check(Ask(@"tab.unsplit", @{@"tab": right.id}).result && !left.split, @"comes apart");
		Check(gLookups < 20, @"without looking at the others");
		// However long a look takes.
		gLookupTakes = 0.06;
		gSplits = NO;
		NSTimeInterval began = NSProcessInfo.processInfo.systemUptime;
		Check(Ask(@"tab.split", @{@"tab": right.id, @"with": left.id}).error && NSProcessInfo.processInfo.systemUptime - began < kPatience + 0.5, @"ArcMod gives up by the clock");
		gLookupTakes = 0;
		gSplits = YES;

		// Nothing may raise an exception in a turn of its own.
		void (^from)(NSString *, NSTimeInterval) = ^(NSString *where, NSTimeInterval after) { dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(after * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ gRaises = where; }); };
		dispatch_async(dispatch_get_main_queue(), ^{ gRaises = @"finding a page"; });
		Check([Ask(@"tab.list", @{@"window": @"W2"}).error containsString:@"went wrong"], @"an exception while ArcMod goes through the tabs is an error");
		gRaises = nil;
		dispatch_async(dispatch_get_main_queue(), ^{ gRaises = @"finding a page"; });
		Check([Ask(@"tab.show", @{@"tab": @"T-little"}).error containsString:@"went wrong"], @"also while it looks for one");
		gRaises = nil;
		gThrowsText = YES;
		dispatch_async(dispatch_get_main_queue(), ^{ gRaises = @"finding a page"; });
		Check([Ask(@"tab.list", @{@"window": @"W2"}).error containsString:@"went wrong"], @"also if what's thrown is no NSException");
		gRaises = nil;
		gThrowsText = NO;
		two.activeTab = left;
		gSplits = NO;
		from(@"finding a page", 0.1);
		Check([Ask(@"tab.split", @{@"tab": right.id, @"with": left.id}).error containsString:@"went wrong"], @"and while it waits for Arc");
		gSplits = YES;
		for (NSArray *each in @[@[@"pinning", @"tab.pin", @{@"tab": right.id}], @[@"splitting", @"tab.split", @{@"tab": right.id, @"with": ((FakeTab *)two.appleScriptTabs[2]).id}]]) {
			gRaises = each[0];
			Check(Ask(each[1], each[2]).error && two.activeTab == left, [@"the window is back at its tab after an exception in " stringByAppendingString:each[1]]);
		}
		FakeTab *slow = AddTab(two, two.activeSpace, @"slow", @"unpinned", NO), *mate = two.appleScriptTabs[2];
		gRaises = @"selecting";
		Check(Ask(@"tab.load", @{@"tab": @"slow"}).error && two.activeTab == left, @"also if Arc raises it after it has gone to the other tab");
		mate.split = right.split = nil;
		gRaises = @"finding a page after the split";
		gRaisesOnce = YES;
		Check([Ask(@"tab.split", @{@"tab": right.id, @"with": mate.id}).error containsString:@"went wrong"] && right.split && two.activeTab == left, @"and if it comes with the first look after the split");
		mate.split = right.split = nil;
		gRaisesOnce = NO;
		two.activeTab = left;
		gWanted(YES);
		gRaises = @"looking for changes";
		Check(Ask(@"tab.split", @{@"tab": right.id, @"with": mate.id}).result && right.split && two.activeTab == mate, @"one in the look for events after the answer doesn't undo the action");
		gRaises = nil;
		gWanted(NO);
		[gSent removeAllObjects];
		mate.split = right.split = nil;
		two.activeTab = left;
		gSplits = NO;
		from(@"selecting", 0.1);
		Check([Ask(@"tab.split", @{@"tab": right.id, @"with": mate.id}).error containsString:@"didn't open the split view"], @"the caller still learns why if going back fails too");
		gRaises = nil;
		gSplits = YES;
		slow.pageless = YES;
		slow.page = nil;
		for (NSNumber *once in @[@YES, @NO]) {
			two.activeTab = left;
			gRaisesOnce = once.boolValue;
			from(@"finding a page", 0.1);
			Check([Ask(@"tab.show", @{@"tab": @"slow"}).error containsString:@"went wrong"], once.boolValue ? @"tab.show doesn't call an exception a success" : @"nor leaves its caller waiting if they keep coming");
			gRaises = nil;
		}
		gRaisesOnce = NO;
		[two.appleScriptTabs removeObject:slow];
		[two.activeSpace.appleScriptTabs removeObject:slow];

		// A window that closes meanwhile.
		FakeWindow *brief = AddWindow(@"W-brief");
		brief.activeSpace = AddSpace(brief, @"S-brief", @"Brief");
		AddTab(brief, brief.activeSpace, @"kept", @"unpinned", YES).stubborn = YES;
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 10), dispatch_get_main_queue(), ^{ [gWindows removeObject:brief]; });
		Check([Ask(@"tab.close", @{@"tab": @"kept"}).error containsString:@"window closed"], @"a window that closes doesn't make it a success");

		// The user takes back the access while ArcMod is still looking for the tab.
		for (NSArray *each in @[@[@"tab.close", @{}], @[@"tab.show", @{}], @[@"tab.pin", @{}], @[@"tab.move", @{@"space": @"Elsewhere"}], @[@"tab.unsplit", @{}], @[@"tab.split", @{@"with": left.id}]]) {
			FakeTab *last = two.appleScriptTabs.lastObject;
			if (two.appleScriptSpaces.count < 2) AddSpace(two, @"S-elsewhere", @"Elsewhere");
			last.page.url = @"https://example.com/not-as-listed"; // so it's found last
			two.activeTab = left;
			left.split = last.split = [each[0] isEqual:@"tab.unsplit"] ? @"split" : nil;
			__block BOOL waits = YES, answered = NO;
			NSMutableDictionary *arguments = [each[1] mutableCopy];
			arguments[@"tab"] = last.page.arcmodTargetID;
			gHandler(each[0], arguments, ^(__unused NSDictionary *result, __unused NSString *error) { answered = YES; }, ^BOOL { return waits; });
			waits = NO;
			Run(0.6);
			Check(!answered && two.activeTab == left && [last.location isEqual:@"unpinned"] && [two.appleScriptSpaces[0].appleScriptTabs containsObject:last] && (last.split != nil) == [each[0] isEqual:@"tab.unsplit"], [each[0] stringByAppendingString:@" stops when its caller is gone"]);
		}
		left.split = two.appleScriptTabs.lastObject.split = nil;

		// Events: only while someone wants them, once each, and nothing for how things were at the start.
		Run(0.7);
		Check(!gSent.count, @"no events without a listener");
		one.activeSpace = home;
		one.activeTab = other;
		gRaises = @"looking for changes";
		gWanted(YES);
		Check(gLooking != nil, @"an exception in the first look for events doesn't keep them off");
		gRaises = nil;
		Run(0.7);
		Check(!gSent.count, @"how it was isn't news");
		gRaises = @"looking for changes";
		Run(0.7);
		gRaises = nil;
		Run(0.7);
		Check(!gSent.count && gLooking, @"an exception while looking ends nothing");
		one.activeSpace = work;
		one.activeTab = pinned;
		one.sidebar = NO;
		work.title = @"Office";
		AddSpace(one, @"S-new", @"New");
		Run(0.7);
		NSSet *expected = [NSSet setWithArray:@[@"space.shown", @"tab.shown", @"sidebar.hidden", @"space.renamed", @"space.added"]];
		Check(gSent.count == 5 && [[NSSet setWithArray:Sent()] isEqual:expected], @"each change once");
		for (NSDictionary *event in gSent) if ([event[@"name"] isEqual:@"space.shown"]) Check([event[@"data"][@"name"] isEqual:@"Office"] && [event[@"data"][@"window"] isEqual:@"W1"], @"with its window and name");
		for (NSDictionary *event in gSent) if ([event[@"name"] isEqual:@"tab.shown"]) Check([event[@"data"][@"targetId"] isEqual:@"T-pinned"], @"the tab with its target ID");
		[gSent removeAllObjects];
		Check(Ask(@"sidebar.show", @{@"window": @"W1"}).result && [Sent() isEqual:@[@"sidebar.shown"]], @"an action's own change is told right away");
		[gSent removeAllObjects];
		[one.appleScriptSpaces removeLastObject];
		[gWindows exchangeObjectAtIndex:0 withObjectAtIndex:1];
		AddWindow(@"W-last");
		Run(0.7);
		Check([[NSSet setWithArray:Sent()] isEqual:([NSSet setWithArray:@[@"space.removed", @"window.focused", @"window.opened"]])] && gSent.count == 3, @"a Space that goes, another window in front, and a new one");
		[gSent removeAllObjects];
		[gWindows removeObject:one];
		Run(0.7);
		Check([Sent() containsObject:@"window.closed"] && ![Sent() containsObject:@"space.removed"], @"a closed window is one event, not one for each Space");
		[gSent removeAllObjects];
		gWanted(NO);
		two.sidebar = NO;
		Run(0.7);
		Check(!gSent.count && !gLooking, @"nothing runs after the last listener left");
		gWanted(YES);
		two.sidebar = YES;
		Run(0.7);
		Check([Sent() isEqual:@[@"sidebar.shown"]], @"a change is told even right after someone started listening");
		gWanted(NO);
	}
	return 0;
}
