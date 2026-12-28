#import "SafariStreaming.h"
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <mach-o/dyld.h>
#import <mach-o/loader.h>
#import <objc/message.h>
#import <objc/runtime.h>

// Protected video and music can play in three ways, tried in this order (StreamingLayers.m):
//   1. The normal tab, with Google's Widevine, as in Chrome.
//   2. The normal tab with Apple's FairPlay, where the site sees Safari. Only for the services in the engine's own fixed
//      list, and only if it's on (Settings → ArcMod, on by default).
//   3. Safari's engine: a WKWebView over the tab's page.
// Netflix and Spotify license Widevine only to browsers that Google has signed, and Arc Engine isn't (Arc's own engine
// is), so they start with 2, or with 3 if that's off.
//
// In 3 the tab stays Arc's: its place in the sidebar, its title and its address. Chromium's copy of the page stays loaded
// underneath, muted. Arc's reload, back, forward and mute act on the WKWebView. It keeps its own logins, in a data store
// for each profile, which starts with the site's cookies from Chromium. A link to another site goes back to Chromium in
// the same tab, which takes the WKWebView away.
//
// The engine reports when protected media didn't get its license. How failures are told apart, the services below and
// bringing the cookies along come from Cra (MIT, see THIRD_PARTY_NOTICES.md).

NSString *const ArcModChromiumStreamingKey = @"ArcModChromiumStreaming";
static NSString *const kStoreKey = @"ArcModSafariStreamingStore"; // the first profile's, from when there was one for all
static NSString *const kStoresKey = @"ArcModSafariStreamingStores";
static NSString *const kRemovedStoresKey = @"ArcModSafariStreamingRemovedStores"; // of deleted profiles, still on disk
static NSString *const kDeletingKey = @"ArcModSafariStreamingDeletingProfiles"; // asked to be deleted, maybe still there
static NSString *const kClearingKey = @"ArcModSafariStreamingClearing"; // browsing data to delete, until that's done
static NSString *const kNoCopyKey = @"ArcModSafariStreamingNoCopyBefore"; // by profile: cookies from before then stay in Chromium
static const void *kOverlayKey = &kOverlayKey;
static const void *kPendingKey = &kPendingKey;
static const void *kIncognitoKey = &kIncognitoKey;
static const void *kUnofferedKey = &kUnofferedKey;
static const void *kVisitKey = &kVisitKey;
static const void *kPlayedKey = &kPlayedKey;
NSString *const ArcModFairPlayKey = @"ArcModFairPlay";
NSNotificationName const ArcModStreamingAnswerSavedNotification = @"ArcModStreamingAnswerSaved";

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

// "https://www.Disneyplus.com/home", "*.disneyplus.com" and "disneyplus.com" are the same site. Nil if it isn't one.
NSString *ArcModStreamingSiteFrom(NSString *text) {
	NSString *trimmed = [text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].lowercaseString;
	while ([trimmed hasPrefix:@"*."] || [trimmed hasPrefix:@"."]) trimmed = [trimmed substringFromIndex:[trimmed hasPrefix:@"*."] ? 2 : 1];
	if (!trimmed.length) return nil;
	NSString *host = [NSURL URLWithString:[trimmed containsString:@"://"] ? trimmed : [@"https://" stringByAppendingString:trimmed]].host;
	if ([host hasPrefix:@"www."]) host = [host substringFromIndex:4];
	return host.length && [host containsString:@"."] && ![host hasPrefix:@"."] && ![host hasSuffix:@"."] ? host : nil;
}

// Which engine runs: what ArcMod learned holds for that one.
static NSString *ArcModEngineID(void) {
	for (uint32_t i = 0; i < _dyld_image_count(); i++) {
		const char *name = _dyld_get_image_name(i);
		const struct mach_header_64 *header = (const struct mach_header_64 *)_dyld_get_image_header(i);
		if (!name || !header || ![@(name).lastPathComponent isEqualToString:@"ArcCore"]) continue;
		const struct load_command *command = (const void *)(header + 1);
		for (uint32_t n = 0; n < header->ncmds; n++, command = (const void *)((const char *)command + command->cmdsize))
			if (command->cmd == LC_UUID) return [[NSUUID alloc] initWithUUIDBytes:((const struct uuid_command *)command)->uuid].UUIDString;
	}
	return @"";
}

ArcModStreamingLayers *ArcModLayers(void) {
	static ArcModStreamingLayers *layers;
	if (!layers) layers = [[ArcModStreamingLayers alloc] initWithDefaults:NSUserDefaults.standardUserDefaults engine:ArcModEngineID()];
	return layers;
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

static BOOL ArcModIsWebURL(NSURL *url) {
	return [url.scheme isEqualToString:@"https"] || ([url.scheme isEqualToString:@"http"] && [url.host isEqualToString:@"127.0.0.1"] && ArcModIsTestBuild());
}

// Live tests stand in for Netflix with their own page; the everyday ArcMod never reads this.
static BOOL ArcModIsTestSite(NSURL *url) {
	return [url.host isEqualToString:@"127.0.0.1"] && [url.query containsString:@"stream"] && ArcModIsTestBuild() &&
		[NSUserDefaults.standardUserDefaults boolForKey:@"ArcModStreamingTestSite"];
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

// What an incognito session has: its logins, and where services moved (an ArcModLayer). Nothing of it is saved, and the
// next session starts without it, even though the engine may give that one the same context.
@interface ArcModIncognitoSession : NSObject
@property(nonatomic, copy) NSString *profile;
@property(nonatomic, strong) WKWebsiteDataStore *store;
@property(nonatomic, strong) NSMutableDictionary<NSString *, NSNumber *> *layers;
@end
@implementation ArcModIncognitoSession
@end

static NSHashTable<ArcModIncognitoSession *> *ArcModIncognitoSessions(void) {
	static NSHashTable *sessions;
	if (!sessions) sessions = [NSHashTable weakObjectsHashTable];
	return sessions;
}

static ArcModIncognitoSession *ArcModIncognitoSessionOf(id contents, id context) {
	NSString *profile = ArcModSend(contents, @"arcmodProfileInstance") ?: @"";
	ArcModIncognitoSession *session = objc_getAssociatedObject(context, kIncognitoKey);
	if ([session.profile isEqualToString:profile]) return session;
	session = [ArcModIncognitoSession new];
	session.profile = profile;
	session.store = WKWebsiteDataStore.nonPersistentDataStore;
	session.layers = [NSMutableDictionary new];
	objc_setAssociatedObject(context, kIncognitoKey, session, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	[ArcModIncognitoSessions() addObject:session];
	return session;
}

// The engine's fixed list of services that may see Safari in the tab. Empty while FairPlay is off, and until the engine has
// started. The app can turn one of them off, and never add one.
NSArray<NSString *> *ArcModFairPlayServices(void) {
	Class engine = NSClassFromString(@"ArcWebContents");
	SEL services = NSSelectorFromString(@"arcmodFairPlayServices"), plays = NSSelectorFromString(@"arcmodPlaysFairPlay:");
	if ([engine respondsToSelector:services]) return ArcModSend(engine, @"arcmodFairPlayServices");
	// Older engines only answer for an address.
	NSMutableArray *found = [NSMutableArray new];
	for (NSString *service in [engine respondsToSelector:plays] ? ArcModLayers().services : @[])
		if (((BOOL (*)(id, SEL, NSURL *))objc_msgSend)(engine, plays, [NSURL URLWithString:[NSString stringWithFormat:@"https://%@/", service]])) [found addObject:service];
	return found;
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
	[defaults setBool:![defaults boolForKey:ArcModChromiumStreamingKey] && !ArcModOldListMissesOne(defaults) forKey:ArcModFairPlayKey];
}

static NSString *ArcModServiceOf(NSURL *url);

// The service or site that a page belongs to, as records name it: help.netflix.com is netflix.com. A saved record comes
// first, so a site that someone added counts for all of its pages, also one that is part of a known service.
static NSString *ArcModRecordNameOf(NSURL *url) {
	if (ArcModIsTestSite(url)) return @"netflix.com";
	return [ArcModLayers() recordFor:url.host] ?: ArcModServiceOf(url) ?: ArcModStreamingSiteFrom(url.host);
}

// One tab on one service, until it goes to another site.
@interface ArcModVisit : NSObject
@property(nonatomic, copy) NSString *service;
@property(nonatomic) ArcModLayer layer; // where it moved, or ArcModLayerNone for where the service starts
@property(nonatomic, strong) NSMutableSet<NSNumber *> *tried;
@property(nonatomic) BOOL told; // that nothing worked
@property(nonatomic) BOOL untold; // nothing worked, and the tab has to be shown to say so (ArcModFocusPage)
@end
@implementation ArcModVisit
@end

static NSHashTable *ArcModVisitingPages(void) {
	static NSHashTable *pages;
	if (!pages) pages = [NSHashTable weakObjectsHashTable];
	return pages;
}

// Where tabs and incognito sessions moved by themselves, for a service or (nil) all of them: a choice replaces it.
static void ArcModForgetMoves(NSString *service) {
	BOOL (^same)(NSString *) = ^BOOL(NSString *name) { return !service || ArcModHostIs(name, @[service]) || ArcModHostIs(service, @[name]); };
	for (id contents in ArcModVisitingPages().allObjects) {
		ArcModVisit *visit = objc_getAssociatedObject(contents, kVisitKey);
		if (visit && same(visit.service)) objc_setAssociatedObject(contents, kVisitKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	}
	for (ArcModIncognitoSession *session in ArcModIncognitoSessions().allObjects)
		for (NSString *name in session.layers.allKeys)
			if (same(name)) [session.layers removeObjectForKey:name];
}

// Where an incognito session moved a service. A site that moved counts for all of its pages, and the closest one first, as
// with the saved records.
static NSNumber *ArcModMovedIn(ArcModIncognitoSession *session, NSString *service) {
	NSString *longest = nil;
	for (NSString *name in session.layers)
		if (ArcModHostIs(service, @[name]) && name.length > longest.length) longest = name;
	return longest ? session.layers[longest] : nil;
}

static ArcModVisit *ArcModVisitOf(id contents, NSURL *url) {
	ArcModVisit *visit = objc_getAssociatedObject(contents, kVisitKey);
	return visit && [visit.service isEqualToString:ArcModRecordNameOf(url)] ? visit : nil;
}

// Protected media got a working key in this tab, on the site it shows.
static BOOL ArcModHasPlayed(id contents, NSURL *url) {
	NSString *site = objc_getAssociatedObject(contents, kPlayedKey);
	return site && [site isEqualToString:ArcModRecordNameOf(url)];
}

static ArcModServiceState *ArcModStateOf(NSURL *url) {
	NSString *service = ArcModRecordNameOf(url);
	return service ? [ArcModLayers() stateOf:service fairPlay:[ArcModFairPlayServices() containsObject:service] safari:ArcModSafariStreamingOn()] : nil;
}

// Which way the tab plays this address now.
static ArcModLayer ArcModLayerOf(id contents, NSURL *url) {
	if (!ArcModIsWebURL(url)) return ArcModLayerTab;
	ArcModVisit *visit = ArcModVisitOf(contents, url);
	if (visit.layer != ArcModLayerNone) return visit.layer;
	id context = ArcModContextOf(contents);
	NSString *name = ArcModRecordNameOf(url);
	NSNumber *moved = name && ArcModIsIncognito(context) ? ArcModMovedIn(ArcModIncognitoSessionOf(contents, context), name) : nil;
	return moved ? moved.integerValue : ArcModStateOf(url).layer ?: ArcModLayerTab;
}

static BOOL ArcModPlaysInSafari(id contents, NSURL *url) {
	return ArcModSafariStreamingOn() && ArcModLayerOf(contents, url) == ArcModLayerSafari;
}

// The engine shows a service Safari only while FairPlay is its way: tells it which ones play another way. This also runs
// before the engine has started and knows its own list, so it doesn't ask for that.
static void ArcModApplyStreamingLayers(void) {
	Class engine = NSClassFromString(@"ArcWebContents");
	SEL off = NSSelectorFromString(@"arcmodSetFairPlayOff:");
	if (![engine respondsToSelector:off]) return;
	NSMutableArray *others = [NSMutableArray new];
	for (NSString *service in ArcModLayers().services)
		if ([ArcModLayers() stateOf:service fairPlay:YES safari:ArcModSafariStreamingOn()].layer != ArcModLayerFairPlay) [others addObject:service];
	// The page that stands in for Netflix goes with it.
	if (ArcModIsTestBuild() && [NSUserDefaults.standardUserDefaults boolForKey:@"ArcModStreamingTestSite"] && [others containsObject:@"netflix.com"]) [others addObject:@"127.0.0.1"];
	((void (*)(id, SEL, NSArray *))objc_msgSend)(engine, off, others);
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

// Runs in the page, before its own scripts. Tells when its protected media can't get keys: a license that FairPlay refuses,
// or a session with none that it can use. What the site itself says (a wrong country, an ended subscription) comes before
// any license, and isn't reported. Neither is a screen that isn't allowed, or a key that has expired. It tells by an event
// with a name of its own (%@), which only kSafariListener hears.
static NSString *const kSafariReports = @"(() => {const send = window.dispatchEvent.bind(window), E = Event, say = (what) => send(new E('%@' + what));"
	"const keys = window.MediaKeySession && MediaKeySession.prototype; if (keys) { const update = keys.update; const known = new WeakSet;"
	"keys.update = function (...a) { if (!known.has(this)) { known.add(this); this.addEventListener('keystatuseschange', () => { const all = [...this.keyStatuses.values()];"
	"if (all.includes('usable')) say('usable'); else if (all.length && all.every((s) => s === 'internal-error')) say('refused') }) }"
	"const done = update.apply(this, a); done.catch((e) => { if (e && e.name !== 'InvalidStateError') say('refused') }); return done } }"
	"const old = window.WebKitMediaKeys && WebKitMediaKeys.prototype; if (old) { const create = old.createSession;"
	"old.createSession = function (...a) { const session = create.apply(this, a); if (session) { session.addEventListener('webkitkeyerror', () => say('refused'));"
	"session.addEventListener('webkitkeyadded', () => say('usable')) } return session } } })()";

// Runs apart from the page's scripts (a WKContentWorld), and only there is there a window.webkit. In the page itself it would
// say that this isn't Safari.
static NSString *const kSafariListener = @"for (const what of ['refused', 'usable']) window.addEventListener('%@' + what, () => webkit.messageHandlers.arcmodMedia.postMessage(what))";

// WebKit keeps its message handlers, so not the view itself.
@interface ArcModMediaReports : NSObject <WKScriptMessageHandler>
@property(nonatomic, weak) id contents;
@property(nonatomic) NSInteger turn;
@end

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
	ArcModMediaReports *reports = [ArcModMediaReports new];
	reports.contents = contents;
	NSString *event = NSUUID.UUID.UUIDString;
	WKContentWorld *apart = [WKContentWorld worldWithName:@"arcmod"];
	[configuration.userContentController addScriptMessageHandler:reports contentWorld:apart name:@"arcmodMedia"];
	[configuration.userContentController addUserScript:[[WKUserScript alloc] initWithSource:[kSafariListener stringByReplacingOccurrencesOfString:@"%@" withString:event]
		injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:NO inContentWorld:apart]];
	[configuration.userContentController addUserScript:[[WKUserScript alloc] initWithSource:[kSafariReports stringByReplacingOccurrencesOfString:@"%@" withString:event]
		injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:NO]];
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

// What a store holds, as pairs of a site and something of it. A cookie comes with when it was made, in whole seconds.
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

// `since`: cookies made after it were deleted, also if they're there again. A page can set one again within the same second,
// and then it looks like the old one.
static NSSet<NSString *> *ArcModSitesThatLost(NSSet<NSArray *> *before, NSSet<NSArray *> *after, NSDate *since) {
	NSMutableSet *lost = [NSMutableSet new];
	for (NSArray *thing in before) {
		BOOL deleted = thing.count == 4 && [thing[3] doubleValue] >= since.timeIntervalSinceReferenceDate;
		if (deleted || ![after containsObject:thing]) [lost addObject:thing.firstObject];
	}
	return lost;
}

// Deletes site data and calls back when it's done. Only pages whose site loses something are stopped, which shows only
// once it's deleted. So it's deleted, those pages end, and it's deleted again, with whatever they wrote in between.
static void ArcModClearSiteData(WKWebsiteDataStore *store, NSSet<NSString *> *types, NSDate *since, BOOL allTime, void (^done)(void)) {
	NSSet<NSString *> *siteData = ArcModClearedTypes(YES, NO); // a page doesn't have to end because its cached files are gone
	ArcModContents(store, siteData, ^(NSSet *before) {
		[store removeDataOfTypes:types modifiedSince:since completionHandler:^{
			ArcModContents(store, siteData, ^(NSSet *after) {
				NSSet<NSString *> *lost = ArcModSitesThatLost(before, allTime ? NSSet.set : after, since);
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
	if ([now isKindOfClass:NSURL.class] && ArcModPlaysInSafari(contents, now)) ArcModShowStreaming(contents, now);
	else objc_setAssociatedObject(contents, kPendingKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

static NSWindow *ArcModWindowForSheet(id contents) {
	NSView *page = ArcModSend(contents, @"nativeView");
	return [page isKindOfClass:NSView.class] && !page.window.attachedSheet ? page.window : nil;
}

NSString *ArcModServiceTitle(NSString *service) {
	return @{@"netflix.com": @"Netflix", @"spotify.com": @"Spotify"}[service] ?: service;
}

NSString *ArcModLayerTitle(ArcModLayer layer) {
	return layer == ArcModLayerTab ? @"Normal Tab" : layer == ArcModLayerFairPlay ? @"Normal Tab, as Safari" : layer == ArcModLayerSafari ? @"Safari's Engine" : @"Automatic";
}

static NSString *ArcModFailure(id contents, NSURL *url) {
	return [NSString stringWithFormat:ArcModHasPlayed(contents, url) ? @"Something on %@ didn't play" : @"%@ didn't start playing", ArcModServiceTitle(ArcModRecordNameOf(url))];
}

// Starts over, as if the tab had just come to the site.
static void ArcModTryAgain(id contents) {
	NSURL *url = ArcModSend(contents, @"url");
	if (![url isKindOfClass:NSURL.class]) return;
	NSString *service = ArcModRecordNameOf(url);
	id context = ArcModContextOf(contents);
	if (service && ArcModIsIncognito(context)) {
		NSMutableDictionary *layers = ArcModIncognitoSessionOf(contents, context).layers;
		for (NSString *name in layers.allKeys)
			if (ArcModHostIs(service, @[name])) [layers removeObjectForKey:name];
	} else if (service) {
		[ArcModLayers() forget:service];
	}
	ArcModApplyStreamingLayers();
	objc_setAssociatedObject(contents, kVisitKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	ArcModHideStreaming(contents);
	if (ArcModPlaysInSafari(contents, url)) ArcModShowStreaming(contents, url);
	else originalReload(ArcModSend(contents, @"navigationController"), @selector(reload));
}

// The last way failed too. Once for a visit.
static void ArcModNothingWorked(id contents, NSURL *url) {
	ArcModVisit *visit = ArcModVisitOf(contents, url);
	if (!visit || visit.told) return;
	NSWindow *window = ArcModWindowForSheet(contents);
	visit.untold = !window;
	if (!window) return;
	visit.told = YES;
	NSMutableArray<NSString *> *ways = [NSMutableArray new];
	if ([visit.tried containsObject:@(ArcModLayerTab)]) [ways addObject:@"the normal tab"];
	if ([visit.tried containsObject:@(ArcModLayerFairPlay)]) [ways addObject:@"the normal tab as Safari"];
	if ([visit.tried containsObject:@(ArcModLayerSafari)]) [ways addObject:@"Safari's engine"];
	NSString *list = ways.count < 2 ? ways.firstObject ?: @"this tab" : [NSString stringWithFormat:@"%@ and %@", [[ways subarrayWithRange:NSMakeRange(0, ways.count - 1)] componentsJoinedByString:@", "], ways.lastObject];
	NSAlert *alert = [NSAlert new];
	alert.messageText = ArcModFailure(contents, url);
	alert.informativeText = [NSString stringWithFormat:@"ArcMod tried %@. The site itself, your account or your connection may be the reason, so it may work later.", list];
	[alert addButtonWithTitle:@"Try Again"];
	[alert addButtonWithTitle:@"OK"];
	__weak id weakContents = contents;
	[alert beginSheetModalForWindow:window completionHandler:^(NSModalResponse response) {
		if (response == NSAlertFirstButtonReturn && weakContents) ArcModTryAgain(weakContents);
	}];
}

static ArcModLayer ArcModNextLayer(id contents, NSURL *url) {
	// Someone who picked the normal tab doesn't want the site to see Safari in it.
	BOOL fairPlay = [ArcModFairPlayServices() containsObject:ArcModRecordNameOf(url)] && ArcModStateOf(url).why != ArcModLayerPicked;
	return ArcModLayerAfter(ArcModLayerOf(contents, url), ArcModVisitOf(contents, url).tried ?: NSSet.set, fairPlay, ArcModSafariStreamingOn());
}

// This tab's visit to the service, in which `failed` didn't play.
static ArcModVisit *ArcModVisitAfter(ArcModLayer failed, id contents, NSURL *url) {
	ArcModVisit *visit = ArcModVisitOf(contents, url);
	if (!visit) {
		visit = [ArcModVisit new];
		visit.service = ArcModRecordNameOf(url);
		visit.tried = [NSMutableSet new];
		objc_setAssociatedObject(contents, kVisitKey, visit, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
		[ArcModVisitingPages() addObject:contents];
	}
	[visit.tried addObject:@(failed)];
	return visit;
}

// Moving away from the normal tab is remembered, for the next tab too. A failure of FairPlay counts for this visit only,
// because it can be one bad day.
static void ArcModMoveTo(ArcModLayer next, ArcModLayer failed, id contents, NSURL *url) {
	NSString *service = ArcModRecordNameOf(url);
	ArcModVisitAfter(failed, contents, url).layer = next;
	id context = ArcModContextOf(contents);
	if (failed == ArcModLayerTab) {
		if (ArcModIsIncognito(context)) ArcModIncognitoSessionOf(contents, context).layers[service] = @(next);
		else [ArcModLayers() learn:next why:ArcModLayerRefused for:service];
	}
	ArcModApplyStreamingLayers();
	if (next == ArcModLayerSafari) {
		ArcModShowStreaming(contents, url);
		return;
	}
	ArcModHideStreaming(contents);
	// The engine changes what the site sees at the next request.
	originalReload(ArcModSend(contents, @"navigationController"), @selector(reload));
}

// This way failed: go on to the next.
static void ArcModMoveOn(id contents, NSURL *url) {
	if (!ArcModRecordNameOf(url)) return;
	ArcModLayer now = ArcModLayerOf(contents, url), next = ArcModNextLayer(contents, url);
	if (next != ArcModLayerNone) {
		ArcModMoveTo(next, now, contents, url);
		return;
	}
	(void)ArcModVisitAfter(now, contents, url);
	ArcModNothingWorked(contents, url);
}

// Not sure that the site refused: ask.
static void ArcModOfferNext(id contents, NSURL *url) {
	static NSMapTable<NSString *, NSWindow *> *asking; // the questions on screen
	if (!asking) asking = [NSMapTable strongToWeakObjectsMapTable];
	NSString *site = ArcModRecordNameOf(url);
	ArcModLayer next = ArcModNextLayer(contents, url);
	if (!site || next == ArcModLayerNone || [ArcModOfferedSites() containsObject:site]) return;
	NSWindow *window = [asking objectForKey:site].sheetParent ? nil : ArcModWindowForSheet(contents);
	if (!window) {
		// A tab in the background, or another one of the site while the question is open: once it's shown (ArcModFocusPage).
		objc_setAssociatedObject(contents, kUnofferedKey, url, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
		return;
	}
	NSAlert *alert = [NSAlert new];
	alert.messageText = ArcModFailure(contents, url);
	NSString *why = ArcModLayerOf(contents, url) == ArcModLayerFairPlay ? @"The connection or the site itself may be the reason. "
		: @"The site may only play in browsers that Google has signed. ";
	alert.informativeText = [NSString stringWithFormat:@"%@%@\n\nYou can change this in Settings → ArcMod.", why, next == ArcModLayerFairPlay
		? @"It may play in this tab if it sees Safari. You may have to sign in to it again."
		: @"Safari's engine may play it, inside this tab. It has its own sign-in, so you may have to sign in to the site again, and your extensions don't run there."];
	[alert addButtonWithTitle:[@"Use " stringByAppendingString:ArcModLayerTitle(next)]];
	[alert addButtonWithTitle:@"Not Now"];
	[asking setObject:alert.window forKey:site];
	ArcModLayer failed = ArcModLayerOf(contents, url);
	BOOL incognito = ArcModIsIncognito(ArcModContextOf(contents));
	__weak id weakContents = contents;
	[alert beginSheetModalForWindow:window completionHandler:^(NSModalResponse response) {
		// Settings may have changed the name that the page is saved under while the question was open.
		NSString *service = ArcModRecordNameOf(url);
		if (response == NSAlertSecondButtonReturn) [ArcModOfferedSites() addObject:service];
		// A closed tab can still have its address, but not its page.
		id tab = weakContents;
		if (response != NSAlertFirstButtonReturn || !tab || ![ArcModSend(tab, @"nativeView") isKindOfClass:NSView.class]) return;
		NSURL *now = ArcModSend(tab, @"url");
		if (![now isKindOfClass:NSURL.class] || ![ArcModRecordNameOf(now) isEqualToString:service]) return;
		if (next == ArcModLayerSafari && !ArcModSafariStreamingOn()) {
			NSAlert *off = [NSAlert new];
			off.messageText = @"Safari's engine is switched off";
			off.informativeText = @"It was switched off in Settings → ArcMod while the question was open. To use it here, switch it on there and reload the page.";
			[off beginSheetModalForWindow:window completionHandler:nil];
			return;
		}
		// The answer is a choice, unless it's about one bad day. The tab goes where the button said, also if another tab or
		// Settings moved the service meanwhile: this is the later answer.
		BOOL choice = failed == ArcModLayerTab && !incognito;
		if (choice) [ArcModLayers() pick:next for:service];
		ArcModMoveTo(next, failed, tab, now);
		if (choice) [NSNotificationCenter.defaultCenter postNotificationName:ArcModStreamingAnswerSavedNotification object:nil];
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
// expired subscription or a video that isn't available here. So a service moves by itself only if the license was refused
// and nothing on it has ever played that way. Other sites, services someone picked a way for, and a player that may just
// have been skipping are left to the person.
static void ArcModProtectedMediaReported(id contents, BOOL played, NSDictionary *details) {
	NSURL *url = ArcModSend(contents, @"url");
	NSString *keySystem = details[@"keySystem"];
	if (!ArcModSafariStreamingOn() || ArcModOverlay(contents) || ![url isKindOfClass:NSURL.class]) return;
	// Live tests use Clear Key, which needs no license server.
	ArcModLayer from = [keySystem hasPrefix:@"com.apple.fps"] ? ArcModLayerFairPlay
		: [keySystem hasPrefix:@"com.widevine"] || (ArcModIsTestBuild() && [keySystem isEqualToString:@"org.w3.clearkey"]) ? ArcModLayerTab : ArcModLayerNone;
	if (from == ArcModLayerNone || ArcModLayerOf(contents, url) != from) return;
	BOOL service = ArcModServiceOf(url) != nil;
	ArcModServiceState *state = ArcModStateOf(url);
	if (played) {
		objc_setAssociatedObject(contents, kPlayedKey, ArcModRecordNameOf(url), OBJC_ASSOCIATION_COPY_NONATOMIC);
		ArcModVisitOf(contents, url).untold = NO;
		if (from == ArcModLayerTab && service && state.why == ArcModLayerBuiltIn && !ArcModIsIncognito(ArcModContextOf(contents)))
			[ArcModLayers() learn:ArcModLayerTab why:ArcModLayerPlayed for:ArcModRecordNameOf(url)];
		return;
	}
	BOOL known = from == ArcModLayerFairPlay || (service && state.why != ArcModLayerPlayed);
	if (known && state.why != ArcModLayerPicked && ![details[@"gaveUp"] boolValue]) ArcModMoveOn(contents, url);
	else ArcModOfferNext(contents, url);
}

@implementation ArcModMediaReports
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
	(void)controller;
	id tab = self.contents;
	NSURL *page = tab ? ArcModSend(tab, @"url") : nil;
	if (![page isKindOfClass:NSURL.class] || message.webView != ArcModOverlay(tab).web) return;
	// Only the service itself: an ad's or an embed's trouble isn't its own.
	NSString *service = ArcModRecordNameOf(page), *host = message.frameInfo.securityOrigin.host;
	if (!service || !(ArcModHostIs(host, @[service]) || (ArcModIsTestSite(page) && [host isEqualToString:page.host]))) return;
	// A key that works, for this track or the next, takes the failure back.
	NSInteger turn = ++self.turn;
	if (![message.body isEqual:@"refused"]) {
		objc_setAssociatedObject(tab, kPlayedKey, service, OBJC_ASSOCIATION_COPY_NONATOMIC);
		ArcModVisitOf(tab, page).untold = NO;
		return;
	}
	__weak ArcModMediaReports *weakSelf = self;
	dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 8 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
		ArcModMediaReports *reports = weakSelf;
		id contents = reports.contents;
		NSURL *url = contents ? ArcModSend(contents, @"url") : nil;
		if (reports.turn == turn && ArcModOverlay(contents) && [url isKindOfClass:NSURL.class] && [ArcModRecordNameOf(url) isEqualToString:service]) ArcModMoveOn(contents, url);
	});
}
@end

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
	if (!ArcModVisitOf(contents, url)) objc_setAssociatedObject(contents, kVisitKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	if (ArcModPlaysInSafari(contents, url)) ArcModShowStreaming(contents, url);
	else ArcModHideStreaming(contents);
}

void ArcModSetSafariStreamingOn(BOOL on) {
	[NSUserDefaults.standardUserDefaults setBool:!on forKey:ArcModChromiumStreamingKey];
	if (!on)
		for (ArcModStreamView *overlay in ArcModStreamViews().allObjects)
			if (overlay.contents) ArcModHideStreaming(overlay.contents);
	// Tabs that were waiting to be shown drop out in ArcModShowPending.
	ArcModApplyStreamingLayers();
}

// Safari's engine leaves the tabs it no longer has a place in. Other tabs follow at their next address, and play on until
// then: the engine leaves a page what it loaded as.
static void ArcModStreamingLayersChanged(void) {
	ArcModApplyStreamingLayers();
	for (ArcModStreamView *overlay in ArcModStreamViews().allObjects) {
		id contents = overlay.contents;
		NSURL *url = contents ? ArcModSend(contents, @"url") : nil;
		if (![url isKindOfClass:NSURL.class] || ArcModPlaysInSafari(contents, url)) continue;
		ArcModHideStreaming(contents);
		originalReload(ArcModSend(contents, @"navigationController"), @selector(reload));
	}
}

void ArcModPickLayer(ArcModLayer layer, NSString *service) {
	service = ArcModSavedName(service);
	[ArcModLayers() pick:layer for:service];
	ArcModForgetMoves(service);
	[ArcModOfferedSites() removeObject:service];
	ArcModStreamingLayersChanged();
}

void ArcModResetStreaming(void) {
	[ArcModLayers() reset];
	ArcModForgetMoves(nil);
	[ArcModOfferedSites() removeAllObjects];
	ArcModStreamingLayersChanged();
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
		if ([now isKindOfClass:NSURL.class] && [unoffered.host isEqual:now.host] && ArcModSafariStreamingOn() && !ArcModPlaysInSafari(self, now)) ArcModOfferNext(self, now);
	}
	if ([now isKindOfClass:NSURL.class] && ArcModVisitOf(self, now).untold) ArcModNothingWorked(self, now);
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
	ArcModApplyStreamingLayers();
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
