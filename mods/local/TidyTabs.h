#import <Foundation/Foundation.h>

extern NSString *const ArcModTidyTabsKey, *const ArcModTidyTitlesKey;
/// Off until the user turns it on: grouping sends tab titles and sites to the CLI's provider.
BOOL ArcModTidyTabsOn(void);
void ArcModSetTidyTabsOn(BOOL on);
/// The same for shortening a tab's title when it's pinned.
BOOL ArcModTidyTitlesOn(void);
void ArcModSetTidyTitlesOn(BOOL on);
/// NO when this engine's URL loader isn't the one the hook expects.
BOOL ArcModTidyTabsAvailable(void);
/// Which CLI will be used, for Settings, or nil when neither is installed.
NSString *ArcModTidyTabsProvider(void);
/// Answers Arc's own "group these tabs" and "shorten this title" requests from a local CLI instead of The Browser Company's server.
void ArcModInstallTidyTabs(void);
