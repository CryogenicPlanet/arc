// Loaded into the rehearsal's app. It presses ArcMod's own menu items and buttons, and says what its alerts and panels
// show. Questions come in as a file named "in", answers go out as "out". No keystrokes.
#import <AppKit/AppKit.h>

static NSString *folder;

static void readTexts(NSView *view, NSMutableArray<NSString *> *texts, NSString *wanted, NSButton **found) {
  if ([view isKindOfClass:NSButton.class]) {
    NSButton *button = (NSButton *)view;
    [texts addObject:[NSString stringWithFormat:@"[%@%@]", button.title, button.enabled ? @"" : @" off"]];
    if (wanted && button.enabled && [button.title isEqual:wanted]) *found = button;
  } else if ([view isKindOfClass:NSTextField.class] && ((NSTextField *)view).stringValue.length) {
    [texts addObject:((NSTextField *)view).stringValue];
  }
  for (NSView *child in view.subviews) readTexts(child, texts, wanted, found);
}

// ArcMod's own item. Arc has a "Check for Updates…" too, with another action.
static NSMenuItem *updateItem(NSMenu *menu, NSString *prefix) {
  [menu update];
  for (NSMenuItem *item in menu.itemArray) {
    if ([item.title hasPrefix:prefix] && item.action == NSSelectorFromString(@"update:")) return item;
    NSMenuItem *inside = item.submenu ? updateItem(item.submenu, prefix) : nil;
    if (inside) return inside;
  }
  return nil;
}

static void answer(NSString *question) {
  static int queueRuns;
  NSString *wanted = [question hasPrefix:@"button "] ? [question substringFromIndex:7] : nil, *result = @"";
  NSMutableArray<NSString *> *shown = [NSMutableArray new];
  NSButton *button = nil;
  for (NSWindow *window in NSApp.windows) {
    if (!window.visible || !([window isKindOfClass:NSPanel.class] || window == NSApp.modalWindow)) continue;
    NSMutableArray<NSString *> *texts = [NSMutableArray new];
    readTexts(window.contentView, texts, wanted, &button);
    [shown addObject:[NSString stringWithFormat:@"%@: %@", window.title, [texts componentsJoinedByString:@" | "]]];
  }
  if (wanted) result = button ? @"pressed" : @"missing";
  NSMenuItem *item = [question hasPrefix:@"menu "] ? updateItem(NSApp.mainMenu, [question substringFromIndex:5]) : nil;
  if ([question hasPrefix:@"menu "]) result = item ? @"pressed" : @"missing";
  // How often a block of the main queue has run. Arc's page titles come over that queue.
  if ([question isEqual:@"queue"]) {
    result = [NSString stringWithFormat:@"%d", queueRuns];
    dispatch_async(dispatch_get_main_queue(), ^{ queueRuns++; });
  }
  [[NSString stringWithFormat:@"%@\n%@", result, [shown componentsJoinedByString:@"\n"]] writeToFile:[folder stringByAppendingPathComponent:@"out"]
    atomically:YES encoding:NSUTF8StringEncoding error:nil];
  // After the answer: both can open an alert that doesn't return until it's closed.
  if (button) [button performSelector:@selector(performClick:) withObject:nil afterDelay:0 inModes:@[NSRunLoopCommonModes]];
  if (item) dispatch_async(dispatch_get_main_queue(), ^{ [NSApp sendAction:item.action to:item.target from:item]; });
}

__attribute__((constructor)) static void start(void) {
  folder = NSProcessInfo.processInfo.environment[@"REHEARSAL_PRESS"];
  unsetenv("DYLD_INSERT_LIBRARIES");
  if (!folder || ![NSProcessInfo.processInfo.processName isEqual:@"Arc"]) return;
  NSTimer *timer = [NSTimer timerWithTimeInterval:0.1 repeats:YES block:^(__unused NSTimer *tick) {
    NSString *in = [folder stringByAppendingPathComponent:@"in"], *question = [NSString stringWithContentsOfFile:in encoding:NSUTF8StringEncoding error:nil];
    if (!question) return;
    [NSFileManager.defaultManager removeItemAtPath:in error:nil];
    answer(question);
  }];
  [NSRunLoop.mainRunLoop addTimer:timer forMode:NSRunLoopCommonModes];
}
