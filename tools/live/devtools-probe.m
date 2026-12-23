// The probe's part for tools/live/devtools-checks.ts; callback-probe.m includes this file. It notes what the engine and
// the app tell each other about Developer Tools.
static void (*displayAs)(id, SEL, id, NSUInteger);
static void noteDisplayAs(id self, SEL command, id tools, NSUInteger place) {
  noteCallback(@"display", @{@"value": @(place)});
  displayAs(self, command, tools, place);
}
static void (*toolsNeedFocus)(id, SEL, id);
static void noteToolsNeedFocus(id self, SEL command, id tools) {
  noteCallback(@"tools need focus", @{});
  toolsNeedFocus(self, command, tools);
}
static void (*toolsClosed)(id, SEL, id);
static void noteToolsClosed(id self, SEL command, id tools) {
  noteCallback(@"tools closed", @{});
  toolsClosed(self, command, tools);
}
static void listenToDevTools(void) {
  NSString *app = @"_TtC3ADK18WebContentChromium";
  displayAs = (void *)watchMethod(app, @"webContentsDevTools:displayAs:", "v32@0:8@16Q24", (IMP)noteDisplayAs);
  toolsNeedFocus = (void *)watchMethod(app, @"webContentsDevToolsNeedsFocus:", "v24@0:8@16", (IMP)noteToolsNeedFocus);
  toolsClosed = (void *)watchMethod(app, @"webContentsDevToolsDidClose:", "v24@0:8@16", (IMP)noteToolsClosed);
  // What the app asks of the engine.
  Class tools = NSClassFromString(@"ArcWebContentsDevTools");
  for (NSString *name in @[@"open", @"openInspectView", @"openConsoleView", @"openNetworkView", @"close"]) {
    Method method = class_getInstanceMethod(tools, NSSelectorFromString(name));
    if (!method) { [callbackProblems addObject:[@"ArcWebContentsDevTools is missing " stringByAppendingString:name]]; continue; }
    void (*original)(id, SEL) = (void *)method_getImplementation(method);
    method_setImplementation(method, imp_implementationWithBlock(^(id self) {
      noteCallback([@"app: " stringByAppendingString:name], @{});
      original(self, NSSelectorFromString(name));
    }));
  }
}
