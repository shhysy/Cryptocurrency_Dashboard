/**
 * 加载项目唯一配置 .env.example，再执行子命令。
 * - 不使用 node --env-file（会进 NODE_OPTIONS 导致报错）
 * - 已存在的系统环境变量优先（币安 Key 等）
 *
 * 用法: node scripts/run-with-env.mjs <命令> [参数...]
 * 例:   node scripts/run-with-env.mjs next dev
 *       node scripts/run-with-env.mjs scripts/trader.mjs
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = resolve(root, ".env.example");

function loadEnvExample() {
  if (!existsSync(envPath)) {
    console.error("找不到配置文件 .env.example");
    process.exit(1);
  }
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const i = trimmed.indexOf("=");
    const key = trimmed.slice(0, i).trim();
    let val = trimmed.slice(i + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    // 系统环境变量优先，不覆盖已有 Key
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

loadEnvExample();

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("用法: node scripts/run-with-env.mjs <命令> [参数...]");
  process.exit(1);
}

let command = args[0];
let commandArgs = args.slice(1);

// next → 调用本地 next 二进制
if (command === "next") {
  const nextBin = resolve(root, "node_modules/next/dist/bin/next");
  command = process.execPath;
  commandArgs = [nextBin, ...commandArgs];
} else if (command.endsWith(".mjs") || command.endsWith(".js")) {
  const script = resolve(root, command);
  command = process.execPath;
  commandArgs = [script, ...commandArgs];
}

const child = spawn(command, commandArgs, {
  cwd: root,
  env: process.env,
  stdio: "inherit",
  shell: false,
});

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
