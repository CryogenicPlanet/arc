#!/usr/bin/env bun
// bun tools/live/fairplay/fetch.ts   Gets the streams that run.ts plays into build/fairplay-vectors/ (15 MB): the start of
// Axinom's public H.264 test film, protected and not, with the certificate and license token their README publishes.
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const folder = join(import.meta.dir, "../../../build/fairplay-vectors");
const streams = "https://media.axprod.net/TestVectors/Cmaf";
const get = async (url: string, bytes?: number): Promise<Response> => {
  const reply = await fetch(url, bytes === undefined ? {} : { headers: { range: `bytes=0-${bytes}` } });
  if (!reply.ok) throw new Error(`${reply.status} for ${url}`);
  return reply;
};

const readme = await (await get("https://raw.githubusercontent.com/Axinom/public-test-vectors/master/README.md")).text();
// The player links hold it: …protected_1080p_h264_cbcs/manifest.m3u8&license=<FairPlay server>&token=<token>
const line = readme.split("\n").find((text) => text.startsWith("CMAF |")) ?? "";
const token = /drm-fairplay-licensing\.axprod\.net\/AcquireLicense&token=(eyJ[\w-]+\.[\w-]+\.[\w-]+)/.exec(decodeURIComponent(decodeURIComponent(line)))?.[1];
if (token === undefined) throw new Error("Axinom's README no longer has the FairPlay token where it was");

for (const [name, source] of [["p", "protected_1080p_h264_cbcs"], ["c", "clear_1080p_h264"]] as const) {
  mkdirSync(join(folder, name), { recursive: true });
  for (const [file, bytes] of [["video-H264-720-2100k-video-avc1.mp4", 6_500_000], ["audio-en-audio-en-mp4a.mp4", 1_200_000]] as const)
    await Bun.write(join(folder, name, file), await get(`${streams}/${source}/${file}`, bytes));
}
await Bun.write(join(folder, "token.txt"), token);
// Last: run.ts takes this one to mean that everything is there.
await Bun.write(join(folder, "fairplay.cer"), await get("https://tools.axinom.com/FPScert/fairplay.cer"));
console.log(`the test streams are in ${folder}`);
