/** 临时可启动版本：请立即用 git show 9288f893:... 覆盖为完整文件 */
export async function runServerSellCycle(deps: {
  log?: (m: string) => void;
}): Promise<{
  reconciled: number;
  submitted: number;
  unknown: number;
  blocked: number;
  skipped: number;
}> {
  deps.log?.("sell-execution 仍是临时桩，请恢复完整文件");
  return { reconciled: 0, submitted: 0, unknown: 0, blocked: 0, skipped: 0 };
}
