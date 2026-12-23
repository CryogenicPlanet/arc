#import <Foundation/Foundation.h>

// Which of three ways plays a service's protected media, and what comes next when one fails (StreamingLayers.m).
typedef NS_ENUM(NSInteger, ArcModLayer) {
	ArcModLayerNone, // all were tried
	ArcModLayerTab, // the normal tab, with Google's Widevine
	ArcModLayerFairPlay, // the normal tab with Apple's FairPlay, where the site sees Safari
	ArcModLayerSafari, // Safari's engine over the tab
};
// Why a service is there.
typedef NS_ENUM(NSInteger, ArcModLayerWhy) {
	ArcModLayerBuiltIn,
	ArcModLayerPlayed, // it has played there
	ArcModLayerRefused, // the way before it was refused
	ArcModLayerPicked, // by hand
};

@interface ArcModServiceState : NSObject
@property(nonatomic, readonly) ArcModLayer layer;
@property(nonatomic, readonly) ArcModLayerWhy why;
@end

// The name that a site is saved under. A part of Netflix or Spotify, as open.spotify.com, is the service itself: the engine
// knows no smaller parts.
NSString *ArcModSavedName(NSString *site);

// Whether someone took Netflix or Spotify off the list that versions before the records had.
BOOL ArcModOldListMissesOne(NSUserDefaults *defaults);

// What is saved for each service. The defaults are the app's; tests bring their own. `engine` names the running engine.
@interface ArcModStreamingLayers : NSObject
- (instancetype)initWithDefaults:(NSUserDefaults *)defaults engine:(NSString *)engine;
// Where the service starts. `fairPlay`: the engine can play it with FairPlay now. Then `safari`: Safari's engine is on.
- (ArcModServiceState *)stateOf:(NSString *)service fairPlay:(BOOL)fairPlay safari:(BOOL)safari;
// The saved record that a host falls under, the closest one: play.hbomax.com before hbomax.com. Or nil.
- (NSString *)recordFor:(NSString *)host;
// By hand; ArcModLayerNone goes back to automatic.
- (void)pick:(ArcModLayer)layer for:(NSString *)service;
- (void)learn:(ArcModLayer)layer why:(ArcModLayerWhy)why for:(NSString *)service;
// What ArcMod learned about it. A pick stays.
- (void)forget:(NSString *)service;
// The services with something of their own to show: the built-in ones first, then what was picked or learned.
- (NSArray<NSString *> *)services;
- (void)reset;
@end

// The way to try after `layer`, or none. Each is tried once in a visit: `tried` has the ones before.
ArcModLayer ArcModLayerAfter(ArcModLayer layer, NSSet<NSNumber *> *tried, BOOL fairPlay, BOOL safari);
