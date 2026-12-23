# Two searches in our engine, 2026-12-22

Both looked for more faults like one we had just found. Look here again at the next Chromium update.

## Values that are set once

All global variables in `arc/`, and its 213 yes/no variables. 38 of those only ever change one way; they are below, with
what makes them start over. The same search over our patches to Chromium found 4 more. This comes from reading the code.

| Set once, never set back | Starts over with | Verdict |
|---|---|---|
| The note about links to other apps | nothing | The fault behind [app links that worked only once](../incidents/2026-12-22-app-links-work-once.md). It was the only one kept for the whole run that a person can run into. Fixed |
| On-device AI service: started | the next start of ArcMod | Stays "started" if its library fails to load, so a second try is refused. Arc's engine runs it in a process of its own, which can start again. It matters only if loading fails; left as it is |
| Web page to text conversion: connection lost | the next start of the service | Only changes which error is given. Another variable, which is set back, says whether it can be used |
| Measurements for Arc's statistics: started | the next start of ArcMod | Right: they start once |
| Quitting: approved, finished | the next start of ArcMod | Right: set only once nothing can stop the quit any more. A quit that a page refuses is set back completely |
| Tab: closing | a new tab | Right: set when Chromium has already removed the tab |
| Tab: belongs in a window; missing window noted in the log | a new tab | Right: the second only keeps one line from filling the log |
| Window: closed, its closing done, tabs can't be moved | a new window | Right. Nothing sets the last one outside Chromium's own tests |
| Extensions of a window: shutting down | a new window | Right |
| Extension's page: closing done | the next page | Right |
| Profile: list of downloads sent, search engines ready | the next start of ArcMod | Right: each is told to the app once per profile |
| Import: started, plus two steps of it | the next import | Right |
| Saved tabs: restored; their service gone | the next request | Right |
| Permission question: shown, answered | the next question | Right |
| Notification: still there | the next notification | Right |
| Menu item, page load, page picture, tab group, link information, picture in picture, Developer Tools connection, AI request | the next one | Right: each is made for one use |
| A page's process: set up, settings received | the next process | Right: a second round of settings still gets in, if it's newer |
| Protected video: refusal reported, used by a player (our patches) | the next try of the page | Right: one report per try |
| Developer Tools: placed by Arc (our patches) | the next time they open | Right |
| Closed tab or window: opening it again was stopped (our patches) | the next one opened again | Right |
| Seven variables inside one function, such as "found" | each call | Right |

The two other global switches, "the app is placing a page" and "the app is selecting a tab", set themselves back when the
work is done.

## Settings compared with Arc's engine

About 2,900 settings of a new profile, in ordinary and incognito windows, read in the running apps, two runs each. The
live check "settings the engine changes" now watches for new ones.

| Difference from Arc's engine in a new profile | What it does in ArcMod |
|---|---|
| "Ask where to save" is on in incognito windows | The fault behind [incognito downloads that asked where to save](../incidents/2026-12-22-incognito-downloads-ask-where-to-save.md). It was the only difference between ordinary and incognito windows that Arc's engine doesn't have too. Fixed |
| A built-in "Gemini in Chrome" extension | Google's sites could ask whether Gemini in Chrome is there. Left out in engine `f3a7024a` |
| No built-in "Google Hangouts" extension, Google Meet's helper | Left out on purpose. Meet's CPU graph is probably missing. The reason and the build flag are in the engine's `arc/DIFF-ALLOWLIST.md` |
| "Continue where you left off" is a stored setting in Arc's engine | None: ours gives Chromium the same answer without storing it |
| Browser sign-in is off | On purpose (engine `7e67bb58`): it logged Google accounts out at each launch |
| Cast makes its random key at launch, not at first use | None: Chromium looks for devices only once someone uses Cast |
| Records of Chromium's own jobs: web apps that come with Chrome, app shortcuts, shopping, feature tips, Google sign-in cookies | Nothing to see. The list of web apps that come with Chrome is empty in our build |
| Defaults that moved between Chromium 155 and 159: Chinese and Japanese fonts, side search, extra Safe Browsing reports, storage access | Fonts have more fallbacks. Nothing in our version uses the other three any more |
| About 100 empty lists of site permissions stored by Arc's engine | None: an empty list is the default |

Not covered: the settings of the whole browser (`Local State`), because Chromium's page for them is off by default.
