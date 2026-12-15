import { NextResponse } from "next/server";
import { runScoreMailNotify } from "@/lib/mail-notify";
import type { DashboardData } from "@/lib/types";

export const dynamic = "force-dynamic";

/** 页面加载后及每分钟由前端调用：获取最新看板并检查分数邮件。 */
export async function POST(request: Request) {
  try {
    const data = await request.json() as DashboardData;
    if (!data || data.source !== "binance" || !Array.isArray(data.coins) || typeof data.updatedAt !== "number") {
      return NextResponse.json({ ok: false, error: "缺少有效的浏览器行情数据" }, { status: 400 });
    }
    const result = await runScoreMailNotify(data);
    if (!result.ok) {
      console.error("[mail-notify]", result.error);
      return NextResponse.json(result, { status: 500, headers: { "Cache-Control": "no-store" } });
    }
    if (result.sent) {
      console.info(
        "[mail-notify] 已发送",
        result.hits.map((hit) => `${hit.symbol}=${hit.score}`).join(", "),
        "->",
        result.to,
      );
    } else {
      console.info("[mail-notify] 跳过：", result.reason);
    }
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "未知错误";
    console.error("[mail-notify] 检查失败：", message);
    return NextResponse.json(
      { ok: false, error: message.slice(0, 200) },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
