import { readFileSync } from "node:fs";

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
console.log(`versions match: ${conf}`);
