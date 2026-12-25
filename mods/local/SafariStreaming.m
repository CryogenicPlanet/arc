#import "SafariStreaming.h"
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/message.h>
#import <objc/runtime.h>

// Netflix and Spotify license their protected video and music only to browsers that Google's Widevine service has
// signed, and Arc Engine isn't (Arc's own engine is). Safari's engine plays them with Apple's FairPlay. So while a tab
// is on one of those sites, ArcMod lays a WKWebView over the tab's page. The tab stays Arc's: its place in the sidebar,
// its title and its address. Chromium's copy of the page stays loaded underneath, muted. Arc's reload, back, forward and
// mute act on the WKWebView. It keeps its own logins, in a data store for each profile, which starts with the site's
// cookies from Chromium. A link to another site goes back to Chromium in the same tab, which takes the WKWebView away.
//
// Other sites move there when the engine reports that their protected media didn't get its license. How failures are told
// apart, the services below and bringing the cookies along come from Cra (MIT, see THIRD_PARTY_NOTICES.md).
//
// Arc Engine can also play FairPlay in the tab itself (Settings → ArcMod, on by default). Then its sites (Netflix and Spotify)
// stay in Chromium, and the WKWebView only comes if that fails.

NSString *const ArcModChromiumStreamingKey = @"ArcModChromiumStreaming";
NSString *const ArcModSafariStreamingSitesKey = @"ArcModSafariStreamingSites";
static NSString *const kStoreKey = @"ArcModSafariStreamingStore"; // the first profile's, from when there was one for all
static NSString *const kStoresKey = @"ArcModSafariStreamingStores";
static NSString *const kRemovedStoresKey = @"ArcModSafariStreamingRemovedStores"; // of deleted profiles, still on disk
static NSString *const kDeletingKey = @"ArcModSafariStreamingDeletingProfiles"; // asked to be deleted, maybe still there
static NSString *const kClearingKey = @"ArcModSafariStreamingClearing"; // browsing data to delete, until that's done
static NSString *const kNoCopyKey = @"ArcModSafariStreamingNoCopyBefore"; // by profile: cookies from before then stay in Chromium
static NSString *const kKeptSitesKey = @"ArcModChromiumStreamingSites"; // taken off the list by hand
static const void *kOverlayKey = &kOverlayKey;
static const void *kPendingKey = &kPendingKey;
static NSString *const kPlayedServicesKey = @"ArcModChromiumPlaysServices"; // their protected media has played in Chromium
static const void *kIncognitoKey = &kIncognitoKey;
static const void *kUnofferedKey = &kUnofferedKey;
static const void *kFairPlayFailedKey = &kFairPlayFailedKey;
NSString *const ArcModFairPlayKey = @"ArcModFairPlay";

// The engine's methods, as they were before ArcMod's hooks, so ArcMod's own calls don't come back through them.
static void (*originalSetUrl)(id, SEL, NSURL *);
static void (*originalFocusPage)(id, SEL);
static void (*originalHostPageView)(id, SEL, NSView *);
static void (*originalSetMuted)(id, SEL, BOOL);
static BOOL (*originalMuted)(id, SEL);
static void (*originalClose)(id, SEL);
static id (*originalGoBack)(id, SEL);
static id (*originalGoForward)(id, SEL);
static id (*originalReload)(id, SEL);
static BOOL (*originalDeleteProfile)(id, SEL, NSString *, NSError **);
static NSArray *(*originalProfiles)(id, SEL);

static BOOL ArcModHostIs(NSString *host, NSArray<NSString *> *sites) {
	host = host.lowercaseString;
	for (NSString *site in sites)
		if ([host isEqualToString:site] || [host hasSuffix:[@"." stringByAppendingString:site]]) return YES;
	return NO;
}

// The sites that refuse Arc Engine's Widevine. Sites that play in Chromium (Max, Prime Video) stay there. People can
// add more in Settings, or from the prompt when a site's protected media doesn't play.
static NSArray<NSString *> *ArcModFirstSites(void) { return @[@"netflix.com", @"spotify.com"]; }

NSArray<NSString *> *ArcModSafariStreamingSites(void) {
	NSArray *saved = [NSUserDefaults.standardUserDefaults arrayForKey:ArcModSafariStreamingSitesKey];
	NSMutableArray<NSString *> *sites = [NSMutableArray new];
	for (id site in saved ?: ArcModFirstSites())
		if ([site isKindOfClass:NSString.class] && [site length]) [sites addObject:site];
	return sites;
}

// "https://www.Disneyplus.com/home", "*.disneyplus.com" and "disneyplus.com" are the same site. Nil if it isn't one.
NSString *ArcModStreamingSiteFrom(NSString *text) {
	NSString *trimmed = [text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].lowercaseString;
	while ([trimmed hasPrefix:@"*."] || [trimmed hasPrefix:@"."]) trimmed = [trimmed substringFromIndex:[trimmed hasPrefix:@"*."] ? 2 : 1];
	if (!trimmed.length) return nil;
	NSString *host = [NSURL URLWithString:[trimmed containsString:@"://"] ? trimmed : [@"https://" stringByAppendingString:trimmed]].host;
	if ([host hasPrefix:@"www."]) host = [host substringFromIndex:4];
	return host.length && [host containsString:@"."] && ![host hasPrefix:@"."] && ![host hasSuffix:@"."] ? host : nil;
}

// The sites someone took off the list, which don't come back without asking. Versions before v0.2.4 didn't keep them, but
// a saved list without one of the first sites says the same.
static NSArray<NSString *> *ArcModKeptSites(void) {
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	NSArray *kept = [defaults stringArrayForKey:kKeptSitesKey];
	if (kept || ![defaults arrayForKey:ArcModSafariStreamingSitesKey]) return kept ?: @[];
	NSMutableArray *missing = [ArcModFirstSites() mutableCopy];
	[missing removeObjectsInArray:ArcModSafariStreamingSites()];
	return missing;
}

// Entries may be on separate lines or separated by commas or spaces. Returns the ones that aren't sites.
NSArray<NSString *> *ArcModSetSafariStreamingSites(NSString *text) {
	NSMutableOrderedSet *clean = [NSMutableOrderedSet new];
	NSMutableArray *rejected = [NSMutableArray new];
	NSMutableCharacterSet *separators = [NSMutableCharacterSet whitespaceAndNewlineCharacterSet];
	[separators addCharactersInString:@",;"];
	for (NSString *entry in [text componentsSeparatedByCharactersInSet:separators]) {
		if (!entry.length) continue;
		NSString *host = ArcModStreamingSiteFrom(entry);
		if (host) [clean addObject:host];
		else [rejected addObject:entry];
	}
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	NSMutableOrderedSet *kept = [NSMutableOrderedSet orderedSetWithArray:ArcModKeptSites()];
	[kept addObjectsFromArray:ArcModSafariStreamingSites()];
	[kept minusOrderedSet:clean];
	[defaults setObject:kept.array forKey:kKeptSitesKey];
	[defaults setObject:clean.array forKey:ArcModSafariStreamingSitesKey];
	return rejected;
}

void ArcModResetSafariStreamingSites(void) {
	[NSUserDefaults.standardUserDefaults removeObjectForKey:ArcModSafariStreamingSitesKey];
	[NSUserDefaults.standardUserDefaults removeObjectForKey:kKeptSitesKey];
}

// Services that are only about video or music, so ArcMod moves them without asking once a license fails. Many of them
// play in Chromium for some people or titles, so none is moved before that. YouTube isn't here: most of it never needs
// a license, and people have extensions for it.
static NSArray<NSString *> *ArcModStreamingServices(void) {
	return @[@"disneyplus.com", @"max.com", @"hbomax.com", @"primevideo.com", @"hulu.com", @"paramountplus.com", @"peacocktv.com",
		@"tv.apple.com", @"music.apple.com", @"tidal.com", @"deezer.com", @"soundcloud.com", @"crunchyroll.com", @"hotstar.com",
		@"jiohotstar.com", @"v.qq.com", @"joyn.de", @"joyn.at", @"joyn.ch", @"rakuten.tv", @"skyshowtime.com", @"nowtv.com",
		@"wowtv.de", @"showmax.com", @"netflix.com", @"spotify.com"];
}

BOOL ArcModIsPreviewBuild(void) {
	return [NSBundle.mainBundle.bundleIdentifier isEqualToString:@"company.thebrowser.Browser.mod.preview"];
}

static BOOL ArcModIsTestBuild(void) {
	return ![NSBundle.mainBundle.bundleIdentifier isEqualToString:@"company.thebrowser.Browser.mod"] && !ArcModIsPreviewBuild();
}

static BOOL ArcModIsStreamingURL(NSURL *url) {
	if (![url.scheme isEqualToString:@"https"] && ![url.scheme isEqualToString:@"http"]) return NO;
	// Live tests stand in for Netflix with their own page; the everyday ArcMod never reads this.
	if ([url.host isEqualToString:@"127.0.0.1"] && [url.query containsString:@"stream"] && ArcModIsTestBuild() &&
		[NSUserDefaults.standardUserDefaults boolForKey:@"ArcModStreamingTestSite"]) return YES;
	BOOL web = [url.scheme isEqualToString:@"https"] || (ArcModIsTestBuild() && [url.host isEqualToString:@"127.0.0.1"]);
	return web && ArcModHostIs(url.host, ArcModSafariStreamingSites());
}

static id ArcModSend(id target, NSString *selector) {
	return ((id (*)(id, SEL))objc_msgSend)(target, NSSelectorFromString(selector));
}

// The profile a tab belongs to. Nil on engines from before v0.2.4.
static id ArcModContextOf(id contents) {
	return [contents respondsToSelector:NSSelectorFromString(@"arcmodBrowserContext")] ? ArcModSend(contents, @"arcmodBrowserContext") : nil;
}

static BOOL ArcModIsIncognito(id context) {
	id identifier = context ? ArcModSend(context, @"id") : nil;
	return identifier && ((BOOL (*)(id, SEL))objc_msgSend)(identifier, NSSelectorFromString(@"isIncognito"));
}

// What an incognito session has: its logins, and the sites that moved. Nothing of it is saved, and the next session starts
// without it, even though the engine may give that one the same context.
@interface ArcModIncognitoSession : NSObject
@property(nonatomic, copy) NSString *profile;
@property(nonatomic, strong) WKWebsiteDataStore *store;
@property(nonatomic, strong) NSMutableOrderedSet<NSString *> *sites;
@end
@implementation ArcModIncognitoSession
@end

static ArcModIncognitoSession *ArcModIncognitoSessionOf(id contents, id context) {
	NSString *profile = ArcModSend(contents, @"arcmodProfileInstance") ?: @"";
	ArcModIncognitoSession *session = objc_getAssociatedObject(context, kIncognitoKey);
	if ([session.profile isEqualToString:profile]) return session;
	session = [ArcModIncognitoSession new];
	session.profile = profile;
	session.store = WKWebsiteDataStore.nonPersistentDataStore;
	session.sites = [NSMutableOrderedSet new];
	objc_setAssociatedObject(context, kIncognitoKey, session, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	return session;
}

// Whether the running engine plays the site's protected video in the tab. The engine has the list; older ones have none.
static BOOL ArcModEnginePlays(NSURL *url) {
	Class engine = NSClassFromString(@"ArcWebContents");
	SEL plays = NSSelectorFromString(@"arcmodPlaysFairPlay:");
	return [engine respondsToSelector:plays] && ((BOOL (*)(id, SEL, NSURL *))objc_msgSend)(engine, plays, url);
}

BOOL ArcModFairPlayAvailable(void) {
	// The engine only does it from macOS 14 on.
	if (@available(macOS 14, *)) {} else return NO;
	return ArcModSafariStreamingAvailable() && [NSClassFromString(@"ArcWebContents") respondsToSelector:NSSelectorFromString(@"arcmodPlaysFairPlay:")];
}

BOOL ArcModFairPlayOn(void) { return [NSUserDefaults.standardUserDefaults boolForKey:ArcModFairPlayKey]; }

// On, except for someone who had switched off Safari's engine before, or taken one of these sites off its list: they chose
// Chromium as it was. Decided once, at the first launch that knows the setting, so later changes to those two don't move it.
void ArcModSettleFairPlay(void) {
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	if ([defaults objectForKey:ArcModFairPlayKey]) return;
	[defaults setBool:![defaults boolForKey:ArcModChromiumStreamingKey] &&
		[[NSSet setWithArray:ArcModFirstSites()] isSubsetOfSet:[NSSet setWithArray:ArcModSafariStreamingSites()]] forKey:ArcModFairPlayKey];
}

// Whether FairPlay failed on this site in this tab: the whole site, so help.netflix.com counts too.
static BOOL ArcModFairPlayFailed(id contents, NSURL *url) {
	NSString *site = objc_getAssociatedObject(contents, kFairPlayFailedKey);
	return site && ArcModHostIs(url.host, @[site]);
}

static BOOL ArcModPlaysInSafari(id contents, NSURL *url) {
	if (ArcModEnginePlays(url) && !ArcModFairPlayFailed(contents, url)) return NO;
	if (ArcModIsStreamingURL(url)) return YES;
	id context = ArcModContextOf(contents);
	return ArcModIsIncognito(context) && ([url.scheme isEqualToString:@"https"] || ArcModIsTestBuild()) &&
		ArcModHostIs(url.host, ArcModIncognitoSessionOf(contents, context).sites.array);
}

// Signing in to those sites can pass through these, and has to stay in the same engine to work.
static BOOL ArcModIsSignInURL(NSURL *url) {
	return ArcModHostIs(url.host, @[@"accounts.google.com", @"appleid.apple.com", @"idmsa.apple.com", @"facebook.com"]);
}

BOOL ArcModSafariStreamingAvailable(void) {
	NSString *engine = [NSBundle.mainBundle objectForInfoDictionaryKey:@"ArcModBuildEngine"];
	Class contents = NSClassFromString(@"ArcWebContents"), host = NSClassFromString(@"WebContentsHostView");
	Class navigation = NSClassFromString(@"ArcWebContentsNavigationController");
	if (!engine.length || [engine isEqualToString:@"arc"] || !contents || !host || !navigation) return NO;
	for (NSString *name in @[@"setUrl:", @"url", @"nativeView", @"navigationController", @"setMuted:", @"muted", @"focusPage", @"close", @"executeJavascript:completion:"])
		if (![contents instancesRespondToSelector:NSSelectorFromString(name)]) return NO;
	for (NSString *name in @[@"load:initiatorOrigin:", @"goBack", @"goForward", @"reload"])
		if (![navigation instancesRespondToSelector:NSSelectorFromString(name)]) return NO;
	return [host instancesRespondToSelector:NSSelectorFromString(@"hostPageView:")];
}

BOOL ArcModSafariStreamingOn(void) {
	return ArcModSafariStreamingAvailable() && ![NSUserDefaults.standardUserDefaults boolForKey:ArcModChromiumStreamingKey];
}

static NSString *ArcModProfileOf(id context) {
	NSString *profile = context ? ArcModSend(ArcModSend(context, @"id"), @"directoryBasename") : nil;
	return profile.length ? profile : @"Default";
}

// The saved identifier of a profile's store. Nil if it never had one.
static NSString *ArcModSavedStore(NSString *profile) {
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	id saved = [profile isEqualToString:@"Default"] ? [defaults stringForKey:kStoreKey] : [defaults dictionaryForKey:kStoresKey][profile];
	return [saved isKindOfClass:NSString.class] ? saved : nil;
}

// The stores in use, by profile.
static NSMutableDictionary<NSString *, WKWebsiteDataStore *> *ArcModStores(void) {
	static NSMutableDictionary *stores;
	if (!stores) stores = [NSMutableDictionary new];
	return stores;
}

// Each profile has its own logins, as in Chromium, and an incognito window's are gone with it.
static WKWebsiteDataStore *ArcModStreamingStore(id contents) {
	id context = ArcModContextOf(contents);
	if (ArcModIsIncognito(context)) return ArcModIncognitoSessionOf(contents, context).store;
	if (@available(macOS 14.0, *)) {
		NSMutableDictionary<NSString *, WKWebsiteDataStore *> *stores = ArcModStores();
		NSString *profile = ArcModProfileOf(context);
		if (stores[profile]) return stores[profile];
		NSUUID *identifier = [[NSUUID alloc] initWithUUIDString:ArcModSavedStore(profile) ?: @""];
		if (!identifier) {
			NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
			identifier = NSUUID.UUID;
			if ([profile isEqualToString:@"Default"]) {
				[defaults setObject:identifier.UUIDString forKey:kStoreKey];
			} else {
				NSMutableDictionary *next = [[defaults dictionaryForKey:kStoresKey] ?: @{} mutableCopy];
				next[profile] = identifier.UUIDString;
				[defaults setObject:next forKey:kStoresKey];
			}
		}
		return stores[profile] = [WKWebsiteDataStore dataStoreForIdentifier:identifier];
	}
	return WKWebsiteDataStore.defaultDataStore;
}

// A cookie of the page's own site: its host, a parent domain or a subdomain.
static BOOL ArcModCookieBelongs(NSString *domain, NSString *host) {
	domain = domain.lowercaseString;
	host = host.lowercaseString;
	if ([domain hasPrefix:@"."]) domain = [domain substringFromIndex:1];
	return domain.length && host.length && ([domain isEqualToString:host] || [host hasSuffix:[@"." stringByAppendingString:domain]] ||
		[domain hasSuffix:[@"." stringByAppendingString:host]]);
}

static NSHTTPCookie *ArcModSafariCookie(id cookie) {
	NSMutableDictionary<NSHTTPCookiePropertyKey, id> *properties = [NSMutableDictionary new];
	properties[NSHTTPCookieName] = [cookie valueForKey:@"name"];
	properties[NSHTTPCookieValue] = [cookie valueForKey:@"value"];
	properties[NSHTTPCookieDomain] = [cookie valueForKey:@"domain"];
	properties[NSHTTPCookiePath] = [cookie valueForKey:@"path"];
	if ([[cookie valueForKey:@"session"] boolValue]) properties[NSHTTPCookieDiscard] = @"TRUE";
	else properties[NSHTTPCookieExpires] = [NSDate dateWithTimeIntervalSince1970:[[cookie valueForKey:@"expirationDate"] doubleValue]];
	if ([[cookie valueForKey:@"secure"] boolValue]) properties[NSHTTPCookieSecure] = @"TRUE";
	if ([[cookie valueForKey:@"httpOnly"] boolValue]) properties[@"HttpOnly"] = @"TRUE";
	NSInteger sameSite = [[cookie valueForKey:@"sameSite"] integerValue];
	if (sameSite == 2) properties[NSHTTPCookieSameSitePolicy] = NSHTTPCookieSameSiteLax;
	if (sameSite == 3) properties[NSHTTPCookieSameSitePolicy] = NSHTTPCookieSameSiteStrict;
	return [NSHTTPCookie cookieWithProperties:properties];
}

static void ArcModSetNoCopyBefore(NSString *profile, NSDate *date) {
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	NSMutableDictionary *dates = [[defaults dictionaryForKey:kNoCopyKey] ?: @{} mutableCopy];
	dates[profile] = date;
	[defaults setObject:dates forKey:kNoCopyKey];
}

// "Delete browsing data" with a time range leaves older cookies in Chromium. Those can be a copy of the sign-in that just
// went from Safari's engine, or an older one, so from then on only newer cookies are brought over, and none while the
// deletion isn't finished. After "All time" Chromium has nothing old left. An engine that doesn't say when a cookie was
// made could bring back an old one, so then none are. This keeps a date, and not which sites someone was on.
static BOOL ArcModMayCopy(NSString *profile, id cookie) {
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	for (NSDictionary *clearing in [defaults arrayForKey:kClearingKey])
		if ([clearing isKindOfClass:NSDictionary.class] && [clearing[@"profile"] isEqual:profile] && [clearing[@"siteData"] isEqual:@YES]) return NO;
	NSDate *date = [defaults dictionaryForKey:kNoCopyKey][profile];
	if (!date) return YES;
	if (![cookie respondsToSelector:NSSelectorFromString(@"arcmodCreationDate")]) return NO;
	return [[cookie valueForKey:@"arcmodCreationDate"] doubleValue] > date.timeIntervalSince1970;
}

static NSInteger gClearings; // so cookies already on their way from Chromium don't arrive after a deletion

// Brings the site's cookies along from Chromium, so most sites are signed in already. Only while Safari's engine has none
// for the site: after that its own login counts. Calls back once, on the main thread, after 2 s at the latest.
static void ArcModBringCookies(id contents, WKWebsiteDataStore *store, NSURL *url, void (^then)(void)) {
	__block BOOL done = NO;
	void (^finish)(void) = ^{
		if (done) return;
		done = YES;
		then();
	};
	id context = ArcModContextOf(contents);
	SEL all = NSSelectorFromString(@"getAllCookies:");
	NSString *host = url.host;
	// Before macOS 14 all profiles share one store, so only the first one's cookies may go there.
	NSString *profile = ArcModProfileOf(context);
	BOOL shared = store == WKWebsiteDataStore.defaultDataStore && ![profile isEqualToString:@"Default"];
	BOOL incognito = ArcModIsIncognito(context);
	if (!host.length || shared || ![context respondsToSelector:all]) {
		finish();
		return;
	}
	dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), finish);
	NSInteger clearings = gClearings;
	WKHTTPCookieStore *jar = store.httpCookieStore;
	[jar getAllCookies:^(NSArray<NSHTTPCookie *> *present) {
		for (NSHTTPCookie *cookie in present)
			if (ArcModCookieBelongs(cookie.domain, host)) {
				finish();
				return;
			}
		((void (*)(id, SEL, void (^)(NSArray *)))objc_msgSend)(context, all, ^(NSArray *cookies) {
			// Too late: the page has loaded and may be signing in.
			if (done) return;
			if (clearings != gClearings) {
				finish();
				return;
			}
			dispatch_group_t group = dispatch_group_create();
			for (id cookie in cookies) {
				// A partitioned cookie belongs to an embed on another site.
				if (!ArcModCookieBelongs([cookie valueForKey:@"domain"], host) || [[cookie valueForKey:@"arcmodPartitioned"] boolValue]) continue;
				if (!incognito && !ArcModMayCopy(profile, cookie)) continue;
				NSHTTPCookie *copy = ArcModSafariCookie(cookie);
				if (!copy) continue;
				dispatch_group_enter(group);
				[jar setCookie:copy completionHandler:^{ dispatch_group_leave(group); }];
			}
			dispatch_group_notify(group, dispatch_get_main_queue(), finish);
		});
	}];
}

static void ArcModOpenInNewTab(id contents, NSURL *url) {
	SEL open = NSSelectorFromString(@"arcmodOpenInNewTab:");
	if ([contents respondsToSelector:open]) {
		// Arc may close or cover this tab, so not from inside WebKit's call.
		__weak id weakContents = contents;
		dispatch_async(dispatch_get_main_queue(), ^{
			id tab = weakContents;
			if (tab) ((void (*)(id, SEL, NSURL *))objc_msgSend)(tab, open, url);
		});
		return;
	}
	// As a link from another app: a new tab, or Little Arc if that's how Arc opens links.
	[NSWorkspace.sharedWorkspace openURLs:@[url] withApplicationAtURL:NSBundle.mainBundle.bundleURL
		configuration:[NSWorkspaceOpenConfiguration configuration] completionHandler:nil];
}

// Which tab a navigation controller belongs to, for Arc's reload, back and forward.
static NSMapTable *ArcModNavigationOwners(void) {
	static NSMapTable *owners;
	if (!owners) owners = [NSMapTable weakToWeakObjectsMapTable];
	return owners;
}

// A page's alert() or confirm(). The page stands still until it's answered, and WebKit raises an exception if it never
// is, so one that goes away with its tab or window is answered as with Cancel.
@interface ArcModPageDialog : NSObject
@property(nonatomic, weak) WKWebView *page;
@property(nonatomic, copy) NSString *title; // who's asking
@property(nonatomic, copy) NSString *message;
@property(nonatomic) BOOL asks; // confirm(): OK or Cancel
@property(nonatomic, copy) void (^answer)(BOOL);
@property(nonatomic) BOOL silenced; // the person has stopped this page's dialogs
@property(nonatomic, strong) NSAlert *alert; // while it's on screen
@property(nonatomic, weak) NSWindow *window;
@end
@implementation ArcModPageDialog
// Takes the sheet away without an answer.
- (void)withdraw {
	NSWindow *sheet = self.alert.window;
	self.alert = nil;
	[sheet.sheetParent endSheet:sheet returnCode:NSModalResponseCancel];
}
- (void)finish:(BOOL)accepted {
	void (^answer)(BOOL) = self.answer;
	self.answer = nil;
	[self withdraw];
	if (answer) answer(accepted);
}
@end

// The dialogs a page has shown since it loaded.
@interface ArcModDialogCount : NSObject
@property(nonatomic) NSInteger shown;
@property(nonatomic) BOOL stopped;
@end
@implementation ArcModDialogCount
@end
static ArcModDialogCount *ArcModDialogCountOf(WKWebView *page) {
	static const void *key = &key;
	ArcModDialogCount *count = objc_getAssociatedObject(page, key);
	if (!count && page) objc_setAssociatedObject(page, key, count = [ArcModDialogCount new], OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	return count;
}

// Chromium's words, which the same dialog has in Arc's other tabs. `host` is empty for a page without a site of its own.
static NSString *ArcModDialogTitle(NSString *host, NSInteger port, BOOL embedded) {
	if (!host.length) return embedded ? @"An embedded page on this page says" : @"This page says";
	NSString *site = port ? [NSString stringWithFormat:@"%@:%ld", host, (long)port] : host;
	return [NSString stringWithFormat:embedded ? @"An embedded page at %@ says" : @"%@ says", site];
}

static NSString *ArcModFrameTitle(WKWebView *page, WKFrameInfo *frame) {
	WKSecurityOrigin *origin = frame.securityOrigin;
	NSURL *top = page.URL;
	BOOL same = [origin.host isEqualToString:top.host ?: @""] && [origin.protocol isEqualToString:top.scheme ?: @""] && origin.port == top.port.integerValue;
	return ArcModDialogTitle(origin.host, origin.port, !frame.mainFrame && !same);
}

// A page can't make the sheet so tall that its buttons leave the screen.
static NSString *ArcModShortened(NSString *text) {
	NSArray<NSString *> *lines = [text componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet];
	NSString *some = lines.count > 20 ? [[lines subarrayWithRange:NSMakeRange(0, 20)] componentsJoinedByString:@"\n"] : text;
	if (some.length > 1000) some = [some substringToIndex:[some rangeOfComposedCharacterSequenceAtIndex:1000].location];
	return some.length < text.length ? [some stringByAppendingString:@"…"] : text;
}

@interface ArcModStreamView : NSView <WKNavigationDelegate, WKUIDelegate>
@property(nonatomic, weak) id contents;
@property(nonatomic, strong) WKWebView *web;
@property(nonatomic, copy) NSURL *chromiumURL;
@property(nonatomic) BOOL wantsMuted;
@property(nonatomic) NSInteger bringing; // which address its cookies are being brought for
@property(nonatomic) BOOL ready; // they are there, so it may load
@property(nonatomic, strong) NSMutableArray<NSWindow *> *popups;
@property(nonatomic, strong) NSMutableArray<ArcModPageDialog *> *dialogs;
@end

static NSHashTable<ArcModStreamView *> *ArcModStreamViews(void) {
	static NSHashTable *views;
	if (!views) views = [NSHashTable weakObjectsHashTable];
	return views;
}

BOOL ArcModPlaysInSafarisEngine(NSWindow *window) {
	for (ArcModStreamView *view in ArcModStreamViews()) if (view.window == window) return YES;
	return NO;
}

static WKWebViewConfiguration *ArcModStreamingConfiguration(id contents) {
	WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
	configuration.websiteDataStore = ArcModStreamingStore(contents);
	configuration.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
	if (@available(macOS 12.3, *)) configuration.preferences.elementFullscreenEnabled = YES;
	// WebKit names itself as the Safari it is, so the sites offer what works in Safari.
	NSString *safari = [[NSBundle bundleWithPath:@"/Applications/Safari.app"] objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"18.0";
	configuration.applicationNameForUserAgent = [NSString stringWithFormat:@"Version/%@ Safari/605.1.15", safari];
	return configuration;
}

// Ends a page for good. Letting go of it isn't enough: something else may still hold it, such as AppKit after its tab was
// left and came back, and it would go on running and making sound with no window. (`_close` is what WebKit does itself
// when the last reference goes.)
static void ArcModEndPage(WKWebView *page) {
	if (!page) return;
	page.navigationDelegate = nil;
	page.UIDelegate = nil;
	[page stopLoading];
	SEL close = NSSelectorFromString(@"_close");
	if ([page respondsToSelector:close]) ((void (*)(id, SEL))objc_msgSend)(page, close);
	else if (@available(macOS 12.0, *)) [page setAllMediaPlaybackSuspended:YES completionHandler:nil];
}

@implementation ArcModStreamView
- (instancetype)initWithContents:(id)contents frame:(NSRect)frame {
	if ((self = [super initWithFrame:frame])) {
		_contents = contents;
		_popups = [NSMutableArray new];
		_dialogs = [NSMutableArray new];
		[self makePage:ArcModStreamingConfiguration(contents)];
		self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
		NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
		[center addObserver:self selector:@selector(windowClosing:) name:NSWindowWillCloseNotification object:nil];
		[center addObserver:self selector:@selector(windowChanged:) name:NSWindowDidEndSheetNotification object:nil];
		[center addObserver:self selector:@selector(windowChanged:) name:NSWindowDidChangeOcclusionStateNotification object:nil];
	}
	return self;
}

- (void)dealloc {
	[self endDialogs:nil];
	for (NSWindow *window in _popups) if ([window.contentView isKindOfClass:WKWebView.class]) ArcModEndPage((WKWebView *)window.contentView);
	ArcModEndPage(_web);
}

- (void)makePage:(WKWebViewConfiguration *)configuration {
	self.web = [[WKWebView alloc] initWithFrame:self.bounds configuration:configuration];
	self.web.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
	self.web.navigationDelegate = self;
	self.web.UIDelegate = self;
	self.web.allowsBackForwardNavigationGestures = YES;
	[self addSubview:self.web];
}

- (void)openInChromium:(NSURL *)url {
	id contents = self.contents;
	id navigation = contents ? ArcModSend(contents, @"navigationController") : nil;
	SEL load = NSSelectorFromString(@"load:initiatorOrigin:");
	if ([navigation respondsToSelector:load]) ((id (*)(id, SEL, id, id))objc_msgSend)(navigation, load, url, nil);
	else ArcModOpenInNewTab(self.contents, url);
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
	NSURL *url = action.request.URL;
	BOOL web = [url.scheme isEqualToString:@"http"] || [url.scheme isEqualToString:@"https"];
	// A link the person followed to another site leaves Safari's engine. Redirects and sign-in pages stay.
	if (webView == self.web && web && action.targetFrame.isMainFrame && action.navigationType == WKNavigationTypeLinkActivated &&
		!ArcModPlaysInSafari(self.contents, url) && !ArcModIsSignInURL(url)) {
		decide(WKNavigationActionPolicyCancel);
		[self openInChromium:url];
		return;
	}
	decide(WKNavigationActionPolicyAllow);
}

// A dialog of the page that was here before would now belong to nobody, and the new one starts counting afresh.
- (void)webView:(WKWebView *)webView didCommitNavigation:(__unused WKNavigation *)navigation {
	[self endDialogs:^BOOL(ArcModPageDialog *dialog) { return dialog.page == webView; }];
	ArcModDialogCount *count = ArcModDialogCountOf(webView);
	count.shown = 0;
	count.stopped = NO;
}

// A crashed page would stay blank.
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
	[self endDialogs:^BOOL(ArcModPageDialog *dialog) { return dialog.page == webView; }];
	[webView reload];
}

// New windows: sign-in pop-ups (which talk to the page that opened them) get a small window of their own; other sites
// open in a new tab.
- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
	forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
	(void)webView;
	NSURL *url = action.request.URL;
	BOOL blank = !url || !url.absoluteString.length || [url.absoluteString isEqualToString:@"about:blank"];
	if (!blank && !ArcModPlaysInSafari(self.contents, url) && !ArcModIsSignInURL(url)) {
		ArcModOpenInNewTab(self.contents, url);
		return nil;
	}
	NSRect frame = NSMakeRect(0, 0, features.width.doubleValue ?: 500, features.height.doubleValue ?: 640);
	NSWindow *window = [[NSWindow alloc] initWithContentRect:frame styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable
		backing:NSBackingStoreBuffered defer:NO];
	window.releasedWhenClosed = NO;
	WKWebView *popup = [[WKWebView alloc] initWithFrame:frame configuration:configuration];
	popup.navigationDelegate = self;
	popup.UIDelegate = self;
	window.contentView = popup;
	[window center];
	[window makeKeyAndOrderFront:nil];
	[self.popups addObject:window];
	return popup;
}

- (void)webViewDidClose:(WKWebView *)webView {
	for (NSWindow *window in self.popups.copy)
		if (window.contentView == webView) {
			[window close];
			[self.popups removeObject:window];
		}
}

// A page's dialog is a sheet on the window it's in. One from a tab that isn't shown waits until it is, as in Safari, and
// so does one whose window already has a sheet. When the tab changes under an open one, it goes, and comes back with the
// tab: over another page it would seem to be that page's, and it would block the window.
- (void)showDialogs {
	for (ArcModPageDialog *dialog in self.dialogs.copy) {
		WKWebView *page = dialog.page;
		NSWindow *window = page.hiddenOrHasHiddenAncestor ? nil : page.window;
		if (dialog.alert && dialog.window != window) [dialog withdraw];
		if (dialog.alert || dialog.silenced || !window.visible || window.attachedSheet) continue;
		ArcModDialogCount *count = ArcModDialogCountOf(page);
		if (!dialog.window) count.shown++; // not again when it comes back
		NSAlert *alert = [NSAlert new];
		alert.messageText = dialog.title;
		alert.informativeText = ArcModShortened(dialog.message);
		[alert addButtonWithTitle:@"OK"];
		if (dialog.asks) [alert addButtonWithTitle:@"Cancel"];
		if (count.shown > 2) {
			alert.showsSuppressionButton = YES;
			alert.suppressionButton.title = @"Prevent this page from creating additional dialogs";
		}
		// Quit would only beep while the sheet is open.
		alert.window.preventsApplicationTerminationWhenModal = NO;
		dialog.alert = alert;
		dialog.window = window;
		__weak ArcModStreamView *weakSelf = self;
		[alert beginSheetModalForWindow:window completionHandler:^(NSModalResponse response) {
			if (dialog.alert != alert) return; // withdrawn, or answered another way
			dialog.alert = nil; // it's closing already
			if (alert.suppressionButton.state == NSControlStateValueOn) count.stopped = YES;
			[dialog finish:response == NSAlertFirstButtonReturn];
			[weakSelf.dialogs removeObject:dialog];
		}];
	}
}

- (void)showDialogsSoon {
	if (!self.dialogs.count) return;
	__weak ArcModStreamView *weakSelf = self;
	dispatch_async(dispatch_get_main_queue(), ^{ [weakSelf showDialogs]; });
}

- (void)endDialogs:(BOOL (^)(ArcModPageDialog *))which {
	for (ArcModPageDialog *dialog in self.dialogs.copy) {
		if (which && !which(dialog)) continue;
		[self.dialogs removeObject:dialog];
		[dialog finish:NO];
	}
}

- (void)viewDidMoveToWindow {
	[super viewDidMoveToWindow];
	[self showDialogsSoon];
}

- (void)viewDidHide {
	[super viewDidHide];
	[self showDialogsSoon];
}

- (void)viewDidUnhide {
	[super viewDidUnhide];
	[self showDialogsSoon];
}

- (void)windowChanged:(__unused NSNotification *)note {
	[self showDialogsSoon];
}

- (void)windowClosing:(NSNotification *)note {
	NSWindow *window = note.object;
	[self endDialogs:^BOOL(ArcModPageDialog *dialog) { return dialog.alert ? dialog.window == window : dialog.page.window == window; }];
	if (![self.popups containsObject:window]) return;
	// Its page ends too. Otherwise a later alert() there would wait for a window that never comes back, and hold up the
	// page that opened it. After the window is done closing, since this may be the last thing that keeps it.
	[self.popups removeObject:window];
	WKWebView *page = [window.contentView isKindOfClass:WKWebView.class] ? (WKWebView *)window.contentView : nil;
	page.UIDelegate = nil;
	dispatch_async(dispatch_get_main_queue(), ^{
		ArcModEndPage(page);
		window.contentView = nil;
	});
}

- (void)page:(WKWebView *)page titled:(NSString *)title says:(NSString *)message asks:(BOOL)asks answer:(void (^)(BOOL))answer {
	ArcModPageDialog *dialog = [ArcModPageDialog new];
	dialog.page = page;
	dialog.title = title;
	dialog.message = message;
	dialog.asks = asks;
	dialog.answer = answer;
	dialog.silenced = ArcModDialogCountOf(page).stopped;
	[self.dialogs addObject:dialog];
	if (!dialog.silenced) {
		[self showDialogs];
		return;
	}
	// Not at once: a page that asks in an endless loop would keep the app as busy as itself.
	__weak ArcModStreamView *weakSelf = self;
	dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 2), dispatch_get_main_queue(), ^{
		[weakSelf endDialogs:^BOOL(ArcModPageDialog *other) { return other == dialog; }];
	});
}

- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))done {
	[self page:webView titled:ArcModFrameTitle(webView, frame) says:message asks:NO answer:^(__unused BOOL accepted) { done(); }];
}

- (void)webView:(WKWebView *)webView runJavaScriptConfirmPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))done {
	[self page:webView titled:ArcModFrameTitle(webView, frame) says:message asks:YES answer:done];
}

// Whether the page or one of its sign-in pop-ups is on one of these sites.
- (BOOL)isOnAnyOf:(NSSet<NSString *> *)domains {
	NSMutableArray<WKWebView *> *pages = [NSMutableArray new];
	if (self.web) [pages addObject:self.web];
	for (NSWindow *window in self.popups) if ([window.contentView isKindOfClass:WKWebView.class]) [pages addObject:(WKWebView *)window.contentView];
	for (WKWebView *page in pages) for (NSString *domain in domains) if (ArcModCookieBelongs(domain, page.URL.host)) return YES;
	return NO;
}

// Ends the page, so it can't write back what's being deleted, and leaves an empty one in its place. What it returns loads
// the address again: as a new visit, since a reload could send a sign-in form again, and without the part after "#",
// which can hold a sign-in too. If the tab has gone to another site by then, that has loaded by itself.
- (void (^)(void))stop {
	WKWebView *old = self.web;
	[self endDialogs:nil];
	for (NSWindow *window in self.popups.copy) [window close];
	NSURL *asked = self.chromiumURL, *shown = self.ready && old.URL ? old.URL : asked;
	NSInteger turn = ++self.bringing;
	self.ready = NO;
	BOOL focused = [self.window.firstResponder isKindOfClass:NSView.class] && [(NSView *)self.window.firstResponder isDescendantOf:old];
	[self makePage:old.configuration];
	if (focused) [self.window makeFirstResponder:self.web];
	if (@available(macOS 12.0, *)) if (self.wantsMuted) [self.web setAllMediaPlaybackSuspended:YES completionHandler:nil];
	ArcModEndPage(old);
	[old removeFromSuperview];
	__weak ArcModStreamView *weakSelf = self;
	return ^{
		ArcModStreamView *view = weakSelf;
		if (!view.web || view.bringing != turn) return;
		view.ready = YES;
		// Another address on the same site has waited for this.
		NSURLComponents *address = [NSURLComponents componentsWithURL:[view.chromiumURL isEqual:asked] ? shown : view.chromiumURL resolvingAgainstBaseURL:NO];
		address.fragment = nil;
		if (address.URL) [view.web loadRequest:[NSURLRequest requestWithURL:address.URL cachePolicy:NSURLRequestReloadIgnoringLocalCacheData timeoutInterval:60]];
	};
}

- (void)teardown {
	[self endDialogs:nil];
	for (NSWindow *window in self.popups.copy) [window close];
	[self.popups removeAllObjects];
	[self removeFromSuperview];
	ArcModEndPage(self.web);
	[self.web removeFromSuperview];
	self.web = nil;
}
@end

static ArcModStreamView *ArcModOverlay(id contents) {
	return contents ? objc_getAssociatedObject(contents, kOverlayKey) : nil;
}

static void ArcModHideStreaming(id contents) {
	ArcModStreamView *overlay = ArcModOverlay(contents);
	objc_setAssociatedObject(contents, kPendingKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	if (!overlay) return;
	objc_setAssociatedObject(contents, kOverlayKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	BOOL focused = overlay.window && [overlay.window.firstResponder isKindOfClass:NSView.class] && [(NSView *)overlay.window.firstResponder isDescendantOf:overlay];
	[ArcModStreamViews() removeObject:overlay];
	[overlay teardown];
	originalSetMuted(contents, @selector(setMuted:), overlay.wantsMuted);
	if (focused) originalFocusPage(contents, NSSelectorFromString(@"focusPage"));
}

// Takes a deleted profile's store off the list and returns its identifier, which stays on a second list until its folder
// is gone.
static NSString *ArcModForgetStore(NSString *profile) {
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	NSString *identifier = ArcModSavedStore(profile);
	if (!identifier) return nil;
	NSArray *removed = [defaults stringArrayForKey:kRemovedStoresKey] ?: @[];
	[defaults setObject:[removed arrayByAddingObject:identifier] forKey:kRemovedStoresKey];
	ArcModSetNoCopyBefore(profile, nil);
	if ([profile isEqualToString:@"Default"]) {
		[defaults removeObjectForKey:kStoreKey];
	} else {
		NSMutableDictionary *rest = [[defaults dictionaryForKey:kStoresKey] mutableCopy];
		[rest removeObjectForKey:profile];
		[defaults setObject:rest forKey:kStoresKey];
	}
	return identifier;
}

// WebKit can't remove a store that's still in use, and lets go of one some time after its last page. What's left waits
// for the next launch.
static void ArcModRemoveStores(int triesLeft) {
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	if (![defaults stringArrayForKey:kRemovedStoresKey].count) return;
	if (@available(macOS 14.0, *)) {
		(void)WKWebsiteDataStore.nonPersistentDataStore; // until a process has made its first store, the next call crashes
		[WKWebsiteDataStore fetchAllDataStoreIdentifiers:^(NSArray<NSUUID *> *present) {
			NSArray<NSString *> *listed = [defaults stringArrayForKey:kRemovedStoresKey] ?: @[];
			NSMutableArray<NSUUID *> *left = [NSMutableArray new];
			for (NSUUID *identifier in present) if ([listed containsObject:identifier.UUIDString]) [left addObject:identifier];
			[defaults setObject:[left valueForKey:@"UUIDString"] forKey:kRemovedStoresKey];
			for (NSUUID *identifier in left)
				[WKWebsiteDataStore removeDataStoreForIdentifier:identifier completionHandler:^(NSError *error) {
					if (error) NSLog(@"ArcMod: a deleted profile's Safari data is still there: %@", error.localizedDescription);
				}];
			if (left.count && triesLeft > 1)
				dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ ArcModRemoveStores(triesLeft - 1); });
		}];
	}
}

// A deleted profile's logins in Safari's engine go too: their contents at once, even if a page still uses them, and then
// the store itself. Before macOS 14 all profiles share one store, which stays.
static void ArcModDeleteLogins(NSString *profile) {
	if (!ArcModForgetStore(profile)) return;
	WKWebsiteDataStore *store = ArcModStores()[profile];
	[ArcModStores() removeObjectForKey:profile];
	for (ArcModStreamView *overlay in ArcModStreamViews().allObjects)
		if (store && overlay.web.configuration.websiteDataStore == store && overlay.contents) ArcModHideStreaming(overlay.contents);
	if (store)
		[store removeDataOfTypes:WKWebsiteDataStore.allWebsiteDataTypes modifiedSince:NSDate.distantPast completionHandler:^{ ArcModRemoveStores(6); }];
	else
		ArcModRemoveStores(6);
}

static BOOL ArcModIsDeleting(NSString *profile) {
	return [[NSUserDefaults.standardUserDefaults stringArrayForKey:kDeletingKey] containsObject:profile];
}

// Which of the profiles that were asked to be deleted aren't in the engine's list any more, and stops waiting for them.
// With `launch`, also for the ones that are still there: that deletion was called off.
static NSArray<NSString *> *ArcModTakeDeleted(NSArray *present, BOOL launch) {
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	NSArray<NSString *> *deleting = [defaults stringArrayForKey:kDeletingKey];
	if (!deleting.count || !present.count) return @[];
	NSMutableArray<NSString *> *left = [NSMutableArray new];
	for (id attributes in present) {
		NSString *name = [attributes respondsToSelector:NSSelectorFromString(@"directoryBasename")] ? ArcModSend(attributes, @"directoryBasename") : nil;
		if (![name isKindOfClass:NSString.class]) return @[]; // not the list we know
		if ([deleting containsObject:name]) [left addObject:name];
	}
	[defaults setObject:launch ? @[] : left forKey:kDeletingKey];
	return [deleting filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"NOT SELF IN %@", left]];
}

// Arc asks for this list when it starts, so a deletion that ended after the last session is noticed as well.
static BOOL gProfilesListed; // in this session
static NSArray *ArcModProfiles(id self, SEL _cmd) {
	NSArray *present = originalProfiles(self, _cmd);
	NSArray<NSString *> *deleted = ArcModTakeDeleted(present, !gProfilesListed);
	if (present.count) gProfilesListed = YES;
	if (deleted.count) dispatch_async(dispatch_get_main_queue(), ^{ for (NSString *profile in deleted) ArcModDeleteLogins(profile); });
	return present;
}

static void ArcModAwaitDeletion(id application, NSString *profile, int triesLeft) {
	((NSArray *(*)(id, SEL))objc_msgSend)(application, NSSelectorFromString(@"availableBrowserContextAttributes"));
	if (triesLeft > 1 && ArcModIsDeleting(profile))
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{ ArcModAwaitDeletion(application, profile, triesLeft - 1); });
}

// YES only means that the engine started. It closes the profile's tabs first, and keeps the profile if someone chooses to
// stay on a page with unsaved changes. So its logins go once the profile is gone.
static BOOL ArcModDeleteProfile(id self, SEL _cmd, NSString *profile, NSError **error) {
	BOOL started = originalDeleteProfile(self, _cmd, profile, error);
	if (!started || ![profile isKindOfClass:NSString.class]) return started;
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	gProfilesListed = YES; // or the first list would call this one off
	// Still listed when an earlier try in this session was called off.
	if (!ArcModIsDeleting(profile)) [defaults setObject:[([defaults stringArrayForKey:kDeletingKey] ?: @[]) arrayByAddingObject:profile] forKey:kDeletingKey];
	dispatch_async(dispatch_get_main_queue(), ^{ ArcModAwaitDeletion(self, profile, 120); });
	return started;
}

// What "Cached images and files" and "Cookies and other site data" are in WebKit. Files a site keeps by itself (WebKit's
// "fetch cache") are site data, as in Chromium.
static NSSet<NSString *> *ArcModClearedTypes(BOOL siteData, BOOL cache) {
	NSSet *cached = [NSSet setWithArray:@[WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache, WKWebsiteDataTypeOfflineWebApplicationCache]];
	NSMutableSet *types = [NSMutableSet new];
	if (siteData) {
		[types unionSet:WKWebsiteDataStore.allWebsiteDataTypes];
		[types minusSet:cached];
	}
	if (cache) [types unionSet:cached];
	return types;
}

// What a store holds, as pairs of a site and something of it. A cookie counts as another one if it was set again.
static void ArcModContents(WKWebsiteDataStore *store, NSSet<NSString *> *types, void (^then)(NSSet<NSArray *> *)) {
	[store fetchDataRecordsOfTypes:types completionHandler:^(NSArray<WKWebsiteDataRecord *> *records) {
		NSMutableSet<NSArray *> *all = [NSMutableSet new];
		for (WKWebsiteDataRecord *record in records) for (NSString *type in record.dataTypes) [all addObject:@[record.displayName, type]];
		[store.httpCookieStore getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
			for (NSHTTPCookie *cookie in cookies) [all addObject:@[cookie.domain, cookie.path, cookie.name, cookie.properties[@"Created"] ?: @0]];
			then(all);
		}];
	}];
}

static NSSet<NSString *> *ArcModSitesThatLost(NSSet<NSArray *> *before, NSSet<NSArray *> *after) {
	NSMutableSet *lost = [NSMutableSet new];
	for (NSArray *thing in before) if (![after containsObject:thing]) [lost addObject:thing.firstObject];
	return lost;
}

// Deletes site data and calls back when it's done. Only pages whose site loses something are stopped, which shows only
// once it's deleted. So it's deleted, those pages end, and it's deleted again, with whatever they wrote in between.
static void ArcModClearSiteData(WKWebsiteDataStore *store, NSSet<NSString *> *types, NSDate *since, BOOL allTime, void (^done)(void)) {
	ArcModContents(store, types, ^(NSSet *before) {
		[store removeDataOfTypes:types modifiedSince:since completionHandler:^{
			ArcModContents(store, types, ^(NSSet *after) {
				NSSet<NSString *> *lost = ArcModSitesThatLost(before, allTime ? NSSet.set : after);
				NSMutableArray<void (^)(void)> *again = [NSMutableArray new];
				for (ArcModStreamView *overlay in ArcModStreamViews().allObjects)
					if (overlay.web.configuration.websiteDataStore == store && [overlay isOnAnyOf:lost]) [again addObject:[overlay stop]];
				if (!again.count) {
					done();
					return;
				}
				// A page can still write while it closes.
				dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 2), dispatch_get_main_queue(), ^{
					[store removeDataOfTypes:types modifiedSince:since completionHandler:^{
						done();
						for (void (^load)(void) in again) load();
					}];
				});
			});
		}];
	});
}

// "Delete browsing data" is a page of Chromium's, which clears only Chromium's data. Arc Engine says when it's done (since
// the release after v0.2.4), and the same goes from the profile's store in Safari's engine, also if nothing has opened it
// yet. One at a time, and each stays on the saved list until it's done, so quitting halfway doesn't keep a sign-in.
static void ArcModClearNext(void) {
	static BOOL busy;
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	id next = [defaults arrayForKey:kClearingKey].firstObject;
	if (busy || !next) return;
	busy = YES;
	void (^done)(void) = ^{
		NSArray *list = [defaults arrayForKey:kClearingKey];
		if (list.count) [defaults setObject:[list subarrayWithRange:NSMakeRange(1, list.count - 1)] forKey:kClearingKey];
		busy = NO;
		ArcModClearNext();
	};
	NSDictionary *clearing = [next isKindOfClass:NSDictionary.class] ? next : nil;
	NSString *profile = clearing[@"profile"];
	NSDate *since = clearing[@"since"], *asked = clearing[@"asked"];
	WKWebsiteDataStore *store;
	if (@available(macOS 14.0, *)) {
		NSUUID *identifier = profile ? [[NSUUID alloc] initWithUUIDString:ArcModSavedStore(profile) ?: @""] : nil;
		if (identifier) store = ArcModStores()[profile] ?: [WKWebsiteDataStore dataStoreForIdentifier:identifier];
	} else if (profile) {
		store = WKWebsiteDataStore.defaultDataStore;
	}
	BOOL siteData = [clearing[@"siteData"] isEqual:@YES], allTime = since.timeIntervalSince1970 <= 0;
	NSSet<NSString *> *types = ArcModClearedTypes(siteData, [clearing[@"cache"] isEqual:@YES]);
	void (^finish)(void) = ^{
		if (siteData && profile) ArcModSetNoCopyBefore(profile, allTime ? nil : asked);
		done();
	};
	if (!store || !since) finish();
	// Nothing on an open page changes, so a film keeps playing.
	else if (!siteData) [store removeDataOfTypes:types modifiedSince:since completionHandler:^{ (void)store; finish(); }];
	else ArcModClearSiteData(store, types, since, allTime, finish);
}

// Before macOS 14 all profiles share one store, so there it signs the others out too: the sign-in is the same one, and it
// would be worse if it stayed where someone just deleted it. The engine forgets about it once this returns, so it's saved
// here.
static void ArcModBrowsingDataCleared(NSDictionary *cleared) {
	NSString *profile = cleared[@"profile"];
	NSDate *since = cleared[@"since"];
	BOOL siteData = [cleared[@"siteData"] isEqual:@YES], cache = [cleared[@"cache"] isEqual:@YES];
	if (![profile isKindOfClass:NSString.class] || ![since isKindOfClass:NSDate.class] || !(siteData || cache)) return;
	if (@available(macOS 14.0, *)) {} else profile = @"Default"; // whose cookies the shared store gets
	if (siteData) gClearings++;
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	NSDictionary *clearing = @{@"profile": profile, @"since": since, @"siteData": @(siteData), @"cache": @(cache), @"asked": NSDate.date};
	[defaults setObject:[([defaults arrayForKey:kClearingKey] ?: @[]) arrayByAddingObject:clearing] forKey:kClearingKey];
	ArcModClearNext();
}

static void ArcModKeepTending(void);

static NSHashTable *ArcModPendingPages(void) {
	static NSHashTable *pages;
	if (!pages) pages = [NSHashTable weakObjectsHashTable];
	return pages;
}

// Only for a tab that is in a window. A tab restored in the background waits until it's shown, so a launch doesn't start
// Netflix in every restored tab.
static void ArcModShowStreaming(id contents, NSURL *url) {
	NSView *host = ArcModSend(contents, @"nativeView");
	if (![host isKindOfClass:NSView.class]) return;
	ArcModStreamView *overlay = ArcModOverlay(contents);
	if (!overlay && !host.window) {
		objc_setAssociatedObject(contents, kPendingKey, url, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
		[ArcModPendingPages() addObject:contents];
		ArcModKeepTending();
		return;
	}
	objc_setAssociatedObject(contents, kPendingKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	if (!overlay) {
		overlay = [[ArcModStreamView alloc] initWithContents:contents frame:host.bounds];
		overlay.wantsMuted = originalMuted(contents, @selector(muted));
		objc_setAssociatedObject(contents, kOverlayKey, overlay, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
		[ArcModStreamViews() addObject:overlay];
		id navigation = ArcModSend(contents, @"navigationController");
		if (navigation) [ArcModNavigationOwners() setObject:contents forKey:navigation];
		ArcModKeepTending();
	}
	// Arc moved the tab to another address (typed, a bookmark, a pinned tab's home): follow it. Another site's cookies
	// come first.
	NSURL *before = overlay.chromiumURL;
	if (![before isEqual:url]) {
		overlay.chromiumURL = url;
		if (![before.host isEqual:url.host]) {
			overlay.ready = NO;
			NSInteger turn = ++overlay.bringing;
			__weak ArcModStreamView *weakOverlay = overlay;
			ArcModBringCookies(contents, overlay.web.configuration.websiteDataStore, url, ^{
				ArcModStreamView *view = weakOverlay;
				if (!view.web || view.bringing != turn) return;
				view.ready = YES;
				// A redirect in Chromium's copy, which Safari's engine has followed by itself.
				if (![view.web.URL isEqual:view.chromiumURL]) [view.web loadRequest:[NSURLRequest requestWithURL:view.chromiumURL]];
			});
		} else if (overlay.ready && ![overlay.web.URL isEqual:url]) {
			[overlay.web loadRequest:[NSURLRequest requestWithURL:url]];
		}
	}
	// Chromium's copy of the page is still there underneath; it mustn't be heard.
	originalSetMuted(contents, @selector(setMuted:), YES);
	if (overlay.superview != host || host.subviews.lastObject != overlay) {
		overlay.frame = host.bounds;
		[host addSubview:overlay positioned:NSWindowAbove relativeTo:nil];
	}
}

// The sites where someone chose "Not Now", in this session.
static NSMutableSet<NSString *> *ArcModOfferedSites(void) {
	static NSMutableSet *sites;
	if (!sites) sites = [NSMutableSet new];
	return sites;
}

// A tab that was waiting to be shown. The setting, the list or its address may have changed since.
static void ArcModShowPending(id contents) {
	if (!objc_getAssociatedObject(contents, kPendingKey)) return;
	NSURL *now = ArcModSend(contents, @"url");
	if (ArcModSafariStreamingOn() && [now isKindOfClass:NSURL.class] && ArcModPlaysInSafari(contents, now)) ArcModShowStreaming(contents, now);
	else objc_setAssociatedObject(contents, kPendingKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

static void ArcModMoveToSafari(id contents, NSString *site) {
	id context = ArcModContextOf(contents);
	if (ArcModIsIncognito(context)) [ArcModIncognitoSessionOf(contents, context).sites addObject:site];
	else ArcModSetSafariStreamingSites([[ArcModSafariStreamingSites() arrayByAddingObject:site] componentsJoinedByString:@"\n"]);
	NSURL *now = ArcModSend(contents, @"url");
	if ([now isKindOfClass:NSURL.class] && ArcModPlaysInSafari(contents, now)) ArcModShowStreaming(contents, now);
}

static NSString *ArcModServiceOf(NSURL *url);

// The site plays in the tab with FairPlay, and that failed: show it in the Safari view, in this tab, until it leaves the site.
static void ArcModFairPlayGaveOut(id contents, NSURL *url) {
	objc_setAssociatedObject(contents, kFairPlayFailedKey, ArcModServiceOf(url) ?: url.host, OBJC_ASSOCIATION_COPY_NONATOMIC);
	if (ArcModPlaysInSafari(contents, url)) ArcModShowStreaming(contents, url);
}

static void ArcModOfferSafari(id contents, NSURL *url) {
	NSString *site = ArcModStreamingSiteFrom(url.host);
	NSView *page = ArcModSend(contents, @"nativeView");
	if (!site || [ArcModOfferedSites() containsObject:site]) return;
	static NSMutableSet<NSString *> *asking;
	if (!asking) asking = [NSMutableSet new];
	if ([asking containsObject:site] || ![page isKindOfClass:NSView.class] || !page.window || page.window.attachedSheet) {
		// A tab in the background, or another one of the site while the question is open: once it's shown (ArcModFocusPage).
		objc_setAssociatedObject(contents, kUnofferedKey, url, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
		return;
	}
	[asking addObject:site];
	NSAlert *alert = [NSAlert new];
	alert.messageText = [NSString stringWithFormat:@"%@ can't play its protected media here", site];
	BOOL fairPlay = ArcModEnginePlays(url);
	alert.informativeText = fairPlay ? @"This tab didn't get what it needs to play. That can also be the connection, or the site itself. Safari's engine may still play it, inside this tab. You may have to sign in to the site again, and your extensions wouldn't run on it."
		: @"Sites like this one only give the keys to browsers Google has signed. Safari's engine can play it, inside this tab. "
		@"You may have to sign in to the site again, and your extensions wouldn't run on it.\n\nYou can change the list in Settings → ArcMod.";
	[alert addButtonWithTitle:@"Use Safari's Engine"];
	[alert addButtonWithTitle:@"Not Now"];
	__weak id weakContents = contents;
	[alert beginSheetModalForWindow:page.window completionHandler:^(NSModalResponse response) {
		[asking removeObject:site];
		// Only this is an answer for the site's other tabs too. With FairPlay, the move is only for this one.
		if (response == NSAlertSecondButtonReturn) [ArcModOfferedSites() addObject:site];
		id tab = weakContents;
		if (response != NSAlertFirstButtonReturn || !tab) return;
		NSURL *now = ArcModSend(tab, @"url");
		if (!fairPlay) {
			ArcModMoveToSafari(tab, site);
		} else if ([now isKindOfClass:NSURL.class] && ArcModEnginePlays(now)) {
			if (!ArcModIsStreamingURL(now)) ArcModMoveToSafari(tab, ArcModServiceOf(now) ?: site); // it was off the list
			ArcModFairPlayGaveOut(tab, now);
		}
	}];
}

static NSString *ArcModServiceOf(NSURL *url) {
	NSArray<NSString *> *services = ArcModStreamingServices();
	if (ArcModIsTestBuild() && [NSUserDefaults.standardUserDefaults boolForKey:@"ArcModStreamingTestService"]) services = [services arrayByAddingObject:@"127.0.0.1"];
	for (NSString *service in services)
		if (ArcModHostIs(url.host, @[service])) return service;
	return nil;
}

// The engine says that media on a page got its license, or didn't. A missing license can also mean a slow connection, an
// expired subscription or a video that isn't available here. So a service moves by itself only if nothing on it has ever
// played in Chromium, and other sites, or a player that may just have been skipping, are left to the person.
static void ArcModProtectedMediaReported(id contents, BOOL played, NSDictionary *details) {
	NSURL *url = ArcModSend(contents, @"url");
	NSString *keySystem = details[@"keySystem"];
	if (!ArcModSafariStreamingOn() || ArcModOverlay(contents) || ![url isKindOfClass:NSURL.class] || ArcModPlaysInSafari(contents, url)) return;
	if ([keySystem hasPrefix:@"com.apple.fps"]) {
		if (played || !ArcModEnginePlays(url)) return;
		// Sessions closed without an answer: a refusal the player kept to itself, or someone skipping. Ask, and also for a site
		// that someone took off the list.
		if ([details[@"gaveUp"] boolValue] || !ArcModIsStreamingURL(url)) ArcModOfferSafari(contents, url);
		else ArcModFairPlayGaveOut(contents, url);
		return;
	}
	// Live tests use Clear Key, which needs no license server.
	if (![keySystem hasPrefix:@"com.widevine"] && !(ArcModIsTestBuild() && [keySystem isEqualToString:@"org.w3.clearkey"])) return;
	NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
	NSArray<NSString *> *plays = [defaults stringArrayForKey:kPlayedServicesKey] ?: @[];
	NSString *service = ArcModServiceOf(url);
	if (played) {
		if (service && ![plays containsObject:service] && !ArcModIsIncognito(ArcModContextOf(contents)))
			[defaults setObject:[plays arrayByAddingObject:service] forKey:kPlayedServicesKey];
	} else if (service && ![plays containsObject:service] && ![ArcModKeptSites() containsObject:service] && ![details[@"gaveUp"] boolValue]) {
		ArcModMoveToSafari(contents, service);
	} else {
		ArcModOfferSafari(contents, url);
	}
}

// Overlays whose tab has gone (closed, or unloaded by Arc) stop, and tabs restored in the background get theirs once shown.
static void ArcModTendOverlays(void) {
	for (ArcModStreamView *overlay in ArcModStreamViews().allObjects) {
		id contents = overlay.contents;
		if (!contents) {
			[ArcModStreamViews() removeObject:overlay];
			[overlay teardown];
		} else if (![ArcModSend(contents, @"nativeView") isKindOfClass:NSView.class]) {
			ArcModHideStreaming(contents);
		}
	}
	for (id contents in ArcModPendingPages().allObjects) {
		ArcModShowPending(contents);
		if (!objc_getAssociatedObject(contents, kPendingKey)) [ArcModPendingPages() removeObject:contents];
	}
}

// Once a second while there's something to look after, and not at all otherwise.
static void ArcModKeepTending(void) {
	static BOOL tending;
	if (tending) return;
	tending = YES;
	NSTimer *timer = [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer *ticking) {
		ArcModTendOverlays();
		if (ArcModStreamViews().allObjects.count || ArcModPendingPages().allObjects.count) return;
		[ticking invalidate];
		tending = NO;
	}];
	timer.tolerance = 0.3;
}

static void ArcModUpdateStreaming(id contents, NSURL *url) {
	if (!url || [url.absoluteString isEqualToString:@"about:blank"]) return;
	if (!ArcModFairPlayFailed(contents, url)) objc_setAssociatedObject(contents, kFairPlayFailedKey, nil, OBJC_ASSOCIATION_COPY_NONATOMIC);
	if (ArcModSafariStreamingOn() && ArcModPlaysInSafari(contents, url)) ArcModShowStreaming(contents, url);
	else ArcModHideStreaming(contents);
}

void ArcModSetSafariStreamingOn(BOOL on) {
	[NSUserDefaults.standardUserDefaults setBool:!on forKey:ArcModChromiumStreamingKey];
	if (!on)
		for (ArcModStreamView *overlay in ArcModStreamViews().allObjects)
			if (overlay.contents) ArcModHideStreaming(overlay.contents);
	// Tabs that were waiting to be shown drop out in ArcModShowPending.
}

// The engine sets a tab's address while the tab is still being made (session restore), so the work waits for the next turn.
static void ArcModSetUrl(id self, SEL _cmd, NSURL *url) {
	originalSetUrl(self, _cmd, url);
	__weak id weakSelf = self;
	dispatch_async(dispatch_get_main_queue(), ^{
		id contents = weakSelf;
		if (contents) ArcModUpdateStreaming(contents, url);
	});
}

// Arc gives the page keyboard focus when its tab is selected. With Safari's engine on top, that page is the WKWebView.
static void ArcModFocusPage(id self, SEL _cmd) {
	ArcModShowPending(self);
	NSURL *unoffered = objc_getAssociatedObject(self, kUnofferedKey), *now = ArcModSend(self, @"url");
	if (unoffered) {
		objc_setAssociatedObject(self, kUnofferedKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
		if ([now isKindOfClass:NSURL.class] && [unoffered.host isEqual:now.host] && ArcModSafariStreamingOn() && !ArcModPlaysInSafari(self, now)) ArcModOfferSafari(self, now);
	}
	ArcModStreamView *overlay = ArcModOverlay(self);
	if (overlay.window) {
		[overlay.window makeFirstResponder:overlay.web];
		return;
	}
	originalFocusPage(self, _cmd);
}

// When Arc gives the page's view back to the tab (after a move between windows or panes), the WKWebView stays on top.
static void ArcModHostPageView(NSView *self, SEL _cmd, NSView *page) {
	originalHostPageView(self, _cmd, page);
	for (NSView *view in self.subviews.copy)
		if ([view isKindOfClass:ArcModStreamView.class] && self.subviews.lastObject != view)
			[self addSubview:view positioned:NSWindowAbove relativeTo:nil];
}

// Arc's mute applies to what you hear, which is the WKWebView. Chromium's copy stays muted.
static void ArcModSetMuted(id self, SEL _cmd, BOOL muted) {
	ArcModStreamView *overlay = ArcModOverlay(self);
	if (!overlay) {
		originalSetMuted(self, _cmd, muted);
		return;
	}
	overlay.wantsMuted = muted;
	if (@available(macOS 12.0, *)) [overlay.web setAllMediaPlaybackSuspended:muted completionHandler:nil];
}

static BOOL ArcModMuted(id self, SEL _cmd) {
	ArcModStreamView *overlay = ArcModOverlay(self);
	return overlay ? overlay.wantsMuted : originalMuted(self, _cmd);
}

static void ArcModClose(id self, SEL _cmd) {
	ArcModHideStreaming(self);
	originalClose(self, _cmd);
}

// Reload, back and forward act on what you see. Back past the WKWebView's first page goes back in Chromium.
static id ArcModGoBack(id self, SEL _cmd) {
	ArcModStreamView *overlay = ArcModOverlay([ArcModNavigationOwners() objectForKey:self]);
	if (overlay.web.canGoBack) {
		[overlay.web goBack];
		return nil;
	}
	return originalGoBack(self, _cmd);
}

static id ArcModGoForward(id self, SEL _cmd) {
	ArcModStreamView *overlay = ArcModOverlay([ArcModNavigationOwners() objectForKey:self]);
	if (overlay.web.canGoForward) {
		[overlay.web goForward];
		return nil;
	}
	return originalGoForward(self, _cmd);
}

static id ArcModReload(id self, SEL _cmd) {
	ArcModStreamView *overlay = ArcModOverlay([ArcModNavigationOwners() objectForKey:self]);
	if (overlay) {
		[overlay.web reload];
		return nil;
	}
	return originalReload(self, _cmd);
}

static IMP ArcModReplace(Class cls, NSString *selector, IMP replacement) {
	return method_setImplementation(class_getInstanceMethod(cls, NSSelectorFromString(selector)), replacement);
}

void ArcModInstallSafariStreaming(void) {
	if (!ArcModSafariStreamingAvailable()) return;
	Class contents = NSClassFromString(@"ArcWebContents"), host = NSClassFromString(@"WebContentsHostView");
	Class navigation = NSClassFromString(@"ArcWebContentsNavigationController");
	originalSetUrl = (void (*)(id, SEL, NSURL *))ArcModReplace(contents, @"setUrl:", (IMP)ArcModSetUrl);
	originalFocusPage = (void (*)(id, SEL))ArcModReplace(contents, @"focusPage", (IMP)ArcModFocusPage);
	originalSetMuted = (void (*)(id, SEL, BOOL))ArcModReplace(contents, @"setMuted:", (IMP)ArcModSetMuted);
	originalMuted = (BOOL (*)(id, SEL))ArcModReplace(contents, @"muted", (IMP)ArcModMuted);
	originalClose = (void (*)(id, SEL))ArcModReplace(contents, @"close", (IMP)ArcModClose);
	originalHostPageView = (void (*)(id, SEL, NSView *))ArcModReplace(host, @"hostPageView:", (IMP)ArcModHostPageView);
	originalGoBack = (id (*)(id, SEL))ArcModReplace(navigation, @"goBack", (IMP)ArcModGoBack);
	originalGoForward = (id (*)(id, SEL))ArcModReplace(navigation, @"goForward", (IMP)ArcModGoForward);
	originalReload = (id (*)(id, SEL))ArcModReplace(navigation, @"reload", (IMP)ArcModReload);
	SEL deleteProfile = NSSelectorFromString(@"deleteBrowserContext:error:");
	Class application = NSClassFromString(@"ArcBrowserApplication");
	Method method = application ? class_getInstanceMethod(application, deleteProfile) : NULL;
	Method profiles = application ? class_getInstanceMethod(application, NSSelectorFromString(@"availableBrowserContextAttributes")) : NULL;
	if (method && strcmp(method_getTypeEncoding(method), "B32@0:8@16^@24") == 0 && profiles && strcmp(method_getTypeEncoding(profiles), "@16@0:8") == 0) {
		originalProfiles = (NSArray *(*)(id, SEL))method_setImplementation(profiles, (IMP)ArcModProfiles);
		originalDeleteProfile = (BOOL (*)(id, SEL, NSString *, NSError **))method_setImplementation(method, (IMP)ArcModDeleteProfile);
	}
	// What an earlier session couldn't remove. WebKit doesn't start for this unless there is something.
	if ([NSUserDefaults.standardUserDefaults stringArrayForKey:kRemovedStoresKey].count)
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ ArcModRemoveStores(1); });
	[NSNotificationCenter.defaultCenter addObserverForName:@"ArcModBrowsingDataCleared" object:nil queue:nil usingBlock:^(NSNotification *note) { ArcModBrowsingDataCleared(note.userInfo); }];
	// What an earlier session didn't finish, before a restored tab signs in with it.
	if ([NSUserDefaults.standardUserDefaults arrayForKey:kClearingKey].count) dispatch_async(dispatch_get_main_queue(), ^{ ArcModClearNext(); });
	for (NSString *name in @[@"ArcModProtectedMediaFailed", @"ArcModProtectedMediaPlayed"]) {
		BOOL played = [name hasSuffix:@"Played"];
		[NSNotificationCenter.defaultCenter addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *note) {
			__weak id weakContents = note.object;
			NSDictionary *details = note.userInfo;
			// The engine is still handling the page's message.
			dispatch_async(dispatch_get_main_queue(), ^{
				id contents = weakContents;
				if (contents) ArcModProtectedMediaReported(contents, played, details);
			});
		}];
	}
}
