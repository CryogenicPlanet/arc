// Built and run by tools/test-safari-streaming.ts. No page is loaded and nothing is shown.
#import "SafariStreaming.m"

static void Require(BOOL condition, const char *what) {
	if (condition) return;
	fprintf(stderr, "Safari streaming: %s\n", what);
	exit(1);
}

// Stands in for the engine's tab and profile. An incognito one, so WebKit saves nothing.
@interface TestTab : NSObject
@property(nonatomic, strong) NSURL *address;
@end
@implementation TestTab
- (id)arcmodBrowserContext { return self; }
- (id)id { return self; }
- (BOOL)isIncognito { return YES; }
- (NSString *)arcmodProfileInstance { return @"test"; }
- (NSURL *)url { return self.address; }
- (id)navigationController { return nil; }
@end
static id NoReload(__unused id self, __unused SEL _cmd) { return nil; }

@interface TestCookie : NSObject
@property(nonatomic) double arcmodCreationDate;
@end
@implementation TestCookie
@end

@interface TestProfile : NSObject
@property(nonatomic, copy) NSString *directoryBasename;
@end
@implementation TestProfile
@end
static NSArray *Profiles(NSArray<NSString *> *names) {
	NSMutableArray *all = [NSMutableArray new];
	for (NSString *name in names) {
		TestProfile *profile = [TestProfile new];
		profile.directoryBasename = name;
		[all addObject:profile];
	}
	return all;
}

static BOOL Ended(WKWebView *page) {
	return ((BOOL (*)(id, SEL))objc_msgSend)(page, NSSelectorFromString(@"_isClosed"));
}

int main(void) {
	@autoreleasepool {
		[NSApplication sharedApplication];
		__block int answers = 0, accepted = 0;
		void (^answer)(BOOL) = ^(BOOL yes) { answers++; accepted += yes; };
		ArcModPageDialog *dialog = [ArcModPageDialog new];
		dialog.answer = answer;
		[dialog finish:YES];
		[dialog finish:NO];
		Require(answers == 1 && accepted == 1, "a dialog has to be answered exactly once");

		TestTab *tab = [TestTab new];
		ArcModStreamView *view = [[ArcModStreamView alloc] initWithContents:tab frame:NSMakeRect(0, 0, 100, 100)];
		answers = accepted = 0;
		[view page:view.web titled:@"a.com says" says:@"Sure?" asks:YES answer:answer];
		Require(answers == 0 && view.dialogs.count == 1 && !view.dialogs[0].alert, "a page that isn't in a window has to wait");
		[view teardown];
		Require(answers == 1 && accepted == 0 && view.dialogs.count == 0, "closing the tab has to answer with Cancel");

		__weak ArcModStreamView *gone;
		answers = 0;
		@autoreleasepool {
			ArcModStreamView *dropped = [[ArcModStreamView alloc] initWithContents:tab frame:NSMakeRect(0, 0, 100, 100)];
			gone = dropped;
			[dropped page:dropped.web titled:@"a.com says" says:@"Sure?" asks:YES answer:answer];
		}
		Require(!gone, "a waiting dialog keeps its tab's view alive");
		Require(answers == 1, "a view that goes away without being torn down has to answer too");
		puts("Safari streaming: a page's dialog is answered once, also when its tab goes away.");

		// Something else holds each page here, as AppKit does after its tab was left and came back.
		Require([WKWebView instancesRespondToSelector:NSSelectorFromString(@"_close")] && [WKWebView instancesRespondToSelector:NSSelectorFromString(@"_isClosed")], "this macOS can't close a page, or say that it's closed");
		WKWebView *held, *restarted, *left;
		@autoreleasepool {
			ArcModStreamView *closing = [[ArcModStreamView alloc] initWithContents:tab frame:NSMakeRect(0, 0, 100, 100)];
			restarted = closing.web;
			(void)[closing stop];
			held = closing.web;
			Require(Ended(restarted) && !Ended(held), "restarting has to end the old page and only that one");
			[closing teardown];
			left = [[ArcModStreamView alloc] initWithContents:tab frame:NSMakeRect(0, 0, 100, 100)].web;
		}
		Require(Ended(held), "a closed tab's page goes on running while something else holds it");
		Require(Ended(left), "the page of a tab that goes away without being torn down goes on running");
		puts("Safari streaming: a page ends with its tab, also when something else still holds it.");

		ArcModStreamView *noisy = [[ArcModStreamView alloc] initWithContents:tab frame:NSMakeRect(0, 0, 100, 100)];
		ArcModDialogCountOf(noisy.web).stopped = YES;
		answers = accepted = 0;
		[noisy page:noisy.web titled:@"a.com says" says:@"Again" asks:YES answer:answer];
		Require(answers == 0, "a stopped page has to be answered slowly, or a loop keeps the app busy");
		for (NSDate *end = [NSDate dateWithTimeIntervalSinceNow:3]; !answers && end.timeIntervalSinceNow > 0;) [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
		Require(answers == 1 && accepted == 0 && noisy.dialogs.count == 0, "a stopped page has to hear Cancel");
		[noisy page:noisy.web titled:@"a.com says" says:@"Again" asks:YES answer:answer];
		[noisy webView:noisy.web didCommitNavigation:nil];
		Require(answers == 2 && noisy.dialogs.count == 0 && !ArcModDialogCountOf(noisy.web).stopped, "a new page has to end the old one's dialogs and may show its own");

		Require([ArcModDialogTitle(@"a.com", 0, NO) isEqualToString:@"a.com says"] && [ArcModDialogTitle(@"127.0.0.1", 8080, NO) isEqualToString:@"127.0.0.1:8080 says"], "a dialog has to name its site");
		Require([ArcModDialogTitle(@"ads.com", 0, YES) isEqualToString:@"An embedded page at ads.com says"], "an embedded page's dialog has to say so");
		Require([ArcModDialogTitle(@"", 0, NO) isEqualToString:@"This page says"] && [ArcModDialogTitle(@"", 0, YES) isEqualToString:@"An embedded page on this page says"], "a page without a site has to be told apart");
		Require([ArcModShortened(@"Hello\nthere") isEqualToString:@"Hello\nthere"], "an ordinary text was changed");
		Require(ArcModShortened([@"" stringByPaddingToLength:5000 withString:@"\n" startingAtIndex:0]).length < 30 && ArcModShortened([@"" stringByPaddingToLength:5000 withString:@"a" startingAtIndex:0]).length == 1001, "a long text has to be cut");
		puts("Safari streaming: a dialog names its site, and a page can be stopped from asking.");

		NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
		[defaults setObject:@"A" forKey:kStoreKey];
		[defaults setObject:@{@"Profile 1": @"B", @"Profile 2": @"C"} forKey:kStoresKey];
		Require([ArcModForgetStore(@"Profile 1") isEqualToString:@"B"], "the deleted profile's store isn't found");
		Require([[defaults dictionaryForKey:kStoresKey] isEqual:@{@"Profile 2": @"C"}] && [[defaults stringForKey:kStoreKey] isEqualToString:@"A"], "another profile lost its logins");
		Require(!ArcModForgetStore(@"Profile 1") && !ArcModForgetStore(@"Profile 9"), "a profile without a store has nothing to remove");
		Require([ArcModForgetStore(@"Default") isEqualToString:@"A"] && ![defaults stringForKey:kStoreKey], "the first profile's store is kept elsewhere, and stayed");
		Require([[defaults stringArrayForKey:kRemovedStoresKey] isEqual:(@[@"B", @"A"])], "a store isn't kept on the list until its folder is gone");
		[defaults setObject:@[@"Profile 1", @"Profile 2"] forKey:kDeletingKey];
		Require(ArcModTakeDeleted(@[], YES).count == 0 && ArcModTakeDeleted(nil, YES).count == 0 && ArcModTakeDeleted(@[@"no profile"], YES).count == 0, "an unusable list mustn't count as deleted");
		Require([ArcModTakeDeleted(Profiles(@[@"Default", @"Profile 2"]), NO) isEqual:@[@"Profile 1"]], "a profile that's gone isn't noticed, or one that was kept is");
		Require(ArcModTakeDeleted(Profiles(@[@"Default", @"Profile 2"]), NO).count == 0 && ArcModIsDeleting(@"Profile 2"), "a kept profile has to keep its logins");
		Require([ArcModTakeDeleted(Profiles(@[@"Default"]), NO) isEqual:@[@"Profile 2"]] && !ArcModIsDeleting(@"Profile 2"), "a later deletion isn't noticed");
		[defaults setObject:@[@"Profile 1", @"Profile 2"] forKey:kDeletingKey];
		Require([ArcModTakeDeleted(Profiles(@[@"Default", @"Profile 2"]), YES) isEqual:@[@"Profile 1"]] && !ArcModIsDeleting(@"Profile 2"), "a deletion that was called off is still waited for after a restart");
		id undated = [NSObject new];
		TestCookie *old = [TestCookie new], *fresh = [TestCookie new];
		old.arcmodCreationDate = 1000;
		fresh.arcmodCreationDate = 3000;
		Require(ArcModMayCopy(@"Profile 2", undated) && ArcModMayCopy(@"Profile 2", old), "without a deletion, cookies have to come along");
		[defaults setObject:@[@{@"profile": @"Profile 2", @"siteData": @YES}, @{@"profile": @"Default", @"siteData": @NO, @"cache": @YES}] forKey:kClearingKey];
		Require(!ArcModMayCopy(@"Profile 2", fresh), "a cookie was brought over during a deletion");
		Require(ArcModMayCopy(@"Default", old) && ArcModMayCopy(@"Profile 3", old), "a deletion elsewhere, or of the cache alone, holds back cookies");
		[defaults removeObjectForKey:kClearingKey];
		ArcModSetNoCopyBefore(@"Profile 2", [NSDate dateWithTimeIntervalSince1970:2000]);
		Require(!ArcModMayCopy(@"Profile 2", old) && !ArcModMayCopy(@"Profile 2", undated), "a sign-in that was just deleted could come back from Chromium");
		Require(ArcModMayCopy(@"Profile 2", fresh) && ArcModMayCopy(@"Default", old), "a later sign-in, or another profile's, doesn't come along");
		ArcModSetNoCopyBefore(@"Profile 2", nil);
		Require(ArcModMayCopy(@"Profile 2", undated), "after \"All time\" a new sign-in in Chromium has to come along again");

		// What a first launch decides, given the choices made before it.
		BOOL (^firstLaunch)(NSArray *, BOOL) = ^(NSArray *sites, BOOL safariOff) {
			[defaults removeObjectForKey:ArcModFairPlayKey];
			[defaults setObject:sites forKey:@"ArcModSafariStreamingSites"];
			[defaults setBool:safariOff forKey:ArcModChromiumStreamingKey];
			ArcModSettleFairPlay();
			return ArcModFairPlayOn();
		};
		Require(firstLaunch(nil, NO), "Netflix and Spotify have to play in the tab unless someone chose otherwise");
		Require(firstLaunch(@[@"netflix.com", @"spotify.com", @"example.com"], NO), "adding a site isn't a choice against it");
		Require(!firstLaunch(@[@"spotify.com"], NO), "someone who took Netflix off the list would get it anyway");
		[defaults removeObjectForKey:@"ArcModSafariStreamingSites"];
		ArcModSettleFairPlay();
		Require(!ArcModFairPlayOn(), "putting a site back mustn't turn it on");
		Require(!firstLaunch(nil, YES), "someone who had switched off Safari's engine would get it anyway");
		Require(firstLaunch(nil, NO), "a new install has to start with it on");
		[defaults setBool:YES forKey:ArcModChromiumStreamingKey];
		[defaults setObject:@[] forKey:@"ArcModSafariStreamingSites"];
		ArcModSettleFairPlay();
		Require(ArcModFairPlayOn(), "a later change to Safari's engine turned it off");
		[defaults setBool:NO forKey:ArcModFairPlayKey];
		ArcModSettleFairPlay();
		Require(!ArcModFairPlayOn(), "the switch can't turn it off");
		for (NSString *key in @[ArcModFairPlayKey, ArcModChromiumStreamingKey, @"ArcModSafariStreamingSites"]) [defaults removeObjectForKey:key];
		puts("Safari streaming: Netflix and Spotify play in the tab unless someone chose otherwise.");

		// A site that moved in an incognito window has moved with all of its pages.
		TestTab *incognito = [TestTab new];
		NSURL *(^page)(NSString *) = ^(NSString *host) { return [NSURL URLWithString:[NSString stringWithFormat:@"https://%@/", host]]; };
		NSMutableDictionary *movedSites = ArcModIncognitoSessionOf(incognito, incognito).layers;
		movedSites[@"example.com"] = @(ArcModLayerSafari);
		Require(ArcModLayerOf(incognito, page(@"example.com")) == ArcModLayerSafari && ArcModLayerOf(incognito, page(@"watch.example.com")) == ArcModLayerSafari, "in an incognito window, a site that moved leaves its other pages behind");
		Require(ArcModLayerOf(incognito, page(@"notexample.com")) == ArcModLayerTab && ArcModLayerOf(incognito, page(@"example.com.example.org")) == ArcModLayerTab, "another site moved along");
		movedSites[@"watch.example.com"] = @(ArcModLayerTab);
		Require(ArcModLayerOf(incognito, page(@"watch.example.com")) == ArcModLayerTab, "the closest name has to count");
		originalReload = NoReload;
		incognito.address = page(@"watch.example.com");
		ArcModTryAgain(incognito);
		Require(movedSites.count == 0, "Try Again on one of the site's pages doesn't start over");
		puts("Safari streaming: in an incognito window, a site moves with all of its pages.");

		NSSet *had = [NSSet setWithArray:@[@[@".netflix.com", @"/", @"id", @1], @[@".netflix.com", @"/", @"seen", @2], @[@"spotify.com", WKWebsiteDataTypeLocalStorage]]];
		NSSet *has = [NSSet setWithArray:@[@[@".netflix.com", @"/", @"id", @9], @[@".netflix.com", @"/", @"seen", @2], @[@"spotify.com", WKWebsiteDataTypeLocalStorage]]];
		NSDate *later = NSDate.distantFuture;
		Require([ArcModSitesThatLost(had, has, later) isEqual:[NSSet setWithObject:@".netflix.com"]], "a page whose site lost nothing starts over, or a cookie that the page set again at once isn't noticed");
		Require(ArcModSitesThatLost(had, had, later).count == 0 && ArcModSitesThatLost(had, NSSet.set, later).count == 2, "the wrong sites lost something");
		Require([ArcModSitesThatLost(had, had, [NSDate dateWithTimeIntervalSinceReferenceDate:1.5]) isEqual:[NSSet setWithObject:@".netflix.com"]], "a cookie that the page set again within the same second isn't noticed");
		Require(ArcModSitesThatLost(had, had, [NSDate dateWithTimeIntervalSinceReferenceDate:2.5]).count == 0, "a page whose cookies are all older starts over");

		TestTab *moved = [TestTab new];
		ArcModStreamView *stopped = [[ArcModStreamView alloc] initWithContents:moved frame:NSMakeRect(0, 0, 100, 100)];
		WKWebView *first = stopped.web;
		answers = accepted = 0;
		stopped.chromiumURL = [NSURL URLWithString:@"https://a.example/"];
		stopped.ready = YES;
		[stopped page:first titled:@"a says" says:@"Sure?" asks:YES answer:answer];
		void (^load)(void) = [stopped stop];
		Require(answers == 1 && accepted == 0, "a stopped page's dialog has to be answered");
		Require(stopped.web != first && !first.superview && stopped.web.superview == stopped && !stopped.ready, "the page has to end, and nothing may load in the new one yet");
		Require(stopped.web.configuration.websiteDataStore == first.configuration.websiteDataStore, "the new page uses other data");
		stopped.bringing++; // the tab went to another site
		load();
		Require(!stopped.ready, "a tab that has moved on was taken back");
		[stopped teardown];
		NSSet *siteData = ArcModClearedTypes(YES, NO), *cache = ArcModClearedTypes(NO, YES);
		Require([siteData containsObject:WKWebsiteDataTypeCookies] && [siteData containsObject:WKWebsiteDataTypeLocalStorage] && [siteData containsObject:WKWebsiteDataTypeIndexedDBDatabases] && ![siteData containsObject:WKWebsiteDataTypeDiskCache], "site data is the wrong kinds of data");
		Require([cache containsObject:WKWebsiteDataTypeDiskCache] && ![cache containsObject:WKWebsiteDataTypeCookies], "clearing the cache would sign out");
		Require([ArcModClearedTypes(YES, YES) isEqual:[siteData setByAddingObjectsFromSet:cache]] && ArcModClearedTypes(NO, NO).count == 0, "both, or nothing, are the wrong kinds of data");
		[defaults removeObjectForKey:kStoresKey];
		NSDate *hour = [NSDate dateWithTimeIntervalSinceNow:-3600];
		ArcModBrowsingDataCleared(@{@"profile": @"Profile 7", @"siteData": @YES, @"cache": @NO, @"since": hour});
		if (@available(macOS 14.0, *)) {
			Require([defaults arrayForKey:kClearingKey].count == 0, "a profile without a store has nothing to wait for");
			Require([defaults dictionaryForKey:kNoCopyKey][@"Profile 7"] != nil, "a first visit in Safari's engine would bring the older cookies");
			ArcModBrowsingDataCleared(@{@"profile": @"Profile 7", @"siteData": @NO, @"cache": @NO, @"since": hour});
			ArcModBrowsingDataCleared(@{@"siteData": @YES});
			Require([defaults arrayForKey:kClearingKey].count == 0, "something that can't be done was saved");
		}
		puts("Safari streaming: deleted browsing data doesn't come back from Chromium.");
		puts("Safari streaming: a deleted profile takes only its own logins along, and only once it's gone.");
	}
	return 0;
}
