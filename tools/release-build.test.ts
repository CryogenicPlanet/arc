// Builds a release from a small repository that has moved on since, with a stand-in for the build.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFromRelease } from "./release-build";

const folders: string[] = [];
afterEach(() => { folders.splice(0).forEach((folder) => { rmSync(folder, { recursive: true, force: true }); }); });

const checkout = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "arcmod-release-test-")));
  folders.push(root);
  const git = (...args: readonly string[]): string => {
    const result = Bun.spawnSync(["git", "-C", root, "-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { stderr: "pipe" });
    if (!result.success) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  const write = (file: string, text: string): void => { writeFileSync(join(root, file), text); };
  git("init", "-q", "-b", "master");
  mkdirSync(join(root, "bin"));
  write(".gitignore", "build/\n");
  write("bin/Arc", "Arc, as Git has it");
  write("app.txt", "released");
  git("add", "-A");
  git("commit", "-qm", "release");
  git("tag", "v1.0.0");
  write("app.txt", "newer");
  git("commit", "-qam", "after the release");
  // What the person has going on.
  write("bin/Arc", "Arc itself");
  write("app.txt", "being edited");
  write("untracked.txt", "mine");
  mkdirSync(join(root, "build/engines"), { recursive: true });
  write("build/engines/engine", "downloaded");
  const state = (): string => [git("status", "--porcelain"), git("rev-parse", "HEAD"), git("symbolic-ref", "HEAD"), git("worktree", "list"), git("stash", "list"),
    ...["bin/Arc", "app.txt", "untracked.txt", "build/engines/engine"].map((file) => readFileSync(join(root, file), "utf8"))].join("\n");
  const staged = join(root, "build/.App.staging.app");
  const build = (script: string): Promise<void> => buildFromRelease(root, "v1.0.0", ["/bin/sh", "-c", script], staged);
  return { root, state, staged, build, worktree: join(root, "build/release-source") };
};

test("builds the release and leaves everything else as it was", async () => {
  const { state, staged, build, worktree } = checkout();
  const before = state();
  await build("mkdir -p build/.App.staging.app && cat app.txt bin/Arc build/engines/engine > build/.App.staging.app/made && echo cached > build/engines/next");
  expect(readFileSync(join(staged, "made"), "utf8")).toBe("releasedArc itselfdownloaded");
  expect(state()).toBe(before);
  expect(existsSync(worktree)).toBe(false);
});

test("a build that fails leaves nothing behind, and keeps the last one", async () => {
  const { root, state, staged, build, worktree } = checkout();
  mkdirSync(staged, { recursive: true });
  const before = state();
  await expect(build("mkdir -p build/.App.staging.app; exit 3")).rejects.toThrow("building v1.0.0 failed");
  await expect(build("true")).rejects.toThrow("left no app");
  await expect(buildFromRelease(root, "v9.9.9", ["true"], staged)).rejects.toThrow("couldn't get the source of v9.9.9");
  expect(existsSync(staged)).toBe(true);
  expect(state()).toBe(before);
  expect(existsSync(worktree)).toBe(false);
});

test("a worktree left by a build that was killed doesn't get in the way", async () => {
  const { root, staged, build, worktree } = checkout();
  Bun.spawnSync(["git", "-C", root, "worktree", "add", "--detach", worktree, "v1.0.0"], { stderr: "ignore" });
  writeFileSync(join(worktree, "leftover"), "");
  await build("test ! -e leftover && mkdir -p build/.App.staging.app");
  expect(existsSync(staged)).toBe(true);
  expect(existsSync(worktree)).toBe(false);
});

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  test(`${signal} ends the build and cleans up`, async () => {
    const { root, state, staged, worktree } = checkout();
    const before = state();
    const script = `import { buildFromRelease } from ${JSON.stringify(join(import.meta.dir, "release-build.ts"))};
      await buildFromRelease(${JSON.stringify(root)}, "v1.0.0", ["/bin/sh", "-c", "echo building; exec sleep 60"], ${JSON.stringify(staged)}).catch((error) => { console.log(error.message); process.exit(7); });`;
    const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("building");
    expect(existsSync(worktree)).toBe(true);
    child.kill(signal);
    expect(await child.exited).toBe(7);
    expect(existsSync(worktree)).toBe(false);
    expect(existsSync(staged)).toBe(false);
    expect(state()).toBe(before);
  });
}
