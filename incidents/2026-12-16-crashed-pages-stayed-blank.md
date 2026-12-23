# Crashed pages stayed blank

**SEV-2** · Found by 2026-12-16 · Never in a release · Fixed before v0.2.0

When a page crashed, it stayed blank. Arc shows a message there.

## Why it happened

1. **Why was it blank?** Arc draws that message, and never did.
2. **Why not?** Our engine never told Arc that a page had crashed, or that it was back.
3. **Why?** We had listed those two messages, but never written them.
4. **Why did our test miss it?** It only checked that the browser survives.
5. **Why did they stay unwritten?** Nothing listed which unfinished parts you'd notice.

## What we fixed

- **Done:** Arc is told about both.
- **Done:** a test crashes a page and reloads it.
- **Planned, nobody on it yet:** a list of the engine's unfinished parts that you'd notice.

## Details

**Commits:** engine `188a6b8b`; app `27d8f7a`.
