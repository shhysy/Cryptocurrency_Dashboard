/**
 * 加载本机 .env，并以 .env.example 作为缺省模板，再执行子命令。
 * 优先级：当前进程/系统环境变量 > .env > .env.example。
 * 真实 API Key/Secret 只放在本机 .env，不要提交到 GitHub。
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
const examplePath = resolve(root, ".env.example");
const localEnvPath = resolve(root, ".env");

function parseEnvFile(path) {
  const values = {};
  if (!existsSync(path)) return values;

  for (const line of readFileSync(path, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    let trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("export ")) trimmed = trimmed.slice(7).trim();
    const i = trimmed.indexOf("=");
    if (i <= 0) continue;

    const key = trimmed.slice(0, i).trim();
    let value = trimmed.slice(i + 1).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "").trim();
    }
    values[key] = value;
  }
  return values;
}

function loadEnvironment() {
  if (!existsSync(examplePath)) {
    console.error("找不到配置模板 .env.example");
    process.exit(1);
  }

  const defaults = parseEnvFile(examplePath);
  const local = parseEnvFile(localEnvPath);
  const keys = new Set([...Object.keys(defaults), ...Object.keys(local)]);

  for (const key of keys) {
    // 不覆盖启动进程已有的系统环境变量；其次使用本机 .env，最后才用模板默认值。
    if (process.env[key] !== undefined && process.env[key] !== "") continue;
    if (Object.prototype.hasOwnProperty.call(local, key)) {
      process.env[key] = local[key];
    } else if (Object.prototype.hasOwnProperty.call(defaults, key)) {
      process.env[key] = defaults[key];
    }
  }

  const mode = process.env.AUTO_TRADE_MODE ?? "off";
  const spot = process.env.BINANCE_SPOT_ENVIRONMENT ?? "unknown";
  const accountEnabled = process.env.ENABLE_ACCOUNT === "1";
  const testnet = spot === "testnet";
  const keyPresent = Boolean(testnet ? process.env.BINANCE_TESTNET_API_KEY : process.env.BINANCE_API_KEY);
  const secretPresent = Boolean(testnet ? process.env.BINANCE_TESTNET_API_SECRET : process.env.BINANCE_API_SECRET);
  console.log(
    `[config] mode=${mode} spot=${spot} account=${accountEnabled ? "on" : "off"} ` +
    `apiKey=${keyPresent ? "present" : "missing"} apiSecret=${secretPresent ? "present" : "missing"} ` +
    `localEnvFile=${existsSync(localEnvPath) ? "present" : "missing"}`,
  );
}

loadEnvironment();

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
