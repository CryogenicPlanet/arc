// What ArcMod decides while Arc starts, kept apart from the app so it can be tested without it.
#import "Launch.h"

static NSString *const ArcModFlagOverridesKey = @"transientFeatureFlagOverrides";

NSDictionary<NSString *, NSString *> *ArcModFlagOverrides(void) {
	// These keys have registered, typed getters in this Arc build.
	return @{
		@"lifetime-violations-reporting-enabled": @"false",
		@"record-chromium-crash-keys-in-sentry": @"false",
		@"memory-usage-event-sampling": @"0",
		@"analytics-interaction-instrumentation-client-enabled": @"false",
		@"windows-layout-cycle-tracing-enabled": @"false",
		@"sidebar-snapshot-analytics-enabled": @"false",
		@"enable-git-hub-live-folders": @"false",
		// Offline LaunchDarkly drops Arc's Metal window background renderer to its false code default.
		@"metal-window-background-rendering-enabled": @"true",
		// With both on, Arc makes no page for a restored window's open tab and waits for the engine to hand it back.
		// Nothing does, so the tab stays empty with no address. Both are off in Arc's code; a saved remote value can
		// still turn them on.
		@"use-session-restoration": @"false",
		@"use-session-restoration-writer": @"false",
		// Another way to sharing that needs an Arc account (notes/local-guard-audit.md).
		@"override-super-copy-on-split-views-for-sharable-links": @"false",
	};
}

// "flag-a=false|flag-b=0", the way Arc reads it.
static NSString *ArcModFlagString(NSDictionary<NSString *, NSString *> *flags) {
	NSMutableArray<NSString *> *pairs = [NSMutableArray new];
	for (NSString *key in [flags.allKeys sortedArrayUsingSelector:@selector(compare:)])
		[pairs addObject:[NSString stringWithFormat:@"%@=%@", key, flags[key]]];
	return [pairs componentsJoinedByString:@"|"];
}

void ArcModApplyFlagOverrides(NSUserDefaults *defaults) {
	// What was saved before isn't read: a flag tried once would stay on for good.
	[defaults setObject:ArcModFlagString(ArcModFlagOverrides()) forKey:ArcModFlagOverridesKey];
	// A launch argument hides the saved value, ArcMod's flags included, so they go into the argument too.
	NSDictionary<NSString *, id> *arguments = [defaults volatileDomainForName:NSArgumentDomain];
	NSString *given = arguments[ArcModFlagOverridesKey];
	if (![given isKindOfClass:NSString.class]) return;
	NSMutableDictionary<NSString *, NSString *> *flags = [NSMutableDictionary new];
	for (NSString *pair in [given componentsSeparatedByString:@"|"]) {
		NSArray<NSString *> *parts = [pair componentsSeparatedByString:@"="];
		if (parts.count == 2 && parts[0].length > 0) flags[parts[0]] = parts[1];
	}
	[flags addEntriesFromDictionary:ArcModFlagOverrides()];
	NSMutableDictionary<NSString *, id> *changed = [arguments mutableCopy];
	changed[ArcModFlagOverridesKey] = ArcModFlagString(flags);
	[defaults removeVolatileDomainForName:NSArgumentDomain]; // setting a domain that exists raises an exception
	[defaults setVolatileDomain:changed forName:NSArgumentDomain];
}

BOOL ArcModLaunchNeedsWindowNow(ArcModLaunchState state) {
	return state.launched && state.plain && state.restored && state.connected;
}
