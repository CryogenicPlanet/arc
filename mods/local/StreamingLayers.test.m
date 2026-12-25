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
		expect([layers stateOf:@"spotify.com" fairPlay:NO safari:YES].layer == ArcModLayerTab && [layers stateOf:@"tidal.com" fairPlay:NO safari:YES].why == ArcModLayerPicked, @"sites taken off the list stay in the tab");
		expect([layers stateOf:@"spotify.com" fairPlay:YES safari:YES].layer == ArcModLayerFairPlay && [layers stateOf:@"spotify.com" fairPlay:YES safari:YES].why == ArcModLayerPicked, @"with FairPlay switched on, one taken off the list plays with it, and is asked about before it goes to Safari's engine");
		expect([with(defaults, @"2") stateOf:@"spotify.com" fairPlay:YES safari:YES].layer == ArcModLayerFairPlay && [with(defaults, @"2") stateOf:@"spotify.com" fairPlay:NO safari:YES].layer == ArcModLayerTab, @"the switch counts at every start, on or off");
		expect([layers stateOf:@"max.com" fairPlay:NO safari:YES].why == ArcModLayerPlayed, @"what has played is still known");
		NSUserDefaults *others = [[NSUserDefaults alloc] initWithSuiteName:[NSProcessInfo.processInfo.arguments[1] stringByAppendingString:@".2"]];
		[others setObject:@[@"netflix.com", @"spotify.com", @"hulu.com"] forKey:kOldPlayedKey];
		expect([with(others, @"1") stateOf:@"netflix.com" fairPlay:YES safari:YES].layer == ArcModLayerFairPlay && [with(others, @"1") stateOf:@"hulu.com" fairPlay:NO safari:YES].why == ArcModLayerPlayed, @"Netflix and Spotify aren't known to play in the normal tab");
		[others removePersistentDomainForName:[NSProcessInfo.processInfo.arguments[1] stringByAppendingString:@".2"]];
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

		// Someone goes back to an older version, changes the lists there, and comes back.
		[layers pick:ArcModLayerSafari for:@"tidal.com"];
		[layers pick:ArcModLayerFairPlay for:@"netflix.com"];
		expect([[with(defaults, @"1") services] isEqual:[layers services]] && [with(defaults, @"1") stateOf:@"netflix.com" fairPlay:YES safari:YES].why == ArcModLayerPicked, @"without a change there, nothing changes here");
		[defaults setObject:@[@"netflix.com", @"hulu.com"] forKey:kOldSafariKey]; // hulu.com added; Spotify and tidal.com taken off
		[defaults setObject:@[@"disneyplus.com", @"spotify.com", @"tidal.com"] forKey:kOldKeptKey];
		layers = with(defaults, @"1");
		expect([layers stateOf:@"hulu.com" fairPlay:NO safari:YES].layer == ArcModLayerSafari && [layers stateOf:@"hulu.com" fairPlay:NO safari:YES].why == ArcModLayerPicked, @"a site added in an older version counts");
		expect([layers stateOf:@"spotify.com" fairPlay:NO safari:YES].layer == ArcModLayerTab && [layers stateOf:@"tidal.com" fairPlay:NO safari:YES].layer == ArcModLayerTab, @"and so does one taken off there");
		expect([layers stateOf:@"spotify.com" fairPlay:YES safari:YES].layer == ArcModLayerFairPlay, @"which isn't about FairPlay");
		expect([layers stateOf:@"netflix.com" fairPlay:YES safari:YES].why == ArcModLayerPicked && [layers stateOf:@"disneyplus.com" fairPlay:NO safari:YES].layer == ArcModLayerTab, @"what wasn't touched there stays");
		[defaults setObject:@[@"netflix.com", @"spotify.com"] forKey:kOldSafariKey];
		[defaults setObject:@[] forKey:kOldKeptKey];
		expect([with(defaults, @"1") stateOf:@"spotify.com" fairPlay:YES safari:YES].why == ArcModLayerBuiltIn && [with(defaults, @"1") stateOf:@"hulu.com" fairPlay:NO safari:YES].why == ArcModLayerBuiltIn, @"put back, or gone from both lists: automatic again");
		[layers pick:ArcModLayerSafari for:@"hulu.com"];
		[defaults removeObjectForKey:kOldSafariKey];
		[defaults removeObjectForKey:kOldKeptKey];
		expect([with(defaults, @"1") stateOf:@"hulu.com" fairPlay:NO safari:YES].why == ArcModLayerBuiltIn, @"a reset in an older version counts too");

		// A part of Netflix or Spotify is the service.
		[layers reset];
		[layers pick:ArcModLayerTab for:@"open.spotify.com"];
		expect([layers stateOf:@"spotify.com" fairPlay:YES safari:YES].layer == ArcModLayerTab && [[layers recordFor:@"open.spotify.com"] isEqual:@"spotify.com"] && layers.services.count == 2, @"open.spotify.com is saved as spotify.com, and the normal tab picked here holds with FairPlay on");
		expect([with(defaults, @"1") stateOf:@"spotify.com" fairPlay:YES safari:YES].layer == ArcModLayerTab, @"after a restart too");
		expect([ArcModSavedName(@"notspotify.com") isEqual:@"notspotify.com"] && [ArcModSavedName(@"play.hbomax.com") isEqual:@"play.hbomax.com"], @"other names stay");
		[layers reset];
		[defaults setObject:@[@"netflix.com"] forKey:kOldSafariKey];
		[defaults setObject:@[@"spotify.com", @"open.spotify.com"] forKey:kOldKeptKey];
		layers = with(defaults, @"1");
		expect([layers stateOf:@"spotify.com" fairPlay:NO safari:YES].layer == ArcModLayerTab && ![[layers services] containsObject:@"open.spotify.com"], @"also from the old lists");
		[layers pick:ArcModLayerTab for:@"spotify.com"];
		expect([layers stateOf:@"spotify.com" fairPlay:YES safari:YES].layer == ArcModLayerTab, @"picking the normal tab here replaces what the old list said");
		[layers reset];
		[defaults setObject:@[@"netflix.com", @"spotify.com", @"open.spotify.com"] forKey:kOldSafariKey];
		layers = with(defaults, @"1");
		expect([layers stateOf:@"spotify.com" fairPlay:YES safari:YES].why == ArcModLayerBuiltIn && layers.services.count == 2, @"where being on the list for Safari's engine is nothing special");
		[layers reset];

		// The closest record.
		[layers pick:ArcModLayerSafari for:@"apple.com"];
		[layers pick:ArcModLayerTab for:@"play.hbomax.com"];
		[layers learn:ArcModLayerSafari why:ArcModLayerRefused for:@"hbomax.com"];
		expect([[layers recordFor:@"tv.apple.com"] isEqual:@"apple.com"] && [[layers recordFor:@"Play.HBOMax.com"] isEqual:@"play.hbomax.com"] && [[layers recordFor:@"www.hbomax.com"] isEqual:@"hbomax.com"], @"the closest record is found");
		expect(![layers recordFor:@"notapple.com"] && ![layers recordFor:@"hbomax.com.example.com"], @"and only for the site itself");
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
		expect([with(defaults, @"1") stateOf:@"spotify.com" fairPlay:NO safari:YES].layer == ArcModLayerTab, @"an old list without Spotify means it was taken off");

		// Nonsense in the settings.
		defaults = fresh();
		[defaults setObject:@{@"a.com": @"x", @"b.com": @{@"layer": @"moon", @"why": @"picked"}, @"c.com": @{@"layer": @3, @"why": @"picked"}} forKey:kServicesKey];
		expect([with(defaults, @"1") services].count == 2, @"unreadable records are ignored");
		fresh();
	}
	if (!failures) puts("streaming layers: ok");
	return failures ? 1 : 0;
}
