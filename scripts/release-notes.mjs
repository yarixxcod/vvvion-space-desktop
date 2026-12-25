// The section of the changelog for this version: it becomes the text of the GitHub
// release, and from there the "Что нового" block in the app.
import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const text = readFileSync("docs/CHANGELOG-RU.md", "utf8");
const start = text.search(new RegExp(`^## ${version.replaceAll(".", "\\.")}\\s*$`, "m"));
if (start < 0) throw new Error(`docs/CHANGELOG-RU.md has no section ${version}`);
const body = text.slice(text.indexOf("\n", start) + 1).split(/^## /m)[0].trim();
if (!body) throw new Error(`the section ${version} is empty`);
console.log(body);
