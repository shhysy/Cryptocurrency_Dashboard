/**
 * 从仓库内分片恢复 lib/binance.ts（避免远程残缺文件）。
 * 由 npm run dev / trader 自动调用，也可手动: node scripts/restore-binance.mjs
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const partsDir = resolve(root, "scripts", "data", "binance-parts");
const out = resolve(root, "lib", "binance.ts");

function fromParts() {
  if (!existsSync(partsDir)) return null;
  const files = readdirSync(partsDir)
    .filter((f) => /^binance\.part\d+$/.test(f))
    .sort((a, b) => Number(a.replace(/\D/g, "")) - Number(b.replace(/\D/g, "")));
  if (files.length === 0) return null;
  return files.map((f) => readFileSync(join(partsDir, f), "utf8")).join("");
}

async function fromHistory() {
  const url =
    "https://raw.githubusercontent.com/shhysy/Cryptocurrency_Dashboard/1f75c67861d1cf68b61eab2d84cf126e27db0e74/lib/binance.ts";
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
  return await res.text();
}

let text = fromParts();
if (!text) {
  console.log("本地分片不存在，尝试从历史提交下载…");
  text = await fromHistory();
}

if (!text.includes("export const accountEnabled") || !text.includes("submitTraderSpotLimitOrder")) {
  throw new Error("恢复内容不完整，已中止");
}
if (text.includes("RESTORE_FROM_BLOB") || text.trim() === "PLACEHOLDER") {
  throw new Error("恢复内容仍是占位符，已中止");
}

writeFileSync(out, text, "utf8");
console.log(`已恢复 ${out}（${text.split(/\r?\n/).length} 行）`);
