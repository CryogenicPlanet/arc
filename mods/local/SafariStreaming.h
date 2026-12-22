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
