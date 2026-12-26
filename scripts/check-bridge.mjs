// What the site may say to the program, checked on the script that is given to its page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../src-tauri/src/site-init.js", import.meta.url), "utf8");
const give = (platform, peer) => {
  const sent = [];
  const window = { __TAURI_INTERNALS__: { invoke: (name, { action }) => { sent.push([name, action]); return Promise.resolve(); } }, addEventListener() {}, dispatchEvent() {} };
  runInNewContext(source.replace("__VV_DESKTOP_VERSION__", "0.7.0").replace("__VV_DESKTOP_PLATFORM__", platform).replace("__VV_DESKTOP_PEER__", peer), {
    window, location: { origin: "https://vvvion.space", pathname: "/", search: "" }, document: { addEventListener() {} }, history: { pushState() {}, replaceState() {} }, navigator: {}, setTimeout() {}, setInterval() {}, Event: class {}, Promise, JSON, Math, Number,
  });
  return { bridge: window.VvvionDesktop, sent };
};
const linux = give("linux", "1"), windows = give("windows", "");
assert.ok(linux.bridge.has("peer") && !windows.bridge.has("peer"), "only Linux has an engine of calls of its own");
for (const { bridge, sent } of [linux, windows]) {
  assert.ok(bridge.has("bars") && bridge.has("call"));
  await bridge.bars({ tab: "chat" });
  await bridge.call(null);
  assert.deepEqual(JSON.parse(JSON.stringify(sent.slice(-2))), [["site_bridge", { type: "bars", state: { tab: "chat" } }], ["site_bridge", { type: "call", state: null }]]);
  assert.equal(await bridge.peer("open"), false, "only a described action passes");
}
console.log("bridge checks passed");
