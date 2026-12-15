# Tidy Tabs and Tidy Tab Titles through Codex or Claude Code

Arc's own features, with their server requests answered on this Mac. The sidebar button, the grouping, the animation, undo and
the renaming of a pinned tab are Arc's. Code: `mods/local/TidyTabs.m`; patches: `tools/patch-local-mode.ts`.

## Path in Arc 1.168.0

1. `0x1029ce5ec` shows the button when `0x1029ce4bc` is true and the space has more than 5 Today tabs. `0x1029ce4bc` wants an
   offline LaunchDarkly flag **and** Arc's `tidyTabsEnabled` preference. **Patch 0x1029ce544** drops the flag. It runs again
   whenever the sidebar changes, so the switch needs no restart.
2. The click reaches `0x1029cd0c4`, then the AI client at `0x101dd70bc`. `0x101dd7c6c` loads a mask of the features that need an account
   token. **Patch 0x101dd7c6c** (`0x697` → `0x616`) clears bit 7, `groupTabs`, and bit 0, `renamePinnedTabs`. No other feature changes
   and no token is made.
3. The request leaves through the engine, `-[ArcBrowserApplication loadUrl:withDelegate:]`, not NSURLSession, so NSURLProtocol never
   sees it. The dylib answers it there when the address and path match, `"feature"` is `groupTabs` or `renamePinnedTabs`, and that switch is on. Everything else goes to
   the engine, where `--host-resolver-rules` blocks it.

The body is an OpenAI chat request with tabs as `google.com/3: Title`. The reply is an event stream whose content is
`[["google.com/3", "Group"], …]`. Tabs left out of the reply go to Arc's "Other" group.

### Titles

Pinning has two routes, and each checks an offline flag (`0x1013d7a18`) and then Arc's `renamePinnedTabsEnabled` preference:

- `0x102a97524`: Pin Tab from the keyboard or a menu. **Patch 0x102a98a78** drops the flag.
- `0x10290c484`: moving a tab into the pinned area. **Patch 0x10290c870** drops the flag.

The other readers, `0x101f51b84` (lists features for Max's settings) and `0x1003471b8` (combines flags for a view), don't
affect pinning, so they're unchanged. The request (`0x1000bef7c`) has the title and the
site inside Arc's prompt, and expects `{"filtered": …, "rewritten": …}`: the title without clutter, and one to three words.
Arc picks one by length and sets it as the tab's name. A tab that already has a name sends no request.

## Choices

- The model sees numbered titles and sites and returns numbers; code maps them back. Unknown, repeated and single tabs are dropped,
  and group names are trimmed to one line of 40 characters.
- For pages without a host Arc's tab ID is the whole address, such as a local file's path. The model gets "local file" or the kind of page
  instead. A title with an address or a path in it ("Index of /Users/me/Taxes/", "Redirecting to https://…") isn't sent at all: Tidy Tabs sends
  "untitled", and a pinned tab keeps its title.
- Arc's `tidyTabsEnabled` and `renamePinnedTabsEnabled` follow ArcMod's switches. Max's "Turn On All" could otherwise turn them on.
- Titles don't use Arc's prompt. The code takes out the title and site and asks with its own instructions.
- At most two titles are made at once, so pinning many tabs doesn't start a CLI for each. Tidy Tabs doesn't wait for them.
- Turning a switch off stops that feature's running CLIs and the requests still waiting.
- Stopping a CLI signals its process group, because npm wrappers start the real one as a child. Quitting ArcMod stops it too.
- Both CLIs run with no tools or web search, no saved session and no user configuration, in an empty temporary folder that's deleted afterwards.
  Codex gets 25 s, then Claude Code 20 s.
- Apps opened from the Dock have a minimal PATH, so the CLIs are looked up in the folders their installers use.
- Logs have counts and times, never titles.

## Checked (2026-12-15, agent build on Arc's engine, made-up tabs)

- Codex: 8 tabs in 4.1 s; 47 of 50 tabs grouped in 7.5 s. Undo restored the original order. Claude Code's real reply, through the same code
  outside the app: 7 tabs in 4.0 s.
- `0x1029ce4bc` returned 0 with the switch off and 1 with it on, in the same run.
- With two local files open, the text given to Codex had "local file" and no path.
- Quitting during a request stopped Codex and removed its folder. With both CLIs stopped, the tabs stayed as they were; no message was seen.
- Titles, with Pin Tab: "The BEST No-Knead Sourdough Bread Recipe (Easy Step-by-Step Guide!) | Crumb & Co." became "No-Knead Sourdough" in
  3.4 s. With Codex killed, Claude Code made "SFO to Lisbon flights in March" into "SFO–Lisbon March" in 3.2 s. With both killed,
  with the switch off, or with a name already set, the tab kept what it had. Names survived a restart.
- `bun tools/test-tidy-tabs.ts`, with fake CLIs: fallback, timeouts, cancelling, quitting, bad answers, and that other requests pass through.

Not checked: the button appearing under a real pointer (clicks were sent straight to the view), titles when a tab is dragged into the
pinned area, Arc Engine, and CLIs that are installed but
signed out.
