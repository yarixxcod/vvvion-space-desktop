import { readFileSync } from "node:fs";

import "./check-webview-isolation.mjs";
import "./check-account-sync.mjs";
import "./check-bridge.mjs";
import "./release-notes.mjs";
const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version;
const pkg = JSON.parse(readFileSync("package.json", "utf8")).version;
const cargoText = readFileSync("Cargo.toml", "utf8");
const cargo = cargoText.match(/\[workspace\.package\][\s\S]*?^version = "([^"]+)"/m)?.[1];
if (!conf || conf !== pkg || pkg !== cargo) {
  console.error(`version mismatch tauri=${conf} package=${pkg} cargo=${cargo}`);
  process.exit(1);
}
if (process.env.GITHUB_REF_TYPE === "tag") {
  const tag = process.env.GITHUB_REF_NAME;
  if (tag !== `v${conf}`) {
    console.error(`tag ${tag} does not match v${conf}`);
    process.exit(1);
  }
}
const signedBranch = process.env.GITHUB_REF_NAME?.match(/^build\/(\d+\.\d+\.\d+)-signed$/);
if (signedBranch && signedBranch[1] !== conf) {
  throw new Error(`signed branch version ${signedBranch[1]} does not match ${conf}`);
}
console.log(`versions match: ${conf}`);
