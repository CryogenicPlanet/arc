# New Window was greyed out in the Dock menu

**SEV-2** · Found 2026-12-22 · In every version up to v0.2.3 · Fixed in v0.2.4

When you right-clicked ArcMod in the Dock, **New Window** and **New Incognito Window** were greyed out.

## Detection

**Another user reported it.**

Our tests went through the menu bar and the menus on pages, but never opened the Dock menu.

## Who is affected

**Everyone who uses that menu.** You only have to right-click ArcMod in the Dock. No special setup is needed, so probably many people saw it.

**Workaround:** the same two commands in the File menu.

## Five whys

1. **Why were they greyed out?** Arc turns off almost every command when there's no account.
2. **Why did they work in the File menu?** ArcMod allows a list of commands by name. The Dock menu uses other names for the same two.
3. **Why weren't those names on the list?** We made it from Arc's menu bar and shortcuts. Arc builds the Dock menu separately, each time you open it.
4. **Why did no test open it?** "Dock" was ticked off because we had tested *clicking* the icon.
5. **Why didn't we see that the list was incomplete?** Nothing compared it with what Arc has.

## Immediate fixes

- **Done, v0.2.4:** both items work, with a window open and without one.

## Structural fixes

- **Done:** a test opens the Dock menu and presses both items.
- **Done:** a test reads every command from Arc while it runs, and fails for any that is refused without a known reason. It named the same two, plus [Copy](2026-12-22-edit-copy-greyed-out.md).
- **Running:** a list of every way into ArcMod, with a test for each one.

## Details

**Commits:** app `aac4429` and `22d325b`. The names are `createNewWindow` and `createNewIncognitoWindow` (`0x10023d938`).

We looked for the same mistake in Arc's other menus, and they're fine. Help Center, Contact the Team, Boost Gallery, and Record Trace stay off on purpose, because they belong to Arc's own services.
