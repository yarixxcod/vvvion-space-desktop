import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") process.exit(0);

const root = fileURLToPath(new URL("../", import.meta.url));
const lock = JSON.parse(await readFile(join(root, "src-tauri/sidecar/sing-box.lock.json")));
const target = join(root, "src-tauri/binaries/sing-box-x86_64-pc-windows-msvc.exe");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const rules = JSON.parse(await readFile(join(root, "src-tauri/sidecar/rules.lock.json")));
const ruleDir = join(root, "src-tauri/sidecar/vpn-rules");
await mkdir(ruleDir, { recursive: true });
await Promise.all(rules.map(async (rule) => {
  const path = join(ruleDir, rule.name);
  if (await readFile(path).then((bytes) => hash(bytes) === rule.sha256, () => false)) return;
  const response = await fetch(rule.url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Rule download failed (HTTP ${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (hash(bytes) !== rule.sha256) throw new Error(`Routing rules SHA-256 mismatch: ${rule.name}`);
  await writeFile(path, bytes);
}));
if (await readFile(target).then((bytes) => hash(bytes) === lock.exe_sha256, () => false)) process.exit(0);

const staging = await mkdtemp(join(tmpdir(), "vvvion-sing-box-"));
try {
  const archive = join(staging, "sing-box.zip");
  const response = await fetch(lock.url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`sing-box download failed (HTTP ${response.status})`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (hash(bytes) !== lock.sha256) throw new Error("sing-box archive SHA-256 mismatch");
  await writeFile(archive, bytes);
  execFileSync("tar.exe", ["-xf", archive, "-C", staging], { stdio: "inherit" });
  const binary = await readFile(join(staging, `sing-box-${lock.version}-windows-amd64`, "sing-box.exe"));
  if (hash(binary) !== lock.exe_sha256) throw new Error("sing-box executable SHA-256 mismatch");
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, binary);
} finally {
  await rm(staging, { recursive: true, force: true });
}
