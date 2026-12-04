/**
 * 加载公开配置模板 .env.example，再加载项目根目录的私有配置 .env。
 * .env 用于本机 Binance 只读 API 凭证和 SMTP 授权码，已加入 .gitignore。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = resolve(root, ".env.example");
const localConfigPath = resolve(root, ".env");

function parseValue(raw) {
  let value = raw.trim();
  if ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  } else {
    value = value.replace(/\s+#.*$/, "").trim();
  }
  return value;
}

function loadConfigFile(path, override = false, protectedKeys) {
  if (!existsSync(path)) return;
  const source = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (protectedKeys?.has(key)) continue;
    if (!override && process.env[key] !== undefined) continue;
    process.env[key] = parseValue(trimmed.slice(index + 1));
  }
}

if (!existsSync(configPath)) {
  console.error("[config] 找不到项目配置文件 .env.example");
  process.exit(1);
}

// 普通项目配置由 .env.example 提供，启动前设置的系统环境变量优先。
loadConfigFile(configPath);
// Binance 凭证必须来自根目录 .env，不从旧的系统环境变量继承。
delete process.env.BINANCE_API_KEY;
delete process.env.BINANCE_API_SECRET;
// 根目录 .env 中的私有配置覆盖模板值。
loadConfigFile(localConfigPath, true);

// 用户选择浏览器直连方案 A：将 .env 中的 Binance 凭证映射为 NEXT_PUBLIC_*。
// 警告：Next.js 会把这两个值编译进浏览器 bundle，访问者可从浏览器提取。
if (!process.env.NEXT_PUBLIC_BINANCE_API_KEY?.trim()) {
  process.env.NEXT_PUBLIC_BINANCE_API_KEY = process.env.BINANCE_API_KEY?.trim() ?? "";
}
if (!process.env.NEXT_PUBLIC_BINANCE_API_SECRET?.trim()) {
  process.env.NEXT_PUBLIC_BINANCE_API_SECRET = process.env.BINANCE_API_SECRET?.trim() ?? "";
}

console.log(
  "[config] configFile=.env.example privateConfig=.env binanceApiKey=" +
    (process.env.BINANCE_API_KEY?.trim() ? "present" : "missing") +
    " binanceApiSecret=" +
    (process.env.BINANCE_API_SECRET?.trim() ? "present" : "missing") +
    " browserDirect=" +
    (process.env.NEXT_PUBLIC_DIRECT_BINANCE === "1" ? "on" : "off") +
    " browserKeyExposure=accepted-by-config" +
    " mailAuto=" +
    (process.env.MAIL_AUTO === "0" ? "off" : "on") +
    " smtpUser=" +
    (process.env.SMTP_USER?.trim() ? "present" : "missing") +
    " smtpPass=" +
    (process.env.SMTP_PASS?.trim() ? "present" : "missing"),
);

const args = process.argv.slice(2);
if (!args.length) {
  console.error("用法：node scripts/run-with-env.mjs next <dev|build|start>");
  process.exit(1);
}

let command = args[0];
let commandArgs = args.slice(1);
if (command === "next") {
  command = process.execPath;
  commandArgs = [resolve(root, "node_modules/next/dist/bin/next"), ...commandArgs];
} else if (command.endsWith(".mjs") || command.endsWith(".js")) {
  command = process.execPath;
  commandArgs = [resolve(root, command), ...commandArgs];
}

const child = spawn(command, commandArgs, {
  cwd: root,
  env: process.env,
  stdio: "inherit",
  shell: false,
});

child.once("error", (error) => {
  console.error("[启动器] 子进程启动失败：", error.message);
  process.exitCode = 1;
});
child.once("exit", (code, signal) => {
  if (signal) {
    process.exitCode = 1;
    return;
  }
  process.exitCode = code ?? 1;
});
