#import <Foundation/Foundation.h>

// Netflix and Spotify in Safari's engine, inside the tab (SafariStreaming.m).
extern NSString *const ArcModChromiumStreamingKey, *const ArcModSafariStreamingSitesKey;
NSArray<NSString *> *ArcModSafariStreamingSites(void);
// Saves the sites in the text and returns the entries that aren't sites.
NSArray<NSString *> *ArcModSetSafariStreamingSites(NSString *text);
NSString *ArcModStreamingSiteFrom(NSString *text);
void ArcModResetSafariStreamingSites(void);
void ArcModInstallSafariStreaming(void);
BOOL ArcModSafariStreamingAvailable(void);
BOOL ArcModSafariStreamingOn(void);
void ArcModSetSafariStreamingOn(BOOL on);
@class NSWindow;
BOOL ArcModPlaysInSafarisEngine(NSWindow *window); // whether one of its pages is shown by Safari's engine now

// FairPlay in the tab itself, by the engine. The setting starts the engine with ArcFairPlay, so it counts from the next launch.
extern NSString *const ArcModFairPlayKey;
BOOL ArcModFairPlayAvailable(void);
BOOL ArcModFairPlayOn(void);
void ArcModSettleFairPlay(void); // before the first ArcModFairPlayOn() of a launch

// ArcModPreview (tools/build-mod.ts --preview): next to the everyday ArcMod, with real logins but its own data.
BOOL ArcModIsPreviewBuild(void);
