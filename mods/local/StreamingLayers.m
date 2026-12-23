#import "StreamingLayers.h"

// Three ways to play a service's protected media, in this order: the normal tab, the normal tab with FairPlay, and Safari's
// engine. One record for each service says where it starts and why. What ArcMod learned by itself holds until the engine
// changes, because a new one may play what the last one couldn't. What someone picked stays.
//
// Saved as ArcModStreamingServices: {"disneyplus.com": {"layer": "safari", "why": "refused", "engine": "159.0.8154.113"}}.
// "from": "list" is on Netflix or Spotify when an older version took it off its list for Safari's engine.

static NSString *const kServicesKey = @"ArcModStreamingServices";
// The old lists as this version last saw or wrote them.
static NSString *const kSeenKey = @"ArcModStreamingServicesOldLists";
// Before the records: a list of sites for Safari's engine, one of sites taken off it, and one of services that have played.
// Older versions still read them, so they stay, with what someone picks since then. A later release can drop them.
static NSString *const kOldSafariKey = @"ArcModSafariStreamingSites", *const kOldKeptKey = @"ArcModChromiumStreamingSites", *const kOldPlayedKey = @"ArcModChromiumPlaysServices";

// They refuse Arc Engine's Widevine, so they never start with it by themselves.
static NSArray<NSString *> *ArcModBuiltIn(void) { return @[@"netflix.com", @"spotify.com"]; }
NSString *ArcModSavedName(NSString *site) {
	for (NSString *service in ArcModBuiltIn())
		if ([site.lowercaseString hasSuffix:[@"." stringByAppendingString:service]]) return service;
	return site;
}

static NSArray<NSString *> *ArcModSavedNames(id sites) {
	NSMutableArray *names = [NSMutableArray new];
	for (id site in [sites isKindOfClass:NSArray.class] ? sites : @[])
		if ([site isKindOfClass:NSString.class]) [names addObject:ArcModSavedName(site)];
	return names;
}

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
		[self takeOver];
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

// What the old lists say about a site: Safari's engine, the normal tab, or nothing. For the built-in ones, being on the
// list for Safari's engine is nothing special, and an old list without one says that it was taken off.
static ArcModLayer ArcModOldChoice(NSDictionary *lists, NSString *site) {
	NSArray *safari = ArcModSavedNames(lists[@"safari"]), *kept = ArcModSavedNames(lists[@"kept"]);
	BOOL builtIn = [ArcModBuiltIn() containsObject:site];
	if ([safari containsObject:site]) return builtIn ? ArcModLayerNone : ArcModLayerSafari;
	return [kept containsObject:site] || (builtIn && lists[@"safari"]) ? ArcModLayerTab : ArcModLayerNone;
}

BOOL ArcModOldListMissesOne(NSUserDefaults *defaults) {
	NSArray *safari = [defaults stringArrayForKey:kOldSafariKey];
	for (NSString *service in ArcModBuiltIn())
		if (safari && ArcModOldChoice(@{@"safari": safari}, service) == ArcModLayerTab) return YES;
	return NO;
}

- (NSDictionary<NSString *, NSArray<NSString *> *> *)oldLists {
	NSMutableDictionary *lists = [NSMutableDictionary new];
	lists[@"safari"] = [_defaults stringArrayForKey:kOldSafariKey];
	lists[@"kept"] = [_defaults stringArrayForKey:kOldKeptKey];
	return lists;
}

// At start. What changed on the lists in an older version, since this one last wrote them, counts as a choice. That includes
// a site that the older version moved there by itself, because the lists don't say who put it there. The first time, it's
// everything on them.
- (void)takeOver {
	id saved = [_defaults objectForKey:kSeenKey];
	NSDictionary *seen = [saved isKindOfClass:NSDictionary.class] ? saved : nil, *now = [self oldLists];
	if (!seen)
		for (NSString *service in [_defaults stringArrayForKey:kOldPlayedKey])
			if (![ArcModBuiltIn() containsObject:service]) [self learn:ArcModLayerTab why:ArcModLayerPlayed for:service];
	NSMutableSet *sites = [NSMutableSet setWithArray:ArcModBuiltIn()];
	for (NSDictionary *lists in @[seen ?: @{}, now])
		for (NSString *list in @[@"safari", @"kept"])
			[sites addObjectsFromArray:ArcModSavedNames(lists[list])];
	for (NSString *site in sites) {
		ArcModLayer choice = ArcModOldChoice(now, site);
		if (choice == ArcModOldChoice(seen ?: @{}, site)) continue;
		[self save:site layer:choice why:ArcModLayerPicked];
		if (choice != ArcModLayerTab || ![ArcModBuiltIn() containsObject:site]) continue;
		NSMutableDictionary *records = [[self records] mutableCopy], *record = [records[site] mutableCopy];
		record[@"from"] = @"list";
		records[site] = record;
		[_defaults setObject:records forKey:kServicesKey];
	}
	if (![seen isEqual:now]) [_defaults setObject:now forKey:kSeenKey];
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
	[_defaults setObject:[self oldLists] forKey:kSeenKey];
}

- (NSString *)recordFor:(NSString *)host {
	host = host.lowercaseString;
	NSString *longest = nil;
	for (NSString *name in [self records])
		if (([host isEqualToString:name] || [host hasSuffix:[@"." stringByAppendingString:name]]) && name.length > longest.length) longest = name;
	return longest;
}

- (ArcModServiceState *)stateOf:(NSString *)service fairPlay:(BOOL)fairPlay safari:(BOOL)safari {
	NSDictionary *record = [self records][service];
	ArcModServiceState *state = [ArcModServiceState new];
	state.layer = record ? ArcModLayerNames()[record[@"layer"]].integerValue : [ArcModBuiltIn() containsObject:service] ? ArcModLayerFairPlay : ArcModLayerTab;
	state.why = record ? ArcModWhyNames()[record[@"why"]].integerValue : ArcModLayerBuiltIn;
	// Taken off the old list, it doesn't play in Safari's engine. That list knew nothing of FairPlay, which has its own switch:
	// with that on, it plays in the tab, as in the version that brought the switch.
	if (fairPlay && [record[@"from"] isEqual:@"list"]) state.layer = ArcModLayerFairPlay;
	// Without FairPlay (switched off, or an older engine or macOS) its services go to Safari's engine, and without that they
	// stay in the tab.
	if (state.layer == ArcModLayerFairPlay && !fairPlay) state.layer = ArcModLayerSafari;
	if (state.layer == ArcModLayerSafari && !safari) state.layer = fairPlay ? ArcModLayerFairPlay : ArcModLayerTab;
	return state;
}

- (void)pick:(ArcModLayer)layer for:(NSString *)service {
	service = ArcModSavedName(service);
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
	[_defaults setObject:[self oldLists] forKey:kSeenKey];
}
@end
