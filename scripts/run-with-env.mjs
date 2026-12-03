/**
 * 加载仓库唯一普通配置文件 .env.example，再启动 Next.js。
 * 系统环境变量优先；API Key/Secret 与 SMTP_PASS 仅允许来自进程环境。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = resolve(root, ".env.example");
const processOnly = new Set(["BINANCE_API_KEY", "BINANCE_API_SECRET", "SMTP_PASS"]);

if (!existsSync(configPath)) {
  console.error("[config] 找不到项目配置文件 .env.example");
  process.exit(1);
}

const source = readFileSync(configPath, "utf8").replace(/^\uFEFF/, "");
for (const line of source.split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) continue;
  const index = trimmed.indexOf("=");
  if (index <= 0) continue;
  const key = trimmed.slice(0, index).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || processOnly.has(key)) continue;
  if (process.env[key] !== undefined) continue;
  let value = trimmed.slice(index + 1).trim();
  if ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  } else {
    value = value.replace(/\s+#.*$/, "").trim();
  }
  process.env[key] = value;
}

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
