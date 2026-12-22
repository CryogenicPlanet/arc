// Built and run by tools/test-safari-streaming.ts. No page is loaded and nothing is shown.
#import "SafariStreaming.m"

static void Require(BOOL condition, const char *what) {
	if (condition) return;
	fprintf(stderr, "Safari streaming: %s\n", what);
	exit(1);
}

// Stands in for the engine's tab and profile. An incognito one, so WebKit saves nothing.
@interface TestTab : NSObject
@end
@implementation TestTab
- (id)arcmodBrowserContext { return self; }
- (id)id { return self; }
- (BOOL)isIncognito { return YES; }
- (NSString *)arcmodProfileInstance { return @"test"; }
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
		puts("Safari streaming: a deleted profile takes only its own logins along, and only once it's gone.");
	}
	return 0;
}
