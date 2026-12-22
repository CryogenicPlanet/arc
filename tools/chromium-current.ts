#!/usr/bin/env bun
// Arc Engine must be on Google's latest stable Chromium for Mac, down to the patch release. The release build calls
// `chromiumBehind`; run this file to check by hand:
//   bun tools/chromium-current.ts [<chromium version>]   (default: resources/engine-release.json)
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dash = "https://chromiumdash.appspot.com";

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

export type StableRelease = { readonly version: string; readonly milestone: number };

// The newest version Google ships to everyone: the newest release of the newest milestone whose stable date has come.
// An early-stable milestone (a small share of users before its stable date) doesn't count yet.
export const latestStable = (releases: readonly StableRelease[], stableDates: ReadonlyMap<number, Date>, now: Date): string | undefined =>
  releases
    .filter((release) => {
      const date = stableDates.get(release.milestone);
      return date !== undefined && date.getTime() <= now.getTime();
    })
    .map((release) => release.version)
    .toSorted((a, b) => compareVersions(parseVersion(b), parseVersion(a)))[0];

const getJson = async (url: string): Promise<unknown> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const fetchStable = async (): Promise<StableRelease[]> => {
  const body = await getJson(`${dash}/fetch_releases?channel=Stable&platform=Mac&num=30`);
  if (!Array.isArray(body)) throw new Error("chromiumdash releases: expected a list");
  return body.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.version !== "string" || typeof entry.milestone !== "number") throw new Error("chromiumdash releases: unexpected entry");
    return { version: entry.version, milestone: entry.milestone };
  });
};

const fetchStableDate = async (milestone: number): Promise<Date | undefined> => {
  const body = await getJson(`${dash}/fetch_milestone_schedule?mstone=${milestone}`);
  const entry = isRecord(body) && Array.isArray(body.mstones) ? (body.mstones[0] as unknown) : undefined;
  if (!isRecord(entry) || typeof entry.stable_date !== "string") return undefined;
  return new Date(`${entry.stable_date}Z`);
};

// Returns the version the engine should be on when `version` is older than it, else undefined.
export const chromiumBehind = async (version: string, now = new Date()): Promise<string | undefined> => {
  const releases = await fetchStable();
  const milestones = [...new Set(releases.map((release) => release.milestone))];
  const dates = new Map<number, Date>();
  for (const milestone of milestones) {
    const date = await fetchStableDate(milestone);
    if (date) dates.set(milestone, date);
  }
  const latest = latestStable(releases, dates, now);
  if (!latest) throw new Error("chromiumdash lists no stable Mac release");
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
