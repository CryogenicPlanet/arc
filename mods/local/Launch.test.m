// Built and run by tools/test-launch.ts, with and without -transientFeatureFlagOverrides.
#import "Launch.h"

static NSString *const Key = @"transientFeatureFlagOverrides";

static void Require(BOOL condition, const char *what) {
	if (condition) return;
	fprintf(stderr, "launch: %s\n", what);
	exit(1);
}

static NSDictionary<NSString *, NSString *> *Flags(NSString *text) {
	NSMutableDictionary<NSString *, NSString *> *flags = [NSMutableDictionary new];
	for (NSString *pair in [text componentsSeparatedByString:@"|"]) {
		NSArray<NSString *> *parts = [pair componentsSeparatedByString:@"="];
		Require(parts.count == 2, "a flag isn't written as name=value");
		flags[parts[0]] = parts[1];
	}
	return flags;
}

int main(void) {
	@autoreleasepool {
		NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
		NSString *domain = NSProcessInfo.processInfo.processName;
		BOOL given = [defaults volatileDomainForName:NSArgumentDomain][Key] != nil;
		// An earlier launch saved a flag someone tried, and one that breaks restored tabs.
		[defaults setPersistentDomain:@{Key: @"tried-once=true|use-session-restoration=true"} forName:domain];
		ArcModApplyFlagOverrides(defaults);
		ArcModApplyFlagOverrides(defaults); // a second time changes nothing
		Require([Flags([defaults persistentDomainForName:domain][Key]) isEqual:ArcModFlagOverrides()], "something besides ArcMod's flags is saved");
		NSMutableDictionary *expected = [ArcModFlagOverrides() mutableCopy];
		if (given) expected[@"flag-a"] = @"1";
		Require([Flags([defaults stringForKey:Key]) isEqual:expected], "Arc would read the wrong flags");
		if (given) Require([[defaults stringForKey:@"other"] isEqualToString:@"kept"], "another launch argument was lost");
		Require(ArcModLaunchNeedsWindowNow((ArcModLaunchState){ YES, YES, YES, YES }), "a plain launch waits although everything is ready");
		Require(!ArcModLaunchNeedsWindowNow((ArcModLaunchState){ NO, YES, YES, YES }), "a window opens before the launch ends");
		Require(!ArcModLaunchNeedsWindowNow((ArcModLaunchState){ YES, NO, YES, YES }), "a launch for a link or with saved windows gets an extra window");
		Require(!ArcModLaunchNeedsWindowNow((ArcModLaunchState){ YES, YES, NO, YES }), "a window opens while AppKit still restores");
		Require(!ArcModLaunchNeedsWindowNow((ArcModLaunchState){ YES, YES, YES, NO }), "a window opens before the engine is ready");
		puts(given ? "Launch flags: an argument counts for one launch and isn't saved." : "Launch flags: only ArcMod's own are saved.");
	}
	return 0;
}
