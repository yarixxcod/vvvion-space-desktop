import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const config = JSON.parse(read("src-tauri/tauri.conf.json"));
const app = read("src-tauri/src/lib.rs");
const bridge = read("src-tauri/src/site-init.js");
assert.equal(config.app.security.freezePrototype, false);
assert.doesNotMatch(app.slice(app.indexOf("fn site_webview"), app.indexOf("fn local_webview")), /freeze\(Object\.prototype\)/);
assert.doesNotMatch(bridge, /freeze\(Object\.prototype\)/);
assert.match(app.slice(app.indexOf("fn local_webview")), /freeze\(Object\.prototype\)/);
assert.match(app.slice(app.indexOf("fn build_tray_popup"), app.indexOf("fn show_tray_popup")), /freeze\(Object\.prototype\)/);

// The site is allowed to override a prototype method on its own instances.
const siteBehavior = '"use strict"; class SiteModel {} const model = new SiteModel(); model.valueOf = () => 42; model.valueOf()';
assert.equal(runInNewContext(siteBehavior), 42);
assert.throws(() => runInNewContext('Object.freeze(Object.prototype); ' + siteBehavior.replace('"use strict"; ', '' ).replace('model.valueOf = () => 42;', '(() => { "use strict"; model.valueOf = () => 42; })();')), /read only property 'valueOf'/);
console.log("WebView isolation checks passed");
