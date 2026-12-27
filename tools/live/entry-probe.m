// The part of the probe that opens every menu Arc can build and lists every control a person can press. It sends no
// keys and no events through macOS: a right click is an event object handed to one of the test app's own windows.
#import "entry-probe.h"
#import <objc/message.h>
#import <objc/runtime.h>

static NSMenu *shownMenu;     // what the last menu to open was; none of them really opens
static NSString *wantedItem;  // the item to press in the next menu, or nil to only list it
static BOOL listHidden;       // also list items nobody sees, which are there for their shortcut
static BOOL pressedItem;

static NSString *shortcutOf(NSMenuItem *item) {
  if (!item.keyEquivalent.length) return @"";
  NSEventModifierFlags flags = item.keyEquivalentModifierMask;
  return [NSString stringWithFormat:@"%@%@%@%@%@", flags & NSEventModifierFlagControl ? @"Ctrl+" : @"", flags & NSEventModifierFlagOption ? @"Alt+" : @"",
    flags & NSEventModifierFlagShift ? @"Shift+" : @"", flags & NSEventModifierFlagCommand ? @"Cmd+" : @"", item.keyEquivalent];
}

// Lists a menu's items the way they'd look when it opens, or presses the one with this path.
static BOOL listMenu(NSMenu *menu, NSString *prefix, NSString *wanted, NSMutableArray *found) {
  if ([menu.delegate respondsToSelector:@selector(menuNeedsUpdate:)]) [menu.delegate menuNeedsUpdate:menu];
  [menu update];
  for (NSInteger i = 0; i < menu.numberOfItems; i++) {
    NSMenuItem *item = [menu itemAtIndex:i];
    if (item.separatorItem || (item.hidden && !listHidden)) continue;
    NSString *path = [prefix stringByAppendingString:item.title.length ? item.title : item.attributedTitle.string ?: @""];
    if (item.submenu) {
      // A submenu that is off can't be opened, whatever its items say.
      if (!item.enabled && found) [found addObject:@{@"path": path, @"enabled": @NO, @"action": @"submenu", @"target": @"", @"shortcut": @""}];
      if (listMenu(item.submenu, [path stringByAppendingString:@" > "], wanted, found)) return YES;
    } else if (!wanted) {
      id target = item.target ?: (item.action ? [NSApp targetForAction:item.action to:nil from:item] : nil);
      [found addObject:@{@"path": path, @"enabled": @(item.enabled), @"action": item.action ? NSStringFromSelector(item.action) : @"", @"target": target ? NSStringFromClass([target class]) : @"",
        @"shortcut": shortcutOf(item), @"alternate": @(item.alternate), @"hidden": @(item.hidden), @"view": @(item.view != nil)}];
    } else if ([path isEqual:wanted] && item.enabled) {
      [menu performActionForItemAtIndex:i];
      return YES;
    }
  }
  return NO;
}

// The item that a key starts although no menu shows it.
static NSMenuItem *keyOnlyItem(NSMenu *menu, SEL command) {
  if ([menu.delegate respondsToSelector:@selector(menuNeedsUpdate:)]) [menu.delegate menuNeedsUpdate:menu];
  [menu update];
  for (NSMenuItem *item in menu.itemArray) {
    if (!item.submenu && item.hidden && item.allowsKeyEquivalentWhenHidden && item.action == command) return item;
    NSMenuItem *found = item.submenu ? keyOnlyItem(item.submenu, command) : nil;
    if (found) return found;
  }
  return nil;
}

// The menu as a person sees it before opening a submenu, with "-" for each line between groups.
static NSArray *titlesOf(NSMenu *menu) {
  NSMutableArray *titles = [NSMutableArray new];
  for (NSMenuItem *item in menu.itemArray) if (!item.hidden) [titles addObject:item.separatorItem ? @"-" : item.title.length ? item.title : item.attributedTitle.string ?: @""];
  return titles;
}

void noteMenu(NSMenu *menu) {
  shownMenu = menu;
  NSString *wanted = wantedItem;
  wantedItem = nil;
  if (wanted) pressedItem = listMenu(menu, @"", wanted, nil);
}
// Buttons open their menus this way.
static BOOL popUpFromButton(NSMenu *menu, SEL command, NSMenuItem *item, NSPoint place, NSView *view) {
  noteMenu(menu);
  return NO;
}

// Front to back, then the ones NSApp.orderedWindows leaves out: it has no panels, and Little Arc can be one.
static NSArray<NSWindow *> *shownWindows(NSString *wanted) {
  NSMutableOrderedSet *all = [NSMutableOrderedSet orderedSetWithArray:NSApp.orderedWindows];
  [all addObjectsFromArray:NSApp.windows];
  return [all.array filteredArrayUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(NSWindow *window, NSDictionary *ignored) {
    return window.visible && window.alphaValue > 0 && window.frame.size.width >= 20 && (!wanted.length || [NSStringFromClass(window.class) containsString:wanted]);
  }]];
}
static BOOL isPage(NSView *view) {
  for (NSView *one = view; one; one = one.superview) if ([NSStringFromClass(one.class) containsString:@"RenderWidgetHost"] || [NSStringFromClass(one.class) containsString:@"WebContentsView"]) return YES;
  return NO;
}
// What a person would call the thing at this place: its own words, or those of what it's in.
static NSString *nameOf(NSView *view) {
  for (NSView *one = view; one; one = one.superview) {
    if ([one isKindOfClass:NSTextField.class] && ((NSTextField *)one).stringValue.length) return ((NSTextField *)one).stringValue;
    NSString *label = one.accessibilityLabel ?: one.accessibilityTitle;
    if (label.length) return label;
    if ([one isKindOfClass:NSTableRowView.class]) break;
  }
  return @"";
}
static NSString *chainOf(NSView *view) {
  NSMutableArray *names = [NSMutableArray new];
  for (NSView *one = view; one && names.count < 6; one = one.superview) [names addObject:NSStringFromClass(one.class)];
  return [names componentsJoinedByString:@" < "];
}

static BOOL click(NSWindow *window, NSPoint place, BOOL right, NSEventModifierFlags held) {
  NSEventType down = right ? NSEventTypeRightMouseDown : NSEventTypeLeftMouseDown, up = right ? NSEventTypeRightMouseUp : NSEventTypeLeftMouseUp;
  NSEvent *(^event)(NSEventType) = ^(NSEventType type) {
    return [NSEvent mouseEventWithType:type location:place modifierFlags:held timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
  };
  // A view that waits for the button to come up takes this one from the app's own queue.
  if (!right) [NSApp postEvent:event(up) atStart:NO];
  [window sendEvent:event(down)];
  return YES;
}

// Right-clicks every different thing in a window, outside its page, and lists the menu each gives.
static NSArray *everyMenu(NSWindow *window) {
  NSView *top = window.contentView.superview ?: window.contentView;
  NSMutableSet *seen = [NSMutableSet new];
  NSMutableArray *menus = [NSMutableArray new];
  NSSize size = window.frame.size;
  for (CGFloat y = size.height - 4; y > 0; y -= 9) for (CGFloat x = 4; x < size.width; x += 14) {
    NSView *view = [top hitTest:NSMakePoint(x, y)];
    if (!view || [seen containsObject:[NSValue valueWithNonretainedObject:view]] || isPage(view)) continue;
    // Rows of a list are one view for this; ask again for each row.
    if (![view isKindOfClass:NSTableView.class] && ![view isKindOfClass:NSCollectionView.class] && ![view isKindOfClass:NSClipView.class]) [seen addObject:[NSValue valueWithNonretainedObject:view]];
    shownMenu = nil;
    click(window, NSMakePoint(x, y), YES, 0);
    if (!shownMenu) continue;
    NSMutableArray *items = [NSMutableArray new];
    listMenu(shownMenu, @"", nil, items);
    NSDictionary *menu = @{@"on": nameOf(view), @"view": chainOf(view), @"x": @(x), @"y": @(y), @"items": items, @"titles": titlesOf(shownMenu)};
    BOOL again = NO;
    for (NSDictionary *other in menus) if ([other[@"items"] isEqual:items] && [other[@"on"] isEqual:menu[@"on"]]) again = YES;
    if (!again) [menus addObject:menu];
  }
  return menus;
}

static NSView *findText(NSView *view, NSString *text) {
  if (view.hiddenOrHasHiddenAncestor || view.visibleRect.size.width < 2 || isPage(view)) return nil;
  if ([view isKindOfClass:NSTextField.class] && [((NSTextField *)view).stringValue isEqual:text]) return view;
  if ([view.accessibilityLabel isEqual:text] || [view.accessibilityTitle isEqual:text]) return view;
  for (NSView *child in view.subviews) { NSView *found = findText(child, text); if (found) return found; }
  return nil;
}

// Every control VoiceOver could press.
static void listControls(id element, int depth, NSMutableArray *found, NSMutableSet *seen) {
  if (!element || depth > 40 || [seen containsObject:[NSValue valueWithNonretainedObject:element]]) return;
  [seen addObject:[NSValue valueWithNonretainedObject:element]];
  if ([element isKindOfClass:NSView.class] && (((NSView *)element).hiddenOrHasHiddenAncestor || isPage(element))) return;
  NSString *role = [element respondsToSelector:@selector(accessibilityRole)] ? [element accessibilityRole] : nil;
  if ([@[NSAccessibilityButtonRole, NSAccessibilityMenuButtonRole, NSAccessibilityPopUpButtonRole, NSAccessibilityCheckBoxRole, NSAccessibilityLinkRole] containsObject:role ?: @""]) {
    NSString *label = [element respondsToSelector:@selector(accessibilityLabel)] ? [element accessibilityLabel] : nil;
    NSString *title = [element respondsToSelector:@selector(accessibilityTitle)] ? [element accessibilityTitle] : nil;
    NSString *identifier = [element respondsToSelector:@selector(accessibilityIdentifier)] ? [element accessibilityIdentifier] : nil;
    BOOL enabled = ![element respondsToSelector:@selector(isAccessibilityEnabled)] || [element isAccessibilityEnabled];
    [found addObject:@{@"class": NSStringFromClass([element class]), @"role": role, @"label": label ?: @"", @"title": [title isKindOfClass:NSString.class] ? title : @"", @"id": identifier ?: @"", @"enabled": @(enabled)}];
  }
  if (![element respondsToSelector:@selector(accessibilityChildren)]) return;
  for (id child in [element accessibilityChildren] ?: @[]) listControls(child, depth + 1, found, seen);
}
static id findControl(id element, NSString *name, int depth) {
  if (!element || depth > 40) return nil;
  if ([element isKindOfClass:NSView.class] && (((NSView *)element).hiddenOrHasHiddenAncestor || isPage(element))) return nil;
  for (NSString *key in @[@"accessibilityLabel", @"accessibilityTitle", @"accessibilityIdentifier"]) {
    SEL getter = NSSelectorFromString(key);
    id value = [element respondsToSelector:getter] ? ((id (*)(id, SEL))objc_msgSend)(element, getter) : nil;
    if ([value isEqual:name]) return element;
  }
  if (![element respondsToSelector:@selector(accessibilityChildren)]) return nil;
  for (id child in [element accessibilityChildren] ?: @[]) { id found = findControl(child, name, depth + 1); if (found) return found; }
  return nil;
}

static void listTexts(NSView *view, NSMutableArray *found) {
  if (view.hiddenOrHasHiddenAncestor || isPage(view)) return;
  if ([view isKindOfClass:NSTextField.class] && ((NSTextField *)view).stringValue.length) [found addObject:((NSTextField *)view).stringValue];
  else if ([view isKindOfClass:NSTextView.class] && ((NSTextView *)view).string.length) [found addObject:((NSTextView *)view).string];
  for (NSView *child in view.subviews) listTexts(child, found);
}

// Which Apple events reached the app since it started, such as "GURL/GURL" for a link and "aevt/odoc" for a file. macOS
// often starts an app without the link it was meant to open, and then the app can't be blamed for not opening it.
static NSMutableArray *events;
static IMP dispatchEvent;
static void noteEvent(const AppleEvent *event, NSString *after) {
  DescType type; Size size; AEEventClass kind = 0; AEEventID name = 0;
  AEGetAttributePtr(event, keyEventClassAttr, typeType, &type, &kind, sizeof kind, &size);
  AEGetAttributePtr(event, keyEventIDAttr, typeType, &type, &name, sizeof name, &size);
  NSString *(^text)(FourCharCode) = ^(FourCharCode code) { return [NSString stringWithFormat:@"%c%c%c%c", code >> 24, code >> 16 & 255, code >> 8 & 255, code & 255]; };
  [events addObject:[NSString stringWithFormat:@"%@/%@%@", text(kind), text(name), after]];
}
static OSErr dispatched(id self, SEL command, const AppleEvent *event, AppleEvent *reply, SRefCon context) {
  noteEvent(event, @"");
  return ((OSErr (*)(id, SEL, const AppleEvent *, AppleEvent *, SRefCon))dispatchEvent)(self, command, event, reply, context);
}
static OSErr nobodyTook(const AppleEvent *event, AppleEvent *reply, SRefCon context) {
  noteEvent(event, @" that nothing handles");
  return errAEEventNotHandled;
}
__attribute__((constructor)) static void watchEvents(void) {
  events = [NSMutableArray new];
  // Just before the main thread takes its first event, because this starts a thread: see start() in probe.m.
  CFRunLoopObserverRef first = CFRunLoopObserverCreateWithHandler(NULL, kCFRunLoopEntry, false, 0, ^(CFRunLoopObserverRef observer, CFRunLoopActivity activity) {
    AEInstallEventHandler(typeWildCard, typeWildCard, NewAEEventHandlerUPP(nobodyTook), 0, false);
  });
  CFRunLoopAddObserver(CFRunLoopGetMain(), first, kCFRunLoopCommonModes);
  CFRelease(first);
  Method method = class_getInstanceMethod(NSAppleEventManager.class, NSSelectorFromString(@"dispatchRawAppleEvent:withRawReply:handlerRefCon:"));
  if (method) dispatchEvent = method_setImplementation(method, (IMP)dispatched);
}

NSDictionary *entryAnswer(NSDictionary *request) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{ method_setImplementation(class_getInstanceMethod(NSMenu.class, @selector(popUpMenuPositioningItem:atLocation:inView:)), (IMP)popUpFromButton); });
  NSString *action = request[@"do"];
  NSWindow *window = shownWindows(request[@"window"]).firstObject;
  // The menu bar, or the menu the Dock asks for.
  if ([action isEqual:@"menu"]) {
    NSMutableArray *items = [NSMutableArray new];
    listHidden = [request[@"hidden"] boolValue];
    listMenu([request[@"menu"] isEqual:@"dock"] ? [NSApp.delegate applicationDockMenu:NSApp] : NSApp.mainMenu, @"", nil, items);
    listHidden = NO;
    return @{@"items": items};
  }
  // Starts such an item the way macOS does when its key is pressed, after this answer.
  if ([action isEqual:@"pressKeyOnly"]) {
    NSMenuItem *item = keyOnlyItem(NSApp.mainMenu, NSSelectorFromString(request[@"command"]));
    if (!item) return @{@"error": @"there is no hidden item that a key can start"};
    if (!item.enabled) return @{@"error": @"it's greyed out"};
    CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{ [item.menu performActionForItemAtIndex:[item.menu indexOfItem:item]]; });
    CFRunLoopWakeUp(CFRunLoopGetMain());
    return @{@"key": shortcutOf(item)};
  }
  if ([action isEqual:@"everyMenu"]) return window ? @{@"menus": everyMenu(window)} : @{@"error": @"no such window"};
  // Right-clicks something by its words and lists its menu, or presses `item` in it. With `button`, presses a control
  // that opens a menu instead.
  if ([action isEqual:@"menuOf"]) {
    if (!window) return @{@"error": @"no such window"};
    shownMenu = nil;
    pressedItem = NO;
    wantedItem = request[@"item"];
    if (request[@"button"]) {
      id control = findControl(window, request[@"button"], 0);
      if (!control) return @{@"error": @"no such control"};
      [control accessibilityPerformPress];
    } else {
      NSView *view = findText(window.contentView, request[@"text"]);
      if (!view) return @{@"error": @"nothing there has these words"};
      NSRect place = [view convertRect:view.visibleRect toView:nil];
      click(window, NSMakePoint(NSMidX(place), NSMidY(place)), YES, 0);
    }
    wantedItem = nil;
    if (!shownMenu) return @{@"error": @"no menu opened"};
    NSMutableArray *items = [NSMutableArray new];
    listMenu(shownMenu, @"", nil, items);
    return @{@"items": items, @"titles": titlesOf(shownMenu), @"pressed": @(pressedItem)};
  }
  // A click on something in the sidebar while Command is held, which adds it to what is selected. Command is only part
  // of this event; no key is pressed.
  if ([action isEqual:@"addToSelection"]) {
    NSView *view = window ? findText(window.contentView, request[@"text"]) : nil;
    if (!view) return @{@"error": @"nothing there has these words"};
    NSRect place = [view convertRect:view.visibleRect toView:nil];
    return @{@"clicked": @(click(window, NSMakePoint(NSMidX(place), NSMidY(place)), NO, NSEventModifierFlagCommand))};
  }
  if ([action isEqual:@"namedControls"]) {
    NSMutableArray *found = [NSMutableArray new];
    for (NSWindow *one in shownWindows(request[@"window"])) listControls(one, 0, found, [NSMutableSet new]);
    return @{@"controls": found};
  }
  // Presses a control through accessibility, as VoiceOver would, after this answer: some open a question and wait.
  if ([action isEqual:@"pressControl"]) {
    id control = window ? findControl(window, request[@"name"], 0) : nil;
    if (!control) return @{@"pressed": @NO, @"error": @"no such control"};
    CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{
      if (![control accessibilityPerformPress] && [control isKindOfClass:NSView.class]) {
        NSRect place = [control convertRect:((NSView *)control).visibleRect toView:nil];
        click(((NSView *)control).window, NSMakePoint(NSMidX(place), NSMidY(place)), NO, 0);
      }
    });
    CFRunLoopWakeUp(CFRunLoopGetMain());
    return @{@"pressed": @YES};
  }
  if ([action isEqual:@"texts"]) {
    NSMutableArray *found = [NSMutableArray new];
    for (NSWindow *one in shownWindows(request[@"window"])) listTexts(one.contentView, found);
    return @{@"texts": found};
  }
  if ([action isEqual:@"events"]) return @{@"events": [events copy]};
  // A page another device hands over (Handoff), as macOS gives it to the app.
  if ([action isEqual:@"handoff"]) {
    NSUserActivity *activity = [[NSUserActivity alloc] initWithActivityType:NSUserActivityTypeBrowsingWeb];
    activity.webpageURL = [NSURL URLWithString:request[@"url"]];
    return @{@"taken": @([NSApp.delegate application:NSApp continueUserActivity:activity restorationHandler:^(NSArray *ignored) {}])};
  }
  return nil;
}
