/**
 * 恢复完整 lib/binance.ts
 * 1) scripts/data/binance-b64/ 分片（若完整）
 * 2) 否则从 GitHub 历史提交下载
 * npm run dev / trader 会自动执行
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const b64Dir = resolve(root, "scripts", "data", "binance-b64");
const out = resolve(root, "lib", "binance.ts");

function validate(text) {
  if (!text.includes("export const accountEnabled") || !text.includes("submitTraderSpotLimitOrder")) {
    throw new Error("恢复内容不完整");
  }
  if (text.includes("RESTORE_FROM_BLOB") || text.trim() === "PLACEHOLDER") {
    throw new Error("恢复内容仍是占位符");
  }
}

function fromB64Parts() {
  if (!existsSync(b64Dir)) return null;
  const files = readdirSync(b64Dir)
    .filter((f) => /^chunk\d+$/.test(f))
    .sort();
  if (files.length < 10) return null; // 需要完整 10 片
  try {
    const b64 = files.map((f) => readFileSync(join(b64Dir, f), "utf8").trim()).join("");
    const text = Buffer.from(b64, "base64").toString("utf8");
    validate(text);
    return text;
  } catch {
    return null;
  }
}

async function fromHistory() {
  const url =
    "https://raw.githubusercontent.com/shhysy/Cryptocurrency_Dashboard/1f75c67861d1cf68b61eab2d84cf126e27db0e74/lib/binance.ts";
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
  const text = await res.text();
  validate(text);
  return text;
}

let text = fromB64Parts();
if (!text) {
  console.log("[restore-binance] 使用历史提交下载完整 binance.ts …");
  text = await fromHistory();
}
mkdirSync(resolve(root, "lib"), { recursive: true });
writeFileSync(out, text, "utf8");
console.log(`[restore-binance] 已写入 ${out}（${text.split(/\r?\n/).length} 行）`);
