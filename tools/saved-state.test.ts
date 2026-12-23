import { expect, test } from "bun:test";
import { stateFolders } from "./live/saved-state";

const app = (signingIdentifier: string, more = {}) => ({ protected: { hasPlatformStatus: false, signingIdentifier, ...more } });
const [everyday, signed, adHoc, agent] = ["0D5DBBE0-240B-4226-8BE6-4BDA25C06FED", "0E2DB892-5A32-4ED2-995E-A387AD7E5A6D", "0E9DBBDA-C02D-4E9F-AB0C-8300ABD48B27", "0F20C7F9-CBBA-449E-A04C-67FF55589576"];
const mine = "company.thebrowser.Browser.mod";
const list = [app(mine), everyday, app(`${mine}.validation`, { teamIdentifier: "T" }), signed, app(`${mine}.validation`), adHoc, app(`${mine}.agent.validation`), agent];

test("only the test app's saved windows are forgotten, for each way it was signed", () => {
  expect(stateFolders(list, `${mine}.validation`)).toEqual([`${signed}.savedState`, `${adHoc}.savedState`]);
});

test("a list it doesn't know, or a folder that isn't one, gives nothing", () => {
  for (const odd of [undefined, {}, [app(`${mine}.validation`)], [app(`${mine}.validation`), "../.."], [app(`${mine}.validation`), ""],
    [app(`${mine}.validation`), signed, app(mine)], [signed, app(`${mine}.validation`), adHoc, app(mine)]]) expect(stateFolders(odd, `${mine}.validation`)).toEqual([]);
});
