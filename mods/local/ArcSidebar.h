#import <AppKit/AppKit.h>

// The parts of Arc 1.168.0 that ArcMod's actions use and that have no Objective-C name. All on the main thread.

/// Arc's own scripting objects, which the app delegate hands out. `focus:` and `select:` take a script command.
@protocol ArcModArcTab <NSObject>
- (NSString *)id;
- (NSString *)title;
- (NSString *)URL;
- (NSString *)location; // topApp, pinned or unpinned
- (void)select:(id)command;
- (void)close:(id)command;
@end
@protocol ArcModArcSpace <NSObject>
- (NSString *)id;
- (NSString *)title;
- (NSArray<id<ArcModArcTab>> *)appleScriptTabs;
- (void)focus:(id)command;
@end
@protocol ArcModArcWindow <NSObject>
- (NSString *)id;
- (BOOL)isIncognito;
- (id<ArcModArcTab>)activeTab;
- (id<ArcModArcSpace>)activeSpace;
- (NSArray<id<ArcModArcTab>> *)appleScriptTabs;
- (NSArray<id<ArcModArcSpace>> *)appleScriptSpaces;
@end

/// The window one of those stands for.
NSWindow *ArcModWindowOf(id<ArcModArcWindow> window);
/// Gets ready for ArcModPageOf. NO if this Arc or engine isn't the one it knows. Before anything else replaces `executeJavascript:`,
/// because ArcMod's own switch for AppleScript must not decide about it.
BOOL ArcModFindPages(void);
/// The page a window has for this item, or nil if it isn't loaded there. No script runs in the page.
id ArcModPageOf(id<ArcModArcTab> tab);
/// Whether that page is on the screen in this window: the tab it shows, or a pane of the split it shows.
BOOL ArcModPageIsShown(id page, NSWindow *window);

typedef NS_ENUM(NSInteger, ArcModShown) { ArcModShownUnknown = -1, ArcModShownNo, ArcModShownYes };
/// Whether a page plays something Arc shows its player or a picture-in-picture window for when the user leaves the tab. Not if it's paused or muted.
ArcModShown ArcModPagePlays(id page);

/// The folder name of the Chromium profile a Space uses, empty for the first profile. The ID of the item that holds a tab: a folder, a split view
/// or a list of a Space's. Both nil if this Arc isn't the one it knows.
NSString *ArcModProfileOf(id<ArcModArcSpace> space);
NSString *ArcModParentOf(id<ArcModArcTab> tab);

/// The menu Arc would show for a right click on this item, or nil. Its items work without showing it. If several items are selected
/// in the sidebar and this is one of them, the menu is for all of them: ask ArcModSelectedItems first. Making it closes an open command bar.
NSMenu *ArcModMenuFor(NSWindow *window, NSString *item);
/// How many items are selected in the window's sidebar, or NSNotFound if that can't be told.
NSUInteger ArcModSelectedItems(NSWindow *window);

ArcModShown ArcModSidebarShown(NSWindow *window);
ArcModShown ArcModCommandBarShown(NSWindow *window);
/// What is typed in a window's command bar, with what an input method is still composing. Empty if nothing is, nil if that can't be read.
NSString *ArcModCommandBarText(NSWindow *window);
