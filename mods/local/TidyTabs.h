#import <Foundation/Foundation.h>

extern NSString *const ArcModTidyTabsKey;
/// Off until the user turns it on: grouping sends tab titles and sites to the CLI's provider.
BOOL ArcModTidyTabsOn(void);
void ArcModSetTidyTabsOn(BOOL on);
/// NO when this engine's URL loader isn't the one the hook expects.
BOOL ArcModTidyTabsAvailable(void);
/// Which CLI will be used, for Settings, or nil when neither is installed.
NSString *ArcModTidyTabsProvider(void);
/// Answers Arc's own "group these tabs" request from a local CLI instead of The Browser Company's server.
void ArcModInstallTidyTabs(void);
