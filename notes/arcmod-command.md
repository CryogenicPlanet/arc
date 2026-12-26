# The arcmod command

One way for agents to use the ArcMod a person has open, as a command and as an MCP server. Step 1, pages, is built
(2026-12-23), and since 2026-12-25 ArcMod has the command inside, as a small native program. Step 2 is a visible sign that an agent is working, and finer permissions. Step 3 is the sidebar, Spaces
and split views.

## What Ardia does well, and what we took

From reading Ardia's command and skill file (Apache 2.0). Ideas only: no code was copied.

| Ardia | arcmod |
|---|---|
| Text outlines with references that stay with their element; an old one is refused | Taken. Playwright makes the outline. We rename its references, so that one never means another element after a page load, and says which tab it's in |
| Actions print what changed | Taken |
| One script does a whole job in one call | Taken in two parts: `do` for steps, `script` for JavaScript in the page |
| Errors say what's wrong and what to do | Taken |
| Page text sits between marks with a number the page can't know | Taken |
| Sessions found from the process that runs the command | Taken, and the caller is checked (below) |
| A short skill file, with the details in the command's own help | Taken |
| About 80 commands, with aliases and many flags | Not taken. Ten commands |
| JavaScript with Playwright-like handles, run outside the page | Not taken. It needs a sandbox to be safe. Steps plus page scripts cover most of it |
| Cookies, raw DevTools commands, the clipboard, reading any open tab | Not taken. The proxy refuses all of it on purpose |
| `here`, the person's current tab, taken without asking | Not taken. See below |
| Saved logins, recorded flows, site notes, daily reports | Not taken |

## How it works

```
arcmod open …   ─┐                       ┌ one per agent session ┐
arcmod do …     ─┼─ private Unix socket ─┤ holder: page driver → ├─ one allowed connection ─ ArcMod
arcmod mcp      ─┘                       └ tools/tab-proxy.ts    ┘
```

- **The holder.** Each command is a new process, but the person allows a connection only once. So the first command
  starts a holder (`arcmod --hold`), which connects, does the work and answers the later commands. It looks three
  times a second whether the agent is still there. When it's gone, also by `kill -9`, the holder closes its tabs and ends.
- **Which session.** The nearest `claude` or `codex` above the command, or else the nearest program that isn't a shell.
  Codex runs several conversations in one process, so its `CODEX_THREAD_ID` counts too. An MCP server is a session of
  its own, because it lives as long as its conversation. An agent that uses both is asked about twice.
- **Who may use the socket.** Its folder is open to this user only, but every program of the user could still use it, and
  with it the logins the person allowed for one agent. So the holder asks macOS for the caller's process number
  (`LOCAL_PEERPID`) and only answers if the nearest agent above it is the one the connection belongs to. An agent that
  another agent started, or that runs in the same terminal, has to ask the person itself.
- **The proxy is the same one** as for Playwright's MCP server, with the same refusals and the same setting. There's no
  port and no secret this time: the page driver runs in the holder and talks to the proxy directly. No code of the
  agent's runs in the holder.
- **Where a tab goes.** By default, the window the person used last, in the profile the session started in. `windows` lists
  the others from `Target.getArcModWindows`, a command of Arc Engine's, without what's in them. `open --window` and
  `--profile` pass a choice from that list on to `Target.createTarget`. Pages and Playwright can't make that choice. The person's
  incognito windows are on the list, marked, because the user wanted to be able to use one. It takes `--incognito` and
  `--window` together, so that nobody ends up in one by its name alone. A tab there shares that
  window's logins, but the tabs already in it can't be seen. An allowed agent can use every profile that's in use, with its logins.
- **Incognito** opens a window of ArcMod's for the agent, because the user wants to see it. Chromium keeps one incognito
  session for each profile, so the window shares the logins of the person's own ones. With `--headless` it's a session of
  the agent's own (`Target.createBrowserContext`) that ends with its last tab. Those tabs are hidden targets, because
  Chromium would draw a bare window for them.
- **Uploads** come from the folder the agent's process is in, which macOS tells, not from the folder of the command, which
  the agent could change.
- **When ArcMod quits or a tab is closed** in the middle of a command, the command ends within a few seconds, says which
  step it was at, and says which of the two happened. The holder stays for the session, so the next `open` connects anew.
- **What a page says** can't pass for ours. Titles, names and texts stay between the marks. Something in a page that looks
  like a reference (`Close [a5]`) gets round brackets, and a frame that loads another page gets new letters. Hidden
  characters go, and so does everything after 200,000 characters.

### Waiting, and what happened

`wait` and `events` took their shape from `rex wait` and `rex events` (`tools/arcmod-watch.ts`).

- **`wait` looks first,** so what's already so ends it at once. Then it looks again after each change of the page or of a
  frame, which a `MutationObserver` reports, but at most every two seconds on a page that never stands still. Changes by
  a style alone, or in a closed shadow root, give no sign, so it also looks every five seconds.
- **It takes no turn.** Steps on a tab wait for each other, a `wait` doesn't. It watches the tab and not one page, so
  it goes on through page loads and other sites.
- **`--gone` means gone from a page that's there:** past `loading`, and still gone half a second later. Otherwise every page
  load would end it.
- **An address counts as soon as the tab shows it,** also for a moment. The answer then waits up to five seconds for the page.
- **A time that's up is neither done nor failed.** It has exit code 3 and says what the page shows, so the agent can decide.
  Over MCP a wait takes 50 seconds at most, because Codex gives up on a tool after a minute.
- **`events` has a number for each event.** The holder keeps the last 500. `--since` prints what came after a number and
  ends, unless `--for` says to go on. Without it, `events` prints from now on. It says so if some are gone. The
  next holder goes on with the numbers, so a number never comes twice. A reader that's slow misses events rather than
  filling the holder's memory.
- **It ends when its reader does.** Nothing is written for minutes, so no write would fail. It asks macOS twice a second
  whether the other end of its output is still open.

`tools/arcmod-operations.ts` lists the commands once, for the command line, MCP and the help. `arcmod-pages.ts` does the
work, `page-driver.ts` clicks and reads, `arcmod-text.ts` shapes what the agent reads and `arcmod-session.ts` finds the
holder.

## A program of its own

Until 2026-12-25 the command needed Bun, this repository and Playwright. A program with Bun inside is over 60 MB. The one
in `ArcMod.app/Contents/Helpers/arcmod` has 5 MB, or 2 MB in the download, and needs nothing else.

- **[scriptc](https://scriptc.dev) compiles it** from the same TypeScript. There's no JavaScript engine in it, so
  nothing it reads can become code of its own. What scriptc has no functions for is in `tools/arcmod-native/system.c`:
  who's at the other end of a socket, a lock, ArcMod's setting, and the user's folders as the account has them.
- **`tools/page-driver.ts` replaces Playwright.** scriptc can't compile Playwright. But the hard part of Playwright, how it
  reads a page, finds an element and checks that a click would arrive, is a script that runs in the page. The build takes
  that script out of `playwright-core` unchanged and fails if it isn't where it was. Our driver finds the frames, waits,
  and sends mouse and key events over the tab proxy.
- **scriptc is young.** In the whole program, `const [only, another] = map.values()` threw when the map had one entry,
  and the same code in a smaller program didn't. So the live checks run the program that's in the app. A build with
  `--optimization dev` in place of `--strip`, started with `SCRIPTC_CONVERSION_TRACE=1`, names the line.
- **Nothing from outside changes what runs.** It has no flags for tests, reads no settings files, empties its environment
  except for Codex's conversation number, and closes every file that whoever started it left open. It works only from
  inside an ArcMod, and only with that one: a test build's command can't reach the everyday ArcMod.
- **It's signed with the hardened runtime,** without exceptions, so that macOS doesn't load another program's library into
  it. Arc Engine can then recognize it.
- **After an update of ArcMod** an older holder keeps working while it has tabs. Once it has none, or its connection is
  gone, the next command replaces it. Until then, a command it doesn't know gets an answer that says so. The command line
  only sends what was asked for, so most commands still fit an older one.
- **The links** are made by ArcMod itself (`mods/local/CommandLinks.m`). It replaces only links to an ArcMod's command, and
  the script that README.md had people make by hand before.
- **The skill** is linked the same way, to `~/.claude/skills/arcmod` if `~/.claude` is there and to
  `~/.agents/skills/direct-browser-use` if `~/.codex` or `~/.agents` is. It goes when the command does, because it would
  name one that doesn't exist.
- **Codex's place.** Codex reads `~/.agents/skills` since 0.95.0 (February 2026) and `~/.codex/skills` only for
  compatibility, so our link leaves the old folder. Since 0.176.0, its model sees a skill's name and place, not its
  description. The place is the link's own path, so the link's name is where the words "direct browser use" are:
  `arcmod: (file: r0/direct-browser-use/SKILL.md)`, from `codex debug prompt-input` in 0.178.0. `agents/openai.yaml`
  doesn't change that line. Whether the model then picks the skill hasn't been tried.
- **A link's name that isn't the skill's** goes against the Agent Skills specification. From their sources: Codex, pi,
  Gemini CLI and Zed don't check it, and VS Code and opencode show the folder's name instead. An agent that reads
  `~/.claude/skills` too, such as opencode, may list the skill under both names.

What it does differently from Playwright, from 128 commands on the same pages (shadow DOM, frames of other sites, covered,
moving and disabled elements, slow pages, dialogs, uploads):

- Clicks in a frame of another site land where they should, also if the frame has a wide border or is scaled. With
  Playwright, some of those hit something else, or nothing, without a word. If a click doesn't arrive in its frame, the
  command now says so.
- Errors name the reason (`that option is disabled`, `there is no key "Nokey"`) where some said that nothing on the page
  fits. Playwright's log of its tries is gone.
- `back` with no page to go back to is an error. It used to do nothing.
- A script that returns something that isn't JSON, such as `window`, is an error. An element comes back as `{}`.

## Known limits

- Programs that the agent starts, such as an install script, count as the agent and can use its tabs. The connection of
  Playwright's MCP server is kept from them. A command that any shell can run can't be.
- The command doesn't check who answers at the socket. Another program of the same user could answer in the holder's
  place before it starts, and see what the agent types. It gets no access to ArcMod by that.
- Two conversations of one Codex process are told apart by a number they pass along. One that lies about it on purpose
  can reach the other's holder. Subagents of one Claude Code session share its tabs.
- If the holder itself is killed, its tabs stay open.
- After `back`, ArcMod can bring a page back just as it was. The driver isn't told about the page's frames then, so the outline says that their content is missing. `goto` with the page's address loads it anew.
- Outlines, changes and errors only say that a password field is filled in. That covers fields of the type `password`, and
  those that say they're for one while the page shows it. A script can still read them, and a page can write a password
  somewhere else.
- Codex's sandbox may stop commands from reaching the socket. Not tried. The MCP server runs outside the sandbox.
- A program that runs detached (`nohup … &`, then the shell ends) has no agent above it, and is refused.

## Tested

2026-12-23, in a validation build with Arc Engine a4446f38, which the last full run before v0.3.0 tested: the 13 checks of
the live group "arcmod command", the 22 of
"Playwright in your browser", which shares the start-up code, about 35 commands by hand on a local page, example.com and
Wikipedia, and the same walk over MCP with the official MCP client (`@modelcontextprotocol/sdk`) on the local page. Not
tried: Claude Code or Codex themselves, Codex's sandbox, a page that needs a login, and ArcMod crashing, as opposed to
quitting, in the middle of a command.

## `here`: the person's own tab (designed, not built)

Today no agent can see a tab it didn't open. That stays the rule. `here` would mean **one tab that the person handed
over**, never "whatever tab is on screen".

**What the person does.** They right-click the tab and choose **Give This Tab to Claude (arc)**. The menu lists the
sessions they've already allowed, by agent and folder. The tab then shows a mark. Clicking the mark takes the tab back.
Taking it back also happens when the session ends, the tab closes or agent tools are turned off.

**What the agent does.** `arcmod here` gives the tab a name such as `t4`, and `read`, `do`, `script` and `shot` work on
it. If no tab was handed over, it says how the person can do that. It doesn't open a question: an agent shouldn't be able
to ask for a tab again and again.

| In that tab, the agent could | It could not |
|---|---|
| Read all of the page, also what the person typed | See any other tab, or what the tab showed before |
| Click, fill in, and run scripts as the person | Close it, bring it to the front, or keep it after the session |
| Follow links on the same site | Use it on another site: the hand-over ends there, and the person gives it again |
| | Use `goto`, back or reload, which could lose unsaved work |

**What has to be built.** The proxy may only learn of a hand-over from something the agent can't write to. A file or a
socket won't do, since the agent has a shell. The allowed connection itself will: Arc Engine tells that one connection
"tab X is yours now" and "tab X is no longer yours", after a click in ArcMod's own menu. The proxy then attaches without
the parts meant for the agent's tabs: it leaves the person's dialogs alone, and lets go of the tab in place of closing it.
This needs an engine change, a menu item and a security review of its own.

## Room for the next steps

- **A visible sign.** The holder knows the agent, its folder, its tabs and what it's doing right now. The connection that
  hands over tabs can carry that to ArcMod too. The engine already knows which tabs a connection opened.
- **Finer permissions.** Every command passes one place in the holder, already sorted into reading and acting. "Reading
  only" or "only these sites" belongs in the proxy next to it, where a script in a page can't get around it.
- **The browser itself: sidebar, Spaces, split views and settings**, the way `rex` controls its terminal. The user asked
  for this once the command is native. These are ArcMod's own, not part of web pages, so DevTools can't do them. They'd
  be new entries in the same list of commands, answered by ArcMod's native layer after a permission of their own: they
  show an agent the names of the person's tabs, and let it rearrange them.
