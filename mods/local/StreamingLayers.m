#import "StreamingLayers.h"

// Three ways to play a service's protected media, in this order: the normal tab, the normal tab with FairPlay, and Safari's
// engine. One record for each service says where it starts and why. What ArcMod learned by itself holds until the engine
// changes, because a new one may play what the last one couldn't. What someone picked stays.
//
// Saved as ArcModStreamingServices: {"disneyplus.com": {"layer": "safari", "why": "refused", "engine": "159.0.8154.113"}}.

static NSString *const kServicesKey = @"ArcModStreamingServices";
static NSString *const kMigratedKey = @"ArcModStreamingServicesMigrated";
// Before the records: a list of sites for Safari's engine, one of sites taken off it, and one of services that have played.
// Older versions still read them, so they stay, with what someone picks since then. A later release can drop them.
static NSString *const kOldSafariKey = @"ArcModSafariStreamingSites", *const kOldKeptKey = @"ArcModChromiumStreamingSites", *const kOldPlayedKey = @"ArcModChromiumPlaysServices";

// They refuse Arc Engine's Widevine, so they never start with it by themselves.
static NSArray<NSString *> *ArcModBuiltIn(void) { return @[@"netflix.com", @"spotify.com"]; }
static NSDictionary<NSString *, NSNumber *> *ArcModLayerNames(void) {
	return @{@"tab": @(ArcModLayerTab), @"fairplay": @(ArcModLayerFairPlay), @"safari": @(ArcModLayerSafari)};
}
static NSDictionary<NSString *, NSNumber *> *ArcModWhyNames(void) {
	return @{@"played": @(ArcModLayerPlayed), @"refused": @(ArcModLayerRefused), @"picked": @(ArcModLayerPicked)};
}

ArcModLayer ArcModLayerAfter(ArcModLayer layer, NSSet<NSNumber *> *tried, BOOL fairPlay, BOOL safari) {
	for (ArcModLayer next = ArcModLayerTab; next <= ArcModLayerSafari; next++) {
		if (next == layer || [tried containsObject:@(next)]) continue;
		// Only forward: someone's pick of a later way doesn't send the site back to one that is known to be refused.
		if (next < layer || (next == ArcModLayerFairPlay && !fairPlay) || (next == ArcModLayerSafari && !safari)) continue;
		return next;
	}
	return ArcModLayerNone;
}

@interface ArcModServiceState ()
@property(nonatomic) ArcModLayer layer;
@property(nonatomic) ArcModLayerWhy why;
@end
@implementation ArcModServiceState
@end

@implementation ArcModStreamingLayers {
	NSUserDefaults *_defaults;
	NSString *_engine;
}

- (instancetype)initWithDefaults:(NSUserDefaults *)defaults engine:(NSString *)engine {
	if ((self = [super init])) {
		_defaults = defaults;
		_engine = [engine copy] ?: @"";
		[self migrate];
	}
	return self;
}

- (NSDictionary<NSString *, NSDictionary *> *)records {
	NSMutableDictionary *records = [NSMutableDictionary new];
	[[_defaults dictionaryForKey:kServicesKey] enumerateKeysAndObjectsUsingBlock:^(NSString *service, id record, __unused BOOL *stop) {
		if (![record isKindOfClass:NSDictionary.class]) return;
		id layer = record[@"layer"], why = record[@"why"];
		if (![layer isKindOfClass:NSString.class] || ![why isKindOfClass:NSString.class] || !ArcModLayerNames()[layer] || !ArcModWhyNames()[why]) return;
		// Another engine learned this.
		if (![why isEqual:@"picked"] && ![record[@"engine"] isEqual:self->_engine]) return;
		records[service] = record;
	}];
	return records;
}

- (void)save:(NSString *)service layer:(ArcModLayer)layer why:(ArcModLayerWhy)why {
	NSMutableDictionary *records = [[self records] mutableCopy];
	NSString *layerName = [ArcModLayerNames() allKeysForObject:@(layer)].firstObject, *whyName = [ArcModWhyNames() allKeysForObject:@(why)].firstObject;
	records[service] = layerName && whyName ? @{@"layer": layerName, @"why": whyName, @"engine": _engine} : nil;
	[_defaults setObject:records forKey:kServicesKey];
}

// Once. A site someone added to the list and one that ArcMod moved there look the same in it, so both count as picked.
- (void)migrate {
	if ([_defaults boolForKey:kMigratedKey]) return;
	[_defaults setBool:YES forKey:kMigratedKey];
	NSArray *safari = [_defaults stringArrayForKey:kOldSafariKey], *played = [_defaults stringArrayForKey:kOldPlayedKey];
	NSMutableArray *kept = [[_defaults stringArrayForKey:kOldKeptKey] mutableCopy] ?: [NSMutableArray new];
	for (NSString *service in played) [self save:service layer:ArcModLayerTab why:ArcModLayerPlayed];
	if (safari)
		for (NSString *service in ArcModBuiltIn())
			if (![safari containsObject:service] && ![kept containsObject:service]) [kept addObject:service];
	for (NSString *service in kept) [self save:service layer:ArcModLayerTab why:ArcModLayerPicked];
	for (NSString *service in safari)
		if (![ArcModBuiltIn() containsObject:service]) [self save:service layer:ArcModLayerSafari why:ArcModLayerPicked];
}

// The same choice in the old lists. They know no FairPlay: its services are on the list for Safari's engine, as they are
// when nobody picked anything.
- (void)tellOlderVersions:(ArcModLayer)layer for:(NSString *)service {
	NSMutableOrderedSet *safari = [NSMutableOrderedSet orderedSetWithArray:[_defaults stringArrayForKey:kOldSafariKey] ?: ArcModBuiltIn()];
	NSMutableOrderedSet *kept = [NSMutableOrderedSet orderedSetWithArray:[_defaults stringArrayForKey:kOldKeptKey] ?: @[]];
	[safari removeObject:service];
	[kept removeObject:service];
	if (layer == ArcModLayerTab) [kept addObject:service];
	else if (layer != ArcModLayerNone || [ArcModBuiltIn() containsObject:service]) [safari addObject:service];
	[_defaults setObject:safari.array forKey:kOldSafariKey];
	[_defaults setObject:kept.array forKey:kOldKeptKey];
}

- (ArcModServiceState *)stateOf:(NSString *)service fairPlay:(BOOL)fairPlay safari:(BOOL)safari {
	NSDictionary *record = [self records][service];
	ArcModServiceState *state = [ArcModServiceState new];
	state.layer = record ? ArcModLayerNames()[record[@"layer"]].integerValue : [ArcModBuiltIn() containsObject:service] ? ArcModLayerFairPlay : ArcModLayerTab;
	state.why = record ? ArcModWhyNames()[record[@"why"]].integerValue : ArcModLayerBuiltIn;
	// Without FairPlay (switched off, or an older engine or macOS) its services go to Safari's engine, and without that they
	// stay in the tab.
	if (state.layer == ArcModLayerFairPlay && !fairPlay) state.layer = ArcModLayerSafari;
	if (state.layer == ArcModLayerSafari && !safari) state.layer = fairPlay ? ArcModLayerFairPlay : ArcModLayerTab;
	return state;
}

- (void)pick:(ArcModLayer)layer for:(NSString *)service {
	[self save:service layer:layer why:ArcModLayerPicked];
	[self tellOlderVersions:layer for:service];
}

- (void)forget:(NSString *)service {
	if (![[self records][service][@"why"] isEqual:@"picked"]) [self save:service layer:ArcModLayerNone why:ArcModLayerBuiltIn];
}

- (void)learn:(ArcModLayer)layer why:(ArcModLayerWhy)why for:(NSString *)service {
	if ([[self records][service][@"why"] isEqual:@"picked"]) return;
	[self save:service layer:layer why:why];
}

- (NSArray<NSString *> *)services {
	NSMutableOrderedSet *services = [NSMutableOrderedSet orderedSetWithArray:ArcModBuiltIn()];
	NSDictionary *records = [self records];
	for (NSString *service in [records.allKeys sortedArrayUsingSelector:@selector(compare:)])
		if (![records[service][@"why"] isEqual:@"played"]) [services addObject:service];
	return services.array;
}

- (void)reset {
	for (NSString *key in @[kServicesKey, kOldSafariKey, kOldKeptKey]) [_defaults removeObjectForKey:key];
}
@end
