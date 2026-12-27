// Built and run by tools/test-launch.ts, which copies the functions out of ArcMod.m.
#import <Foundation/Foundation.h>

static BOOL gKeychain;
static BOOL ArcModUsesKeychain(void) { return gKeychain; }
static BOOL ArcModFairPlayOn(void) { return NO; }
static NSString *ArcModAgentSession(void) { return @""; }
#include "LaunchSwitches.inc"

static void Require(NSString *what, NSArray<NSString *> *given, NSArray<NSString *> *expected) {
	NSArray<NSString *> *result = ArcModWithLaunchSwitches([@[@"Arc"] arrayByAddingObjectsFromArray:given]);
	if ([result isEqualToArray:expected]) return;
	fprintf(stderr, "launch switches: %s: %s\n", what.UTF8String, result.description.UTF8String);
	exit(1);
}

int main(void) {
	@autoreleasepool {
		NSString *const check = @"--no-default-browser-check", *const sync = @"--disable-sync", *const rules = @"--host-resolver-rules=MAP a.test ~NOTFOUND";
		NSArray<NSString *> *const own = @[@"Arc", check, sync, rules];
		gKeychain = YES;
		for (NSString *test in @[@"--use-mock-keychain", @"-use-mock-keychain", @" --use-mock-keychain", @"\t--use-mock-keychain\n", @"--use-mock-keychain ", @" -use-mock-keychain=1", @"--use-mock-keychain=\u0338", @"--use-mock-keychain=\u0301"])
			Require([NSString stringWithFormat:@"the everyday app would run on the test key with '%@'", test], @[test], own);
		Require(@"after -- it isn't a switch", @[@" -- ", @"--use-mock-keychain"], [own arrayByAddingObjectsFromArray:@[@"--", @"--use-mock-keychain"]]);
		Require(@"other rules replace ArcMod's", @[@" --host-resolver-rules=MAP b.test ~NOTFOUND"], @[@"Arc", check, sync, @"--host-resolver-rules=MAP a.test ~NOTFOUND, MAP b.test ~NOTFOUND"]);
		for (NSString *empty in @[@"--host-resolver-rules", @"--host-resolver-rules="])
			Require(@"ArcMod's rules are left out", @[empty], @[@"Arc", check, sync, rules]);
		Require(@"the end of ArcMod's rules is changed", @[@"--host-resolver-rules=MAP a.test ~NOTFOUNDX"], @[@"Arc", check, sync, @"--host-resolver-rules=MAP a.test ~NOTFOUND, MAP a.test ~NOTFOUNDX"]);
		for (NSString *whole in @[@"--host-resolver-rules=MAP a.test ~NOTFOUND", @"--host-resolver-rules=MAP a.test ~NOTFOUND,MAP b.test ~NOTFOUND"])
			Require(@"ArcMod's rules are there twice", @[whole], @[@"Arc", check, sync, whole]);
		gKeychain = NO;
		Require(@"a test build has the test key once", @[@" --use-mock-keychain"], [own arrayByAddingObject:@"--use-mock-keychain"]);
		Require(@"a test build asks for the Keychain", @[], @[@"Arc", @"--use-mock-keychain", check, sync, rules]);
		puts("Launch switches: neither a space, a combining character nor an empty value gets around ArcMod's own.");
	}
	return 0;
}
