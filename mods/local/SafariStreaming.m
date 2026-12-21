#import "SafariStreaming.h"
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <objc/message.h>
#import <objc/runtime.h>

// Netflix and Spotify license their protected video and music only to browsers that Google's Widevine service has
// signed, and Arc Engine isn't (Arc's own engine is). Safari's engine plays them with Apple's FairPlay. So while a tab
// is on one of those sites, ArcMod lays a WKWebView over the tab's page. The tab stays Arc's: its place in the sidebar,
// its title and its address. Chromium's copy of the page stays loaded underneath, muted. Arc's reload, back, forward and
// mute act on the WKWebView. It keeps its own logins, in a data store of its own, and doesn't share cookies with
// Chromium. A link to another site goes back to Chromium in the same tab, which takes the WKWebView away.

NSString *const ArcModChromiumStreamingKey = @"ArcModChromiumStreaming";
NSString *const ArcModSafariStreamingSitesKey = @"ArcModSafariStreamingSites";
static NSString *const kStoreKey = @"ArcModSafariStreamingStore";
static const void *kOverlayKey = &kOverlayKey;
static const void *kPendingKey = &kPendingKey;
static const void *kStallsKey = &kStallsKey;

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

static BOOL ArcModHostIs(NSString *host, NSArray<NSString *> *sites) {
	host = host.lowercaseString;
	for (NSString *site in sites)
		if ([host isEqualToString:site] || [host hasSuffix:[@"." stringByAppendingString:site]]) return YES;
	return NO;
}

// The sites that refuse Arc Engine's Widevine. Sites that play in Chromium (Max, Prime Video) stay there. People can
// add more in Settings, or from the prompt when a site's protected media doesn't play.
NSArray<NSString *> *ArcModSafariStreamingSites(void) {
	NSArray *saved = [NSUserDefaults.standardUserDefaults arrayForKey:ArcModSafariStreamingSitesKey];
	NSMutableArray<NSString *> *sites = [NSMutableArray new];
	for (id site in saved ?: @[@"netflix.com", @"spotify.com"])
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
	[NSUserDefaults.standardUserDefaults setObject:clean.array forKey:ArcModSafariStreamingSitesKey];
	return rejected;
}

static BOOL ArcModIsStreamingURL(NSURL *url) {
	if (![url.scheme isEqualToString:@"https"] && ![url.scheme isEqualToString:@"http"]) return NO;
	// Live tests stand in for Netflix with their own page; the everyday ArcMod never reads this.
	if ([url.host isEqualToString:@"127.0.0.1"] && [url.query containsString:@"stream"] &&
		![NSBundle.mainBundle.bundleIdentifier isEqualToString:@"company.thebrowser.Browser.mod"] &&
		[NSUserDefaults.standardUserDefaults boolForKey:@"ArcModStreamingTestSite"]) return YES;
	return [url.scheme isEqualToString:@"https"] && ArcModHostIs(url.host, ArcModSafariStreamingSites());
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

static WKWebsiteDataStore *ArcModStreamingStore(void) {
	static WKWebsiteDataStore *store;
	if (store) return store;
	if (@available(macOS 14.0, *)) {
		NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
		NSString *saved = [defaults stringForKey:kStoreKey];
		NSUUID *identifier = saved ? [[NSUUID alloc] initWithUUIDString:saved] : nil;
		if (!identifier) {
			identifier = NSUUID.UUID;
			[defaults setObject:identifier.UUIDString forKey:kStoreKey];
		}
		store = [WKWebsiteDataStore dataStoreForIdentifier:identifier];
	} else {
		store = WKWebsiteDataStore.defaultDataStore;
	}
	return store;
}

static id ArcModSend(id target, NSString *selector) {
	return ((id (*)(id, SEL))objc_msgSend)(target, NSSelectorFromString(selector));
}

static void ArcModOpenInNewTab(NSURL *url) {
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

@interface ArcModStreamView : NSView <WKNavigationDelegate, WKUIDelegate>
@property(nonatomic, weak) id contents;
@property(nonatomic, strong) WKWebView *web;
@property(nonatomic, copy) NSURL *chromiumURL;
@property(nonatomic) BOOL wantsMuted;
@property(nonatomic, strong) NSMutableArray<NSWindow *> *popups;
@end

static NSHashTable<ArcModStreamView *> *ArcModStreamViews(void) {
	static NSHashTable *views;
	if (!views) views = [NSHashTable weakObjectsHashTable];
	return views;
}

static WKWebViewConfiguration *ArcModStreamingConfiguration(void) {
	WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
	configuration.websiteDataStore = ArcModStreamingStore();
	configuration.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
	if (@available(macOS 12.3, *)) configuration.preferences.elementFullscreenEnabled = YES;
	// WebKit names itself as the Safari it is, so the sites offer what works in Safari.
	NSString *safari = [[NSBundle bundleWithPath:@"/Applications/Safari.app"] objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"18.0";
	configuration.applicationNameForUserAgent = [NSString stringWithFormat:@"Version/%@ Safari/605.1.15", safari];
	return configuration;
}

@implementation ArcModStreamView
- (instancetype)initWithContents:(id)contents frame:(NSRect)frame {
	if ((self = [super initWithFrame:frame])) {
		_contents = contents;
		_popups = [NSMutableArray new];
		_web = [[WKWebView alloc] initWithFrame:self.bounds configuration:ArcModStreamingConfiguration()];
		_web.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
		_web.navigationDelegate = self;
		_web.UIDelegate = self;
		_web.allowsBackForwardNavigationGestures = YES;
		[self addSubview:_web];
		self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
	}
	return self;
}

- (void)openInChromium:(NSURL *)url {
	id contents = self.contents;
	id navigation = contents ? ArcModSend(contents, @"navigationController") : nil;
	SEL load = NSSelectorFromString(@"load:initiatorOrigin:");
	if ([navigation respondsToSelector:load]) ((id (*)(id, SEL, id, id))objc_msgSend)(navigation, load, url, nil);
	else ArcModOpenInNewTab(url);
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
	NSURL *url = action.request.URL;
	BOOL web = [url.scheme isEqualToString:@"http"] || [url.scheme isEqualToString:@"https"];
	// A link the person followed to another site leaves Safari's engine. Redirects and sign-in pages stay.
	if (webView == self.web && web && action.targetFrame.isMainFrame && action.navigationType == WKNavigationTypeLinkActivated &&
		!ArcModIsStreamingURL(url) && !ArcModIsSignInURL(url)) {
		decide(WKNavigationActionPolicyCancel);
		[self openInChromium:url];
		return;
	}
	decide(WKNavigationActionPolicyAllow);
}

// A crashed page would stay blank.
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
	[webView reload];
}

// New windows: sign-in pop-ups (which talk to the page that opened them) get a small window of their own; other sites
// open in a new tab.
- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
	forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
	(void)webView;
	NSURL *url = action.request.URL;
	BOOL blank = !url || !url.absoluteString.length || [url.absoluteString isEqualToString:@"about:blank"];
	if (!blank && !ArcModIsStreamingURL(url) && !ArcModIsSignInURL(url)) {
		ArcModOpenInNewTab(url);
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

- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))done {
	(void)webView;
	(void)frame;
	NSAlert *alert = [NSAlert new];
	alert.messageText = message;
	[alert runModal];
	done();
}

- (void)webView:(WKWebView *)webView runJavaScriptConfirmPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))done {
	(void)webView;
	(void)frame;
	NSAlert *alert = [NSAlert new];
	alert.messageText = message;
	[alert addButtonWithTitle:@"OK"];
	[alert addButtonWithTitle:@"Cancel"];
	done([alert runModal] == NSAlertFirstButtonReturn);
}

- (void)teardown {
	if (@available(macOS 12.0, *)) [self.web pauseAllMediaPlaybackWithCompletionHandler:nil];
	[self.web stopLoading];
	for (NSWindow *window in self.popups) [window close];
	[self.popups removeAllObjects];
	[self removeFromSuperview];
	// Dropping the last reference ends the page and its sound.
	self.web.navigationDelegate = nil;
	self.web.UIDelegate = nil;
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

// Only for a tab that is in a window. A tab restored in the background waits until it's shown, so a launch doesn't start
// Netflix in every restored tab.
static void ArcModShowStreaming(id contents, NSURL *url) {
	NSView *host = ArcModSend(contents, @"nativeView");
	if (![host isKindOfClass:NSView.class]) return;
	ArcModStreamView *overlay = ArcModOverlay(contents);
	if (!overlay && !host.window) {
		objc_setAssociatedObject(contents, kPendingKey, url, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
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
	}
	// Arc moved the tab to another address on the same site (typed, a bookmark, a pinned tab's home): follow it.
	if (![overlay.chromiumURL isEqual:url]) {
		overlay.chromiumURL = url;
		if (![overlay.web.URL isEqual:url]) [overlay.web loadRequest:[NSURLRequest requestWithURL:url]];
	}
	// Chromium's copy of the page is still there underneath; it mustn't be heard.
	originalSetMuted(contents, @selector(setMuted:), YES);
	if (overlay.superview != host || host.subviews.lastObject != overlay) {
		overlay.frame = host.bounds;
		[host addSubview:overlay positioned:NSWindowAbove relativeTo:nil];
	}
}

// Noticing a site that the list doesn't have: a page's protected media plays and then stops, waiting for a key that never
// comes, as Spotify's does in Chromium. The watcher runs in Chromium's isolated script world, where it sees the media
// elements' events but none of the page's own scripts, and pages see nothing of it. Each poll looks at every player: one
// that is on the page, not paused, encrypted, and hasn't moved since it started waiting for a key 6 s ago has stalled.
// ArcMod asks the visible tabs, offers Safari's engine after two stalled polls in a row, once per site and launch.
static NSString *const kWatcher =
	@"(() => {"
	@"  const w = window.__arcmodDrm || (window.__arcmodDrm = (() => {"
	@"    const s = { players: new Set() };"
	@"    const on = (type, f) => document.addEventListener(type, (e) => { if (e.target instanceof HTMLMediaElement) f(e.target); }, true);"
	@"    const state = (m) => { if (!m.__arcmod) { m.__arcmod = { encrypted: false, waiting: 0, at: -1 }; s.players.add(new WeakRef(m)); } return m.__arcmod; };"
	@"    on('encrypted', (m) => { state(m).encrypted = true; });"
	@"    on('waitingforkey', (m) => { const p = state(m); p.waiting = Date.now(); p.at = m.currentTime; });"
	@"    on('timeupdate', (m) => { const p = state(m); if (p.waiting && m.currentTime > p.at + 0.25) p.waiting = 0; });"
	@"    return s;"
	@"  })());"
	@"  const now = Date.now();"
	@"  let stalled = false;"
	@"  for (const ref of w.players) {"
	@"    const m = ref.deref();"
	@"    if (!m) { w.players.delete(ref); continue; }"
	@"    const p = m.__arcmod;"
	@"    if (p.encrypted && p.waiting && m.isConnected && !m.paused && m.currentTime <= p.at + 0.25 && now - p.waiting > 6000) stalled = true;"
	@"  }"
	@"  return stalled ? 'stalled' : 'fine';"
	@"})()";

static NSHashTable *ArcModWatchedPages(void) {
	static NSHashTable *pages;
	if (!pages) pages = [NSHashTable weakObjectsHashTable];
	return pages;
}

static NSMutableSet<NSString *> *ArcModOfferedSites(void) {
	static NSMutableSet *sites;
	if (!sites) sites = [NSMutableSet new];
	return sites;
}

static void ArcModRunWatcher(id contents, void (^answer)(NSString *)) {
	((void (*)(id, SEL, NSString *, void (^)(NSString *, BOOL)))objc_msgSend)(contents, NSSelectorFromString(@"executeJavascript:completion:"), kWatcher, ^(NSString *result, BOOL ok) {
		if (ok && answer) dispatch_async(dispatch_get_main_queue(), ^{ answer(result); });
	});
}

static void ArcModOfferSafari(id contents, NSURL *url) {
	NSString *site = ArcModStreamingSiteFrom(url.host);
	NSView *page = ArcModSend(contents, @"nativeView");
	if (!site || [ArcModOfferedSites() containsObject:site] || ![page isKindOfClass:NSView.class] || !page.window || page.window.attachedSheet) return;
	[ArcModOfferedSites() addObject:site];
	NSAlert *alert = [NSAlert new];
	alert.messageText = [NSString stringWithFormat:@"%@ can't play its protected media here", site];
	alert.informativeText = @"Sites like this one only give the keys to browsers Google has signed. Safari's engine can play it, inside this tab. "
		@"You'd sign in to the site there once, and your extensions wouldn't run on it.\n\nYou can change the list in Settings → ArcMod.";
	[alert addButtonWithTitle:@"Use Safari's Engine"];
	[alert addButtonWithTitle:@"Not Now"];
	__weak id weakContents = contents;
	[alert beginSheetModalForWindow:page.window completionHandler:^(NSModalResponse response) {
		id tab = weakContents;
		if (response != NSAlertFirstButtonReturn || !tab) return;
		ArcModSetSafariStreamingSites([[ArcModSafariStreamingSites() arrayByAddingObject:site] componentsJoinedByString:@"\n"]);
		NSURL *now = ArcModSend(tab, @"url");
		if ([now isKindOfClass:NSURL.class] && ArcModIsStreamingURL(now)) ArcModShowStreaming(tab, now);
	}];
}

static void ArcModWatchVisiblePages(void) {
	for (id contents in ArcModWatchedPages().allObjects) {
		NSView *page = ArcModSend(contents, @"nativeView");
		if (![page isKindOfClass:NSView.class] || !page.window.isVisible || page.hiddenOrHasHiddenAncestor || ArcModOverlay(contents)) continue;
		__weak id weakContents = contents;
		ArcModRunWatcher(contents, ^(NSString *state) {
			id tab = weakContents;
			if (!tab) return;
			NSInteger stalls = [state containsString:@"stalled"] ? [objc_getAssociatedObject(tab, kStallsKey) integerValue] + 1 : 0;
			objc_setAssociatedObject(tab, kStallsKey, @(stalls), OBJC_ASSOCIATION_RETAIN_NONATOMIC);
			NSURL *url = ArcModSend(tab, @"url");
			if (stalls >= 2 && [url isKindOfClass:NSURL.class] && !ArcModIsStreamingURL(url)) ArcModOfferSafari(tab, url);
		});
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
	for (id contents in ArcModWatchedPages().allObjects) {
		NSURL *pending = objc_getAssociatedObject(contents, kPendingKey);
		if (pending) ArcModShowStreaming(contents, pending);
	}
}

static void ArcModUpdateStreaming(id contents, NSURL *url) {
	if (!url || [url.absoluteString isEqualToString:@"about:blank"]) return;
	if (ArcModSafariStreamingOn() && ArcModIsStreamingURL(url)) {
		[ArcModWatchedPages() addObject:contents];
		ArcModShowStreaming(contents, url);
		return;
	}
	ArcModHideStreaming(contents);
	objc_setAssociatedObject(contents, kStallsKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
	if (ArcModSafariStreamingOn() && ([url.scheme isEqualToString:@"https"] || [url.scheme isEqualToString:@"http"])) {
		[ArcModWatchedPages() addObject:contents];
		// A new document needs the watcher again; once it has loaded a little, before any player starts.
		__weak id weakContents = contents;
		for (NSNumber *delay in @[@1, @4]) {
			dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay.doubleValue * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
				id tab = weakContents;
				if (tab) ArcModRunWatcher(tab, nil);
			});
		}
	}
}

void ArcModSetSafariStreamingOn(BOOL on) {
	[NSUserDefaults.standardUserDefaults setBool:!on forKey:ArcModChromiumStreamingKey];
	if (!on)
		for (ArcModStreamView *overlay in ArcModStreamViews().allObjects)
			if (overlay.contents) ArcModHideStreaming(overlay.contents);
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
	NSURL *pending = objc_getAssociatedObject(self, kPendingKey);
	if (pending) ArcModShowStreaming(self, pending);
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
	[NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(__unused NSTimer *timer) { ArcModTendOverlays(); }];
	[NSTimer scheduledTimerWithTimeInterval:3 repeats:YES block:^(__unused NSTimer *timer) {
		if (ArcModSafariStreamingOn()) ArcModWatchVisiblePages();
	}];
}
