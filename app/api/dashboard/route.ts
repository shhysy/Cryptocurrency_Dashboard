import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** 行情只由浏览器直连 Binance，此路由保留兼容旧客户端。 */
export async function GET() {
  return NextResponse.json(
    { error: "行情由浏览器直连获取" },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}
