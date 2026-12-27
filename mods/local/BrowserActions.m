#import "BrowserActions.h"
#import "ArcSidebar.h"
#import <objc/message.h>

// The engine passes `name` and `arguments` of ArcMod.call through and knows none of the actions; the list below is all there is.
// Nothing here may touch who gets access to the browser, site permissions, passwords, extensions or browsing data, or delete a Space or profile.
//
// Arc's own code does the work. Every action looks at the result before it answers, because Arc's methods return nothing: a call
// that changed nothing is an error, never a success.

typedef void (^ArcModReply)(NSDictionary *result, NSString *error);
typedef BOOL (^ArcModWanted)(void); // whether the caller still waits: NO once its connection ended, for example because the user took back the access
typedef NSDictionary<NSString *, NSString *> Arguments;
@protocol ArcModEngine
+ (void)arcmodSetCallHandler:(void (^)(NSString *name, NSDictionary *arguments, ArcModReply reply, ArcModWanted wanted))handler;
+ (void)arcmodSetEventsWantedHandler:(void (^)(BOOL wanted))handler;
+ (void)arcmodSendEvent:(NSString *)name data:(NSDictionary *)data;
+ (id)arcmodPageWithTargetID:(NSString *)targetID;
- (NSString *)arcmodTargetID;
- (id)url;
@end

static void (*gOpenSettings)(void);
static BOOL (*gSettingsShown)(void);
static const NSTimeInterval kLook = 0.05, kEventsEvery = 0.5;
static const NSUInteger kTabsATurn = 25;
#ifndef kPatience // shorter in the test
static const NSTimeInterval kPatience = 4;
#endif

static Class<ArcModEngine> Engine(void) { return NSClassFromString(@"ArcWebContents"); }

// Arc's scripting methods only ask a command for its receiver.
@interface ArcModCommand : NSScriptCommand
@property (nonatomic, strong) id receiver;
@end
@implementation ArcModCommand
- (id)evaluatedReceivers { return self.receiver; }
- (NSDictionary *)evaluatedArguments { return @{}; }
@end
static ArcModCommand *CommandFor(id receiver) {
	ArcModCommand *command = [ArcModCommand new];
	command.receiver = receiver;
	return command;
}

#pragma mark - Finding things

typedef id<ArcModArcWindow> Window;
typedef id<ArcModArcTab> Tab;
typedef id<ArcModArcSpace> Space;

// Arc's tab and Space objects point at their window's without keeping it, and using one after that is gone aborts the browser (measured).
// So each keeps its window here. Get them only through these.
static id Keep(id one, id window) {
	static const void *const kWindow = &kWindow;
	if (one) objc_setAssociatedObject(one, kWindow, window, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	return one;
}
static NSArray *KeepAll(NSArray *all, id window) {
	for (id one in all) Keep(one, window);
	return all;
}
static NSArray<Tab> *TabsOf(Window window) { return KeepAll(window.appleScriptTabs, window); }
static NSArray<Space> *SpacesOf(Window window) { return KeepAll(window.appleScriptSpaces, window); }
static NSArray<Tab> *TabsIn(Space space, Window window) { return KeepAll(space.appleScriptTabs, window); }
static Tab ShownTab(Window window) { return Keep(window.activeTab, window); }
static Space ShownSpace(Window window) { return Keep(window.activeSpace, window); }

// The front one first.
static NSArray<Window> *Windows(void) {
	SEL list = NSSelectorFromString(@"appleScriptWindows");
	if (![NSApp.delegate respondsToSelector:list]) return @[];
	NSArray<NSWindow *> *order = NSApp.orderedWindows;
	NSUInteger (^place)(Window) = ^(Window window) { return [order indexOfObject:ArcModWindowOf(window)]; }; // NSNotFound is the highest
	return [((NSArray *(*)(id, SEL))objc_msgSend)(NSApp.delegate, list) sortedArrayWithOptions:NSSortStable usingComparator:^NSComparisonResult(Window one, Window other) {
		return [@(place(one)) compare:@(place(other))];
	}];
}

static NSString *Text(NSString *text) { return text ?: @""; }

// The window named in the arguments, or the front one.
static Window WindowIn(Arguments *arguments, NSString **error) {
	NSArray<Window> *all = Windows();
	NSString *wanted = arguments[@"window"];
	if (!wanted && all.count) return all.firstObject;
	for (Window window in all) if ([window.id isEqualToString:wanted]) return window;
	*error = wanted ? @"No window has that ID. window.list gives them." : @"ArcMod has no window open.";
	return nil;
}

// Arc calls a Space without a name by its place.
static NSString *NameOf(Space space, NSArray<Space> *all) {
	if (space.title.length) return space.title;
	for (NSUInteger i = 0; i < all.count; i++) if ([all[i].id isEqualToString:space.id]) return [NSString stringWithFormat:@"Space %lu", (unsigned long)i + 1];
	return @"";
}

static Space SpaceIn(Window window, NSString *wanted, NSString **error) {
	NSMutableArray<Space> *named = [NSMutableArray new];
	NSArray<Space> *all = SpacesOf(window);
	for (Space space in all) {
		if ([space.id isEqualToString:wanted]) return space;
		if ([NameOf(space, all) caseInsensitiveCompare:wanted] == NSOrderedSame) [named addObject:space];
	}
	if (named.count == 1) return named.firstObject;
	*error = named.count ? @"Several Spaces have that name. Use an ID from window.list." : @"No Space of that window has that name or ID. window.list gives them.";
	return nil;
}

static Window WindowWithID(NSString *wanted) {
	for (Window window in Windows()) if ([window.id isEqualToString:wanted]) return window;
	return nil;
}

static Tab TabWithID(NSArray<Tab> *tabs, NSString *item) {
	for (Tab tab in tabs) if ([tab.id isEqualToString:item]) return tab;
	return nil;
}

// For what runs in a later turn. An exception that leaves such a block ends the browser, because Chromium runs it and not AppKit. The engine
// catches those of the turn it calls in.
static void Guarded(ArcModReply reply, dispatch_block_t step) {
	@try {
		step();
	} @catch (id thrown) { // any object can be thrown, not only an NSException
		NSLog(@"ArcMod: an action raised %@", [thrown isKindOfClass:NSException.class] ? ((NSException *)thrown).name : NSStringFromClass([thrown class]));
		// Answering may go back to another tab first.
		if (reply) @try { reply(nil, @"Something went wrong in Arc. The action may be half done."); } @catch (__unused id again) {}
	}
}

// For whatever looks up pages, which takes most of a millisecond each: a few in each turn, because hundreds at once would hold up the browser for
// a quarter of a second (measured). Until `each` says NO.
static void OverTurns(NSArray *all, NSUInteger from, ArcModReply reply, BOOL (^each)(id one), dispatch_block_t end) {
	NSUInteger to = MIN(all.count, from + kTabsATurn);
	for (NSUInteger i = from; i < to; i++) if (!each(all[i])) return end();
	if (to == all.count) return end();
	dispatch_async(dispatch_get_main_queue(), ^{ Guarded(reply, ^{ OverTurns(all, to, reply, each, end); }); });
}

// A tab by Arc's ID, or by its page's DevTools target ID, in the window named or in the first that has it. Answers itself if there is none.
// If the caller is gone by then, nothing more happens: whatever an action changes, it changes in the turn `then` runs in.
static void FindTab(NSString *given, NSString *in, ArcModWanted wanted, ArcModReply reply, void (^then)(Window window, Tab tab)) {
	NSString *error;
	Window named = in ? WindowIn(@{@"window": in}, &error) : nil;
	if (error) return reply(nil, error);
	id page = [Engine() arcmodPageWithTargetID:given];
	NSString *address = page ? [[page url] description] : nil;
	// The tabs at the page's address go first.
	NSMutableArray<NSArray *> *likely = [NSMutableArray new], *others = [NSMutableArray new];
	for (Window window in named ? @[named] : Windows()) for (Tab tab in TabsOf(window)) {
		if ([tab.id isEqualToString:given]) return then(window, tab);
		if (page) [[tab.URL isEqualToString:address] ? likely : others addObject:@[window, tab]];
	}
	__block NSArray *found;
	OverTurns([likely arrayByAddingObjectsFromArray:others], 0, reply, ^BOOL(NSArray *one) {
		if (ArcModPageOf(one[1]) == page) found = one;
		return !found && wanted();
	}, ^{
		if (!wanted()) return;
		// As they are now.
		Window window = found ? WindowWithID([found[0] id]) : nil;
		Tab tab = window ? TabWithID(TabsOf(window), [found[1] id]) : nil;
		if (!tab) return reply(nil, @"No tab has that ID. tab.list gives them. Little Arc's page and pop-ups aren't tabs.");
		then(window, tab);
	});
}

#pragma mark - Telling

static NSDictionary *SpaceNote(Space space, NSArray<Space> *all) { return @{@"space": Text(space.id), @"name": NameOf(space, all)}; }

static NSDictionary *WindowNote(Window window) {
	NSWindow *shown = ArcModWindowOf(window);
	NSMutableArray *spaces = [NSMutableArray new];
	NSArray<Space> *all = SpacesOf(window);
	for (Space space in all) [spaces addObject:SpaceNote(space, all)];
	NSMutableDictionary *note = [@{@"window": Text(window.id), @"incognito": @(window.isIncognito), @"spaces": spaces} mutableCopy];
	note[@"space"] = ShownSpace(window).id;
	note[@"tab"] = ShownTab(window).id;
	ArcModShown sidebar = ArcModSidebarShown(shown);
	if (sidebar != ArcModShownUnknown) note[@"sidebar"] = sidebar == ArcModShownYes ? @YES : @NO;
	return note;
}

// With the target ID of the tab it shows, which takes a page lookup, so not for the events' comparison.
static NSDictionary *WindowNoteWithPage(Window window) {
	NSMutableDictionary *note = [WindowNote(window) mutableCopy];
	note[@"targetId"] = [ArcModPageOf(ShownTab(window)) arcmodTargetID];
	return note;
}

static BOOL IsFavorite(Tab tab) { return [tab.location isEqualToString:@"topApp"]; }
static NSString *PlaceOf(Tab tab) { return @{@"topApp": @"favorite", @"pinned": @"pinned", @"unpinned": @"today"}[Text(tab.location)] ?: @"other"; }

static NSDictionary *TabNote(Tab tab, Space space, NSWindow *window) {
	NSMutableDictionary *note = [@{@"tab": Text(tab.id), @"title": Text(tab.title), @"url": Text(tab.URL)} mutableCopy];
	note[@"place"] = PlaceOf(tab);
	note[@"space"] = space.id; // a favorite is in none
	id page = ArcModPageOf(tab);
	note[@"loaded"] = page ? @YES : @NO;
	note[@"shown"] = @(ArcModPageIsShown(page, window));
	note[@"targetId"] = [page arcmodTargetID];
	return note;
}

// Looks until Arc has done it, then answers. Arc often finishes in a later turn of the run loop. `in` is the window it's about, if there is one.
static void AnswerBefore(NSTimeInterval end, NSString *in, BOOL (^done)(Window window), NSDictionary *(^result)(void), NSString *otherwise, ArcModReply reply) {
	Window window = in ? WindowWithID(in) : nil;
	if (in && !window) return reply(nil, @"That window closed.");
	if (done(window)) return reply(result ? result() : @{}, nil);
	if (NSProcessInfo.processInfo.systemUptime >= end) return reply(nil, otherwise);
	dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kLook * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ Guarded(reply, ^{ AnswerBefore(end, in, done, result, otherwise, reply); }); });
}
static void AnswerOnce(NSString *in, BOOL (^done)(Window window), NSDictionary *(^result)(void), NSString *otherwise, ArcModReply reply) {
	// Also the first look: `reply` may still have to go back to the tab shown before.
	Guarded(reply, ^{ AnswerBefore(NSProcessInfo.processInfo.systemUptime + kPatience, in, done, result, otherwise, reply); });
}

// To one window's own controller, without making the window key.
static BOOL Send(Window window, NSString *selector) {
	id controller = ArcModWindowOf(window).windowController;
	SEL action = NSSelectorFromString(selector);
	if (![controller respondsToSelector:action]) return NO;
	((void (*)(id, SEL, id))objc_msgSend)(controller, action, nil);
	return YES;
}

#pragma mark - The actions

// Arc closes an open command bar, with what the user typed, before most of what's below. Why that can't be done now, or nil.
static NSString *BarOpen(Window window) {
	NSWindow *shown = ArcModWindowOf(window);
	ArcModShown bar = ArcModCommandBarShown(shown);
	if (bar == ArcModShownUnknown) return @"ArcMod can't tell whether that window's command bar is open.";
	if (bar == ArcModShownNo) return nil;
	// Arc opened this one by itself, and leaves it open for good.
	if (!ShownTab(window).id.length && [ArcModCommandBarText(shown) isEqualToString:@""]) return @"That window shows no tab, only the command bar. Use tab.show first.";
	return @"The command bar is open in that window, and this would close it. Try again later.";
}
// Whether a tab is on the screen in this window. The other pane of a split view is too.
static BOOL Shows(Window window, NSString *item) {
	if ([ShownTab(window).id isEqualToString:item]) return YES;
	return ArcModPageIsShown(ArcModPageOf(TabWithID(TabsOf(window), item)), ArcModWindowOf(window));
}
// The same for every window that shows this tab. They share the sidebar, so closing it changes them all; nothing else here closes the bar of
// another window (measured).
static NSString *BarOpenOver(NSString *item) {
	for (Window window in Windows()) {
		ArcModShown bar = ArcModCommandBarShown(ArcModWindowOf(window));
		if (bar == ArcModShownNo || !Shows(window, item)) continue;
		return bar == ArcModShownYes ? @"The command bar is open in a window that shows that tab, and this would close it. Try again later." : @"ArcMod can't tell whether the command bar is open in a window that shows that tab.";
	}
	return nil;
}
// For what shows another tab or Space. Arc opens the bar by itself in a window without a tab, such as a new one, and there it isn't in the way
// until something is typed.
static NSString *BarUsed(Window window) {
	NSWindow *shown = ArcModWindowOf(window);
	if (ArcModCommandBarShown(shown) != ArcModShownYes || ShownTab(window).id.length) return BarOpen(window);
	NSString *typed = ArcModCommandBarText(shown);
	if (!typed) return @"The command bar is open in that window, and ArcMod can't tell whether something is typed in it.";
	return typed.length ? BarOpen(window) : nil;
}
// Like BarOpen, for what goes through the window's selection or Arc's menu for an item.
static NSString *Busy(Window window) {
	NSString *open = BarOpen(window);
	if (open) return open;
	NSUInteger selected = ArcModSelectedItems(ArcModWindowOf(window));
	if (selected == NSNotFound) return @"ArcMod can't tell which tabs are selected in that window's sidebar.";
	return selected > 1 ? @"Several tabs are selected in that window's sidebar, and this would change that or work on all of them. Try again when one is." : nil;
}

static void ListWindows(__unused Arguments *arguments, __unused ArcModWanted wanted, ArcModReply reply) {
	NSMutableArray *all = [NSMutableArray new];
	for (Window window in Windows()) [all addObject:WindowNoteWithPage(window)];
	reply(@{@"windows": all}, nil);
}

static void NewWindow(__unused Arguments *arguments, __unused ArcModWanted wanted, ArcModReply reply) {
	NSMutableSet *before = [NSMutableSet new];
	for (Window window in Windows()) [before addObject:Text(window.id)];
	SEL open = NSSelectorFromString(@"newWindow:");
	if (![NSApp.delegate respondsToSelector:open]) return reply(nil, @"This ArcMod can't open a window.");
	((void (*)(id, SEL, id))objc_msgSend)(NSApp.delegate, open, nil);
	__block NSMutableArray<Window> *opened;
	AnswerOnce(nil, ^BOOL(__unused Window none) {
		opened = [NSMutableArray new];
		for (Window window in Windows()) if (![before containsObject:Text(window.id)]) [opened addObject:window];
		return opened.count > 0;
	}, ^{ return WindowNoteWithPage(opened.firstObject); }, @"No window opened.", ^(NSDictionary *note, NSString *failure) {
		// The user may open one at the same moment.
		if (opened.count > 1) reply(nil, @"Several windows opened at once. window.list gives them.");
		else reply(note, failure);
	});
}

static void ShowSpace(Arguments *arguments, __unused ArcModWanted wanted, ArcModReply reply) {
	NSString *error;
	Window window = WindowIn(arguments, &error);
	Space space = window ? SpaceIn(window, arguments[@"space"], &error) : nil;
	if (!space) return reply(nil, error);
	NSString *to = space.id, *in = window.id;
	if (![ShownSpace(window).id isEqualToString:to]) {
		NSString *open = BarUsed(window);
		if (open) return reply(nil, open);
		[space focus:CommandFor(space)];
	}
	AnswerOnce(in, ^BOOL(Window now) { return [ShownSpace(now).id isEqualToString:to]; }, ^{ return SpaceNote(space, SpacesOf(window)); }, @"Arc didn't switch to that Space.", reply);
}

static void SetSidebar(Arguments *arguments, BOOL wanted, ArcModReply reply) {
	NSString *error;
	Window window = WindowIn(arguments, &error);
	if (!window) return reply(nil, error);
	NSWindow *shown = ArcModWindowOf(window);
	ArcModShown now = ArcModSidebarShown(shown), after = wanted ? ArcModShownYes : ArcModShownNo;
	if (now == ArcModShownUnknown) return reply(nil, @"ArcMod can't tell whether that window's sidebar is shown.");
	if (now != after && !Send(window, @"toggleArcSidebar:")) return reply(nil, @"That window has no sidebar to show or hide.");
	AnswerOnce(window.id, ^BOOL(__unused Window now) { return ArcModSidebarShown(shown) == after; }, nil, @"The sidebar didn't change.", reply);
}
static void ShowSidebar(Arguments *arguments, __unused ArcModWanted wanted, ArcModReply reply) { SetSidebar(arguments, YES, reply); }
static void HideSidebar(Arguments *arguments, __unused ArcModWanted wanted, ArcModReply reply) { SetSidebar(arguments, NO, reply); }

static void ListTabs(Arguments *arguments, ArcModWanted wanted, ArcModReply reply) {
	NSString *error;
	Window window = WindowIn(arguments, &error);
	Space only = window && arguments[@"space"] ? SpaceIn(window, arguments[@"space"], &error) : nil;
	if (error) return reply(nil, error);
	NSMutableArray<NSArray *> *found = [NSMutableArray new]; // a tab, and its Space if it's in one
	NSMutableSet *listed = [NSMutableSet new];
	for (Space space in SpacesOf(window)) {
		if (only && ![space.id isEqualToString:only.id]) continue;
		for (Tab tab in TabsIn(space, window)) {
			if ([listed containsObject:Text(tab.id)]) continue;
			[listed addObject:Text(tab.id)];
			[found addObject:IsFavorite(tab) ? @[tab] : @[tab, space]];
		}
	}
	// Favorites, which are in no Space.
	if (!only) for (Tab tab in TabsOf(window)) if (IsFavorite(tab) && ![listed containsObject:Text(tab.id)]) [found addObject:@[tab]];
	NSMutableArray *described = [NSMutableArray new];
	OverTurns(found, 0, reply, ^BOOL(NSArray *one) {
		[described addObject:TabNote(one.firstObject, one.count > 1 ? one[1] : nil, ArcModWindowOf(window))];
		return wanted();
	}, ^{ if (described.count == found.count) reply(@{@"window": Text(window.id), @"incognito": @(window.isIncognito), @"tabs": described}, nil); });
}

static void ShowTab(Arguments *arguments, ArcModWanted wanted, ArcModReply reply) {
	FindTab(arguments[@"tab"], arguments[@"window"], wanted, reply, ^(Window window, Tab tab) {
		NSString *item = tab.id, *in = window.id;
		NSWindow *shown = ArcModWindowOf(window);
		BOOL (^selected)(Window) = ^BOOL(Window now) { return [ShownTab(now).id isEqualToString:item]; };
		NSDictionary *(^result)(void) = ^{
			NSMutableDictionary *note = [@{@"window": Text(in), @"tab": item} mutableCopy];
			note[@"targetId"] = [ArcModPageOf(tab) arcmodTargetID];
			return note;
		};
		if (!selected(window)) {
			NSString *open = BarUsed(window);
			if (open) return reply(nil, open);
			[tab select:CommandFor(tab)];
		}
		NSString *late = @"Arc didn't show that tab.";
		// Arc selects it at once and puts up its page in a later turn. An item that isn't a web page never gets one.
		AnswerOnce(in, ^BOOL(Window now) { return selected(now) && ArcModPageIsShown(ArcModPageOf(tab), shown); }, result, late, ^(NSDictionary *note, NSString *failure) {
			if (failure == late && selected(WindowWithID(in))) reply(result(), nil);
			else reply(note, failure);
		});
	});
}

static void CloseTab(Arguments *arguments, ArcModWanted wanted, ArcModReply reply) {
	FindTab(arguments[@"tab"], arguments[@"window"], wanted, reply, ^(Window window, Tab tab) {
		// Arc's own way of closing would take these out of the sidebar for good (measured).
		if (![tab.location isEqualToString:@"unpinned"]) return reply(nil, [PlaceOf(tab) isEqualToString:@"other"] ? @"ArcMod can't tell where that tab is in the sidebar, so it doesn't close it." : @"That tab is pinned or a favorite. Closing it here would remove it from the sidebar, so ArcMod doesn't. tab.unpin first if that's what you want.");
		NSString *item = tab.id;
		// Another tab comes up in place of the one shown, which closes an open command bar (measured).
		NSString *open = BarOpenOver(item);
		if (open) return reply(nil, open);
		[tab close:CommandFor(tab)];
		AnswerOnce(window.id, ^BOOL(Window now) { return !TabWithID(TabsOf(now), item); }, nil, @"The tab is still open. The page may be asking whether to leave.", reply);
	});
}

// Shows again what a window shows now, or nil if that's no tab. A favorite is in no Space, so going back to one leaves the Space as it is.
static dispatch_block_t WayBack(Window window) {
	Tab tab = ShownTab(window);
	Space space = ShownSpace(window);
	if (!tab.id.length) return nil;
	return ^{
		if (![ShownSpace(window).id isEqualToString:space.id]) [space focus:CommandFor(space)];
		[tab select:CommandFor(tab)];
	};
}

static NSMenuItem *ItemTitled(NSMenu *menu, NSString *title) {
	for (NSMenuItem *item in menu.itemArray) if ([item.title isEqualToString:title]) return item;
	return nil;
}
static BOOL Perform(NSMenuItem *item) {
	[item.menu update];
	if (!item.enabled) return NO;
	[item.menu performActionForItemAtIndex:[item.menu indexOfItem:item]];
	return YES;
}

// Arc's menu for the split view a tab is in, or nil. A split view is an item of the sidebar that holds its tabs, like a folder, and only its menu
// has this first item.
static NSMenu *SplitMenu(Window window, Tab tab, NSString **error) {
	NSString *holder = ArcModParentOf(tab);
	NSMenu *menu = holder.length ? ArcModMenuFor(ArcModWindowOf(window), holder) : nil;
	if (!menu.numberOfItems) *error = @"ArcMod can't tell whether that tab is in a split view.";
	return ItemTitled(menu, @"Separate All Tabs") ? menu : nil;
}

// The one Space a tab is in, or nil.
static Space SpaceOf(Window window, NSString *item) {
	Space only;
	for (Space space in SpacesOf(window)) {
		if (!TabWithID(TabsIn(space, window), item)) continue;
		if (only) return nil;
		only = space;
	}
	return only;
}

// The tabs of the split view one is in, in the sidebar's order.
static NSArray<Tab> *Panes(Window window, Tab tab) {
	NSString *split = ArcModParentOf(tab);
	NSMutableArray<Tab> *panes = [NSMutableArray new];
	for (Tab one in TabsIn(SpaceOf(window, tab.id), window)) if ([ArcModParentOf(one) isEqualToString:split]) [panes addObject:one];
	return panes;
}

// Why ArcMod doesn't leave the tab a window shows, not even for a moment: Arc would bring up its player or a picture-in-picture window, and after a
// visit that ends in the same turn it stays there (measured). Builds a menu, so not while the command bar is open.
static NSString *Playing(Window window) {
	Tab shown = ShownTab(window);
	NSString *error;
	NSArray<Tab> *tabs = @[shown];
	if (!IsFavorite(shown) && SplitMenu(window, shown, &error)) {
		tabs = Panes(window, shown);
		if (!tabs.count) error = @"ArcMod can't tell which tabs are on the screen.";
	}
	if (error) return error;
	for (Tab one in tabs) {
		ArcModShown plays = ArcModPagePlays(ArcModPageOf(one));
		if (plays == ArcModShownYes) return @"The tab on the screen is playing something, and Arc would bring up its player or a picture-in-picture window. Try again later, or use tab.show.";
		if (plays == ArcModShownUnknown) return @"ArcMod can't tell whether the tab on the screen is playing something.";
	}
	return nil;
}

// Some of Arc's commands only work on the tab a window shows. This selects one, runs `then`, and goes back, all in one turn, so nothing else is
// drawn. The page on the screen does get blur and visibilitychange events. Returns why not, before anything changed.
static NSString *Visit(Window window, Tab tab, dispatch_block_t then) {
	dispatch_block_t back = WayBack(window);
	if (!back) return @"That window shows no tab to go back to. Use tab.show.";
	BOOL away = ![ShownTab(window).id isEqualToString:tab.id];
	NSString *playing = away ? Playing(window) : nil;
	if (playing) return playing;
	@try {
		if (away) [tab select:CommandFor(tab)];
		if (then) then();
	} @finally {
		if (away) back();
	}
	return nil;
}

static void LoadTab(Arguments *arguments, ArcModWanted wanted, ArcModReply reply) {
	FindTab(arguments[@"tab"], arguments[@"window"], wanted, reply, ^(Window window, Tab tab) {
		if (!ArcModPageOf(tab)) {
			NSString *refusal = Busy(window) ?: Visit(window, tab, nil);
			if (refusal) return reply(nil, refusal);
		}
		__block NSString *target;
		AnswerOnce(window.id, ^BOOL(__unused Window now) { return (target = [ArcModPageOf(tab) arcmodTargetID]) != nil; }, ^{ return @{@"targetId": target}; }, @"Arc didn't load that tab.", reply);
	});
}

static void SetPinned(Arguments *arguments, BOOL pin, ArcModWanted wanted, ArcModReply reply) {
	FindTab(arguments[@"tab"], arguments[@"window"], wanted, reply, ^(Window window, Tab tab) {
		NSString *item = tab.id, *after = pin ? @"pinned" : @"unpinned";
		if (IsFavorite(tab)) return reply(nil, @"That tab is a favorite.");
		if (![tab.location isEqualToString:after]) {
			NSString *refusal = Busy(window);
			// Arc would pin or unpin the whole split view (measured).
			if (!refusal && SplitMenu(window, tab, &refusal)) refusal = @"That tab is in a split view, and Arc would do this to all of its tabs. tab.unsplit first.";
			__block BOOL sent = NO;
			if (!refusal) refusal = Visit(window, tab, ^{ sent = Send(window, @"toggleSelectedItemsPinned:"); });
			if (refusal) return reply(nil, refusal);
			if (!sent) return reply(nil, @"That window can't pin tabs.");
		}
		AnswerOnce(window.id, ^BOOL(Window now) { return [TabWithID(TabsOf(now), item).location isEqualToString:after]; }, nil, @"Arc didn't change the tab.", reply);
	});
}
static void PinTab(Arguments *arguments, ArcModWanted wanted, ArcModReply reply) { SetPinned(arguments, YES, wanted, reply); }
static void UnpinTab(Arguments *arguments, ArcModWanted wanted, ArcModReply reply) { SetPinned(arguments, NO, wanted, reply); }

static void MoveTab(Arguments *arguments, ArcModWanted wanted, ArcModReply reply) {
	FindTab(arguments[@"tab"], arguments[@"window"], wanted, reply, ^(Window window, Tab tab) {
		NSString *error;
		Space space = SpaceIn(window, arguments[@"space"], &error);
		if (!space) return reply(nil, error);
		if (IsFavorite(tab)) return reply(nil, @"That tab is a favorite, which is in no Space.");
		NSString *item = tab.id, *to = space.id;
		Space from = SpaceOf(window, item);
		if (![from.id isEqualToString:to]) {
			NSString *mine = from ? ArcModProfileOf(from) : nil, *theirs = ArcModProfileOf(space);
			if (!mine || !theirs) return reply(nil, @"ArcMod can't tell which profiles those Spaces use, so it doesn't move the tab.");
			if (![mine isEqualToString:theirs]) return reply(nil, @"That Space uses another profile. Arc asks the user before it moves a tab there, so ArcMod doesn't.");
			NSString *refusal = Busy(window);
			// It would stay behind as a split view of one tab (measured).
			if (!refusal && SplitMenu(window, tab, &refusal) && Panes(window, tab).count < 3) refusal = @"That tab and one other are a split view, and Arc would leave a split view with one tab. tab.unsplit first.";
			if (refusal) return reply(nil, refusal);
			// Arc lists every Space, in order, and then "New Space…". Two may have the same name, so go by the place and check the name.
			NSArray<Space> *all = SpacesOf(window);
			NSMutableArray<NSMenuItem *> *places = [NSMutableArray new];
			// The menu may own what its items call.
			__attribute__((objc_precise_lifetime)) NSMenu *menu = ArcModMenuFor(ArcModWindowOf(window), item);
			for (NSMenuItem *one in ItemTitled(menu, @"Move to").submenu.itemArray) if (!one.separatorItem) [places addObject:one];
			NSUInteger place = [[(NSArray *)all valueForKey:@"id"] indexOfObject:to];
			if (places.count != all.count + 1 || ![places[place].title isEqualToString:NameOf(space, all)] || !Perform(places[place])) return reply(nil, @"Arc doesn't offer to move that tab there.");
		}
		AnswerOnce(window.id, ^BOOL(Window now) { return [SpaceOf(now, item).id isEqualToString:to]; }, nil, @"Arc didn't move the tab.", reply);
	});
}

// Goes back unless the window shows something else by now, which was the user's doing or another agent's.
static void GoBackFrom(NSString *item, NSString *in, dispatch_block_t back) {
	if (back && [ShownTab(WindowWithID(in)).id isEqualToString:item]) back();
}

static void SplitTab(Arguments *arguments, ArcModWanted wanted, ArcModReply reply) {
	FindTab(arguments[@"tab"], arguments[@"window"], wanted, reply, ^(Window first, Tab one) {
		NSString *item = one.id, *in = first.id;
		FindTab(arguments[@"with"], in, wanted, reply, ^(Window window, Tab with) {
			Tab tab = TabWithID(TabsOf(window), item);
			if (!tab) return reply(nil, @"That tab closed.");
			if ([with.id isEqualToString:item]) return reply(nil, @"Both are the same tab.");
			NSWindow *shown = ArcModWindowOf(window);
			BOOL (^both)(Window) = ^BOOL(__unused Window now) { return ArcModPageIsShown(ArcModPageOf(tab), shown) && ArcModPageIsShown(ArcModPageOf(with), shown); };
			dispatch_block_t back;
			if (!both(window)) {
				NSString *refusal = Busy(window);
				if (refusal) return reply(nil, refusal);
				// With any other two, Arc moves one to the other's place, or a copy of it (measured).
				for (NSString *which in @[@"tab", @"with"]) {
					NSString *place = PlaceOf([which isEqualToString:@"tab"] ? tab : with);
					// By its argument: a title is the page's text, and errors are ArcMod's.
					if (![place isEqualToString:@"today"]) return reply(nil, [NSString stringWithFormat:@"The tab in “%@” is %@. ArcMod only puts two Today tabs of one Space side by side, because Arc would move or copy this one.", which, @{@"pinned": @"pinned", @"favorite": @"a favorite"}[place] ?: @"in a place ArcMod doesn't know"]);
				}
				NSString *home = SpaceOf(window, item).id;
				if (!home || ![home isEqualToString:SpaceOf(window, with.id).id]) return reply(nil, @"Those tabs are in different Spaces, and Arc would move one of them. ArcMod only puts two Today tabs of one Space side by side.");
				if (SplitMenu(window, tab, &refusal)) refusal = @"That tab is in another split view. tab.unsplit first.";
				if (refusal) return reply(nil, refusal);
				back = WayBack(window);
				BOOL opens = NO;
				@try {
					[with select:CommandFor(with)];
					__attribute__((objc_precise_lifetime)) NSMenu *menu = ArcModMenuFor(shown, item);
					NSMenuItem *open = ItemTitled(menu, @"Open in Split View");
					opens = open && Perform(open);
				} @finally {
					if (!opens) GoBackFrom(with.id, in, back);
				}
				if (!opens) return reply(nil, @"Arc doesn't offer to open that tab in a split view.");
			}
			AnswerOnce(in, both, nil, @"Arc didn't open the split view.", ^(NSDictionary *result, NSString *failure) {
				if (failure) Guarded(nil, ^{ GoBackFrom(with.id, in, back); });
				reply(result, failure);
			});
		});
	});
}

// Whether a menu says this title, which Arc shortens with "…" if it's long.
static BOOL IsTitle(NSString *said, NSString *title) {
	if ([said isEqualToString:title]) return YES;
	NSRange cut = [said rangeOfString:@"…"];
	if (cut.location == NSNotFound) return NO;
	NSString *start = [said substringToIndex:cut.location], *end = [said substringFromIndex:NSMaxRange(cut)];
	// Nothing starts or ends with an empty string, says Foundation.
	return title.length >= start.length + end.length && (!start.length || [title hasPrefix:start]) && (!end.length || [title hasSuffix:end]);
}

static void UnsplitTab(Arguments *arguments, ArcModWanted wanted, ArcModReply reply) {
	FindTab(arguments[@"tab"], arguments[@"window"], wanted, reply, ^(Window window, Tab tab) {
		NSString *error = Busy(window), *item = tab.id, *split = ArcModParentOf(tab);
		if (error) return reply(nil, error);
		__attribute__((objc_precise_lifetime)) NSMenu *menu = SplitMenu(window, tab, &error);
		if (!menu) return reply(nil, error ?: @"That tab isn't in a split view.");
		// The menu has a submenu for each tab, in the sidebar's order. Two may have the same title, so go by the place; the titles only have to agree.
		NSArray<Tab> *panes = Panes(window, tab);
		NSMutableArray<NSMenuItem *> *offers = [NSMutableArray new];
		for (NSMenuItem *one in menu.itemArray) if (ItemTitled(one.submenu, @"Separate from Split View")) [offers addObject:one];
		BOOL agree = offers.count == panes.count;
		NSMenuItem *mine;
		for (NSUInteger i = 0; agree && i < panes.count; i++) {
			agree = IsTitle(offers[i].title, panes[i].title);
			if ([panes[i].id isEqualToString:item]) mine = ItemTitled(offers[i].submenu, @"Separate from Split View");
		}
		if (!agree || !mine || !Perform(mine)) return reply(nil, @"Arc doesn't offer to separate that tab.");
		AnswerOnce(window.id, ^BOOL(Window now) {
			Tab apart = TabWithID(TabsOf(now), item);
			NSString *holder = apart ? ArcModParentOf(apart) : nil;
			return holder && ![holder isEqualToString:split];
		}, nil, @"Arc didn't separate the split view.", reply);
	});
}

static void OpenSettings(__unused Arguments *arguments, __unused ArcModWanted wanted, ArcModReply reply) {
	gOpenSettings();
	AnswerOnce(nil, ^BOOL(__unused Window none) { return gSettingsShown(); }, nil, @"ArcMod's settings didn't open.", reply);
}

static void ListActions(Arguments *arguments, __unused ArcModWanted wanted, ArcModReply reply);

typedef struct { NSString *name, *title, *help, *needs, *takes; void (*run)(Arguments *, ArcModWanted, ArcModReply); } Action;
// `needs` and `takes` are the arguments it must and may have. All are text.
static const Action kActions[] = {
	{@"actions.list", @"List actions", @"Lists every action with its arguments, and every event.", nil, nil, ListActions},
	{@"window.list", @"List windows", @"Lists the windows, the front one first, with their Spaces, the Space and tab each shows, and whether its sidebar is shown.", nil, nil, ListWindows},
	{@"window.new", @"New window", @"Opens a window.", nil, nil, NewWindow},
	{@"space.show", @"Show a Space", @"Switches a window to a Space.", @"space", @"window", ShowSpace},
	{@"sidebar.show", @"Show the sidebar", @"Shows a window's sidebar; does nothing if it's shown already.", nil, @"window", ShowSidebar},
	{@"sidebar.hide", @"Hide the sidebar", @"Hides a window's sidebar; does nothing if it's hidden already.", nil, @"window", HideSidebar},
	{@"tab.list", @"List tabs", @"Lists a window's tabs with title, address, place in the sidebar (favorite, pinned, today or other), whether it's shown, and target ID if it's loaded.", nil, @"window space", ListTabs},
	{@"tab.show", @"Show a tab", @"Brings a tab to the front of its window, loads it if needed, and gives its target ID. One without a page, such as a tab that failed to load, is shown without.", @"tab", @"window", ShowTab},
	{@"tab.load", @"Load a tab", @"Loads a tab without showing it, and gives its target ID. Not while the tab on the screen plays with sound.", @"tab", @"window", LoadTab},
	{@"tab.close", @"Close a tab", @"Closes a tab, but not a pinned one or a favorite.", @"tab", @"window", CloseTab},
	{@"tab.pin", @"Pin a tab", @"Pins a tab in its Space, but not one in a split view.", @"tab", @"window", PinTab},
	{@"tab.unpin", @"Unpin a tab", @"Moves a pinned tab to Today, but not one in a split view.", @"tab", @"window", UnpinTab},
	{@"tab.move", @"Move a tab", @"Moves a tab to another Space of the same profile, but not a favorite. If the window shows that tab, it goes to the other Space with it, as in Arc. A tab in a split view leaves the split; of a split view with two tabs, neither moves.", @"tab space", @"window", MoveTab},
	{@"tab.split", @"Open a split view", @"Shows a tab beside another one in a split view. Only two Today tabs of one Space: not pinned ones, favorites or tabs of different Spaces.", @"tab with", @"window", SplitTab},
	{@"tab.unsplit", @"Take a tab out of its split view", @"Separates a tab from the split view it's in; no tab closes.", @"tab", @"window", UnsplitTab},
	{@"settings.open", @"Open ArcMod's settings", @"Opens Settings at ArcMod.", nil, nil, OpenSettings},
};
static const size_t kActionCount = sizeof(kActions) / sizeof(*kActions);

typedef struct { NSString *name, *help; } Event;
static const Event kEvents[] = {
	{@"window.opened", @"A window opened."},
	{@"window.closed", @"A window closed."},
	{@"window.focused", @"Another window is in front now."},
	{@"space.shown", @"A window shows another Space."},
	{@"space.added", @"A Space was added."},
	{@"space.removed", @"A Space was removed."},
	{@"space.renamed", @"A Space has another name."},
	{@"sidebar.shown", @"A window's sidebar was shown."},
	{@"sidebar.hidden", @"A window's sidebar was hidden."},
	{@"tab.shown", @"A window shows another tab."},
};
static const size_t kEventCount = sizeof(kEvents) / sizeof(*kEvents);

static NSArray<NSString *> *Words(NSString *text) { return text.length ? [text componentsSeparatedByString:@" "] : @[]; }

static NSString *Meaning(NSString *argument) {
	return @{
		@"window": @"A window's ID from window.list. The front window if left out.",
		@"space": @"A Space's name or ID from window.list.",
		@"tab": @"A tab's ID from tab.list, or its target ID.",
		@"with": @"The tab to put it beside, by the same kinds of ID.",
	}[argument];
}

static void ListActions(__unused Arguments *arguments, __unused ArcModWanted wanted, ArcModReply reply) {
	NSMutableArray *all = [NSMutableArray new];
	for (size_t i = 0; i < kActionCount; i++) {
		Action action = kActions[i];
		NSMutableDictionary *properties = [NSMutableDictionary new];
		for (NSString *one in [Words(action.needs) arrayByAddingObjectsFromArray:Words(action.takes)]) properties[one] = @{@"type": @"string", @"minLength": @1, @"description": Meaning(one)};
		[all addObject:@{@"name": action.name, @"title": action.title, @"help": action.help,
			@"arguments": @{@"type": @"object", @"properties": properties, @"required": Words(action.needs), @"additionalProperties": @NO}}];
	}
	NSMutableArray *events = [NSMutableArray new];
	for (size_t i = 0; i < kEventCount; i++) [events addObject:@{@"name": kEvents[i].name, @"help": kEvents[i].help}];
	reply(@{@"actions": all, @"events": events}, nil);
}

// What's wrong with the arguments, or nil.
static NSString *Refusal(Action action, NSDictionary *arguments) {
	NSArray *needs = Words(action.needs), *takes = Words(action.takes);
	for (NSString *one in needs) if (!arguments[one]) return [NSString stringWithFormat:@"%@ needs “%@”.", action.name, one];
	for (id one in arguments) {
		if (![needs containsObject:one] && ![takes containsObject:one]) return [NSString stringWithFormat:@"%@ doesn't take “%@”.", action.name, one];
		if (![arguments[one] isKindOfClass:NSString.class] || ![arguments[one] length]) return [NSString stringWithFormat:@"“%@” has to be text.", one];
	}
	return nil;
}

static void Look(void);
static void Call(NSString *name, NSDictionary *arguments, ArcModReply reply, ArcModWanted wanted) {
	for (size_t i = 0; i < kActionCount; i++) {
		if (![kActions[i].name isEqualToString:name]) continue;
		NSString *refusal = Refusal(kActions[i], arguments ?: @{});
		if (refusal) return reply(nil, refusal);
		return kActions[i].run(arguments ?: @{}, wanted, ^(NSDictionary *result, NSString *error) {
			reply(result, error);
			// By itself: an exception here is no failure of the action, which would undo it.
			Guarded(nil, ^{ Look(); });
		});
	}
	reply(nil, @"ArcMod has no such action. actions.list gives them.");
}

#pragma mark - Events

// Arc posts nothing when a Space, tab or sidebar changes, so ArcMod looks twice a second, only while a connection wants events.
static NSTimer *gLooking;
static NSArray<NSDictionary *> *gSeen;

static NSArray<NSDictionary *> *Snapshot(void) {
	NSMutableArray *all = [NSMutableArray new];
	for (Window window in Windows()) {
		NSMutableDictionary *note = [WindowNote(window) mutableCopy];
		note[@"title"] = ShownTab(window).title;
		note[@"url"] = ShownTab(window).URL;
		[all addObject:note];
	}
	return all;
}

static NSDictionary *ByID(NSArray<NSDictionary *> *all, NSString *key) {
	NSMutableDictionary *found = [NSMutableDictionary new];
	for (NSDictionary *one in all) found[one[key]] = one;
	return found;
}

static void Tell(NSString *name, NSDictionary *window, NSDictionary *more) {
	NSMutableDictionary *data = [@{@"window": window[@"window"], @"incognito": window[@"incognito"]} mutableCopy];
	[data addEntriesFromDictionary:more ?: @{}];
	[Engine() arcmodSendEvent:name data:data];
}

static BOOL Differ(id one, id other) { return one != other && ![one isEqual:other]; }

static void Look(void) {
	if (!gLooking) return;
	NSArray<NSDictionary *> *before = gSeen, *now = Snapshot();
	gSeen = now;
	if (!before) return; // the first look
	NSDictionary *old = ByID(before, @"window"), *new = ByID(now, @"window");
	for (NSDictionary *window in before) if (!new[window[@"window"]]) Tell(@"window.closed", window, nil);
	for (NSDictionary *window in now) {
		NSDictionary *was = old[window[@"window"]];
		NSDictionary *spaces = ByID(window[@"spaces"], @"space");
		if (!was) {
			Tell(@"window.opened", window, nil);
			continue;
		}
		NSDictionary *hadSpaces = ByID(was[@"spaces"], @"space");
		for (NSDictionary *space in was[@"spaces"]) if (!spaces[space[@"space"]]) Tell(@"space.removed", window, space);
		for (NSDictionary *space in window[@"spaces"]) {
			NSDictionary *had = hadSpaces[space[@"space"]];
			if (!had) Tell(@"space.added", window, space);
			else if (Differ(had[@"name"], space[@"name"])) Tell(@"space.renamed", window, space);
		}
		if (window[@"space"] && Differ(was[@"space"], window[@"space"])) Tell(@"space.shown", window, spaces[window[@"space"]] ?: @{@"space": window[@"space"]});
		if (was[@"sidebar"] && window[@"sidebar"] && Differ(was[@"sidebar"], window[@"sidebar"])) Tell([window[@"sidebar"] boolValue] ? @"sidebar.shown" : @"sidebar.hidden", window, nil);
		if (window[@"tab"] && Differ(was[@"tab"], window[@"tab"])) {
			NSMutableDictionary *tab = [@{@"tab": window[@"tab"], @"title": Text(window[@"title"]), @"url": Text(window[@"url"])} mutableCopy];
			// Its page may still be on its way.
			tab[@"targetId"] = [ArcModPageOf(TabWithID(TabsOf(WindowWithID(window[@"window"])), window[@"tab"])) arcmodTargetID];
			Tell(@"tab.shown", window, tab);
		}
	}
	if (now.count && before.count && Differ(before.firstObject[@"window"], now.firstObject[@"window"])) Tell(@"window.focused", now.firstObject, nil);
}

static void WantEvents(BOOL wanted) {
	[gLooking invalidate];
	gLooking = nil;
	gSeen = nil;
	if (!wanted) return;
	dispatch_block_t look = ^{ Guarded(nil, ^{ Look(); }); };
	gLooking = [NSTimer timerWithTimeInterval:kEventsEvery repeats:YES block:^(__unused NSTimer *timer) { look(); }];
	gLooking.tolerance = kEventsEvery / 5;
	[NSRunLoop.mainRunLoop addTimer:gLooking forMode:NSRunLoopCommonModes];
	look();
}

NSString *ArcModInstallBrowserActions(void (*openSettings)(void), BOOL (*settingsShown)(void)) {
	Class engine = NSClassFromString(@"ArcWebContents");
	for (NSString *method in @[@"arcmodSetCallHandler:", @"arcmodSetEventsWantedHandler:", @"arcmodSendEvent:data:", @"arcmodPageWithTargetID:"])
		if (![engine respondsToSelector:NSSelectorFromString(method)]) return @"this engine has no way for them";
	if (![engine instancesRespondToSelector:@selector(arcmodTargetID)]) return @"this engine has no way for them";
	if (!ArcModFindPages()) return @"can't find tabs' pages in this Arc or engine";
	gOpenSettings = openSettings;
	gSettingsShown = settingsShown;
	[Engine() arcmodSetCallHandler:^(NSString *name, NSDictionary *arguments, ArcModReply reply, ArcModWanted wanted) { Call(name, arguments, reply, wanted); }];
	[Engine() arcmodSetEventsWantedHandler:^(BOOL wanted) { WantEvents(wanted); }];
	return nil;
}
