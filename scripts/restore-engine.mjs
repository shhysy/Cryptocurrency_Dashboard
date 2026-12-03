import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const root = process.cwd();
const a = readFileSync(join(root, "scripts/data/engine-b64/chunk0"), "utf8").trim();
const b = readFileSync(join(root, "scripts/data/engine-b64/chunk1"), "utf8").trim();
const buf = Buffer.from(a + b, "base64");
if (buf.length < 1000 || !buf.toString("utf8").includes("export function evaluateCoin")) {
  console.error("[restore-engine] 备份无效");
  process.exit(1);
}
writeFileSync(join(root, "strategy/engine.ts"), buf);
console.log("[restore-engine] strategy/engine.ts 已恢复", buf.length, "字节");
