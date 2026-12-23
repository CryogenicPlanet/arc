// Runs a build of an ArcMod release from that release's own source, in a temporary worktree in build/, so it doesn't
// matter what this checkout has on top of the release or changed. The checkout's files, branch and index aren't touched.
import { existsSync, lstatSync, mkdirSync, renameSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { acquireLease } from "./agent-lease";

// Big, not in Git or only in Git LFS, and the same for every version. The worktree gets links to this checkout's.
const shared = ["bin", "build/engines", "build/source", "build/live-tests"] as const;

const isLink = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;

// `command` runs in the worktree and has to leave its result where `staged`, a path in this checkout, would be there.
export const buildFromRelease = async (root: string, tag: string, command: readonly string[], staged: string): Promise<void> => {
  // Two at once would remove each other's worktree.
  const lease = acquireLease("release-build", join(root, "build/locks"));
  const folder = join(root, "build/release-source");
  // Without the checkout's Git hooks, and without the 730 MB of Arc's code in Git LFS.
  const git = (...args: readonly string[]): string | undefined => {
    const result = Bun.spawnSync(["git", "-C", root, "-c", "core.hooksPath=/dev/null", ...args], { env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1" }, stdout: "ignore", stderr: "pipe" });
    return result.success ? undefined : result.stderr.toString().trim();
  };
  const remove = (): void => {
    // The links first, so nothing can follow them to this checkout's own files.
    shared.map((name) => join(folder, name)).filter(isLink).forEach((link) => { unlinkSync(link); });
    git("worktree", "remove", "--force", folder);
    if (!existsSync(folder)) return;
    // Something was still writing there. Git then forgets the worktree only once its folder is gone.
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    git("worktree", "remove", "--force", folder);
  };
  // Ctrl-C, a closed Terminal window or a kill ends the build, and this still cleans up.
  const stopped = new AbortController();
  const stop = (): void => { stopped.abort(); };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  signals.forEach((signal) => { process.on(signal, stop); });
  try {
    remove(); // left by one that was killed with -9
    const problem = git("worktree", "add", "--force", "--detach", folder, tag);
    if (problem !== undefined) throw new Error(`couldn't get the source of ${tag}: ${problem}`);
    shared.forEach((name) => {
      const [own, link] = [join(root, name), join(folder, name)];
      mkdirSync(own, { recursive: true });
      mkdirSync(dirname(link), { recursive: true });
      rmSync(link, { recursive: true, force: true });
      symlinkSync(own, link);
    });
    // A signal is only seen while waiting.
    await Bun.sleep(1);
    if (stopped.signal.aborted) throw new Error("interrupted");
    const code = await Bun.spawn([...command], { cwd: folder, stdin: "inherit", stdout: "inherit", stderr: "inherit", signal: stopped.signal }).exited;
    if (stopped.signal.aborted) throw new Error("interrupted");
    if (code !== 0) throw new Error(`building ${tag} failed`);
    const result = join(folder, relative(root, staged));
    if (!existsSync(result)) throw new Error(`building ${tag} left no app`);
    rmSync(staged, { recursive: true, force: true });
    mkdirSync(dirname(staged), { recursive: true });
    renameSync(result, staged);
  } finally {
    remove();
    signals.forEach((signal) => { process.off(signal, stop); });
    lease.release();
  }
};
