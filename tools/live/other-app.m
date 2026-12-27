// The app that a person works in while an agent uses ArcMod behind it (harness.ts, toOtherApp). It does nothing, and ends
// with the test run that started it.
#import <AppKit/AppKit.h>

int main(int count, const char **arguments) {
  @autoreleasepool {
    pid_t run = count > 1 ? atoi(arguments[1]) : 0;
    [NSApplication sharedApplication];
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(40, 80, 320, 160) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
    window.title = @"Other App";
    [window makeKeyAndOrderFront:nil];
    [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(__unused NSTimer *timer) { if (run <= 0 || kill(run, 0) != 0) exit(0); }];
    [NSApp run];
  }
}
