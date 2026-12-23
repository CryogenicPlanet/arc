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

Then answer both of these:

**Why not sooner:** how long it had been out, and why our tests missed it.

**Finding the cause took** how long, and why. If it was slow, say what we should have asked or looked at first.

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

What makes the next one rarer, shorter and smaller. Every weakness you wrote down above needs an answer here, or a reason why not. Leave out a heading only if there's nothing to improve.

### Stop it from happening

Answers the five whys. At least one test that fails without the fix.

- **Done:** …

### Notice it sooner

Answers who found it, and how long it was out.

- **Running:** …

### Find the cause faster

Answers why the cause took so long: a log line, a clearer error, better questions.

- **Planned:** …

### Do less harm

Answers who was affected: an off switch, repairing itself, an update that still arrives.

- **Planned:** …

## Details

Optional. Commits, addresses in Arc's code, tables, timelines, and anything that isn't proven.
