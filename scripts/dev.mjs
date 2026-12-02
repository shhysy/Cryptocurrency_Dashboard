/**
 * 单命令开发启动器：同时启动 Next.js 看板与本地 Trader。
 * 环境变量由 run-with-env.mjs 统一加载；两个子进程共享同一份配置。
 */
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const root = process.cwd();
const mode = process.env.AUTO_TRADE_MODE ?? "off";
const nextBin = resolve(root, "node_modules", "next", "dist", "bin", "next");
const children = new Map();
let stopping = false;
let exitCode = 0;

function start(name, args) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: process.env,
    stdio: "inherit",
    windowsHide: false,
  });
  children.set(name, child);
  child.once("error", (error) => {
    console.error(`[${name}] 子进程启动失败：${error.message}`);
    exitCode = 1;
    void shutdown();
  });
  child.once("exit", (code, signal) => {
    children.delete(name);
    if (stopping) return;
    // Trader因STOP熔断文件或AUTO_TRADE_MODE=off而正常退出时，不应连带关闭Next看板。
    if (name === "trader" && code === 0 && !signal) {
      console.warn("[trader] 已正常退出；看板继续运行。若需恢复自动交易，请先处理STOP原因并重新启动。");
      return;
    }
    console.error(
      `[${name}] 子进程意外退出 code=${code ?? "null"} signal=${signal ?? "none"}；正在停止其他服务。`,
    );
    exitCode = code && code !== 0 ? code : 1;
    void shutdown();
  });
  return child;
}

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  const active = [...children.values()].filter((child) => child.exitCode === null);
  for (const child of active) {
    try { child.kill(signal ?? "SIGTERM"); } catch { /* 子进程可能已退出 */ }
  }
  await Promise.all(active.map((child) => new Promise((resolveExit) => {
    if (child.exitCode !== null) return resolveExit();
    const force = setTimeout(() => {
      if (child.exitCode === null) {
        try { child.kill("SIGKILL"); } catch { /* 忽略已退出进程 */ }
      }
    }, 8_000);
    force.unref();
    child.once("exit", () => {
      clearTimeout(force);
      resolveExit();
    });
  })));
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    exitCode = signal === "SIGINT" ? 130 : 143;
    void shutdown(signal).finally(() => {
      process.exitCode = exitCode;
    });
  });
}

console.log("[启动器] 正在启动 Next.js 看板。");
start("dashboard", [nextBin, "dev"]);

if (mode === "off") {
  console.warn("[启动器] AUTO_TRADE_MODE=off，自动交易未启动；看板仍可运行。");
} else {
  console.log(`[启动器] 正在启动自动交易后台，模式=${mode}。`);
  start("trader", [resolve(root, "scripts", "trader.mjs")]);
}

process.on("beforeExit", () => {
  if (!stopping && children.size > 0) void shutdown();
});
