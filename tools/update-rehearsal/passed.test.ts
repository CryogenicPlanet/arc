import { expect, test } from "bun:test";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { record, rehearsalMissing, updaterChanges, updaterFiles } from "./passed";

const root = join(import.meta.dir, "../..");

test("a release waits until both updaters were run since the last change to one of them", () => {
  const copy = mkdtempSync(join(tmpdir(), "arcmod-rehearsal-test-"));
  try {
    updaterFiles.forEach((file) => { cpSync(join(root, file), join(copy, file)); });
    expect(rehearsalMissing(copy)).toContain("never");
    mkdirSync(join(copy, "resources"));
    writeFileSync(join(copy, record), JSON.stringify({ updater: updaterChanges(copy) }));
    expect(rehearsalMissing(copy)).toBeUndefined();
    appendFileSync(join(copy, "site/install.sh"), "\n# changed\n");
    expect(rehearsalMissing(copy)).toContain("an updater changed");
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
