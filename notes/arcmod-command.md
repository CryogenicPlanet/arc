# The arcmod command

One way for agents to use the ArcMod a person has open, as a command and as an MCP server. Step 1, pages, is built
(2026-12-23), and since 2026-12-25 ArcMod has the command inside, as a small native program. Step 2 is a visible sign that an agent is working, and finer permissions. Step 3, the sidebar,
Spaces and split views, is `arcmod action`.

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
| About 80 commands, with aliases and many flags | Not taken. Twelve commands |
| JavaScript with Playwright-like handles, run outside the page | Not taken. It needs a sandbox to be safe. Steps plus page scripts cover most of it |
| Cookies, raw DevTools commands, the clipboard | Not taken. The proxy refuses all of it on purpose |
| `here` and the person's other open tabs, once the connection is allowed | Taken, since 2026-12-25. See below |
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
- **The proxy is the same one** as for Playwright's MCP server, with the same setting. For the agent's own tabs it refuses
  the same. There's no
  port and no secret this time: the page driver runs in the holder and talks to the proxy directly. No code of the
  agent's runs in the holder.
- **Where a tab goes.** By default, the window the person used last, in the profile the session started in. `windows` lists
  the others from `Target.getArcModWindows`, a command of Arc Engine's, without what's in them. `open --window` and
  `--profile` pass a choice from that list on to `Target.createTarget`. Pages and Playwright can't make that choice. The person's
  incognito windows are on the list, marked, because the user wanted to be able to use one. It takes `--incognito` and
  `--window` together, so that nobody ends up in one by its name alone. A tab there shares that
  window's logins. An allowed agent can use every profile that's in use, with its logins.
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

### The person's own tabs

Until 2026-12-25 no agent could see a tab it hadn't opened, and a hand-over of single tabs was planned (**Give This Tab to
Claude**). The user decided against that: whoever they allow may use the whole browser. A raw DevTools connection, which the
same **Allow** gives, could do that all along. Only our proxy kept `arcmod` from it.

`tabs --all` lists the person's tabs as `u1`, `u2` and so on, and `here` names the one on screen. A command that names one
borrows it. These are the rules, and what keeps them:

- **Nothing takes a tab away from the person unless a command says so.** The proxy closes the agent's tabs in several
  places: at the end of a session, after a lost connection, and when one shows a page that agents may not use. All of
  them go by the list `tabs`. A borrowed tab is on a list of its own and is only let go. Besides, the proxy refuses to
  close, reload or navigate a borrowed tab. The steps `goto`, `back`, `forward` and `reload` and the command `close` each get
  permission for one such message (`allowOnce`). A click or a script of the agent's can still do any of it, as in any page.
- **Only `arcmod` can borrow.** It's a function of the proxy's, not a DevTools message, so Playwright's MCP server can't.
  Playwright would attach to every tab it sees.
- **A short list of DevTools commands** works in a borrowed tab (`allowedInBorrowed`). It has none that change the window's
  size, answer dialogs, add scripts to new pages or change requests.
- **It leaves nothing behind.** `read`, `script` and `wait` don't change the page, and the page can't notice them. `do` and
  `shot` need a page that draws and has the focus, so for that long it believes that it's on screen. Our script takes
  its listeners out when the tab is given back, a minute after the last command, or after two minutes if the holder has died.
- **The focus goes when the connection does.** For each click or key over DevTools, Chromium gives the page the focus
  (`widget_host->Focus()` in `input_handler.cc`), and takes it back only when the person goes there and leaves. Our engine
  takes it back when the last connection to the tab ends.
- **A dialog is for the person.** It shows on their screen as always. Until they've answered, every command for that tab
  ends at once and says so. What was going on in it has stopped: each step has a signal of its own, so nothing types on.
- **`close` asks as ⌘W does.** It sends `Page.close`, which runs the page's `beforeunload`. `Target.closeTarget`, which the
  agent's own tabs get, doesn't. `wait u1 --closed` then ends with the person's answer, whether it's yes or no.
  A favorite or a pinned tab only loses its page and stays in the sidebar, as after ⌘W. AppleScript's `close` removes it.
- **A command that has ended does nothing later.** It can give up while the browser or the page takes its time, and the
  answer that comes then must not set off the next message: attach the tab, close it, click. So each such place looks again
  first whether the command still goes on. A message that's already with a busy page can't be called back.
- **No command waits forever.** A busy page answers nothing, and the commands for a tab wait for each other. So every
  message to the browser gives up after 90 seconds at the latest, except the one that waits for the page's next change.
- **What a borrowed page opens is the person's** too. ArcMod drops pop-ups of a tab that isn't on screen, and the agent hears
  about it.
- **A picture only of what shows now.** For a part or the whole of a page, Chromium gives the tab another size for a
  moment, in front of the person, also with a `clip` that fits. Without one it doesn't, but then the picture has the screen's
  resolution, and the answer says how many dots each of the page's pixels has.
- **A name is never used again** in a session, also not by the next holder. Else a `close u1` from before a restart could mean
  another tab.
- **Nothing connects without a command.** What's left to do after a lost connection isn't done, because a new one could make
  ArcMod ask the person for no reason they know of.
- **`here` doesn't guess.** The engine names the page in ArcMod's front window of any kind (`frontTargetId` in
  `Target.getArcModWindows`), also when another app is in front, as a terminal is. An older one doesn't, and then `here` says
  that it needs a newer version.

What the list goes by is pages, not Arc's tabs. A tab of the sidebar that's shown in two windows has a page in each, and
gets two names. A Little Arc is in none of the windows, and listed after them. A tab that isn't loaded has no
page, so the answer says that there may be others. It also can't say which are pinned. Tabs of another agent look like the
person's, and are listed among them.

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

### ArcMod itself

`arcmod action` passes on what ArcMod's native layer offers to a connection that was allowed (`ArcMod.call`, a DevTools command
of Arc Engine's).

- **The command has no list of the actions.** It asks ArcMod (`actions.list`) and prints what it says, so an action that's
  added to ArcMod needs no change here. That's also why it's one command and one MCP tool. Arguments are words, as in the other
  commands, or one JSON object.
- **Only names go in and out.** Arc has one ID for a tab, also if it's open in two windows with a page in each. The
  command turns its IDs into `t1`, `u1` and `w1`, and only takes these. A tab that isn't loaded gets a name too, by its ID and
  window. It keeps it when it's loaded. If the user loaded it and its page already has a name, both names are that tab's. If a
  page is gone, its name is over, and the tab gets another one. A tab that isn't loaded is never sent with another window than
  the one it was listed in, because Arc's ID would mean the same tab there.
- **It doesn't open a way into more pages.** A page's ID that ArcMod gives goes through `borrow` like any other, so
  `chrome://settings` stays closed off. `ArcMod.call` and `ArcMod.enable` are functions of the proxy's, not messages that a
  client could send, so Playwright's tools have none of it.
- **Titles, addresses and the names of Spaces are the page's or the user's,** so they're between the marks, one line for each
  tab or window. ArcMod's reasons for refusing have none of them, and tell the
  agent what to do, so they stay outside. They're cleaned all the same.
- **`events --all` and `wait --event` listen to ArcMod** (`ArcMod.changed`). ArcMod is only asked to tell once an agent uses one of
  them, so that nobody keeps a list of what the person does for no reason. `--all` means the same as in `tabs --all`: also the
  person's.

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
- **scriptc would leave two helpers running** for ten minutes after a build, with sockets in `/tmp/scriptc-501`. The build
  switches both off. That takes no longer, and the program is the same to the byte.
- **scriptc is young.** In the whole program, `const [only, another] = map.values()` threw when the map had one entry,
  and the same code in a smaller program didn't. So the live checks run the program that's in the app. A build with
  `--optimization dev` in place of `--strip`, started with `SCRIPTC_CONVERSION_TRACE=1`, names the line.
- **Nothing from outside changes what runs.** It has no flags for tests, reads no settings files, empties its environment
  except for Codex's conversation number, and closes every file that whoever started it left open. It works only from
  inside an ArcMod, and only with that one: a test build's command can't reach the everyday ArcMod.
- **It's signed with the hardened runtime,** without exceptions, so that macOS doesn't load another program's library into
  it. Arc Engine can then recognize it. The build checks the signature, the architecture, the oldest macOS and that the
  program starts.
- **After an update of ArcMod** an older holder keeps working while it has tabs. Once it has none, or its connection is
  gone, the next command replaces it. Until then, a command it doesn't know gets an answer that says so. The command line
  only sends what was asked for, so most commands still fit an older one.
- **The links** are made by ArcMod itself (`mods/local/CommandLinks.m`). It replaces only links to an ArcMod's command, and
  the script that README.md had people make by hand before. If the ArcMod that a link leads to is still there, only the one
  in Applications takes it over.
- **What Settings says comes from three things:** what's in the folders, where the shell last said that it looks, and
  the switch. `ArcModUpdateLinks` first does what needs no password and then only looks, so a restart can't change the
  answer. The test goes through every combination of what can be in the three folders, whether each can be changed and
  where the shell looks, about 50,000, and compares each answer with what a shell would run.
- **Asking the shell runs the user's start files,** so it's only done the first time, after a click, or if something has
  to be put in place. It's asked as an interactive login shell, as Terminal starts it, because many people set `PATH` in
  `.zshrc`. If that gives no answer in five seconds, it's asked as a login shell alone. tcsh answers neither. ArcMod
  then uses `/usr/local/bin`, says that Terminal may not find it there, and has a button to check again. That one never asks for the
  password.
- **In the other two folders ArcMod changes only what the user may.** If a command of an ArcMod is stuck there, such as in
  a Homebrew that belongs to another account, Settings names it and says to remove it by hand, also with the switch off.
- **Off removes links only on the click.** Later launches leave these places alone, because the person can have put
  something of their own there. A link to the skill in a copy of this repository only goes with that skill's own switch.
- **The password** is asked by macOS, through `osascript`. Cancel says nothing. Any other error goes to the log, and
  Settings names that file. The test compiles the AppleScript, because its first version had a reserved word in it and
  nobody saw. As root, ArcMod only touches `/usr/local/bin`, and removes a link there only if it's still the same one.
  The other two folders are usually the user's own, where any program could put something else in the way while the
  question is open.
- **The skill** is linked the same way, to `~/.claude/skills/arcmod` if `~/.claude` is there and to
  `~/.agents/skills/direct-browser-use` if `~/.codex` or `~/.agents` is. It goes when the command does, because it would
  name one that doesn't exist. `~/.codex/skills` can be a link to `~/.claude/skills`. An old place that's really another
  agent's place of today is left alone.
- **Codex's place.** Codex reads `~/.agents/skills` since 0.95.0 (February 2026) and `~/.codex/skills` only for
  compatibility, so our link leaves the old folder. One that a person made by hand stays there. Since 0.176.0, its model
  sees a skill's name and place, not its description. The place is the link's own path, so the link's name is where the
  words "direct browser use" are: `arcmod: (file: r0/direct-browser-use/SKILL.md)`, from `codex debug prompt-input` in
  0.178.0. `agents/openai.yaml` doesn't change that line. Whether the model then picks the skill hasn't been tried.
- **A link's name that isn't the skill's** goes against the Agent Skills specification. From their sources: Codex, pi,
  Gemini CLI and Zed don't check it, and VS Code and opencode show the folder's name instead. An agent that reads
  `~/.claude/skills` too, such as opencode, may list the skill under both names.

What it does differently from Playwright, from 128 commands on the same pages (shadow DOM, frames of other sites, covered,
moving and disabled elements, slow pages, dialogs, uploads):

- Clicks in a frame of another site land where they should, also if the frame has a wide border or is scaled. With
  Playwright, some of those hit something else, or nothing, without a word.
- A click, a hover, a key or text that the page gives no sign of is an error, and isn't tried again. Chromium answers
  "done" for input that it drops, such as in a page that isn't drawn. The page can stop an event before arcmod sees it,
  so the command only says that it may not have arrived. A page that's gone or too busy to answer counts as one where it
  did, because an agent that tries again could send a form twice.
- Errors name the reason (`that option is disabled`, `there is no key "Nokey"`) where some said that nothing on the page
  fits. Playwright's log of its tries is gone.
- `back` with no page to go back to is an error. It used to do nothing.
- A script that returns something that isn't JSON, such as `window`, is an error. An element comes back as `{}`.

## Known limits

- Some input that the browser drops still counts as done: a click on a frame as a whole, a key while another frame of the
  page reloads or hangs, and the rest of a text whose first letters arrived. The other way round, a click on a box around a
  frame in a closed shadow root arrives and is reported as one that may not have.
- Settings can say that the command works although the shell runs an older `arcmod` first, if that one is in a folder
  outside the three, such as `~/bin`. It can also call the command missing or stuck because of an older one that comes
  after ours in `PATH`.
- Programs that the agent starts, such as an install script, count as the agent and can use its tabs. The connection of
  Playwright's MCP server is kept from them. A command that any shell can run can't be.
- The command doesn't check who answers at the socket. Another program of the same user could answer in the holder's
  place before it starts, and see what the agent types. It gets no access to ArcMod by that.
- Two conversations of one Codex process are told apart by a number they pass along. One that lies about it on purpose
  can reach the other's holder. Subagents of one Claude Code session share its tabs.
- If the holder itself is killed, the agent's tabs stay open.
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

## Room for the next steps

- **A visible sign.** The holder knows the agent, its folder, its tabs and what it's doing right now. The
  engine already knows which tabs a connection opened. It matters more since an agent can work in the person's tabs.
- **Finer permissions.** Every command passes one place in the holder, already sorted into reading and acting. "Reading
  only" or "only these sites" belongs in the proxy next to it, where a script in a page can't get around it.

