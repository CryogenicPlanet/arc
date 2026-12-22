import { expect, test } from "bun:test";
import { compareVersions, latestStable, parseVersion } from "./chromium-current";

test("compares versions part by part, not as text", () => {
  expect(compareVersions(parseVersion("159.0.8154.59"), parseVersion("159.0.8154.113"))).toBeLessThan(0);
  expect(compareVersions(parseVersion("160.0.1.0"), parseVersion("159.0.9999.9"))).toBeGreaterThan(0);
  expect(compareVersions(parseVersion("159.0.8154.113"), parseVersion("159.0.8154.113"))).toBe(0);
  expect(() => parseVersion("159.0.8154")).toThrow();
});

// What Google served Macs on 21 Dec 2026.
const serving = [
  { version: "159.0.8154.113", fraction: 0.99 },
  { version: "159.0.8154.109", fraction: 0.005 },
  { version: "160.0.8195.44", fraction: 0.005 },
  { version: "160.0.8195.45", fraction: 0 },
  { version: "158.0.8127.110", fraction: 0 },
];

test("early rollouts of the next Chrome and holdbacks don't count", () => {
  expect(latestStable(serving)).toBe("159.0.8154.113");
});

test("the next Chrome counts once it serves a tenth of Macs", () => {
  expect(latestStable([...serving, { version: "160.0.8195.50", fraction: 0.1 }])).toBe("160.0.8195.50");
});
