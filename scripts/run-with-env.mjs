/**
 * 加载仓库公开配置模板 .env.example，再加载本机私有邮件配置 .env.local。
 * 系统环境变量优先；币安 API Key/Secret 仅允许来自进程环境。
 * .env.local 已被 Git 忽略，只读取 SMTP_HOST/PORT/USER/PASS 与 MAIL_FROM/TO。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = resolve(root, ".env.example");
const localConfigPath = resolve(root, ".env.local");
const processOnly = new Set(["BINANCE_API_KEY", "BINANCE_API_SECRET"]);
const localMailKeys = new Set(["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "MAIL_FROM", "MAIL_TO"]);
const inheritedEnvKeys = new Set(Object.keys(process.env));

function parseValue(raw: string) {
  let value = raw.trim();
  if ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  } else {
    value = value.replace(/\s+#.*$/, "").trim();
  }
  return value;
}

function loadConfigFile(
  path: string,
  allowedKeys?: Set<string>,
  override = false,
  protectedKeys?: Set<string>,
) {
  if (!existsSync(path)) return;
  const source = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (allowedKeys && !allowedKeys.has(key)) continue;
    if (processOnly.has(key) || protectedKeys?.has(key)) continue;
    if (!override && process.env[key] !== undefined) continue;
    process.env[key] = parseValue(trimmed.slice(index + 1));
  }
}

if (!existsSync(configPath)) {
  console.error("[config] 找不到项目配置文件 .env.example");
  process.exit(1);
}

// 普通项目配置由 .env.example 提供，原有系统环境变量优先。
loadConfigFile(configPath);
// 本机私有邮件配置可覆盖模板值，但不能覆盖启动前已设置的系统环境变量。
loadConfigFile(localConfigPath, localMailKeys, true, inheritedEnvKeys);

console.log(
  `[config] configFile=.env.example mailAuto=${process.env.MAIL_AUTO === "0" ? "off" : "on"} ` +
  `smtpUser=${process.env.SMTP_USER?.trim() ? "present" : "missing"} ` +
  `smtpPass=${process.env.SMTP_PASS?.trim() ? "present" : "missing"}`,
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
