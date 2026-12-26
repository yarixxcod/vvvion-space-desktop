import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const linux = process.platform === "linux";
if (process.platform !== "win32" && !linux) process.exit(0);

const root = fileURLToPath(new URL("../", import.meta.url));
const lock = JSON.parse(await readFile(join(root, `src-tauri/sidecar/sing-box${linux ? ".linux" : ""}.lock.json`)));
const target = join(root, linux ? "src-tauri/binaries/linux/sing-box" : "src-tauri/binaries/sing-box-x86_64-pc-windows-msvc.exe");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
/** GitHub sometimes answers 503 for a moment. What arrives is checked by its SHA-256 anyway. */
async function get(url, what) {
  for (let turn = 1; ; turn += 1) {
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) }).catch((error) => ({ ok: false, status: error.message }));
    if (response.ok) return Buffer.from(await response.arrayBuffer());
    if (turn === 5) throw new Error(`${what} download failed (HTTP ${response.status})`);
    await new Promise((go) => setTimeout(go, turn * 5_000));
  }
}
const rules = JSON.parse(await readFile(join(root, "src-tauri/sidecar/rules.lock.json")));
const ruleDir = join(root, "src-tauri/sidecar/vpn-rules");
await mkdir(ruleDir, { recursive: true });
await Promise.all(rules.map(async (rule) => {
  const path = join(ruleDir, rule.name);
  if (await readFile(path).then((bytes) => hash(bytes) === rule.sha256, () => false)) return;
  const bytes = await get(rule.url, "Rule");
  if (hash(bytes) !== rule.sha256) throw new Error(`Routing rules SHA-256 mismatch: ${rule.name}`);
  await writeFile(path, bytes);
}));
if (await readFile(target).then((bytes) => hash(bytes) === lock.exe_sha256, () => false)) process.exit(0);

const staging = await mkdtemp(join(tmpdir(), "vvvion-sing-box-"));
try {
  const archive = join(staging, linux ? "sing-box.tar.gz" : "sing-box.zip");
  const bytes = await get(lock.url, "sing-box");
  if (hash(bytes) !== lock.sha256) throw new Error("sing-box archive SHA-256 mismatch");
  await writeFile(archive, bytes);
  execFileSync(linux ? "tar" : "tar.exe", ["-xf", archive, "-C", staging], { stdio: "inherit" });
  const binary = await readFile(join(staging, `sing-box-${lock.version}-${linux ? "linux" : "windows"}-amd64`, linux ? "sing-box" : "sing-box.exe"));
  if (hash(binary) !== lock.exe_sha256) throw new Error("sing-box executable SHA-256 mismatch");
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, binary);
  if (linux) await chmod(target, 0o755);
} finally {
  await rm(staging, { recursive: true, force: true });
}
