/**
 * 统一加载仓库唯一配置模板 .env.example，并执行本地命令。
 * 非敏感业务配置只从 .env.example 读取；当前进程/系统环境变量优先。
 * API Key/Secret 与全部邮件配置只从系统环境变量读取，绝不从配置文件读取。
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const templatePath = resolve(root, ".env.example");
const PROCESS_ONLY_ENV_KEYS = new Set([
  "BINANCE_API_KEY", "BINANCE_API_SECRET",
  "BINANCE_TESTNET_API_KEY", "BINANCE_TESTNET_API_SECRET",
  "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS",
  "MAIL_FROM", "MAIL_TO", "MAIL_AUTO", "MAIL_REQUIRE_STABLE",
  "MAIL_COOLDOWN_HOURS", "MAIL_MIN_SCORE_CORE", "MAIL_MIN_SCORE_ALT",
  "TRADE_FILL_MAIL_ENABLED", "TRADER_ALERT_MAIL_ENABLED",
]);

function isProcessOnlyKey(key) {
  return PROCESS_ONLY_ENV_KEYS.has(key) ||
    key.startsWith("SMTP_") ||
    key.startsWith("MAIL_");
}

function parseTemplate(path) {
  const values = {};
  if (!existsSync(path)) return values;
  const source = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  for (const line of source.split(/\r?\n/)) {
    let trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("export ")) trimmed = trimmed.slice(7).trim();
    const i = trimmed.indexOf("=");
    if (i <= 0) continue;
    const key = trimmed.slice(0, i).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || isProcessOnlyKey(key)) continue;
    let value = trimmed.slice(i + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "").trim();
    values[key] = value;
  }
  return values;
}

if (!existsSync(templatePath)) {
  console.error("找不到唯一配置模板 .env.example");
  process.exit(1);
}
const defaults = parseTemplate(templatePath);
for (const [key, value] of Object.entries(defaults)) {
  if (process.env[key] === undefined || process.env[key] === "") process.env[key] = value;
}

const mode = process.env.AUTO_TRADE_MODE ?? "off";
const spot = process.env.BINANCE_SPOT_ENVIRONMENT ?? "testnet";
if (spot !== "testnet" && spot !== "production") {
  console.error("BINANCE_SPOT_ENVIRONMENT 只能是 testnet 或 production，已拒绝启动");
  process.exit(1);
}
const useTestnet = spot === "testnet";
const keyName = useTestnet ? "BINANCE_TESTNET_API_KEY" : "BINANCE_API_KEY";
const secretName = useTestnet ? "BINANCE_TESTNET_API_SECRET" : "BINANCE_API_SECRET";
const keyPresent = Boolean(process.env[keyName]?.trim());
const secretPresent = Boolean(process.env[secretName]?.trim());
console.log(
  `[config] mode=${mode} spot=${spot} account=${process.env.ENABLE_ACCOUNT === "1" ? "on" : "off"} ` +
  `apiKey=${keyPresent ? "present" : "missing"} apiSecret=${secretPresent ? "present" : "missing"} ` +
  `credentialSource=process-environment emailConfigSource=process-environment configFile=.env.example`,
);

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("用法: node scripts/run-with-env.mjs <命令> [参数...]");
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
  cwd: root, env: process.env, stdio: "inherit", shell: false,
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
