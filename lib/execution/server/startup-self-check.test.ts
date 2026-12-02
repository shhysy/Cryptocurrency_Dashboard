import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const mocks = vi.hoisted(() => ({
  hasCredentials: vi.fn(() => true),
  getServerBinanceSpotMode: vi.fn(() => "testnet" as "testnet" | "production"),
}));

vi.mock("@/lib/binance", () => mocks);

import { runStartupSelfCheck } from "./startup-self-check";

const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  vi.clearAllMocks();
});

async function paths() {
  const dir = await mkdtemp(join(tmpdir(), "selfcheck-"));
  directories.push(dir);
  return { dataDir: join(dir, "data"), dbPath: join(dir, "db", "trader.db") };
}

describe("启动自检", () => {
  it("off模式只检查数据目录可写", async () => {
    const result = await runStartupSelfCheck({ mode: "off", ...(await paths()) });
    expect(result.ok).toBe(true);
  });

  it("testnet仅要求已配置Key且模式一致，不请求账户权限接口", async () => {
    mocks.getServerBinanceSpotMode.mockReturnValue("testnet");
    mocks.hasCredentials.mockReturnValue(true);
    const result = await runStartupSelfCheck({ mode: "testnet", ...(await paths()) });
    expect(result.ok).toBe(true);
  });

  it("未配置Key时拒绝启动", async () => {
    mocks.hasCredentials.mockReturnValue(false);
    const result = await runStartupSelfCheck({ mode: "testnet", ...(await paths()) });
    expect(result.ok).toBe(false);
    expect(result.reasons.join("；")).toContain("API Key");
  });

  it("Binance环境与运行模式不一致时拒绝启动", async () => {
    mocks.hasCredentials.mockReturnValue(true);
    mocks.getServerBinanceSpotMode.mockReturnValue("production");
    const result = await runStartupSelfCheck({ mode: "testnet", ...(await paths()) });
    expect(result.ok).toBe(false);
    expect(result.reasons.join("；")).toContain("必须为 testnet");
  });
});
