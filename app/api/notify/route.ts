import { NextResponse } from "next/server";
import { getMailNotifySettings, runScoreMailNotify } from "@/lib/mail-notify";

export const dynamic = "force-dynamic";

/** 浏览器只读取非敏感邮件配置；SMTP 凭证始终只保留在 Worker。 */
export async function GET() {
  return NextResponse.json(getMailNotifySettings(), {
    headers: { "Cache-Control": "no-store" },
  });
}

/** 浏览器提交刚刚直连币安取得的评分，Worker 只校验并投递 SMTP 邮件。 */
export async function POST(req: Request) {
  try {
    // 生产环境必须启用看板 Basic Auth；否则任何人都能反复触发邮件。
    if (process.env.NODE_ENV === "production" && !process.env.DASHBOARD_PASSWORD?.trim()) {
      return NextResponse.json(
        { ok: false, error: "邮件接口未启用：请先在 Cloudflare 设置 DASHBOARD_PASSWORD Secret" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }

    // 拒绝跨站请求。正式环境还会由 proxy.ts 对所有路由执行 Basic Auth。
    const origin = req.headers.get("origin");
    if (!origin || origin !== new URL(req.url).origin) {
      return NextResponse.json(
        { ok: false, error: "请求来源校验失败" },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      );
    }

    const payload: unknown = await req.json();
    const result = await runScoreMailNotify(payload);
    if (!result.ok) {
      console.error("[mail-notify]", result.error);
      return NextResponse.json(result, {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      });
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
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}
