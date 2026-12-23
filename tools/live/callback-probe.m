// The probe's part for tools/live/callback-checks.ts; probe.m includes this file. It moves pretend fingers over the page
// on screen and presses keys in it, by handing event objects to the test app itself, and notes what the engine then
// tells the app. Nothing goes through macOS, so no other app and no real pointer or keyboard is involved.

static NSMutableArray *callbackLog;
static void noteCallback(NSString *name, NSDictionary *details) {
  NSMutableDictionary *entry = [details mutableCopy];
  entry[@"call"] = name;
  [callbackLog addObject:entry];
}
static NSString *pageAddress(id page) { return [[page valueForKey:@"url"] description] ?: @""; }

static BOOL (*canLeave)(id, SEL, id, NSUInteger);
static BOOL noteCanLeave(id self, SEL command, id page, NSUInteger direction) {
  BOOL answer = canLeave(self, command, page, direction);
  noteCallback(@"can leave", @{@"page": pageAddress(page), @"value": @(direction), @"yes": @(answer)});
  return answer;
}
static void (*willLeave)(id, SEL, id, NSUInteger);
static void noteWillLeave(id self, SEL command, id page, NSUInteger direction) {
  noteCallback(@"will leave", @{@"page": pageAddress(page), @"value": @(direction)});
  willLeave(self, command, page, direction);
}
static void (*consumedKey)(id, SEL, id, int, int, NSUInteger);
static void noteConsumedKey(id self, SEL command, id page, int key, int flags, NSUInteger type) {
  noteCallback(@"key", @{@"page": pageAddress(page), @"value": @(key), @"flags": @(flags), @"type": @(type)});
  consumedKey(self, command, page, key, flags, type);
}
static void (*copiedLink)(id, SEL, id, NSString *);
static void noteCopiedLink(id self, SEL command, id page, NSString *link) {
  noteCallback(@"copied link", @{@"page": pageAddress(page), @"text": [link description] ?: @""});
  copiedLink(self, command, page, link);
}
static void (*inspectMode)(id, SEL, id, NSUInteger);
static void noteInspectMode(id self, SEL command, id tools, NSUInteger mode) {
  noteCallback(@"inspect", @{@"value": @(mode)});
  inspectMode(self, command, tools, mode);
}
// Chromium's own question before a two-finger swipe shows its arrow. It shows that the pretend swipe got that far.
static BOOL (*canGo)(id, SEL, int, id);
static BOOL noteCanGo(id self, SEL command, int direction, id window) {
  BOOL answer = canGo(self, command, direction, window);
  noteCallback(@"swipe asks", @{@"value": @(direction), @"yes": @(answer)});
  return answer;
}

static BOOL swipesOn(id self, SEL command) { return YES; }
static NSMutableArray *callbackProblems;
static IMP watchMethod(NSString *owner, NSString *selector, const char *types, IMP replacement) {
  Method method = class_getInstanceMethod(NSClassFromString(owner), NSSelectorFromString(selector));
  // Swift adds class names to its methods' types.
  NSString *found = method ? [@(method_getTypeEncoding(method)) stringByReplacingOccurrencesOfString:@"\"[^\"]*\"" withString:@"" options:NSRegularExpressionSearch range:NSMakeRange(0, strlen(method_getTypeEncoding(method)))] : @"missing";
  if ([found isEqual:@(types)]) return method_setImplementation(method, replacement);
  [callbackProblems addObject:[NSString stringWithFormat:@"%@ %@ is %@", owner, selector, found]];
  return NULL;
}
#include "devtools-probe.m"
static void listenToCallbacks(void) {
  if (callbackLog) return;
  callbackLog = [NSMutableArray new];
  callbackProblems = [NSMutableArray new];
  NSString *app = @"_TtC3ADK18WebContentChromium";
  canLeave = (void *)watchMethod(app, @"webContents:canExternallyNavigate:", "B32@0:8@16Q24", (IMP)noteCanLeave);
  willLeave = (void *)watchMethod(app, @"webContents:willExternallyNavigate:", "v32@0:8@16Q24", (IMP)noteWillLeave);
  consumedKey = (void *)watchMethod(app, @"webContents:didConsumeKey:withModifierFlags:underlyingEventType:", "v40@0:8@16i24i28Q32", (IMP)noteConsumedKey);
  copiedLink = (void *)watchMethod(app, @"webContents:onCopyLinkToContextMenu:", "v32@0:8@16@24", (IMP)noteCopiedLink);
  inspectMode = (void *)watchMethod(app, @"webContentsDevTools:inspectModeDidChange:", "v32@0:8@16Q24", (IMP)noteInspectMode);
  canGo = (void *)watchMethod(@"ChromeRenderWidgetHostViewMacDelegate", @"canNavigateInDirection:onWindow:", "B28@0:8i16@20", (IMP)noteCanGo);
  listenToDevTools();
  // System Settings has a switch for swiping between pages; the test Mac may have it off.
  method_setImplementation(class_getClassMethod(NSEvent.class, @selector(isSwipeTrackingFromScrollEventsEnabled)), (IMP)swipesOn);
}

@interface CallbackTouch : NSTouch
@property NSPoint place;
@end
@implementation CallbackTouch
- (NSPoint)normalizedPosition { return self.place; }
@end

// A real scroll event with other answers, as Chromium's own swipe tests use.
@interface CallbackEvent : NSEvent
@end
static char callbackFacts;
@implementation CallbackEvent
- (id)fact:(NSString *)name { return [objc_getAssociatedObject(self, &callbackFacts) objectForKey:name]; }
- (NSEventType)type { return [[self fact:@"type"] unsignedIntegerValue]; }
- (NSEventPhase)phase { return [[self fact:@"phase"] unsignedIntegerValue]; }
- (NSEventPhase)momentumPhase { return NSEventPhaseNone; }
- (NSWindow *)window { return [self fact:@"window"]; }
- (NSInteger)windowNumber { return self.window.windowNumber; }
- (NSPoint)locationInWindow { return [[self fact:@"place"] pointValue]; }
- (NSEventModifierFlags)modifierFlags { return 0; }
- (NSTimeInterval)timestamp { return [[self fact:@"time"] doubleValue]; }
- (BOOL)isDirectionInvertedFromDevice { return NO; }
- (BOOL)hasPreciseScrollingDeltas { return YES; }
- (CGFloat)scrollingDeltaX { return [[self fact:@"x"] doubleValue]; }
- (CGFloat)scrollingDeltaY { return [[self fact:@"y"] doubleValue]; }
- (CGFloat)deltaX { return [[self fact:@"x"] doubleValue]; }
- (CGFloat)deltaY { return [[self fact:@"y"] doubleValue]; }
- (NSSet<NSTouch *> *)touchesMatchingPhase:(NSTouchPhase)phase inView:(NSView *)view {
  CallbackTouch *touch = [CallbackTouch new];
  touch.place = [[self fact:@"finger"] pointValue];
  return [NSSet setWithObject:touch];
}
@end

static NSEvent *callbackEvent(NSView *view, NSEventType type, NSEventPhase phase, double x, double y, NSPoint finger) {
  CGEventRef scroll = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, 0, 0);
  CGEventSetIntegerValueField(scroll, kCGScrollWheelEventIsContinuous, 1);
  CGEventSetIntegerValueField(scroll, kCGScrollWheelEventPointDeltaAxis1, (int64_t)y);
  CGEventSetIntegerValueField(scroll, kCGScrollWheelEventPointDeltaAxis2, (int64_t)x);
  NSEvent *event = [NSEvent eventWithCGEvent:scroll];
  CFRelease(scroll);
  object_setClass(event, CallbackEvent.class);
  NSPoint middle = [view convertPoint:NSMakePoint(NSMidX(view.bounds), NSMidY(view.bounds)) toView:nil];
  objc_setAssociatedObject(event, &callbackFacts, @{@"type": @(type), @"phase": @(phase), @"x": @(x), @"y": @(y), @"window": view.window, @"place": @(middle),
    @"finger": @(finger), @"time": @(NSProcessInfo.processInfo.systemUptime)}, OBJC_ASSOCIATION_RETAIN);
  return event;
}

static void addPageViews(NSView *view, NSMutableArray<NSView *> *found) {
  if (!view || view.hiddenOrHasHiddenAncestor) return;
  if ([NSStringFromClass(view.class) isEqual:@"RenderWidgetHostViewCocoa"]) [found addObject:view];
  for (NSView *child in view.subviews) addPageViews(child, found);
}
// The pages on screen in the window with the keyboard, or in the one whose class ends with `window`, back to front. A
// split view has two, and so does a window with a Peek.
static NSArray<NSView *> *pageViews(NSDictionary *request) {
  NSMutableArray *found = [NSMutableArray new];
  NSString *wanted = request[@"window"];
  for (NSWindow *window in NSApp.windows)
    if (window.visible && (wanted ? [NSStringFromClass(window.class) hasSuffix:wanted] : window == focusedWindow)) addPageViews(window.contentView, found);
  return found;
}
static NSView *swipedPage(NSDictionary *request) {
  NSArray *all = pageViews(request);
  NSUInteger index = [request[@"view"] unsignedIntegerValue];
  return index < all.count ? all[index] : nil;
}

// Two fingers on a trackpad. `path` is how far they are from where they started, as a part of the trackpad's width, for
// every 25 ms: above 0 goes back. Chromium wants 0.08. They lift at the end, or with `end` "cancel" macOS takes the
// gesture away. The page has to answer the first scroll before Chromium thinks of a swipe, so this takes its time.
static BOOL swiping;
static void swipe(NSView *page, NSArray<NSNumber *> *path, BOOL cancel) {
  swiping = YES;
  NSPoint (^fingerAt)(double) = ^(double moved) { return NSMakePoint(.5 - moved, .5); };
  void (^after)(NSUInteger, void (^)(void)) = ^(NSUInteger step, void (^work)(void)) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(step * 25 * NSEC_PER_MSEC)), dispatch_get_main_queue(), work);
  };
  [page touchesBeganWithEvent:callbackEvent(page, NSEventTypeGesture, 0, 0, 0, fingerAt(0))];
  [page scrollWheel:callbackEvent(page, NSEventTypeScrollWheel, NSEventPhaseMayBegin, 0, 0, fingerAt(0))];
  __block double before = 0;
  [path enumerateObjectsUsingBlock:^(NSNumber *place, NSUInteger index, BOOL *stop) {
    after(index * (index < 3 ? 4 : 1) + (index < 3 ? 1 : 10), ^{
      double now = place.doubleValue, moved = (now - before) * 1000;
      before = now;
      [page scrollWheel:callbackEvent(page, NSEventTypeScrollWheel, index == 0 ? NSEventPhaseBegan : NSEventPhaseChanged, moved, 0, fingerAt(now))];
      [page touchesMovedWithEvent:callbackEvent(page, NSEventTypeGesture, 0, 0, 0, fingerAt(now))];
    });
  }];
  after(path.count + 14, ^{
    NSEvent *last = callbackEvent(page, NSEventTypeGesture, 0, 0, 0, fingerAt(before));
    if (cancel) [page touchesCancelledWithEvent:last]; else [page touchesEndedWithEvent:last];
    [page scrollWheel:callbackEvent(page, NSEventTypeScrollWheel, cancel ? NSEventPhaseCancelled : NSEventPhaseEnded, 0, 0, fingerAt(before))];
    swiping = NO;
  });
}

// Everything a window says to accessibility, such as the words in Arc's own messages.
static void addSaid(id element, NSMutableArray *found, int depth) {
  if (!element || depth > 40 || found.count > 2000) return;
  for (NSString *name in @[@"accessibilityLabel", @"accessibilityTitle", @"accessibilityValue"]) {
    if (![element respondsToSelector:NSSelectorFromString(name)]) continue;
    id text = ((id (*)(id, SEL))objc_msgSend)(element, NSSelectorFromString(name));
    if ([text isKindOfClass:NSString.class] && [text length] && ![found containsObject:text]) [found addObject:text];
  }
  if (![element respondsToSelector:@selector(accessibilityChildren)] || [NSStringFromClass([element class]) containsString:@"RenderWidgetHostView"]) return;
  for (id child in [element accessibilityChildren] ?: @[]) addSaid(child, found, depth + 1);
}

static NSDictionary *callbackAnswer(NSDictionary *request) {
  NSString *action = request[@"do"];
  if ([action isEqual:@"callbacks"]) {
    listenToCallbacks();
    NSArray *seen = callbackLog.copy;
    if (request[@"forget"]) [callbackLog removeAllObjects];
    return @{@"calls": seen, @"problems": callbackProblems, @"swiping": @(swiping)};
  }
  if ([action isEqual:@"pageViews"]) {
    NSMutableArray *found = [NSMutableArray new], *owners = [NSMutableArray new];
    for (NSView *view in pageViews(request)) {
      [found addObject:NSStringFromRect([view convertRect:view.bounds toView:nil])];
      [owners addObject:@(view.window.windowNumber)];
    }
    return @{@"views": found, @"windows": owners};
  }
  if ([action isEqual:@"swipe"]) {
    NSView *page = swipedPage(request);
    if (page) swipe(page, request[@"path"], [request[@"end"] isEqual:@"cancel"]);
    return @{@"swiped": @(page != nil)};
  }
  // Three fingers, when System Settings gives those to swiping between pages. macOS sends one event for the whole gesture.
  if ([action isEqual:@"pageSwipe"]) {
    NSView *page = swipedPage(request);
    [page swipeWithEvent:callbackEvent(page, NSEventTypeSwipe, 0, [request[@"x"] doubleValue], [request[@"y"] doubleValue], NSZeroPoint)];
    return @{@"swiped": @(page != nil)};
  }
  if ([action isEqual:@"key"]) {
    NSView *page = swipedPage(request);
    if (!page || ![page.window makeFirstResponder:page]) return @{@"pressed": @NO};
    NSEventModifierFlags flags = [request[@"flags"] unsignedIntegerValue];
    NSEvent *(^event)(NSEventType) = ^(NSEventType type) {
      return [NSEvent keyEventWithType:type location:NSZeroPoint modifierFlags:flags timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:page.window.windowNumber context:nil
        characters:request[@"text"] charactersIgnoringModifiers:request[@"text"] isARepeat:NO keyCode:[request[@"code"] unsignedShortValue]];
    };
    // As macOS does for the window with the keyboard, which the test build's window only pretends to be: a shortcut goes to
    // the window first, then to the menu bar, and only then it's an ordinary key.
    NSEvent *down = event(NSEventTypeKeyDown);
    BOOL used = (flags & (NSEventModifierFlagCommand | NSEventModifierFlagControl)) && ([page.window performKeyEquivalent:down] || [NSApp.mainMenu performKeyEquivalent:down]);
    if (!used) [page.window sendEvent:down];
    [page.window sendEvent:event(NSEventTypeKeyUp)];
    return @{@"pressed": @YES};
  }
  if ([action isEqual:@"said"]) {
    NSMutableArray *texts = [NSMutableArray new];
    for (NSWindow *window in NSApp.windows) if (window.visible) addSaid(window, texts, 0);
    return @{@"texts": texts};
  }
  return @{};
}
