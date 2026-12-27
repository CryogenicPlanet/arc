// The probe's part for tools/live/engine-checks.ts; probe.m includes this file. It notes what the engine tells the app,
// and calls engine functions that no menu reaches.

static BOOL engineProbeRuns(void) {
  return NSProcessInfo.processInfo.environment[@"ARCMOD_PROBE"] && [NSProcessInfo.processInfo.processName isEqual:@"Arc"];
}

static NSMapTable *engineDelegates;     // every ArcWebContents the app has, and its UI delegate
static NSMutableArray *engineCalls;     // what the engine told the app, in order
static NSMutableArray *engineCaptures;  // what captureRegion:completion: answered
static NSUInteger engineCaptureCount;

static NSString *addressOf(id page) { return [[page valueForKey:@"url"] description] ?: @""; }
static id enginePage(NSString *part) {
  for (id page in NSAllMapTableKeys(engineDelegates)) if ([addressOf(page) containsString:part]) return page;
  return nil;
}

static void (*setUiDelegate)(id, SEL, id);
static void noteUiDelegate(id page, SEL command, id delegate) {
  if (delegate) [engineDelegates setObject:delegate forKey:page];
  setUiDelegate(page, command, delegate);
}
static void (*pointerLockChanged)(id, SEL, id, BOOL, id);
static void notePointerLock(id self, SEL command, id page, BOOL locked, id origin) {
  [engineCalls addObject:@{@"call": @"pointer", @"page": addressOf(page), @"yes": @(locked)}];
  pointerLockChanged(self, command, page, locked, origin);
}
static void (*shareableChanged)(id, SEL, id, BOOL);
static void noteShareable(id self, SEL command, id page, BOOL shareable) {
  [engineCalls addObject:@{@"call": @"shareable", @"page": addressOf(page), @"yes": @(shareable)}];
  shareableChanged(self, command, page, shareable);
}
static NSInteger (*initializeEngine)(id, SEL, id);
static NSInteger noteApplication(id self, SEL command, id configuration) {
  engineApplication = self;
  return initializeEngine(self, command, configuration);
}
static IMP instead(NSString *owner, NSString *selector, IMP implementation) {
  Method method = class_getInstanceMethod(NSClassFromString(owner), NSSelectorFromString(selector));
  return method ? method_setImplementation(method, implementation) : NULL;
}

// Links that open another app are noted and go no further, so that no check starts one.
static NSMutableArray *appOpens;
static BOOL noteOpen(NSArray<NSURL *> *urls) {
  NSArray *others = @[@"maps", @"mailto", @"tel"];
  for (NSURL *url in urls) if ([others containsObject:url.scheme.lowercaseString ?: @""]) {
    dispatch_async(dispatch_get_main_queue(), ^{ [appOpens addObject:url.absoluteString]; });
    return YES;
  }
  return NO;
}
static BOOL (*openAddress)(id, SEL, NSURL *);
static BOOL noteAddress(id self, SEL command, NSURL *url) { return url && noteOpen(@[url]) ? YES : openAddress(self, command, url); }
static void (*openConfigured)(id, SEL, NSURL *, id, void (^)(id, id));
static void noteConfigured(id self, SEL command, NSURL *url, id configuration, void (^done)(id, id)) {
  if (!url || !noteOpen(@[url])) openConfigured(self, command, url, configuration, done);
  else if (done) done(nil, nil);
}
static void (*openWith)(id, SEL, NSArray *, NSURL *, id, void (^)(id, id));
static void noteWith(id self, SEL command, NSArray *urls, NSURL *app, id configuration, void (^done)(id, id)) {
  if (!noteOpen(urls)) openWith(self, command, urls, app, configuration, done);
  else if (done) done(nil, nil);
}

__attribute__((constructor)) static void startEngineProbe(void) {
  if (!engineProbeRuns()) return;
  engineDelegates = [NSMapTable weakToWeakObjectsMapTable];
  engineCalls = [NSMutableArray new];
  engineCaptures = [NSMutableArray new];
  appOpens = [NSMutableArray new];
  openAddress = (BOOL (*)(id, SEL, NSURL *))instead(@"NSWorkspace", @"openURL:", (IMP)noteAddress);
  openConfigured = (void (*)(id, SEL, NSURL *, id, void (^)(id, id)))instead(@"NSWorkspace", @"openURL:configuration:completionHandler:", (IMP)noteConfigured);
  openWith = (void (*)(id, SEL, NSArray *, NSURL *, id, void (^)(id, id)))instead(@"NSWorkspace", @"openURLs:withApplicationAtURL:configuration:completionHandler:", (IMP)noteWith);
  setUiDelegate = (void (*)(id, SEL, id))instead(@"ArcWebContents", @"setUIDelegate:", (IMP)noteUiDelegate);
  initializeEngine = (NSInteger (*)(id, SEL, id))instead(@"ArcBrowserApplication", @"initialize:", (IMP)noteApplication);
  NSString *app = @"_TtC3ADK18WebContentChromium";
  pointerLockChanged = (void (*)(id, SEL, id, BOOL, id))instead(app, @"webContents:didChangePointerLock:requestingOrigin:", (IMP)notePointerLock);
  shareableChanged = (void (*)(id, SEL, id, BOOL))instead(app, @"webContents:onShareThisTabStateChanged:", (IMP)noteShareable);
  [NSNotificationCenter.defaultCenter addObserverForName:@"ArcModBrowsingDataCleared" object:nil queue:nil usingBlock:^(NSNotification *note) {
    NSDictionary *cleared = note.userInfo;
    NSDate *since = cleared[@"since"];
    [engineCalls addObject:@{@"call": @"cleared", @"profile": cleared[@"profile"] ?: @"", @"siteData": cleared[@"siteData"] ?: @"", @"cache": cleared[@"cache"] ?: @"",
      @"since": [since isEqual:NSDate.distantPast] ? @"ever" : @(since.timeIntervalSince1970)}];
  }];
}

// Gives a window the keyboard as AppKit does, first taking it from the one that had it. With no window, none has it.
static void giveKeyboard(NSWindow *next) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{ if (!focusedWindow) focusWindow(@"Arc.BrowserWindow"); });  // from now on the app believes the probe
  NSWindow *before = focusedWindow;
  for (NSString *key in @[@"keyWindow", @"mainWindow"]) [NSApp willChangeValueForKey:key];
  focusedWindow = next;
  mainWindow = next;
  for (NSString *key in @[@"keyWindow", @"mainWindow"]) [NSApp didChangeValueForKey:key];
  if (before != next) {
    [before resignKeyWindow];
    [before resignMainWindow];
  }
  [next becomeKeyWindow];
  [next becomeMainWindow];
}

static NSString *textOf(id element, SEL selector) {
  if (![element respondsToSelector:selector]) return @"";
  id value = ((id (*)(id, SEL))objc_msgSend)(element, selector);
  return [value isKindOfClass:NSString.class] ? value : @"";
}
// Every element on screen that VoiceOver would find under this one, with its texts.
static void eachElement(id element, NSMutableSet *seen, int depth, void (^visit)(id)) {
  if (!element || depth > 60 || [seen containsObject:[NSValue valueWithPointer:(__bridge void *)element]]) return;
  [seen addObject:[NSValue valueWithPointer:(__bridge void *)element]];
  if ([element isKindOfClass:NSView.class] && ((NSView *)element).hiddenOrHasHiddenAncestor) return;
  // A web page's own contents are the page protocol's job.
  if ([NSStringFromClass([element class]) isEqual:@"RenderWidgetHostViewCocoa"]) return;
  visit(element);
  if ([element isKindOfClass:NSView.class]) for (NSView *child in ((NSView *)element).subviews) eachElement(child, seen, depth + 1, visit);
  if ([element respondsToSelector:@selector(accessibilityChildren)]) for (id child in [element accessibilityChildren] ?: @[]) eachElement(child, seen, depth + 1, visit);
}
static NSArray *textsOf(id element) {
  NSMutableArray *texts = [NSMutableArray new];
  for (NSString *name in @[@"accessibilityTitle", @"accessibilityLabel", @"accessibilityHelp", @"accessibilityValue", @"toolTip", @"stringValue", @"title"]) {
    NSString *text = textOf(element, NSSelectorFromString(name));
    if (text.length && ![texts containsObject:text]) [texts addObject:text];
  }
  return texts;
}

// Where this app thinks the pointer is, in screen coordinates; the real one stays where it is.
static BOOL pretendsPointer;
static NSPoint pretendedPointer;
static NSPoint (*realPointer)(id, SEL);
static NSPoint pointer(id self, SEL command) { return pretendsPointer ? pretendedPointer : realPointer(self, command); }
static NSPoint (*realWindowPointer)(id, SEL);
static NSPoint windowPointer(id self, SEL command) { return pretendsPointer ? [(NSWindow *)self convertPointFromScreen:pretendedPointer] : realWindowPointer(self, command); }
static void pretendPointer(NSPoint place) {
  if (!realPointer) {
    realPointer = (NSPoint (*)(id, SEL))method_setImplementation(class_getClassMethod(NSEvent.class, @selector(mouseLocation)), (IMP)pointer);
    realWindowPointer = (NSPoint (*)(id, SEL))method_setImplementation(class_getInstanceMethod(NSWindow.class, @selector(mouseLocationOutsideOfEventStream)), (IMP)windowPointer);
  }
  pretendsPointer = YES;
  pretendedPointer = place;
}
static NSView *viewBelow(NSView *view, BOOL (^wanted)(NSView *)) {
  if (view.hidden) return nil;
  if (wanted(view)) return view;
  for (NSView *child in view.subviews) { NSView *found = viewBelow(child, wanted); if (found) return found; }
  return nil;
}
// A tab's row in the sidebar, with the pointer on it, and the button in it with this identifier.
static NSDictionary *tabRow(NSString *title, NSString *button, BOOL press) {
  NSView *row = nil;
  for (NSWindow *window in NSApp.windows.copy) {
    if (window.visible && !row) row = viewBelow(window.contentView, ^BOOL(NSView *view) {
      return [NSStringFromClass(view.class) hasSuffix:@"TabCellView"] && viewBelow(view, ^BOOL(NSView *text) { return [textOf(text, @selector(stringValue)) isEqual:title]; });
    });
  }
  if (!row) return @{@"row": @NO};
  NSPoint inWindow = [row convertPoint:NSMakePoint(NSMidX(row.bounds), NSMidY(row.bounds)) toView:nil];
  pretendPointer([row.window convertPointToScreen:inWindow]);
  [row mouseMoved:[NSEvent mouseEventWithType:NSEventTypeMouseMoved location:inWindow modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime
    windowNumber:row.window.windowNumber context:nil eventNumber:0 clickCount:0 pressure:0]];
  NSView *found = viewBelow(row, ^BOOL(NSView *view) { return [view.accessibilityIdentifier isEqual:button]; });
  BOOL presses = press && [found isKindOfClass:NSButton.class];
  if (presses) [(NSButton *)found performClick:nil];
  return @{@"row": @YES, @"button": found ? @YES : @NO, @"pressed": @(presses)};
}

static double middle(double from, double size) { return from + size / 2; }
static NSDictionary *colorOf(NSImage *image) {
  if (!image) return @{@"image": @NO};
  NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithData:image.TIFFRepresentation];
  NSMutableArray *colors = [NSMutableArray new];
  // The middle, and near each corner.
  double places[5][2] = {{.5, .5}, {.1, .1}, {.9, .1}, {.1, .9}, {.9, .9}};
  for (int i = 0; i < 5; i++) {
    NSColor *color = [[bitmap colorAtX:(NSInteger)(bitmap.pixelsWide * places[i][0]) y:(NSInteger)(bitmap.pixelsHigh * places[i][1])] colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
    [colors addObject:[NSString stringWithFormat:@"%02x%02x%02x", (int)round(color.redComponent * 255), (int)round(color.greenComponent * 255), (int)round(color.blueComponent * 255)]];
  }
  return @{@"image": @YES, @"width": @(bitmap.pixelsWide), @"height": @(bitmap.pixelsHigh), @"colors": colors};
}

static NSDictionary *engineAnswer(NSDictionary *request) {
  NSString *action = request[@"do"];
  if ([action isEqual:@"engineCalls"]) {
    NSArray *calls = engineCalls.copy;
    if (request[@"forget"]) [engineCalls removeAllObjects];
    return @{@"calls": calls, @"hooked": @(setUiDelegate && pointerLockChanged && shareableChanged)};
  }
  if ([action isEqual:@"giveKeyboard"]) {
    NSInteger number = [request[@"number"] integerValue];
    NSWindow *next = nil;
    for (NSWindow *window in NSApp.windows) if (number && window.windowNumber == number) next = window;
    if (number && !next) return @{@"given": @NO};
    giveKeyboard(next);
    return @{@"given": @YES};
  }
  // Sets the folder that every loaded profile downloads to.
  if ([action isEqual:@"downloadsTo"]) {
    NSURL *folder = [NSURL fileURLWithPath:request[@"path"] isDirectory:YES];
    NSArray *attributes = ((NSArray *(*)(id, SEL))objc_msgSend)(engineApplication, NSSelectorFromString(@"availableBrowserContextAttributes"));
    NSMutableArray *set = [NSMutableArray new];
    for (NSString *profile in [attributes valueForKey:@"directoryBasename"]) {
      id context = ((id (*)(id, SEL, NSString *, NSUInteger))objc_msgSend)(engineApplication, NSSelectorFromString(@"getBrowserContext:type:"), profile, 0);
      id preferences = context ? ((id (*)(id, SEL))objc_msgSend)(context, NSSelectorFromString(@"preferences")) : nil;
      if (!preferences) continue;
      ((void (*)(id, SEL, NSURL *))objc_msgSend)(preferences, NSSelectorFromString(@"setDownloadFilePath:"), folder);
      [set addObject:profile];
    }
    return @{@"profiles": set};
  }
  // Loads an extension from a folder, as "Load unpacked" does.
  if ([action isEqual:@"loadExtension"]) {
    id context = ((id (*)(id, SEL, NSString *, NSUInteger))objc_msgSend)(engineApplication, NSSelectorFromString(@"getBrowserContext:type:"), @"Default", 0);
    id extensions = ((id (*)(id, SEL))objc_msgSend)(context, NSSelectorFromString(@"extensions"));
    ((void (*)(id, SEL, NSString *, id))objc_msgSend)(extensions, NSSelectorFromString(@"installExtensionFromUnpackedPath:completion:"), request[@"path"], ^(NSString *identifier, NSInteger wrong) {});
    return @{};
  }
  // Makes another search engine the default one, as a person can in Arc's settings.
  if ([action isEqual:@"otherSearchEngine"]) {
    id context = ((id (*)(id, SEL, NSString *, NSUInteger))objc_msgSend)(engineApplication, NSSelectorFromString(@"getBrowserContext:type:"), @"Default", 0);
    id preferences = context ? ((id (*)(id, SEL))objc_msgSend)(context, NSSelectorFromString(@"preferences")) : nil;
    id (*get)(id, SEL) = (id (*)(id, SEL))objc_msgSend;
    id now = get(preferences, NSSelectorFromString(@"getDefaultSearchEngine"));
    for (id engine in get(preferences, NSSelectorFromString(@"getSearchEngines")))
      if (![engine isEqual:now] && ((BOOL (*)(id, SEL, id))objc_msgSend)(preferences, NSSelectorFromString(@"setDefaultSearchEngine:"), engine)) return @{@"keyword": get(engine, NSSelectorFromString(@"keyword"))};
    return @{};
  }
  // The settings of a profile that aren't at their default, in ordinary and in incognito windows. Only Arc Engine tells.
  if ([action isEqual:@"changedSettings"]) {
    NSMutableDictionary *changed = [NSMutableDictionary new];
    [@[@"ordinary", @"incognito"] enumerateObjectsUsingBlock:^(NSString *kind, NSUInteger type, BOOL *stop) {
      id context = ((id (*)(id, SEL, NSString *, NSUInteger))objc_msgSend)(engineApplication, NSSelectorFromString(@"getBrowserContext:type:"), request[@"profile"], type);
      id preferences = context ? ((id (*)(id, SEL))objc_msgSend)(context, NSSelectorFromString(@"preferences")) : nil;
      SEL settings = NSSelectorFromString(@"arcmodChangedSettings");
      if ([preferences respondsToSelector:settings]) changed[kind] = ((id (*)(id, SEL))objc_msgSend)(preferences, settings);
    }];
    return changed;
  }
  // The links that would have opened another app.
  if ([action isEqual:@"appOpens"]) {
    NSArray *opened = appOpens.copy;
    if (request[@"forget"]) [appOpens removeAllObjects];
    return @{@"opened": opened, @"hooked": @(openAddress && openConfigured && openWith)};
  }
  // A person's click in the middle of the page on screen. One sent over the page protocol is marked as a tool's.
  if ([action isEqual:@"clickPage"]) {
    NSView *view = shownView(focusedWindow.contentView, ^BOOL(NSView *page) { return [NSStringFromClass(page.class) isEqual:@"RenderWidgetHostViewCocoa"]; });
    if (!view) return @{@"clicked": @NO};
    NSPoint place = [view convertPoint:NSMakePoint(NSMidX(view.bounds), NSMidY(view.bounds)) toView:nil];
    NSEvent *(^mouse)(NSEventType, float) = ^(NSEventType type, float pressure) {
      return [NSEvent mouseEventWithType:type location:place modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:view.window.windowNumber
        context:nil eventNumber:0 clickCount:1 pressure:pressure];
    };
    [view mouseDown:mouse(NSEventTypeLeftMouseDown, 1)];
    [view mouseUp:mouse(NSEventTypeLeftMouseUp, 0)];
    return @{@"clicked": @YES};
  }
  // Takes the keyboard from whatever has it in the window.
  if ([action isEqual:@"noKeyboard"]) return @{@"taken": @([focusedWindow makeFirstResponder:nil])};
  // Which window and view have the keyboard, as AppKit and the probe see it, and the order of the windows.
  if ([action isEqual:@"keyboard"]) {
    NSMutableArray *order = [NSMutableArray new];
    for (NSWindow *window in NSApp.orderedWindows) if (window.visible && [NSStringFromClass(window.class) isEqual:@"Arc.BrowserWindow"]) [order addObject:@(window.windowNumber)];
    NSResponder *view = focusedWindow.firstResponder;
    return @{@"window": NSStringFromClass(focusedWindow.class) ?: @"", @"number": @(focusedWindow.windowNumber), @"view": NSStringFromClass(view.class) ?: @"",
      @"text": [view isKindOfClass:NSText.class] ? ((NSText *)view).string : @"", @"order": order};
  }
  // The elements whose texts contain `text` (or all of them), and with `press`, presses the first one that can be.
  if ([action isEqual:@"elements"]) {
    NSMutableArray *found = [NSMutableArray new];
    NSString *wanted = request[@"text"];
    __block BOOL pressed = NO;
    for (NSWindow *window in NSApp.windows.copy) {
      if (!window.visible) continue;
      eachElement(window.contentView, [NSMutableSet new], 0, ^(id element) {
        NSArray *texts = textsOf(element);
        if (!texts.count) return;
        if (wanted && ![[texts componentsJoinedByString:@"\n"] containsString:wanted]) return;
        NSRect frame = [element respondsToSelector:@selector(accessibilityFrame)] ? [element accessibilityFrame] : NSZeroRect;
        if (request[@"press"] && !pressed) {
          pressed = [element isKindOfClass:NSButton.class] ? ([(NSButton *)element performClick:nil], YES)
            : [element respondsToSelector:@selector(accessibilityPerformPress)] && [element accessibilityPerformPress];
        }
        [found addObject:@{@"class": NSStringFromClass([element class]), @"role": textOf(element, @selector(accessibilityRole)), @"texts": texts, @"window": @(window.windowNumber),
          @"x": @(middle(frame.origin.x, frame.size.width)), @"y": @(middle(frame.origin.y, frame.size.height)), @"width": @(frame.size.width), @"height": @(frame.size.height),
          @"alpha": @([element isKindOfClass:NSView.class] ? ((NSView *)element).alphaValue : 1)}];
      });
    }
    return @{@"elements": found, @"pressed": @(pressed)};
  }
  // What each sheet and alert on screen says.
  if ([action isEqual:@"questions"]) {
    NSMutableArray *questions = [NSMutableArray new];
    for (NSWindow *window in NSApp.windows) {
      if (!window.visible || (!window.sheetParent && ![NSStringFromClass(window.class) containsString:@"Alert"])) continue;
      NSMutableArray *texts = [NSMutableArray new];
      addTexts(window.contentView, texts);
      [questions addObject:texts.count ? [texts componentsJoinedByString:@" / "] : NSStringFromClass(window.class)];
    }
    return @{@"questions": questions};
  }
  if ([action isEqual:@"tabRow"]) return tabRow(request[@"title"], request[@"button"], [request[@"press"] boolValue]);
  id page = request[@"page"] ? enginePage(request[@"page"]) : nil;
  // Calls something on a page's engine object: shareThisTab, discard, or setting its delegate again.
  if ([action isEqual:@"onPage"]) {
    if (!page) return @{@"found": @NO};
    if (request[@"send"]) ((void (*)(id, SEL))objc_msgSend)(page, NSSelectorFromString(request[@"send"]));
    if (request[@"delegateAgain"]) {
      id delegate = [engineDelegates objectForKey:page];
      if (!delegate) return @{@"found": @NO};
      ((void (*)(id, SEL, id))objc_msgSend)(page, NSSelectorFromString(@"setUIDelegate:"), delegate);
    }
    return @{@"found": @YES};
  }
  if ([action isEqual:@"capture"]) {
    if (!page) return @{@"found": @NO};
    NSArray<NSNumber *> *at = request[@"region"];
    CGRect region = CGRectMake(at[0].doubleValue, at[1].doubleValue, at[2].doubleValue, at[3].doubleValue);
    [engineCaptures removeAllObjects];
    engineCaptureCount++;
    NSUInteger turn = engineCaptureCount;
    ((void (*)(id, SEL, CGRect, void (^)(NSImage *)))objc_msgSend)(page, NSSelectorFromString(@"captureRegion:completion:"), region, ^(NSImage *image) {
      NSDictionary *answered = colorOf(image);
      dispatch_async(dispatch_get_main_queue(), ^{ if (turn == engineCaptureCount) [engineCaptures addObject:answered]; });
    });
    return @{@"found": @YES};
  }
  if ([action isEqual:@"captured"]) return @{@"answers": engineCaptures.copy};
  return nil;
}
