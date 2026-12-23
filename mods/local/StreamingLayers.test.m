// tools/test-streaming-layers.ts
#import "StreamingLayers.m"

static int failures;
static void expect(BOOL right, NSString *what) {
	if (right) return;
	failures++;
	fprintf(stderr, "FAIL %s\n", what.UTF8String);
}
static NSUserDefaults *fresh(void) {
	NSString *suite = NSProcessInfo.processInfo.arguments[1];
	NSUserDefaults *defaults = [[NSUserDefaults alloc] initWithSuiteName:suite];
	[defaults removePersistentDomainForName:suite];
	return defaults;
}
static ArcModStreamingLayers *with(NSUserDefaults *defaults, NSString *engine) { return [[ArcModStreamingLayers alloc] initWithDefaults:defaults engine:engine]; }

int main(void) {
	@autoreleasepool {
		NSUserDefaults *defaults = fresh();
		ArcModStreamingLayers *layers = with(defaults, @"1");
		expect([layers stateOf:@"netflix.com" fairPlay:YES safari:YES].layer == ArcModLayerFairPlay, @"Netflix starts with FairPlay");
		expect([layers stateOf:@"spotify.com" fairPlay:NO safari:YES].layer == ArcModLayerSafari, @"without FairPlay, Spotify starts in Safari's engine, as before");
		expect([layers stateOf:@"spotify.com" fairPlay:NO safari:NO].layer == ArcModLayerTab, @"with both off it stays in the tab, as before");
		for (NSString *service in @[@"max.com", @"primevideo.com", @"example.com"])
			expect([layers stateOf:service fairPlay:NO safari:YES].layer == ArcModLayerTab, [service stringByAppendingString:@" starts in the tab"]);
		expect([[layers services] isEqual:(@[@"netflix.com", @"spotify.com"])], @"only the built-in ones are listed at first");

		// What ArcMod learned goes with the engine; built-in starts and picks stay.
		[layers learn:ArcModLayerSafari why:ArcModLayerRefused for:@"hulu.com"];
		[layers learn:ArcModLayerTab why:ArcModLayerPlayed for:@"max.com"];
		[layers pick:ArcModLayerSafari for:@"netflix.com"];
		[layers learn:ArcModLayerTab why:ArcModLayerPlayed for:@"netflix.com"];
		expect([layers stateOf:@"hulu.com" fairPlay:NO safari:YES].layer == ArcModLayerSafari, @"a refused service starts in Safari's engine");
		expect([layers stateOf:@"max.com" fairPlay:NO safari:YES].why == ArcModLayerPlayed, @"it's known that Max plays");
		expect([layers stateOf:@"netflix.com" fairPlay:YES safari:YES].layer == ArcModLayerSafari, @"a pick isn't unlearned");
		expect([[layers services] isEqual:(@[@"netflix.com", @"spotify.com", @"hulu.com"])], @"one that just plays isn't listed");
		ArcModStreamingLayers *updated = with(defaults, @"2");
		expect([updated stateOf:@"hulu.com" fairPlay:NO safari:YES].layer == ArcModLayerTab, @"a new engine tries again");
		expect([updated stateOf:@"netflix.com" fairPlay:YES safari:YES].why == ArcModLayerPicked, @"a pick outlives an update");
		expect([updated stateOf:@"spotify.com" fairPlay:YES safari:YES].layer == ArcModLayerFairPlay, @"Spotify still starts with FairPlay");
		[updated pick:ArcModLayerNone for:@"netflix.com"];
		expect([updated stateOf:@"netflix.com" fairPlay:YES safari:YES].layer == ArcModLayerFairPlay, @"back to automatic");
		[updated pick:ArcModLayerTab for:@"example.com"];
		[updated reset];
		expect([updated services].count == 2, @"a reset forgets the rest");

		// Each way once, forward, and then none.
		NSSet *(^set)(ArcModLayer, ArcModLayer) = ^(ArcModLayer a, ArcModLayer b) { return [NSSet setWithArray:@[@(a), @(b)]]; };
		expect(ArcModLayerAfter(ArcModLayerTab, NSSet.set, YES, YES) == ArcModLayerFairPlay, @"Widevine, then FairPlay");
		expect(ArcModLayerAfter(ArcModLayerTab, NSSet.set, NO, YES) == ArcModLayerSafari, @"a site that isn't on the engine's list skips FairPlay");
		expect(ArcModLayerAfter(ArcModLayerFairPlay, NSSet.set, YES, YES) == ArcModLayerSafari, @"FairPlay, then Safari's engine, never back to Widevine");
		expect(ArcModLayerAfter(ArcModLayerSafari, set(ArcModLayerTab, ArcModLayerFairPlay), YES, YES) == ArcModLayerNone, @"after all three, none");
		expect(ArcModLayerAfter(ArcModLayerFairPlay, set(ArcModLayerTab, ArcModLayerSafari), YES, YES) == ArcModLayerNone, @"none twice");
		expect(ArcModLayerAfter(ArcModLayerTab, NSSet.set, NO, NO) == ArcModLayerNone, @"nothing to move to");

		// The three lists from before.
		defaults = fresh();
		[defaults setObject:@[@"netflix.com", @"disneyplus.com"] forKey:kOldSafariKey];
		[defaults setObject:@[@"spotify.com", @"tidal.com"] forKey:kOldKeptKey];
		[defaults setObject:@[@"max.com"] forKey:kOldPlayedKey];
		layers = with(defaults, @"1");
		expect([layers stateOf:@"netflix.com" fairPlay:YES safari:YES].why == ArcModLayerBuiltIn, @"Netflix on the old list is just where it starts");
		expect([layers stateOf:@"disneyplus.com" fairPlay:NO safari:YES].layer == ArcModLayerSafari, @"an added site stays in Safari's engine");
		expect([layers stateOf:@"spotify.com" fairPlay:YES safari:YES].layer == ArcModLayerTab && [layers stateOf:@"tidal.com" fairPlay:NO safari:YES].why == ArcModLayerPicked, @"sites taken off the list stay in the tab");
		expect([layers stateOf:@"max.com" fairPlay:NO safari:YES].why == ArcModLayerPlayed, @"what has played is still known");
		NSArray *(^old)(NSString *) = ^(NSString *key) { return [defaults stringArrayForKey:key]; };
		expect([old(kOldSafariKey) isEqual:(@[@"netflix.com", @"disneyplus.com"])] && [old(kOldKeptKey) isEqual:(@[@"spotify.com", @"tidal.com"])] && [old(kOldPlayedKey) isEqual:@[@"max.com"]], @"the old lists stay as they were");

		// An older version still has what someone picks since then.
		[layers pick:ArcModLayerTab for:@"disneyplus.com"];
		[layers pick:ArcModLayerSafari for:@"tidal.com"];
		expect([old(kOldSafariKey) isEqual:(@[@"netflix.com", @"tidal.com"])] && [old(kOldKeptKey) isEqual:(@[@"spotify.com", @"disneyplus.com"])], @"picks go to the old lists too");
		[layers pick:ArcModLayerNone for:@"tidal.com"];
		[layers pick:ArcModLayerFairPlay for:@"spotify.com"];
		expect([old(kOldSafariKey) isEqual:(@[@"netflix.com", @"spotify.com"])] && [old(kOldKeptKey) isEqual:@[@"disneyplus.com"]], @"automatic and FairPlay, in the old lists");
		[layers learn:ArcModLayerSafari why:ArcModLayerRefused for:@"hulu.com"];
		expect(![old(kOldSafariKey) containsObject:@"hulu.com"], @"what ArcMod learns doesn't go there");
		[layers forget:@"hulu.com"];
		[layers forget:@"disneyplus.com"];
		expect([layers stateOf:@"hulu.com" fairPlay:NO safari:YES].layer == ArcModLayerTab && [layers stateOf:@"disneyplus.com" fairPlay:NO safari:YES].why == ArcModLayerPicked, @"only what was learned is forgotten");

		// Only the first start takes the old lists over.
		[layers pick:ArcModLayerNone for:@"disneyplus.com"];
		[defaults setObject:@[@"netflix.com", @"spotify.com", @"hulu.com"] forKey:kOldSafariKey];
		expect([with(defaults, @"1") stateOf:@"hulu.com" fairPlay:NO safari:YES].layer == ArcModLayerTab, @"the old lists are read once");
		[layers reset];
		expect(!old(kOldSafariKey) && !old(kOldKeptKey) && [with(defaults, @"1") services].count == 2, @"a reset resets older versions too, and nothing comes back");
		defaults = fresh();
		[with(defaults, @"1") pick:ArcModLayerSafari for:@"example.com"];
		expect([old(kOldSafariKey) isEqual:(@[@"netflix.com", @"spotify.com", @"example.com"])], @"the first pick keeps the built-in sites on the old list");
		defaults = fresh();
		[defaults setObject:@{@"a.com": @{@"layer": @"safari", @"why": @"picked"}} forKey:kServicesKey];
		expect([with(defaults, @"1") stateOf:@"a.com" fairPlay:NO safari:YES].layer == ArcModLayerSafari, @"the first start keeps records that are there");
		defaults = fresh();
		[defaults setObject:@[@"netflix.com"] forKey:kOldSafariKey];
		expect([with(defaults, @"1") stateOf:@"spotify.com" fairPlay:YES safari:YES].layer == ArcModLayerTab, @"an old list without Spotify means it was taken off");

		// Nonsense in the settings.
		defaults = fresh();
		[defaults setObject:@{@"a.com": @"x", @"b.com": @{@"layer": @"moon", @"why": @"picked"}, @"c.com": @{@"layer": @3, @"why": @"picked"}} forKey:kServicesKey];
		expect([with(defaults, @"1") services].count == 2, @"unreadable records are ignored");
		fresh();
	}
	if (!failures) puts("streaming layers: ok");
	return failures ? 1 : 0;
}
