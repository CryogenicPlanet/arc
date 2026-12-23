# Scrolling was slower than in Arc

**SEV-2** · Found by 2026-12-16 · Never in a release · Fixed before v0.2.0

Scrolling felt slower than in Arc on a busy site.

## Who it affected

The maintainer, while trying out our engine.

## Why it happened

1. **Why was it slow?** That engine was built without Chromium's release optimizations.
2. **Why?** They take hours and a lot of memory.
3. **Why didn't we say so?** It was in our notes, but not in what we said about the build.

## What we fixed

- **Done:** the everyday ArcMod and every release get the optimized engine.
- **Done:** we compare scrolling with Arc's engine.
