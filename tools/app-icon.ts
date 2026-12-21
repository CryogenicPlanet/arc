// ArcMod's own icon (resources/ArcModIcon.png) as an .icns with every size macOS asks for.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

export const writeAppIcon = (output: string): void => {
  const run = (command: readonly string[]): void => {
    const result = Bun.spawnSync([...command], { stdout: "pipe", stderr: "pipe" });
    if (!result.success) throw new Error(`${command.join(" ")}\n${result.stderr.toString()}`);
  };
  const iconset = join(root, "build/ArcModIcon.iconset");
  rmSync(iconset, { recursive: true, force: true });
  mkdirSync(iconset, { recursive: true });
  [16, 32, 128, 256, 512].forEach((size) => [1, 2].forEach((scale) =>
    run(["sips", "-z", `${size * scale}`, `${size * scale}`, join(root, "resources/ArcModIcon.png"),
      "--out", join(iconset, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`)])));
  run(["iconutil", "-c", "icns", iconset, "-o", output]);
  rmSync(iconset, { recursive: true, force: true });
};
