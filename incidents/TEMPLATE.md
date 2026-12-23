# What you'd have noticed, in one line

**SEV-?** · Found YYYY-MM-DD · In v?.?.? to v?.?.? · Fixed in v?.?.?

Two or three sentences: what broke, and what you couldn't do.

## Detection

Start with one of these, in bold, then say how it went:

- **Automated test.** Which one.
- **Our own review.** What we were looking at.
- **Crash report.**
- **The maintainer reported it.**
- **Another user reported it.**
- **GitHub issue.** Link it.

If a person found it first, say why our tests didn't.

## Who is affected

Start with an estimate in bold: **Everyone**, **Many people**, **Some people**, **Few people**, or **Nobody that we know of**.

ArcMod has no analytics, so work it out from the steps. List what you have to do or have set up to get there. The more unusual the steps, the fewer people. Don't make up numbers.

**Workaround:** what to do until it's fixed, or "none".

## Five whys

1. **Why did it happen?** One or two sentences each, with no function names.
2. **Why?**
3. **Why?**
4. **Why?**
5. **Why?** The last one should be something we can change, not just the bug itself. Don't invent an answer. If you don't know, say so.

## Immediate fixes

What makes it work again. Mark each one **Done**, **Running**, or **Planned**, with the version.

- **Done, v?.?.?:** …

## Structural fixes

What stops this *kind* of problem from coming back, not only this bug. At least one is a test that fails without the fix.

- **Done:** …

## Details

Optional. Commits, addresses in Arc's code, tables, timelines, and anything that isn't proven.
