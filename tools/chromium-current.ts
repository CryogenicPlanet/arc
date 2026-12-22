#!/usr/bin/env bun
// Arc Engine must be on Google's stable Chromium build for Mac, down to the patch release. The release build calls
// `chromiumBehind`; run this file to check by hand:
//   bun tools/chromium-current.ts [<chromium version>]   (default: resources/engine-release.json)
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Google's version history lists the builds Mac stable is serving now, with the share of Macs each gets. Stable is the
// newest one served to at least 10%: below that are early rollouts of the next Chrome and holdbacks of the last (the
// same rule as Cra's scripts/engine-security.py). Being on exactly that build means having every fix it ships.
const releasesUrl = "https://versionhistory.googleapis.com/v1/chrome/platforms/mac/channels/stable/versions/all/releases?filter=endtime=none&pageSize=50";
const wide = 0.1;

type Version = readonly [number, number, number, number];

export const parseVersion = (text: string): Version => {
  const parts = text.trim().split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0)) throw new Error(`not a Chromium version: ${text}`);
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
};

export const compareVersions = (a: Version, b: Version): number => {
  const index = a.findIndex((part, i) => part !== b[i]);
  return index === -1 ? 0 : a[index]! - b[index]!;
};

export type ServingRelease = { readonly version: string; readonly fraction: number };

export const latestStable = (releases: readonly ServingRelease[]): string | undefined =>
  releases
    .filter((release) => release.fraction >= wide)
    .map((release) => release.version)
    .toSorted((a, b) => compareVersions(parseVersion(b), parseVersion(a)))[0];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const fetchServing = async (): Promise<ServingRelease[]> => {
  const response = await fetch(releasesUrl, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Google's version history: HTTP ${response.status}`);
  const body: unknown = await response.json();
  const releases = isRecord(body) && Array.isArray(body.releases) ? (body.releases as unknown[]) : undefined;
  if (!releases) throw new Error("Google's version history: no releases");
  return releases.map((entry) => {
    if (!isRecord(entry) || typeof entry.version !== "string") throw new Error("Google's version history: unexpected release");
    return { version: entry.version, fraction: typeof entry.fraction === "number" ? entry.fraction : 0 };
  });
};

// Returns the version the engine should be on when `version` is older than it, else undefined.
export const chromiumBehind = async (version: string): Promise<string | undefined> => {
  const latest = latestStable(await fetchServing());
  if (!latest) throw new Error("Google's version history shows no stable build serving most Macs");
  return compareVersions(parseVersion(version), parseVersion(latest)) < 0 ? latest : undefined;
};

if (import.meta.main) {
  const version =
    Bun.argv[2] ?? (JSON.parse(readFileSync(join(import.meta.dir, "../resources/engine-release.json"), "utf8")) as { readonly chromium: string }).chromium;
  const latest = await chromiumBehind(version);
  if (latest) {
    console.error(`Chromium ${version} is behind Google's stable ${latest}: bump with arc-engine's ./sync-chromium.sh ${latest}`);
    process.exit(1);
  }
  console.log(`Chromium ${version} is Google's latest stable for Mac`);
}
