// Loaded into the test build only (tools/live/harness.ts), never into an installed ArcMod.
// It reports what is on screen and presses menu items, so tests can check what a person would see.
// Commands arrive as JSON in $ARCMOD_PROBE/in and answers go to $ARCMOD_PROBE/out, one at a time.
// The test build gets a clipboard of its own, and page context menus are answered without opening.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <dlfcn.h>
#import <objc/message.h>
#import <objc/runtime.h>
#import "entry-probe.h"

@protocol TestBoosts
- (void)registerStylesheet:(NSString *)source withIdentifier:(NSString *)identifier forHostPattern:(NSString *)host;
- (void)registerScript:(NSString *)source withIdentifier:(NSString *)identifier forHostPattern:(NSString *)host;
- (void)unregisterStylesheet:(NSString *)identifier;
- (void)unregisterScript:(NSString *)identifier;
@end

// The probe's execute javascript command, and the answer Arc gave it.
static NSScriptCommand *javascriptCommand;
static NSDictionary *javascriptAnswer;
static void (*resumeCommand)(id, SEL, id);
// Arc answers once, empty, while the command starts; ArcMod holds that answer back. Only later answers count.
static BOOL javascriptStarting;
static void noteResumedCommand(NSScriptCommand *self, SEL command, id result) {
  if (self == javascriptCommand && !javascriptAnswer && !javascriptStarting) {
    javascriptAnswer = @{@"done": @YES, @"value": [result isKindOfClass:NSString.class] ? result : [result description] ?: @"",
      @"error": self.scriptErrorString ?: @"", @"number": @(self.scriptErrorNumber)};
  }
  resumeCommand(self, command, result);
}

static NSString *folder;
static NSString *armedItem;          // the context menu item to press next, or nil to only list them
static NSMutableArray *menuItems;    // what the last context menu offered
static NSString *menuResult = @"none";
static NSWindow *focusedWindow, *mainWindow;

static NSPasteboard *testPasteboard(id self, SEL command) {
  static NSPasteboard *board;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ board = [NSPasteboard pasteboardWithUniqueName]; });
  return board;
}

// When Arc asks the engine for the most visited sites (to build the command bar's suggestions), and how many it got.
static NSInteger topSitesCalls, topSitesCount = -1;
static void (*getTopSites)(id, SEL, void (^)(NSArray *));
static void logTopSites(id self, SEL command, void (^completion)(NSArray *)) {
  topSitesCalls++;
  void (^original)(NSArray *) = [completion copy];
  getTopSites(self, command, ^(NSArray *sites) {
    topSitesCount = (NSInteger)sites.count;
    if (original) original(sites);
  });
}
static void watchTopSites(void) {
  static BOOL tried;
  if (tried) return;
  tried = YES;
  Method method = class_getInstanceMethod(NSClassFromString(@"ArcBrowserContextHistory"), NSSelectorFromString(@"getTopSitesFromHistory:"));
  if (method && strcmp(method_getTypeEncoding(method), "v24@0:8@?16") == 0)
    getTopSites = (void (*)(id, SEL, void (^)(NSArray *)))method_setImplementation(method, (IMP)logTopSites);
}

// The menu bar, or with menu "dock" the one macOS asks the app for when someone right-clicks its Dock icon.
static NSMenu *askedMenu(NSDictionary *request) {
  return [request[@"menu"] isEqual:@"dock"] ? [NSApp.delegate applicationDockMenu:NSApp] : NSApp.mainMenu;
}

static BOOL walk(NSMenu *menu, NSString *prefix, NSString *wanted, NSMutableArray *found) {
  if ([menu.delegate respondsToSelector:@selector(menuNeedsUpdate:)]) [menu.delegate menuNeedsUpdate:menu];
  [menu update];
  for (NSInteger i = 0; i < menu.numberOfItems; i++) {
    NSMenuItem *item = [menu itemAtIndex:i];
    if (item.separatorItem || item.hidden) continue;
    NSString *path = [prefix stringByAppendingString:item.title];
    if (item.submenu) {
      if (walk(item.submenu, [path stringByAppendingString:@" > "], wanted, found)) return YES;
    } else if (!wanted) {
      [found addObject:@{@"path": path, @"enabled": @(item.enabled)}];
    } else if ([path isEqual:wanted] && item.enabled) {
      [menu performActionForItemAtIndex:i];
      return YES;
    }
  }
  return NO;
}

static void popUpContextMenu(NSMenu *menu, SEL command, id event, id view, id font, id extra) {
  menuItems = [NSMutableArray new];
  NSString *wanted = armedItem;
  armedItem = nil;
  noteMenu(menu);
  walk(menu, @"", nil, menuItems);
  menuResult = wanted ? @"pressing" : @"listed";
  // Chromium turns "Copy Link to Highlight" on while the menu is open, once the page has made the link.
  BOOL pressed = wanted && walk(menu, @"", wanted, nil);
  for (int tries = 0; wanted && !pressed && tries < 20; tries++) {
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    pressed = walk(menu, @"", wanted, nil);
  }
  if (wanted) menuResult = pressed ? @"pressed" : @"missing";
}

static BOOL isFocused(NSWindow *self, SEL command) { return self == focusedWindow; }
static BOOL isActive(id self, SEL command) { return YES; }
static NSWindow *focused(id self, SEL command) { return focusedWindow; }
static BOOL isMain(NSWindow *self, SEL command) { return self == mainWindow; }
static NSWindow *mainOne(id self, SEL command) { return mainWindow; }
static IMP replace(Class owner, SEL selector, IMP implementation) {
  return method_setImplementation(class_getInstanceMethod(owner, selector), implementation);
}
// The window that AppKit gives the keyboard to, also after focusWindow() says another one.
static NSWindow *(*realKeyWindow)(id, SEL);
static NSWindow *windowWithKeys(void) { return realKeyWindow ? realKeyWindow(NSApp, @selector(keyWindow)) : NSApp.keyWindow; }
// Puts the answers above in place of AppKit's own, or AppKit's back.
static void replaceFocus(BOOL on) {
  static BOOL replaced;
  static IMP own[5];
  if (on == replaced) return;
  Class owners[] = {NSWindow.class, NSWindow.class, NSApplication.class, NSApplication.class, NSApplication.class};
  SEL names[] = {@selector(isKeyWindow), @selector(isMainWindow), @selector(isActive), @selector(keyWindow), @selector(mainWindow)};
  IMP ours[] = {(IMP)isFocused, (IMP)isMain, (IMP)isActive, (IMP)focused, (IMP)mainOne};
  // With notice, as in focusWindow().
  for (NSString *key in @[@"keyWindow", @"mainWindow"]) [NSApp willChangeValueForKey:key];
  for (int i = 0; i < 5; i++) {
    IMP was = replace(owners[i], names[i], on ? ours[i] : own[i]);
    if (on) own[i] = was;
  }
  realKeyWindow = on ? (NSWindow *(*)(id, SEL))own[3] : NULL;
  for (NSString *key in @[@"keyWindow", @"mainWindow"]) [NSApp didChangeValueForKey:key];
  replaced = on;
}
// A new browser window comes to the front of an app that is active. In the background macOS sometimes leaves it behind the
// others, and then AppleScript's "front window" is another one. A window that's put behind another on purpose stays there.
static void (*showInFront[2])(NSWindow *, SEL, id);
static void (*orderWindow)(NSWindow *, SEL, NSWindowOrderingMode, NSInteger);
static BOOL putBehind;
static void noteOrder(NSWindow *self, SEL command, NSWindowOrderingMode place, NSInteger other) {
  if (place == NSWindowBelow && other > 0) putBehind = YES;
  orderWindow(self, command, place, other);
}
static void showAsActive(NSWindow *self, SEL command, id sender) {
  BOOL shown = self.visible;
  putBehind = NO;
  showInFront[command == @selector(orderFront:)](self, command, sender);
  if (!shown && self.visible && !putBehind && [NSStringFromClass(self.class) isEqual:@"Arc.BrowserWindow"]) [self orderFrontRegardless];
}
// The first view of this kind on screen, in or under this one.
static id shownView(NSView *view, BOOL (^wanted)(NSView *)) {
  if (!view || view.hiddenOrHasHiddenAncestor) return nil;
  if (wanted(view)) return view;
  for (NSView *child in view.subviews) { id found = shownView(child, wanted); if (found) return found; }
  return nil;
}
static id textField(NSWindow *window) {
  return shownView(window.contentView, ^BOOL(NSView *view) { return ([view isKindOfClass:NSTextField.class] && ((NSTextField *)view).editable) || ([view isKindOfClass:NSTextView.class] && ((NSTextView *)view).editable); });
}

// The test build stays in the background, so its window is told it has focus. `wanted` is a window's class or title, or
// "question" for one that asks for text over the browser window.
static BOOL focusWindow(NSString *wanted) {
  NSWindow *next = nil, *browser = nil;
  for (NSWindow *window in NSApp.windows) {
    if (!window.visible) continue;
    NSString *name = NSStringFromClass(window.class);
    if ([name isEqual:@"Arc.BrowserWindow"]) browser = window;
    if ([wanted isEqual:@"question"] ? ![name isEqual:@"Arc.BrowserWindow"] && (window.sheet || window == NSApp.modalWindow || window.parentWindow) && textField(window) != nil : [name isEqual:wanted] || [window.title isEqual:wanted]) next = window;
  }
  if (!next && ![wanted isEqual:@"Arc.BrowserWindow"]) return NO;
  // The app observes these two, and AppKit throws when a value changes without notice.
  for (NSString *key in @[@"keyWindow", @"mainWindow"]) [NSApp willChangeValueForKey:key];
  if (next) focusedWindow = next;
  // As in AppKit, a sheet or panel has the keyboard while the window it belongs to stays the main one.
  mainWindow = focusedWindow.sheetParent ?: (focusedWindow.canBecomeMainWindow ? focusedWindow : browser);
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    replaceFocus(YES);
    orderWindow = (void (*)(NSWindow *, SEL, NSWindowOrderingMode, NSInteger))method_setImplementation(class_getInstanceMethod(NSWindow.class, @selector(orderWindow:relativeTo:)), (IMP)noteOrder);
    showInFront[0] = (void (*)(NSWindow *, SEL, id))method_setImplementation(class_getInstanceMethod(NSWindow.class, @selector(makeKeyAndOrderFront:)), (IMP)showAsActive);
    showInFront[1] = (void (*)(NSWindow *, SEL, id))method_setImplementation(class_getInstanceMethod(NSWindow.class, @selector(orderFront:)), (IMP)showAsActive);
  });
  for (NSString *key in @[@"keyWindow", @"mainWindow"]) [NSApp didChangeValueForKey:key];
  [NSNotificationCenter.defaultCenter postNotificationName:NSApplicationDidBecomeActiveNotification object:NSApp];
  [focusedWindow becomeKeyWindow];
  [mainWindow becomeMainWindow];
  return YES;
}

static void countViews(NSView *view, NSString *match, NSMutableArray *found) {
  if (view.hiddenOrHasHiddenAncestor) return;
  if ([NSStringFromClass(view.class) containsString:match]) {
    NSRect inWindow = [view convertRect:view.bounds toView:nil];
    [found addObject:@{@"class": NSStringFromClass(view.class), @"width": @(inWindow.size.width), @"height": @(inWindow.size.height)}];
  }
  for (NSView *child in view.subviews) countViews(child, match, found);
}

static void dismissDialogs(void) {
  for (NSWindow *window in NSApp.windows.copy) {
    NSWindow *sheet = window.attachedSheet ?: (NSApp.modalWindow == window ? window : nil);
    if ([window isKindOfClass:NSSavePanel.class] && window.visible) sheet = window;
    if (!sheet) continue;
    if ([sheet isKindOfClass:NSSavePanel.class]) [(NSSavePanel *)sheet cancel:nil];
    else if (window.attachedSheet) [window endSheet:sheet returnCode:NSModalResponseCancel];
    else [NSApp abortModal];
  }
}

#include "callback-probe.m"
// The colors a person would see in a window, as a grid of "rrggbb". An app may always look at its own windows. The
// function is gone from newer SDKs but not from macOS.
static NSArray *look(NSWindow *window) {
  static CGImageRef (*capture)(CGRect, uint32_t, uint32_t, uint32_t);
  if (!capture) capture = dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
  CGImageRef image = capture ? capture(CGRectNull, 1 << 3, (uint32_t)window.windowNumber, 1) : NULL;
  if (!image) return @[];
  enum { side = 24 };
  uint8_t pixels[side * side * 4] = {0};
  CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGContextRef context = CGBitmapContextCreate(pixels, side, side, 8, side * 4, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
  CGContextSetInterpolationQuality(context, kCGInterpolationNone);
  CGContextDrawImage(context, CGRectMake(0, 0, side, side), image);
  NSMutableArray *colors = [NSMutableArray new];
  for (int i = 0; i < side * side; i++) [colors addObject:[NSString stringWithFormat:@"%02x%02x%02x", pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2]]];
  CGContextRelease(context);
  CGColorSpaceRelease(space);
  CGImageRelease(image);
  return colors;
}

// Every icon the engine gave the app for a page: which page, and whether there was a picture.
static NSMutableArray *iconLog;
static void (*setFavicon)(id, SEL, NSImage *);
static void logFavicon(id self, SEL command, NSImage *image) {
  NSURL *url = [self valueForKey:@"url"];
  [iconLog addObject:@{@"page": url.absoluteString ?: @"", @"icon": @(image != nil)}];
  setFavicon(self, command, image);
}
static void (*setZoomLevel)(id, SEL, float);
static void logZoomLevel(id self, SEL command, float level) {
  [iconLog addObject:@{@"zoom": @(level)}];
  setZoomLevel(self, command, level);
}
// Every page that has an address, in the background too.
static NSHashTable *allPages;
static void (*setPageAddress)(id, SEL, NSURL *);
static void rememberPage(id self, SEL command, NSURL *url) {
  [allPages addObject:self];
  setPageAddress(self, command, url);
}
static void logFavicons(void) {
  Method method = class_getInstanceMethod(NSClassFromString(@"ArcWebContents"), NSSelectorFromString(@"setFavicon:"));
  if (iconLog || !method) return;
  iconLog = [NSMutableArray new];
  setFavicon = (void (*)(id, SEL, NSImage *))method_setImplementation(method, (IMP)logFavicon);
  Method address = class_getInstanceMethod(NSClassFromString(@"ArcWebContents"), NSSelectorFromString(@"setUrl:"));
  allPages = [NSHashTable weakObjectsHashTable];
  if (address) setPageAddress = (void (*)(id, SEL, NSURL *))method_setImplementation(address, (IMP)rememberPage);
  Method zoom = class_getInstanceMethod(NSClassFromString(@"ArcWebContents"), NSSelectorFromString(@"setZoomLevel:"));
  if (zoom) setZoomLevel = (void (*)(id, SEL, float))method_setImplementation(zoom, (IMP)logZoomLevel);
}

// A modal loop that's stopped without an event, unlike by a person's click, ends only when the next event comes.
static void endModalLoop(void) {
  [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:NO];
}

// Presses the button with this title in a window, through accessibility as VoiceOver would. Chrome's own dialogs
// have no AppKit buttons.
// AppKit's own alerts don't list their buttons to accessibility while they're modal, so look through the views too.
static BOOL clickButton(NSView *view, NSString *title) {
  if ([view isKindOfClass:NSButton.class] && [((NSButton *)view).title isEqual:title]) {
    [(NSButton *)view performClick:nil];
    endModalLoop();
    return YES;
  }
  for (NSView *child in view.subviews) if (clickButton(child, title)) return YES;
  return NO;
}

// SwiftUI's elements don't answer every one of these questions.
static NSString *controlText(id element, SEL question) {
  id answer = [element respondsToSelector:question] ? ((id (*)(id, SEL))objc_msgSend)(element, question) : nil;
  return [answer description] ?: @"";
}

static BOOL pressButton(id element, NSString *title, int depth) {
  if (!element || depth > 45) return NO;
  if ([@[NSAccessibilityButtonRole, NSAccessibilityCheckBoxRole, NSAccessibilityRadioButtonRole] containsObject:controlText(element, @selector(accessibilityRole))]) {
    NSString *name = controlText(element, @selector(accessibilityTitle));
    if (!name.length) name = controlText(element, @selector(accessibilityLabel));
    // After this answer: the press may open or close a window. Not on the main queue: a question that the app asks from
    // there keeps the queue waiting until it's answered, so the press would never come.
    if ([name isEqual:title] && [element respondsToSelector:@selector(accessibilityPerformPress)]) {
      CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{ [element accessibilityPerformPress]; endModalLoop(); });
      CFRunLoopWakeUp(CFRunLoopGetMain());
      return YES;
    }
  }
  NSArray *children = [element respondsToSelector:@selector(accessibilityChildren)] ? [element accessibilityChildren] : nil;
  for (id child in [children isKindOfClass:NSArray.class] ? children : @[]) if (pressButton(child, title, depth + 1)) return YES;
  return NO;
}

// What a window offers through accessibility: buttons, fields, pop-ups and texts, with where they are.
static void listControls(id element, NSMutableArray *found, int depth) {
  if (!element || depth > 45 || found.count > 400) return;
  if ([element isKindOfClass:NSView.class] && ((NSView *)element).hiddenOrHasHiddenAncestor) return;
  NSString *role = controlText(element, @selector(accessibilityRole));
  if ([@[NSAccessibilityButtonRole, NSAccessibilityTextFieldRole, NSAccessibilityPopUpButtonRole, NSAccessibilityStaticTextRole, NSAccessibilityRadioButtonRole, NSAccessibilityCheckBoxRole, NSAccessibilityMenuButtonRole] containsObject:role]) {
    [found addObject:@{@"role": role, @"class": NSStringFromClass([element class]), @"title": controlText(element, @selector(accessibilityTitle)), @"label": controlText(element, @selector(accessibilityLabel)),
      @"value": controlText(element, @selector(accessibilityValue)), @"enabled": @(![element respondsToSelector:@selector(isAccessibilityEnabled)] || [element isAccessibilityEnabled])}];
  }
  NSArray *children = [element respondsToSelector:@selector(accessibilityChildren)] ? [element accessibilityChildren] : nil;
  for (id child in [children isKindOfClass:NSArray.class] ? children : @[]) listControls(child, found, depth + 1);
}

// Pages the app gave its browser windows, and copies made by copyDuringChange.
static NSHashTable *givenPages;
static NSMutableArray *copies;

static id pageWithAddress(NSString *part) {
  for (id page in givenPages) if ([[[page valueForKey:@"url"] description] containsString:part]) return page;
  return nil;
}

// Gives the next pages Arc hands to a browser window to the wrong one instead: one that has closed, as if it closed just
// before, or one of another profile.
static NSDictionary *giveToWrongBrowser(NSInteger pages, BOOL otherProfile) {
  static void (*give)(id, SEL, id);
  static NSMutableSet *browsers;
  static NSInteger left;
  static BOOL wantsOtherProfile;
  SEL command = NSSelectorFromString(@"takeOwnershipOfWebContents:");
  id (^wrongBrowser)(id) = ^id(id right) {
    for (id browser in browsers) {
      BOOL open = [[browser valueForKey:@"isInitialized"] boolValue];
      if (wantsOtherProfile ? open && right && [browser valueForKey:@"context"] != [right valueForKey:@"context"] : !open) return browser;
    }
    return nil;
  };
  if (!give) {
    browsers = [NSMutableSet new];
    givenPages = [NSHashTable weakObjectsHashTable];
    Method method = class_getInstanceMethod(NSClassFromString(@"ArcBrowser"), command);
    give = (void (*)(id, SEL, id))method_setImplementation(method, imp_implementationWithBlock(^(id browser, id page) {
      [browsers addObject:browser];
      if (page) [givenPages addObject:page];
      id other = left > 0 ? wrongBrowser(browser) : nil;
      if (other) left--;
      give(other ?: browser, command, page);
    }));
  }
  NSInteger before = left;
  left = pages;
  wantsOtherProfile = otherProfile;
  return @{@"left": @(before), @"ready": wrongBrowser(nil) ? @YES : @NO};
}

// Copies a page the way Arc does for a split view, but while the window's tabs are changing: when the next tab opens.
static NSDictionary *copyDuringChange(NSString *address) {
  id page = pageWithAddress(address);
  __block id observer = [NSNotificationCenter.defaultCenter addObserverForName:@"ArcBrowserTabsChanged" object:nil queue:nil usingBlock:^(NSNotification *change) {
    if (!observer || ![change.userInfo[@"change"] isEqual:@"inserted"]) return;
    [NSNotificationCenter.defaultCenter removeObserver:observer];
    observer = nil;
    if (!copies) copies = [NSMutableArray new];
    id copy = ((id (*)(id, SEL))objc_msgSend)(page, NSSelectorFromString(@"clone"));
    if (copy) [copies addObject:copy];
  }];
  return @{@"found": page ? @YES : @NO};
}

static NSDictionary *browserState(id page) {
  SEL state = NSSelectorFromString(@"arcmodBrowserState");
  return ([page respondsToSelector:state] ? ((id (*)(id, SEL))objc_msgSend)(page, state) : nil) ?: @{};
}

// A new Chromium profile, its deletion with the engine call that Arc's settings use, and its logins in Safari's engine.
// Arc's own engine needs the object that the app started it with.
static id engineApplication;
static NSString *newProfile;
static NSNumber *safariStoreExists, *safariLogins; // nil: not looked yet
static NSString *safariPut; // how setting the last cookie went
static __weak id safariPage;                      // the page that last ran a script, held only by the app
static BOOL safariPageAnswered;
static NSArray *safariCookies;                    // each cookie's name, and its age in seconds
static NSInteger clearings = -1;                  // what the engine said it cleared since "listen"
static NSDictionary *safariData(NSDictionary *request) API_AVAILABLE(macos(14.0)) {
  id application = engineApplication ?: [NSClassFromString(@"ArcBrowserApplication") alloc];
  NSString *step = request[@"step"], *profile = request[@"profile"];
  if ([step isEqual:@"make"]) {
    SEL create = NSSelectorFromString(@"createBrowserContext:isHidden:type:completion:error:");
    if (![application respondsToSelector:create]) return @{};
    ((BOOL (*)(id, SEL, NSString *, BOOL, NSUInteger, void (^)(id), NSError **))objc_msgSend)(application, create, @"Live test", NO, 0, ^(id context) {
      newProfile = [[context valueForKey:@"id"] valueForKey:@"directoryBasename"];
    }, NULL);
  }
  if ([step isEqual:@"delete"]) {
    NSError *error = nil;  // Arc's own engine writes to it unasked
    return @{@"deleted": @(((BOOL (*)(id, SEL, NSString *, NSError **))objc_msgSend)(application, NSSelectorFromString(@"deleteBrowserContext:error:"), profile, &error))};
  }
  if ([step isEqual:@"listen"] && clearings < 0) {
    clearings = 0;
    [NSNotificationCenter.defaultCenter addObserverForName:@"ArcModBrowsingDataCleared" object:nil queue:nil usingBlock:^(NSNotification *note) { (void)note; clearings++; }];
  }
  // As if Chromium had deleted the last hour's site data, but kept its own cookies because they're older.
  if ([step isEqual:@"cleared"])
    [NSNotificationCenter.defaultCenter postNotificationName:@"ArcModBrowsingDataCleared" object:nil
      userInfo:@{@"profile": request[@"profile"], @"siteData": @YES, @"cache": @NO, @"since": [NSDate dateWithTimeIntervalSinceNow:-3600]}];
  // A cookie for the test site, as if it had been set `age` seconds ago.
  if ([step isEqual:@"put"]) {
    NSHTTPCookie *cookie = [NSHTTPCookie cookieWithProperties:@{NSHTTPCookieDomain: @"127.0.0.1", NSHTTPCookiePath: @"/", NSHTTPCookieName: request[@"name"], NSHTTPCookieValue: @"1",
      NSHTTPCookieExpires: [NSDate dateWithTimeIntervalSinceNow:86400], @"Created": @(CFAbsoluteTimeGetCurrent() - [request[@"age"] doubleValue])}];
    WKWebsiteDataStore *data = [WKWebsiteDataStore dataStoreForIdentifier:[[NSUUID alloc] initWithUUIDString:request[@"store"]]];
    safariPut = cookie ? @"WebKit hasn't answered" : @"it isn't a valid cookie";
    if (cookie) [data.httpCookieStore setCookie:cookie completionHandler:^{ (void)data; safariPut = @"done"; }];
  }
  if ([step isEqual:@"look"]) {
    safariStoreExists = safariLogins = nil;
    safariCookies = nil;
    NSUUID *store = [[NSUUID alloc] initWithUUIDString:request[@"store"]];
    (void)WKWebsiteDataStore.nonPersistentDataStore;  // until a process has made its first store, the next call crashes
    [WKWebsiteDataStore fetchAllDataStoreIdentifiers:^(NSArray<NSUUID *> *identifiers) {
      safariStoreExists = store && [identifiers containsObject:store] ? @YES : @NO; // @(a && b) would be the number 1
      // Asking for a store makes it, so only for one that's there. WebKit also can't delete one that somebody has open, so
      // not at all with `leave`.
      if (request[@"leave"] || (!safariStoreExists.boolValue && !request[@"make"])) { safariCookies = @[]; safariLogins = @0; return; }
      WKWebsiteDataStore *data = [WKWebsiteDataStore dataStoreForIdentifier:store];
      // Asked for its records first: until something starts a store's network process, WebKit says it has no cookies.
      [data fetchDataRecordsOfTypes:[NSSet setWithObject:WKWebsiteDataTypeCookies] completionHandler:^(NSArray<WKWebsiteDataRecord *> *records) { (void)records; [data.httpCookieStore getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
        (void)data;
        NSMutableArray *found = [NSMutableArray new];
        for (NSHTTPCookie *cookie in cookies) [found addObject:@{@"name": cookie.name, @"age": @(CFAbsoluteTimeGetCurrent() - [cookie.properties[@"Created"] doubleValue])}];
        safariCookies = found;
        safariLogins = @([[cookies valueForKey:@"name"] containsObject:@"login"]);
      }]; }];
    }];
  }
  NSArray *profiles = ((NSArray *(*)(id, SEL))objc_msgSend)(application, NSSelectorFromString(@"availableBrowserContextAttributes"));
  return @{@"profile": newProfile ?: @"", @"profiles": [profiles valueForKey:@"directoryBasename"] ?: @[], @"exists": safariStoreExists ?: NSNull.null, @"login": safariLogins ?: NSNull.null, @"cookies": safariCookies ?: @[], @"clearings": @(clearings), @"put": safariPut ?: @""};
}

static void addTexts(NSView *view, NSMutableArray *texts) {
  if ([view isKindOfClass:NSTextField.class] && ((NSTextField *)view).stringValue.length) [texts addObject:((NSTextField *)view).stringValue];
  for (NSView *child in view.subviews) addTexts(child, texts);
}

#include "engine-probe.m"

static NSWindow *browserWindow(void) {
  for (NSWindow *window in NSApp.orderedWindows) if (window.visible && [NSStringFromClass(window.class) isEqual:@"Arc.BrowserWindow"]) return window;
  return nil;
}

// A click at a place in the window. Arc reads the keys held during it from NSEvent, not from the click, so they are set
// there for a second. No key is really pressed.
static NSEventModifierFlags heldKeys;
static NSEventModifierFlags heldModifiers(id self, SEL command) { return heldKeys; }
static void clickAt(NSWindow *window, NSPoint at, BOOL right, NSEventModifierFlags keys) {
  NSEvent *(^mouse)(NSEventType, float) = ^(NSEventType type, float pressure) {
    return [NSEvent mouseEventWithType:type location:at modifierFlags:keys timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:pressure];
  };
  Method flags = class_getClassMethod(NSEvent.class, @selector(modifierFlags));
  static IMP original;
  if (!original) original = method_getImplementation(flags);
  heldKeys = keys;
  if (keys) method_setImplementation(flags, (IMP)heldModifiers);
  // Through the app's queue, so NSApp.currentEvent is this click.
  [NSApp postEvent:mouse(right ? NSEventTypeRightMouseDown : NSEventTypeLeftMouseDown, 1) atStart:NO];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 8), dispatch_get_main_queue(), ^{ [NSApp postEvent:mouse(right ? NSEventTypeRightMouseUp : NSEventTypeLeftMouseUp, 0) atStart:NO]; });
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{ method_setImplementation(flags, original); });
}
static NSView *navigationButton(NSString *name) {
  NSView *bar = shownView(browserWindow().contentView.superview, ^BOOL(NSView *view) { return [NSStringFromClass(view.class) isEqual:@"Arc.BrowserNavigationButtons"]; });
  Ivar ivar = bar ? class_getInstanceVariable(bar.class, [NSString stringWithFormat:@"$__lazy_storage_$_%@", name].UTF8String) : NULL;
  return ivar ? object_getIvar(bar, ivar) : nil;
}

// Observe only the kind of offer and accept the synthetic login through Arc's usual request.
// Like Arc Engine's save-offers-accept-driver, this never reads a username or password.
static id loginOffer;
static void (*submitLogin)(id, SEL, id, id);
static void rememberLogin(id self, SEL command, id contents, id offer) {
  submitLogin(self, command, contents, offer);
  loginOffer = offer;
}

static NSDictionary *answer(NSDictionary *request) {
  NSString *action = request[@"do"];
  NSDictionary *fromEngineProbe = engineAnswer(request);
  if (fromEngineProbe) return fromEngineProbe;
  NSDictionary *entry = entryAnswer(request);
  if (entry) return entry;
  if ([action isEqual:@"loginOffer"]) {
    if (!submitLogin) {
      Method method = class_getInstanceMethod(NSClassFromString(@"_TtC3ADK18WebContentChromium"), NSSelectorFromString(@"webContents:didSubmitCredentials:"));
      if (!method) return @{};
      submitLogin = (void (*)(id, SEL, id, id))method_setImplementation(method, (IMP)rememberLogin);
    }
    if (!loginOffer) return @{};
    BOOL update = ((BOOL (*)(id, SEL))objc_msgSend)(loginOffer, NSSelectorFromString(@"isUpdate"));
    if ([request[@"save"] boolValue] && !update) {
      ((void (*)(id, SEL))objc_msgSend)(loginOffer, NSSelectorFromString(@"save"));
      loginOffer = nil;
    }
    return @{@"kind": update ? @"update" : @"save"};
  }
  // "covered": how much of the window's content is behind its title bar.
  if ([action isEqual:@"windows"]) {
    NSMutableArray *windows = [NSMutableArray new];
    for (NSWindow *window in NSApp.windows) {
      if (!window.visible || window.frame.size.width < 20 || window.alphaValue == 0) continue;
      [windows addObject:@{@"number": @(window.windowNumber), @"class": NSStringFromClass(window.class), @"title": window.title ?: @"",
        @"x": @(window.frame.origin.x), @"y": @(window.frame.origin.y), @"width": @(window.frame.size.width), @"height": @(window.frame.size.height), @"sheet": @(window.sheetParent != nil), @"parent": @(window.sheetParent.windowNumber), @"attached": @(window.sheetParent != nil || window.parentWindow != nil),
        @"fullScreen": @((window.styleMask & NSWindowStyleMaskFullScreen) != 0),
        @"onSpace": @(window.onActiveSpace), @"key": @(window == windowWithKeys()),
        @"covered": @(window.titlebarAppearsTransparent && window.titleVisibility == NSWindowTitleHidden ? 0 : NSMaxY(window.contentView.frame) - NSMaxY(window.contentLayoutRect))}];
    }
    return @{@"windows": windows};
  }
  // Each screen without its menu bar and Dock, in the coordinates of "windows". "switches": how often macOS went to another
  // space since this was first asked.
  if ([action isEqual:@"screens"]) {
    static NSInteger switches = 0;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ [NSWorkspace.sharedWorkspace.notificationCenter addObserverForName:NSWorkspaceActiveSpaceDidChangeNotification object:nil queue:nil usingBlock:^(__unused NSNotification *note) { switches++; }]; });
    NSMutableArray *screens = [NSMutableArray new];
    for (NSScreen *screen in NSScreen.screens) {
      NSRect area = screen.visibleFrame;
      [screens addObject:@{@"x": @(area.origin.x), @"y": @(area.origin.y), @"width": @(area.size.width), @"height": @(area.size.height)}];
    }
    return @{@"screens": screens, @"switches": @(switches)};
  }
  // How many windows macOS takes the app to have: AppKit's own answers (Dock clicks, quitting after the last window), the
  // Window menu, and the ones that apps which share windows would list.
  if ([action isEqual:@"windowCounts"]) {
    NSMutableDictionary *counts = [NSMutableDictionary new];
    for (NSString *name in @[@"_appHasOpenNSWindow", @"_appHasNonMiniaturizedWindow", @"_appHasOpenNSWindowOrPanel"]) {
      SEL selector = NSSelectorFromString(name);
      if ([NSApp respondsToSelector:selector]) counts[name] = @(((BOOL (*)(id, SEL))objc_msgSend)(NSApp, selector));
    }
    NSUInteger listed = 0, player = 0;
    for (NSMenuItem *item in NSApp.windowsMenu.itemArray) listed += [item.target isKindOfClass:NSWindow.class];
    for (NSWindow *window in NSApp.windows) player += window.visible && window.class == NSWindow.class && window.frame.origin.x < -10000;
    NSArray *shown = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    NSUInteger shareable = 0;
    for (NSDictionary *window in shown)
      shareable += [window[(id)kCGWindowOwnerPID] intValue] == getpid() && [window[(id)kCGWindowLayer] intValue] == 0;
    counts[@"menu"] = @(listed); counts[@"shareable"] = @(shareable); counts[@"player"] = @(player);
    return counts;
  }
  if ([action isEqual:@"look"]) {
    NSMutableArray *seen = [NSMutableArray new];
    for (NSWindow *window in NSApp.windows) {
      if (!window.visible || window.frame.size.width < 100) continue;
      [seen addObject:@{@"class": NSStringFromClass(window.class), @"colors": look(window)}];
    }
    return @{@"windows": seen};
  }
  // How many pixels of the browser window have one strong color. Finds things as small as an icon in the sidebar.
  if ([action isEqual:@"count"]) {
    CGImageRef (*capture)(CGRect, uint32_t, uint32_t, uint32_t) = dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
    unsigned wanted = 0;
    [[NSScanner scannerWithString:request[@"color"]] scanHexInt:&wanted];
    long count = 0;
    for (NSWindow *window in NSApp.windows) {
      if (!window.visible || ![NSStringFromClass(window.class) isEqual:@"Arc.BrowserWindow"]) continue;
      CGImageRef image = capture ? capture(CGRectNull, 1 << 3, (uint32_t)window.windowNumber, 1) : NULL;
      if (!image) continue;
      size_t width = CGImageGetWidth(image), height = CGImageGetHeight(image);
      NSMutableData *pixels = [NSMutableData dataWithLength:width * height * 4];
      CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
      CGContextRef context = CGBitmapContextCreate(pixels.mutableBytes, width, height, 8, width * 4, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
      CGContextDrawImage(context, CGRectMake(0, 0, width, height), image);
      const uint8_t *bytes = pixels.bytes;
      for (size_t i = 0; i < width * height; i++)
        if (abs(bytes[i * 4] - (int)(wanted >> 16 & 255)) < 60 && abs(bytes[i * 4 + 1] - (int)(wanted >> 8 & 255)) < 60 && abs(bytes[i * 4 + 2] - (int)(wanted & 255)) < 60) count++;
      CGContextRelease(context);
      CGColorSpaceRelease(space);
      CGImageRelease(image);
    }
    return @{@"pixels": @(count)};
  }
  // Saves a picture of the browser window, for a person to look at.
  if ([action isEqual:@"picture"]) {
    CGImageRef (*capture)(CGRect, uint32_t, uint32_t, uint32_t) = dlsym(RTLD_DEFAULT, "CGWindowListCreateImage");
    for (NSWindow *window in NSApp.windows) {
      if (!window.visible || ![NSStringFromClass(window.class) isEqual:@"Arc.BrowserWindow"]) continue;
      CGImageRef image = capture ? capture(CGRectNull, 1 << 3, (uint32_t)window.windowNumber, 1) : NULL;
      if (!image) continue;
      [[[[NSBitmapImageRep alloc] initWithCGImage:image] representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:request[@"file"] atomically:YES];
      CGImageRelease(image);
    }
    return @{};
  }
  if ([action isEqual:@"icons"]) {
    NSArray *seen = iconLog.copy ?: @[];
    [iconLog removeAllObjects];
    return @{@"icons": seen};
  }
  // Sends a menu command to one window, such as openInCurrentSpace: to the Little Arc window. With `number`, to that one.
  if ([action isEqual:@"send"]) {
    SEL command = NSSelectorFromString(request[@"command"]);
    for (NSWindow *window in NSApp.windows.copy) {
      if (!window.visible || ![NSStringFromClass(window.class) isEqual:request[@"window"]] || (request[@"number"] && window.windowNumber != [request[@"number"] integerValue])) continue;
      NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:@"" action:command keyEquivalent:@""];
      // Its controller has most of Arc's commands. To the window itself, AppKit would send one it doesn't have, and throw.
      return @{@"sent": @([window tryToPerform:command with:item])};
    }
    return @{@"sent": @NO};
  }
  if ([action isEqual:@"place"]) {
    for (NSWindow *window in NSApp.windows) {
      if (!window.visible || ![NSStringFromClass(window.class) isEqual:request[@"window"]]) continue;
      [window setFrame:NSMakeRect([request[@"x"] doubleValue], [request[@"y"] doubleValue], [request[@"width"] doubleValue], [request[@"height"] doubleValue]) display:YES];
      // Arc saves the size when a person's resize ends.
      if ([window respondsToSelector:NSSelectorFromString(@"windowDidEndLiveResize")]) ((void (*)(id, SEL))objc_msgSend)(window, NSSelectorFromString(@"windowDidEndLiveResize"));
      return @{@"placed": @YES};
    }
    return @{@"placed": @NO};
  }
  if ([action isEqual:@"clipboard"]) {
    NSPasteboard *board = testPasteboard(nil, nil);
    NSDictionary *contents = @{@"types": board.types ?: @[], @"text": [board stringForType:NSPasteboardTypeString] ?: @""};
    [board clearContents];
    return contents;
  }
  // Runs a script in the first Safari-engine view (WKWebView) on screen, as a page would.
  if ([action isEqual:@"webkit"]) {
    NSMutableArray *found = [NSMutableArray new];
    Class webkit = NSClassFromString(@"WKWebView");
    NSMutableArray *queue = [NSMutableArray new];
    for (NSWindow *window in NSApp.windows) if (window.visible && window.contentView) [queue addObject:window.contentView];
    while (queue.count && !found.count) {
      NSView *view = queue.firstObject;
      [queue removeObjectAtIndex:0];
      if ([view isKindOfClass:webkit] && !view.hiddenOrHasHiddenAncestor) [found addObject:view];
      [queue addObjectsFromArray:view.subviews];
    }
    if (!found.count) return @{@"ran": @NO};
    safariPage = found.firstObject;
    ((void (*)(id, SEL, NSString *, id))objc_msgSend)(found.firstObject, NSSelectorFromString(@"evaluateJavaScript:completionHandler:"), request[@"script"], nil);
    return @{@"ran": @YES};
  }
  // The page that last ran one, also when its tab is gone: whether it makes sound, and whether it answered the last time
  // this was asked.
  if ([action isEqual:@"webkitPage"]) {
    id page = safariPage;
    NSNumber *answered = @(safariPageAnswered);
    safariPageAnswered = NO;
    BOOL playing = page && ((BOOL (*)(id, SEL))objc_msgSend)(page, NSSelectorFromString(@"_isPlayingAudio"));
    ((void (*)(id, SEL, NSString *, id))objc_msgSend)(page, NSSelectorFromString(@"evaluateJavaScript:completionHandler:"), @"'running'", ^(id value, NSError *error) {
      safariPageAnswered = [value isEqual:@"running"];
    });
    return @{@"playing": @(playing), @"answered": answered};
  }
  if ([action isEqual:@"views"]) {
    NSMutableArray *views = [NSMutableArray new];
    for (NSWindow *window in NSApp.windows) if (window.visible) countViews(window.contentView, request[@"match"], views);
    return @{@"views": views};
  }
  // Whether the engine says a page makes sound (the speaker on its tab), and that tab's mute.
  if ([action isEqual:@"audio"]) {
    id page = nil;
    for (id one in allPages.allObjects) if ([[[one valueForKey:@"url"] description] containsString:request[@"page"]]) page = one;
    if (request[@"muted"]) [page setValue:request[@"muted"] forKey:@"muted"];
    return page ? @{@"audible": [page valueForKey:@"audible"], @"muted": [page valueForKey:@"muted"]} : @{};
  }
  // Use the same profile service as the app. Only the two fixed loopback fixtures can be registered.
  if ([action isEqual:@"boosts"]) {
    for (id page in allPages.allObjects) {
      if (![[[page valueForKey:@"url"] description] isEqual:request[@"page"]]) continue;
      if (![page respondsToSelector:NSSelectorFromString(@"arcmodBrowserContext")]) return @{};
      id<TestBoosts> effects = [[page valueForKey:@"arcmodBrowserContext"] valueForKey:@"effects"];
      if (!effects) return @{};
      for (NSString *host in @[@"127.0.0.1", @"localhost"]) {
        NSString *marker = [host isEqual:@"localhost"] ? @"B" : @"A";
        NSString *identifier = [@"arcmod-test-" stringByAppendingString:marker];
        if ([request[@"edit"] boolValue]) {
          if (![marker isEqual:@"A"]) continue;
          marker = @"C"; // Replace both sources under A's existing identifier.
        }
        if ([request[@"enable"] boolValue]) {
          [effects registerStylesheet:[NSString stringWithFormat:@":root{--test-boost:%@!important}", marker]
                       withIdentifier:identifier forHostPattern:host];
          [effects registerScript:[NSString stringWithFormat:@"document.documentElement.dataset.testBoost=(document.documentElement.dataset.testBoost||'')+'%@'", marker]
                   withIdentifier:identifier forHostPattern:host];
        } else {
          [effects unregisterScript:identifier];
          [effects unregisterStylesheet:identifier];
        }
      }
      return @{@"done": @YES};
    }
    return @{};
  }
  // What the engine last told the app about typing or clicking on a page.
  if ([action isEqual:@"inputEvent"]) {
    id page = nil;
    for (id one in allPages.allObjects) if ([[[one valueForKey:@"url"] description] containsString:request[@"page"]]) page = one;
    return @{@"event": [page valueForKey:@"inputEvent"] ?: @""};
  }
  // What this app itself tells macOS is playing.
  if ([action isEqual:@"now playing"]) {
    dlopen("/System/Library/Frameworks/MediaPlayer.framework/MediaPlayer", RTLD_LAZY);
    id center = [NSClassFromString(@"MPNowPlayingInfoCenter") valueForKey:@"defaultCenter"];
    return @{@"title": [center valueForKey:@"nowPlayingInfo"][@"title"] ?: @"", @"state": [center valueForKey:@"playbackState"] ?: @0};
  }
  if ([action isEqual:@"arm"]) {
    armedItem = request[@"item"];
    menuItems = nil;
    menuResult = @"none";
    return @{};
  }
  if ([action isEqual:@"contextMenu"]) return @{@"result": menuResult, @"items": menuItems ?: @[]};
  if ([action isEqual:@"menuBar"]) {
    NSMutableArray *items = [NSMutableArray new];
    walk(askedMenu(request), @"", nil, items);
    return @{@"items": items};
  }
  // The names of the app delegate's own actions that its menus would show greyed out. Reading them from the class covers
  // every menu, whoever builds it.
  if ([action isEqual:@"refusedActions"]) {
    NSMutableArray *refused = [NSMutableArray new];
    unsigned count = 0;
    Method *methods = class_copyMethodList(NSClassFromString(@"Arc.AppDelegate"), &count);
    for (unsigned i = 0; i < count; i++) {
      const char *types = method_getTypeEncoding(methods[i]);
      if (!types || (strcmp(types, "v16@0:8") != 0 && strcmp(types, "v24@0:8@16") != 0)) continue;
      NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:@"" action:method_getName(methods[i]) keyEquivalent:@""];
      if (![(id<NSMenuItemValidation>)NSApp.delegate validateMenuItem:item]) [refused addObject:NSStringFromSelector(item.action)];
    }
    free(methods);
    return @{@"methods": @(count), @"refused": refused};
  }
  if ([action isEqual:@"press"]) {
    // After this answer: an item that shows an alert only returns once the alert is closed.
    NSString *item = request[@"item"];
    CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{ walk(askedMenu(request), @"", item, nil); });
    CFRunLoopWakeUp(CFRunLoopGetMain());
    NSMutableArray *offered = [NSMutableArray new];
    walk(askedMenu(request), @"", nil, offered);
    return @{@"pressed": @([offered containsObject:@{@"path": item, @"enabled": @YES}])};
  }
  // AppleScript's execute javascript for the front window's active tab, built the way Cocoa builds it from a script's
  // event and run through Arc's own handler, reducer and engine. A real event can't be used: one the app sends itself
  // can't wait for a later answer, and one from another process needs permission to control the app.
  if ([action isEqual:@"executeJavascript"]) {
    if (!request[@"javascript"]) return javascriptAnswer ?: @{@"done": @NO};
    javascriptAnswer = nil;
    if (!resumeCommand) {
      Method resume = class_getInstanceMethod(NSScriptCommand.class, @selector(resumeExecutionWithResult:));
      resumeCommand = (void (*)(id, SEL, id))method_setImplementation(resume, (IMP)noteResumedCommand);
    }
    NSScriptSuiteRegistry *registry = NSScriptSuiteRegistry.sharedScriptSuiteRegistry;
    NSScriptClassDescription *application = [NSScriptClassDescription classDescriptionForClass:NSApp.class];
    NSScriptClassDescription *window = [registry classDescriptionWithAppleEventCode:'WiND'];
    NSScriptCommandDescription *execute = [registry commandDescriptionWithAppleEventClass:'CrSu' andAppleEventCode:'ExJa'];
    if (!application || !window || !execute) return @{@"done": @YES, @"error": @"Arc's scripting dictionary isn't loaded"};
    NSIndexSpecifier *front = [[NSIndexSpecifier alloc] initWithContainerClassDescription:application containerSpecifier:nil key:@"appleScriptWindows" index:0];
    NSPropertySpecifier *tab = [[NSPropertySpecifier alloc] initWithContainerClassDescription:window containerSpecifier:front key:@"activeTab"];
    NSScriptCommand *command = [execute createCommandInstance];
    command.receiversSpecifier = tab;
    command.arguments = @{@"javascript": request[@"javascript"]};
    javascriptCommand = command;
    javascriptStarting = YES;
    [command executeCommand];
    javascriptStarting = NO;
    // Refused or failed at once: the error is on the command already.
    if (!javascriptAnswer && command.scriptErrorNumber != 0)
      javascriptAnswer = @{@"done": @YES, @"value": @"", @"error": command.scriptErrorString ?: @"", @"number": @(command.scriptErrorNumber)};
    return @{@"done": @NO};
  }
  if ([action isEqual:@"topSites"]) return @{@"calls": @(topSitesCalls), @"sites": @(topSitesCount)};
  if ([action isEqual:@"script"]) {
    // Run inside the app, so it needs no permission to control another app.
    NSDictionary *error;
    NSAppleEventDescriptor *value = [[[NSAppleScript alloc] initWithSource:request[@"source"]] executeAndReturnError:&error];
    NSMutableArray *list = [NSMutableArray new];
    for (NSInteger i = 1; i <= value.numberOfItems; i++) [list addObject:[value descriptorAtIndex:i].stringValue ?: @""];
    return @{@"value": value.stringValue ?: @"", @"list": list, @"error": error[NSAppleScriptErrorMessage] ?: @""};
  }
  if ([action isEqual:@"button"]) {
    for (NSWindow *window in NSApp.windows.copy)
      if (window.visible && [window.title isEqual:request[@"window"]] && (pressButton(window, request[@"title"], 0) || clickButton(window.contentView, request[@"title"]))) return @{@"pressed": @YES};
    return @{@"pressed": @NO};
  }
  // The services that the engine can play with FairPlay, and those that the app has a row for.
  if ([action isEqual:@"services"]) {
    NSArray *(*engine)(void) = dlsym(RTLD_DEFAULT, "ArcModFairPlayServices");
    id (*app)(void) = dlsym(RTLD_DEFAULT, "ArcModLayers");
    return engine && app ? @{@"engine": engine(), @"app": [app() valueForKey:@"services"]} : @{};
  }
  // What the menu of a service in Settings does: 0 automatic, 1 normal tab, 2 as Safari, 3 Safari's engine.
  if ([action isEqual:@"pick way"]) {
    void (*pick)(NSInteger, NSString *) = dlsym(RTLD_DEFAULT, "ArcModPickLayer");
    if (pick) pick([request[@"way"] integerValue], request[@"service"]);
    return @{@"picked": @(pick != NULL)};
  }
  // The switch for Safari's engine in Settings.
  if ([action isEqual:@"safari engine"]) {
    void (*set)(BOOL) = dlsym(RTLD_DEFAULT, "ArcModSetSafariStreamingOn");
    if (set) set([request[@"on"] boolValue]);
    return @{@"set": @(set != NULL)};
  }
  // Makes a Chromium profile with the call that Arc makes. The engine doesn't look at the object it's sent to.
  if ([action isEqual:@"makeProfile"]) {
    static NSString *folder;
    SEL create = NSSelectorFromString(@"createBrowserContext:isHidden:type:completion:error:");
    id application = [NSClassFromString(@"ArcBrowserApplication") alloc];
    if (request[@"name"] && [application respondsToSelector:create]) {
      folder = nil;
      ((BOOL (*)(id, SEL, NSString *, BOOL, NSUInteger, void (^)(id), NSError **))objc_msgSend)(application, create, request[@"name"], NO, 0, ^(id context) { folder = [[context valueForKey:@"id"] valueForKey:@"directoryBasename"]; }, NULL);
    }
    return @{@"folder": folder ?: @""};
  }
  // Every window but the browser's own, or with `window` the ones of that class: what's in it.
  if ([action isEqual:@"controls"]) {
    NSMutableArray *all = [NSMutableArray new];
    for (NSWindow *window in NSApp.windows) {
      NSString *name = NSStringFromClass(window.class);
      if (!window.visible || (request[@"window"] ? ![name isEqual:request[@"window"]] : [name isEqual:@"Arc.BrowserWindow"])) continue;
      NSMutableArray *found = [NSMutableArray new];
      listControls(window, found, 0);
      [all addObject:@{@"window": name, @"title": window.title ?: @"", @"width": @(window.frame.size.width), @"height": @(window.frame.size.height), @"sheet": @(window.sheetParent != nil), @"onReturn": window.defaultButtonCell.title ?: @"", @"focusFirst": [window.initialFirstResponder isKindOfClass:NSButton.class] ? ((NSButton *)window.initialFirstResponder).title : @"", @"controls": found}];
    }
    return @{@"windows": all};
  }
  // Each browser window's command bar: whether it's open, and what is typed. With `text`, types that in the open one.
  if ([action isEqual:@"commandBars"]) {
    NSMutableArray *bars = [NSMutableArray new];
    for (NSWindow *window in NSApp.windows) {
      if (!window.visible || ![NSStringFromClass(window.class) isEqual:@"Arc.BrowserWindow"]) continue;
      // The sidebar's address field is one of the same class.
      NSView *bar = shownView(window.contentView, ^BOOL(NSView *view) { return [NSStringFromClass(view.class) isEqual:@"CommandBar.CommandBarView"]; });
      NSTextField *field = shownView(bar, ^BOOL(NSView *view) { return [NSStringFromClass(view.class) isEqual:@"CommandBar.CommandBarTextField"]; });
      if (field && !field.currentEditor && request[@"text"]) [window makeFirstResponder:field];
      NSTextView *editor = (NSTextView *)field.currentEditor;
      if (request[@"text"]) [editor insertText:request[@"text"] replacementRange:NSMakeRange(0, editor.string.length)];
      [bars addObject:@{@"number": @(window.windowNumber), @"open": bar ? @YES : @NO, @"text": (editor ? editor.string : field.stringValue) ?: @""}];
    }
    return @{@"bars": bars};
  }
  // With `on`, starts to measure how long the main thread keeps others waiting. Without, the longest wait since then, in milliseconds.
  if ([action isEqual:@"longestWait"]) {
    static _Atomic BOOL measures;
    static double longest;
    if (![request[@"on"] boolValue]) { measures = NO; return @{@"longest": @(longest * 1000)}; }
    longest = 0;
    measures = YES;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
      while (measures) {
        CFAbsoluteTime asked = CFAbsoluteTimeGetCurrent();
        dispatch_sync(dispatch_get_main_queue(), ^{ longest = MAX(longest, CFAbsoluteTimeGetCurrent() - asked); });
        usleep(1000);
      }
    });
    return @{};
  }
  // With `on`, the items of menus that nobody opened do nothing, as if Arc ignored them.
  if ([action isEqual:@"deafMenus"]) {
    static IMP real;
    Method perform = class_getInstanceMethod(NSMenu.class, @selector(performActionForItemAtIndex:));
    if ([request[@"on"] boolValue] && !real) real = method_setImplementation(perform, imp_implementationWithBlock(^(__unused id menu, __unused NSInteger index) {}));
    else if (![request[@"on"] boolValue] && real) { method_setImplementation(perform, real); real = NULL; }
    return @{};
  }
  // Puts text in the field with the keyboard, as an input method does. No keystrokes.
  if ([action isEqual:@"type"]) {
    if (!focusWindow(request[@"window"] ?: @"question")) return @{@"typed": @NO};
    id field = textField(focusedWindow);
    [focusedWindow makeFirstResponder:field];
    id editor = focusedWindow.firstResponder;
    if (![editor isKindOfClass:NSTextView.class]) return @{@"typed": @NO, @"keyboard": NSStringFromClass([editor class]) ?: @""};
    [(NSTextView *)editor selectAll:nil];
    [(NSTextView *)editor insertText:request[@"text"] replacementRange:[(NSTextView *)editor selectedRange]];
    return @{@"typed": @YES, @"text": ((NSTextView *)editor).string};
  }
  if ([action isEqual:@"misplace"]) return giveToWrongBrowser([request[@"pages"] integerValue], [request[@"to"] isEqual:@"other profile"]);
  // Clicks one of the buttons beside the traffic lights, holding Command if asked.
  if ([action isEqual:@"navigationButton"]) {
    NSView *button = navigationButton(request[@"name"]);
    if (!button.window || button.hiddenOrHasHiddenAncestor) return @{@"clicked": @NO};
    clickAt(button.window, [button convertPoint:NSMakePoint(NSMidX(button.bounds), NSMidY(button.bounds)) toView:nil], NO, [request[@"command"] boolValue] ? NSEventModifierFlagCommand : 0);
    return @{@"clicked": @YES};
  }
  // The middles of what could be a tab in the sidebar, which is 330 points wide at most: texts, and views as high as a tab.
  if ([action isEqual:@"sidebar"]) {
    NSMutableArray *places = [NSMutableArray new], *views = [NSMutableArray arrayWithObject:browserWindow().contentView ?: [NSView new]];
    while (views.count) {
      NSView *view = views.firstObject;
      [views removeObjectAtIndex:0];
      if (view.hiddenOrHasHiddenAncestor) continue;
      NSRect area = [view convertRect:view.bounds toView:nil];
      NSString *text = [view isKindOfClass:NSTextField.class] ? ((NSTextField *)view).stringValue : @"";
      if (NSMinX(area) >= 0 && NSMaxX(area) < 330 && (text.length || (area.size.width > 30 && area.size.height > 30 && area.size.height < 80)))
        [places addObject:@{@"x": @(NSMidX(area)), @"y": @(NSMidY(area)), @"text": text}];
      [views addObjectsFromArray:view.subviews];
    }
    return @{@"places": places};
  }
  if ([action isEqual:@"rightClick"]) {
    clickAt(browserWindow(), NSMakePoint([request[@"x"] doubleValue], [request[@"y"] doubleValue]), YES, 0);
    return @{};
  }
  if ([action isEqual:@"copyDuringChange"]) return copyDuringChange(request[@"address"]);
  if ([action isEqual:@"browserState"]) return @{@"page": browserState(pageWithAddress(request[@"address"])), @"copy": browserState(copies.lastObject)};
  if ([action isEqual:@"focus"]) {
    if (!focusWindow(request[@"window"] ?: @"Arc.BrowserWindow")) return @{@"focused": @NO};
    // With `type`, also puts the keyboard in the window's page, or in its text field with all of its text selected.
    NSString *type = request[@"type"];
    if (!type) return @{@"focused": @YES};
    NSView *view = [type isEqual:@"text"] ? textField(focusedWindow) : shownView(focusedWindow.contentView, ^BOOL(NSView *page) { return [NSStringFromClass(page.class) isEqual:@"RenderWidgetHostViewCocoa"]; });
    BOOL took = view && [focusedWindow makeFirstResponder:view];
    if (took && [type isEqual:@"text"]) [NSApp sendAction:@selector(selectAll:) to:focusedWindow.firstResponder from:nil];
    id answers = [NSApp targetForAction:NSSelectorFromString(@"copyAction:") to:nil from:nil];
    return @{@"focused": @(took), @"window": NSStringFromClass(focusedWindow.class), @"keyboard": NSStringFromClass(focusedWindow.firstResponder.class) ?: @"", @"copy": answers ? NSStringFromClass([answers class]) : @"nothing"};
  }
  // With `on`, AppKit itself says who has the focus.
  if ([action isEqual:@"ownFocus"]) {
    replaceFocus(![request[@"on"] boolValue]);
    return @{@"replaced": realKeyWindow ? @YES : @NO};
  }
  // A person's click in the page of a split that doesn't have the keyboard, near its right edge.
  if ([action isEqual:@"clickOtherPage"]) {
    NSWindow *window = browserWindow();
    NSView *page = shownView(window.contentView, ^BOOL(NSView *view) { return [NSStringFromClass(view.class) isEqual:@"RenderWidgetHostViewCocoa"] && view != window.firstResponder; });
    if (page) clickAt(window, [page convertPoint:NSMakePoint(NSMaxX(page.bounds) - 30, NSMidY(page.bounds)) toView:nil], NO, 0);
    return @{@"clicked": @(page != nil)};
  }
  if ([action isEqual:@"safariData"]) {
    if (@available(macOS 14.0, *)) return safariData(request);
    return @{@"old": @YES};
  }
  // Whether the engine plays this address's protected media in the tab itself.
  if ([action isEqual:@"playsInTab"]) {
    Class engine = NSClassFromString(@"ArcWebContents");
    SEL plays = NSSelectorFromString(@"arcmodPlaysFairPlay:");
    return @{@"plays": [engine respondsToSelector:plays] && ((BOOL (*)(id, SEL, NSURL *))objc_msgSend)(engine, plays, [NSURL URLWithString:request[@"url"]]) ? @YES : @NO};
  }
  // What the sheet on a window says.
  if ([action isEqual:@"sheet"]) {
    NSMutableArray *texts = [NSMutableArray new];
    for (NSWindow *window in NSApp.windows) if (window.visible && window.attachedSheet) addTexts(window.attachedSheet.contentView, texts);
    return @{@"texts": texts};
  }
  if ([action isEqual:@"minimize"]) {
    for (NSWindow *window in NSApp.windows) if (window.visible && [NSStringFromClass(window.class) isEqual:@"Arc.BrowserWindow"]) {
      [window miniaturize:nil];
      return @{@"number": @(window.windowNumber)};
    }
  }
  if ([action isEqual:@"restore"]) {
    for (NSWindow *window in NSApp.windows) if (window.miniaturized) [window deminiaturize:nil];
    return @{@"restored": @YES};
  }
  if ([action isEqual:@"savePanel"]) [[NSSavePanel savePanel] beginSheetModalForWindow:browserWindow() completionHandler:^(__unused NSModalResponse answer) {}];
  if ([action isEqual:@"dismiss"]) dismissDialogs();
  return callbackAnswer(request);
}

// Nothing here may start a thread, such as the first use of NSMenu, which asks for settings. The engine takes the system's
// memory zone away for a moment after this, and a thread that frees memory then ends the app.
__attribute__((constructor)) static void start(void) {
  folder = NSProcessInfo.processInfo.environment[@"ARCMOD_PROBE"];
  // macOS tools that Chromium runs refuse a library like this one, and each refusal would look like a crash.
  unsetenv("DYLD_INSERT_LIBRARIES");
  // Chromium's helper processes inherit the library; only the browser itself may use it.
  if (!folder || ![NSProcessInfo.processInfo.processName isEqual:@"Arc"]) return;
  method_setImplementation(class_getClassMethod(NSPasteboard.class, @selector(generalPasteboard)), (IMP)testPasteboard);
  // Before the app's own code runs: Arc asks for them as soon as its network process connects.
  watchTopSites();
  NSTimer *timer = [NSTimer timerWithTimeInterval:.05 repeats:YES block:^(NSTimer *ignored) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{ replace(NSMenu.class, NSSelectorFromString(@"_popUpContextMenu:withEvent:forView:withFont:"), (IMP)popUpContextMenu); });
    logFavicons();
    NSString *inbox = [folder stringByAppendingPathComponent:@"in"];
    NSData *data = [NSData dataWithContentsOfFile:inbox];
    if (!data) return;
    [NSFileManager.defaultManager removeItemAtPath:inbox error:nil];
    NSDictionary *request = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    NSMutableDictionary *reply = [answer(request) mutableCopy];
    reply[@"id"] = request[@"id"];
    [[NSJSONSerialization dataWithJSONObject:reply options:0 error:nil] writeToFile:[folder stringByAppendingPathComponent:@"out"] atomically:YES];
  }];
  // Common modes: answers also come while a menu or dialog is open.
  [NSRunLoop.mainRunLoop addTimer:timer forMode:NSRunLoopCommonModes];
}
