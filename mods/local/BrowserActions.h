#import <AppKit/AppKit.h>

/// Lets the agents the user allowed use ArcMod itself: its windows, Spaces, sidebar and tabs. The engine takes calls and events only from and to
/// an allowed debugging connection. Returns why it can't, or nil. Before anything else replaces Arc's `executeJavascript:` (see ArcModFindPages).
NSString *ArcModInstallBrowserActions(void (*openSettings)(void), BOOL (*settingsShown)(void));
