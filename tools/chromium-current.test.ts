import { expect, test } from "bun:test";
import { compareVersions, latestStable, parseVersion } from "./chromium-current";

const releases = [
  { version: "159.0.8154.113", milestone: 159 },
  { version: "160.0.8195.45", milestone: 160 },
  { version: "159.0.8154.59", milestone: 159 },
];
const dates = new Map([
  [159, new Date("2026-12-01T00:00:00Z")],
  [160, new Date("2027-01-05T00:00:00Z")],
]);

test("compares versions part by part, not as text", () => {
  expect(compareVersions(parseVersion("159.0.8154.59"), parseVersion("159.0.8154.113"))).toBeLessThan(0);
  expect(compareVersions(parseVersion("160.0.1.0"), parseVersion("159.0.9999.9"))).toBeGreaterThan(0);
  expect(compareVersions(parseVersion("159.0.8154.113"), parseVersion("159.0.8154.113"))).toBe(0);
  expect(() => parseVersion("159.0.8154")).toThrow();
});

test("an early-stable milestone doesn't count before its stable date", () => {
  expect(latestStable(releases, dates, new Date("2026-12-21T00:00:00Z"))).toBe("159.0.8154.113");
});

test("a milestone counts once its stable date comes", () => {
  expect(latestStable(releases, dates, new Date("2027-01-05T12:00:00Z"))).toBe("160.0.8195.45");
});
