// How the app reads the VPN plan of the account from the site, with the site replaced.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync("src-tauri/src/vpn/account.js", "utf8").trim();
async function answer(fetched) {
  let sent;
  globalThis.location = { origin: "https://vvvion.space" };
  globalThis.document = { querySelectorAll: () => [] };
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (_, message) => { sent = message.action.response; } } };
  globalThis.fetch = async (url) => (assert.equal(url, "/api/app/connect-plan"), fetched());
  await (0, eval)(`(${source})`)("challenge");
  return sent;
}
const json = (status, body) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
const plan = { token: "a".repeat(32), active: true, blocked: false, until: "2027-01-14T00:00:00Z", uploadBytes: 1, downloadBytes: 2, trafficBytes: 3 };
assert.deepEqual(await answer(json(200, plan)), { state: "plan", token: plan.token, active: true, blocked: false, quota: { upload: 1, download: 2, total: 3, expire: 1799884800 } });
assert.deepEqual(await answer(json(200, { token: null, active: false, blocked: false, until: null })), { state: "none" });
assert.deepEqual(await answer(json(401, { code: "unauthorized" })), { state: "guest" });
assert.deepEqual(await answer(json(200, { ...plan, token: "<script>" })), { state: "unavailable", reason: "bad_payload" });
// A site without the address goes the old way.
assert.equal((await answer(() => new Response("<html>", { headers: { "content-type": "text/html" } }))).reason, "no_chunk");
console.log("account sync checks passed");
