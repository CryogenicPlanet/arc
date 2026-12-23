# Scrolling was slower than in Arc

**SEV-2** · Found by 2026-12-16 · Never in a release · Fixed before v0.2.0

Scrolling felt slower than in Arc on a busy site.

## Detection

**The maintainer reported it,** on one busy site.

## Who is affected

**The maintainer only,** because that engine was never in a release. Any heavy page would have shown it.

## Five whys

1. **Why was it slow?** That engine was built without Chromium's release optimizations.
2. **Why?** They take hours and a lot of memory.
3. **Why didn't we say so?** It was in our notes, but not in what we said about the build.

## Immediate fixes

- **Done:** the everyday ArcMod and every release get the optimized engine.

## Structural fixes

- **Done:** we compare scrolling with Arc's engine.
